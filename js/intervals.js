// intervals.icu bağlantısı: sürüş yükleme ve takvimdeki planlı antrenmanları çekme.
// API anahtarı sadece bu tarayıcının deposunda (localStorage) durur ve yalnızca intervals.icu'ya gönderilir.
import { buildFit, fitFileName } from './fit.js';

const BASE = 'https://intervals.icu/api/v1/athlete/0'; // 0 = anahtarın sahibi olan sporcu

export const hasKey = (s) => !!(s.icuKey && s.icuKey.trim());

async function api(s, path, opts = {}) {
  if (!hasKey(s)) throw new Error('intervals.icu API anahtarı girilmemiş');
  let res;
  try {
    res = await fetch(path.startsWith('https://') ? path : BASE + path, {
      ...opts,
      headers: { Authorization: 'Basic ' + btoa('API_KEY:' + s.icuKey.trim()), ...(opts.headers || {}) },
    });
  } catch {
    throw new Error('intervals.icu\'ya ulaşılamadı (internet bağlantısını kontrol et)');
  }
  if (res.status === 401 || res.status === 403) throw new Error('API anahtarı geçersiz');
  if (res.status === 429) throw new Error('intervals.icu istek sınırı aşıldı, biraz sonra tekrar dene');
  if (!res.ok) throw new Error(`intervals.icu hatası (${res.status})`);
  return res.status === 204 ? null : res.json();
}

// Bağlantı testi: sporcunun adını ve bisiklet FTP'sini döndürür
export async function testConnection(s) {
  const a = await api(s, '');
  const ride = (a.sportSettings || []).find((x) => (x.types || []).some((t) => /Ride/.test(t)));
  return { name: a.name || [a.firstname, a.lastname].filter(Boolean).join(' ') || 'Sporcu', ftp: ride?.indoor_ftp || ride?.ftp || null };
}

// Sporcunun bisiklet nabız ayarları (nabız bölgesiyle yazılmış adımları bpm'e çevirmek için)
async function rideHrSettings(s) {
  const a = await api(s, '');
  const ride = (a.sportSettings || []).find((x) => (x.types || []).some((t) => /Ride/.test(t)));
  if (!ride) return {};
  const out = {};
  if (ride.lthr) out.lthr = ride.lthr;
  if (ride.max_hr) out.maxHr = ride.max_hr;
  if (Array.isArray(ride.hr_zones) && ride.hr_zones.length) out.zones = ride.hr_zones;
  return out;
}

const ymd = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

// Bugünden itibaren `days` günlük planlı bisiklet antrenmanları, uygulama antrenmanına çevrilmiş olarak
export async function fetchPlanned(s, days = 7) {
  const from = new Date(), to = new Date();
  to.setDate(to.getDate() + days - 1);
  const q = new URLSearchParams({ oldest: ymd(from), newest: ymd(to), category: 'WORKOUT', resolve: 'true' });
  const [events, hrc] = await Promise.all([api(s, `/events?${q}`), rideHrSettings(s).catch(() => ({}))]);
  return (events || [])
    .filter((e) => e.category === 'WORKOUT' && (!e.type || /Ride/.test(e.type)))
    .map((e) => eventToWorkout(e, s.ftp, hrc))
    .sort((a, b) => a.date.localeCompare(b.date));
}

// Coggan zon ortaları (%FTP): hedef zon olarak yazılmışsa kullanılır
const ZONE_MID = [0, 50, 65, 83, 98, 113, 135, 160];

// Bir adımın gücünü watt olarak çöz: {from, to} (sabit adımda from === to), çözülemezse null
function stepWatts(st, ftp) {
  const r = st._power; // resolve=true ile intervals.icu watt'a çevirmiş olabilir
  if (r && (r.value != null || r.start != null)) {
    const a = r.start ?? r.value, b = r.end ?? r.value ?? a;
    if (Number.isFinite(a)) return { from: a, to: Number.isFinite(b) ? b : a };
  }
  const p = st.power;
  if (!p) return null;
  const u = String(p.units || 'w').toLowerCase();
  const conv = (v) => {
    if (v == null || !Number.isFinite(Number(v))) return null;
    v = Number(v);
    if (u === 'w' || u === 'watts') return v;
    if (u === '%ftp') return (v * ftp) / 100;
    if (u === 'power_zone') return (ZONE_MID[Math.round(v)] ?? 65) * ftp / 100;
    return null; // %mmp vb. desteklenmiyor
  };
  const a = conv(p.start ?? p.value), b = conv(p.end ?? p.value ?? p.start);
  if (a == null) return null;
  return { from: a, to: b ?? a };
}

// Bir adımın nabız hedefini bpm olarak çöz: {lo, hi}, yoksa null.
// Hoca nabız bölgesiyle yazdıysa yalnızca ekranda gösterilir; watt'a dokunulmaz.
// hrc: sporcunun bisiklet ayarları { lthr, maxHr, zones: [Z1 üst, Z2 üst, …] }
export function stepHr(st, hrc = {}) {
  const pair = (a, b) => {
    if (!Number.isFinite(a)) return null;
    if (!Number.isFinite(b)) b = a;
    let lo = Math.round(Math.min(a, b)), hi = Math.round(Math.max(a, b));
    if (lo === hi) { lo -= 5; hi += 5; } // tek değer → ±5 bpm pay
    return lo > 30 && hi < 240 ? { lo, hi } : null;
  };
  const r = st._hr; // resolve=true ile intervals.icu bpm'e çevirmiş olabilir
  if (r && (r.value != null || r.start != null)) {
    const v = pair(Number(r.start ?? r.value), Number(r.end ?? r.value));
    if (v) return v;
  }
  const h = st.hr;
  if (!h) return null;
  const u = String(h.units || 'bpm').toLowerCase();
  const zones = Array.isArray(hrc.zones) ? hrc.zones.map(Number) : null;
  if (u === 'hr_zone') {
    if (!zones || !zones.length) return null;
    const za = Math.round(Number(h.start ?? h.value)), zb = Math.round(Number(h.end ?? h.value ?? h.start));
    if (!(za >= 1)) return null;
    const lo = za > 1 ? zones[za - 2] + 1 : Math.round((zones[0] || 0) * 0.8);
    const hi = zones[Math.min(Math.max(za, zb), zones.length) - 1];
    return Number.isFinite(lo) && Number.isFinite(hi) && hi > lo ? { lo, hi } : null;
  }
  const conv = (v) => {
    if (v == null || !Number.isFinite(Number(v))) return NaN;
    v = Number(v);
    if (u === 'bpm') return v;
    if (u === '%lthr') return hrc.lthr ? (v * hrc.lthr) / 100 : NaN;
    if (u === '%hr') return hrc.maxHr ? (v * hrc.maxHr) / 100 : NaN;
    return NaN;
  };
  return pair(conv(h.start ?? h.value), conv(h.end ?? h.value ?? h.start));
}

// intervals.icu workout_doc adımlarını uygulama bloklarına çevir (birim: Watt)
// Aralığın ortası, 5 W'a yuvarlanmış ve aralık içinde
const rangeMid = (lo, hi) => Math.min(hi, Math.max(lo, Math.round((lo + hi) / 10) * 5));

export function docToBlocks(doc, ftp, hrc) {
  const blocks = [];
  const R = (v) => Math.round(v);
  const single = (st) => {
    const b = single0(st);
    const hr = b && stepHr(st, hrc);
    return hr ? { ...b, hr } : b;
  };
  const single0 = (st) => {
    const dur = Math.round(Number(st.duration) || 0);
    if (dur <= 0) return null;
    const w = st.freeride ? null : stepWatts(st, ftp);
    if (!w) return { type: 'free', duration: dur };
    if (st.ramp || ((st.warmup || st.cooldown) && w.from !== w.to)) {
      return R(w.from) === R(w.to) ? { type: 'steady', duration: dur, power: R(w.from) } : { type: 'ramp', duration: dur, from: R(w.from), to: R(w.to) };
    }
    if (R(w.from) !== R(w.to)) {
      // hocanın yazdığı aralık (ör. 200-220 W) → Aralık bloğu. Zwift ve diğerleri gibi ERG hedefi
      // aralığın ortası (5 W'a yuvarlı) ve sabit; ↑/↓ ile aralık içinde ayarlanır.
      const lo = R(Math.min(w.from, w.to)), hi = R(Math.max(w.from, w.to));
      return { type: 'range', duration: dur, min: lo, max: hi, start: rangeMid(lo, hi), fixed: true };
    }
    return { type: 'steady', duration: dur, power: R(w.from) };
  };
  const walk = (steps) => {
    for (const st of steps || []) {
      if (Array.isArray(st.steps) && st.steps.length) {
        const reps = Math.max(1, Math.round(Number(st.reps) || 1));
        const inner = st.steps.map((x) => (x.steps ? null : single(x)));
        // 2 sabit adımlı tekrar → Interval bloğu; diğerleri tekrar sayısı kadar açılır
        if (inner.length === 2 && inner.every((b) => b && b.type === 'steady')) {
          const ib = { type: 'intervals', repeat: reps, onDuration: inner[0].duration, onPower: inner[0].power, offDuration: inner[1].duration, offPower: inner[1].power };
          if (inner[0].hr) ib.onHr = inner[0].hr;
          if (inner[1].hr) ib.offHr = inner[1].hr;
          blocks.push(ib);
        } else {
          for (let i = 0; i < reps; i++) walk(st.steps);
        }
      } else {
        const b = single(st);
        if (b) blocks.push(b);
      }
    }
  };
  walk(doc?.steps);
  return blocks;
}

export function eventToWorkout(e, fallbackFtp, hrc) {
  const ftp = e.icu_ftp || e.workout_doc?.ftp || fallbackFtp;
  const doc = e.workout_doc;
  const blocks = docToBlocks(doc, ftp, { lthr: doc?.lthr, maxHr: doc?.max_hr, zones: doc?.hr_zones, ...hrc });
  const date = String(e.start_date_local || '').slice(0, 10);
  return {
    id: 'icu-' + e.id,
    icuEventId: e.id,
    date,
    name: e.name || 'Planlı antrenman',
    description: (e.description || '').trim(),
    unit: 'W',
    blocks,
    planned: true,
  };
}

// Sürüşü .FIT olarak yükle; aktivite id'sini döndürür
export async function uploadRide(s, rec) {
  const fd = new FormData();
  fd.append('file', new Blob([buildFit(rec)], { type: 'application/octet-stream' }), fitFileName(rec));
  const q = new URLSearchParams({ name: rec.name, external_id: 'ritim-' + rec.id, device_name: 'Queen' });
  if (rec.workout?.icuEventId) q.set('paired_event_id', String(rec.workout.icuEventId));
  const res = await api(s, `/activities?${q}`, { method: 'POST', body: fd });
  return res?.id || res?.activities?.[0]?.id || null;
}

// Yüklenmiş aktiviteye his puanı (RPE 1–10), his (1 çok güçlü … 5 çok zayıf) ve not ekle
export async function updateActivity(s, id, { rpe, feel, note }) {
  const body = {};
  if (rpe) body.icu_rpe = rpe;
  if (feel) body.feel = feel;
  if (note != null) body.description = note;
  return api(s, `https://intervals.icu/api/v1/activity/${encodeURIComponent(id)}`, {
    method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
}

export const activityUrl = (id) => `https://intervals.icu/activities/${encodeURIComponent(id)}`;
