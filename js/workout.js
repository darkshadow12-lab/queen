// Antrenman modeli: bloklar → saniye bazlı segmentler, zonlar, süre biçimleri, hazır şablonlar.

export const uid = () => Math.random().toString(36).slice(2, 9) + Date.now().toString(36);

export const POWER_ZONES = [
  { max: 55, color: '#8b95a5', name: 'Z1 Toparlanma' },
  { max: 75, color: '#3b82f6', name: 'Z2 Dayanıklılık' },
  { max: 90, color: '#22c55e', name: 'Z3 Tempo' },
  { max: 105, color: '#eab308', name: 'Z4 Eşik' },
  { max: 120, color: '#f97316', name: 'Z5 VO2max' },
  { max: 150, color: '#ef4444', name: 'Z6 Anaerobik' },
  { max: Infinity, color: '#a855f7', name: 'Z7 Nöromüsküler' },
];
export const HR_ZONES = [
  { max: 60, color: '#8b95a5', name: 'Z1' },
  { max: 70, color: '#3b82f6', name: 'Z2' },
  { max: 80, color: '#22c55e', name: 'Z3' },
  { max: 90, color: '#f97316', name: 'Z4' },
  { max: Infinity, color: '#ef4444', name: 'Z5' },
];
export const powerZone = (w, ftp) => POWER_ZONES.findIndex((z) => (w / ftp) * 100 <= z.max);
export const hrZone = (hr, maxHr) => HR_ZONES.findIndex((z) => (hr / maxHr) * 100 <= z.max);
export const powerColor = (w, ftp) => POWER_ZONES[powerZone(w, ftp)].color;
export const hrColor = (hr, maxHr) => HR_ZONES[hrZone(hr, maxHr)].color;

export const toWatts = (v, unit, ftp) => (unit === '%' ? (v * ftp) / 100 : v);

export function fmtDur(sec, forceHours = false) {
  sec = Math.max(0, Math.round(sec || 0));
  const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60;
  const ss = String(s).padStart(2, '0');
  if (h || forceHours) return `${h}:${String(m).padStart(2, '0')}:${ss}`;
  return `${m}:${ss}`;
}

// "45" → 45 dk, "4:30" → 4 dk 30 sn, "1:00:00" → 1 saat
export function parseDur(str) {
  str = String(str).trim().replace(',', '.');
  if (!str) return NaN;
  if (str.includes(':')) {
    const parts = str.split(':').map(Number);
    if (parts.some((n) => !Number.isFinite(n) || n < 0)) return NaN;
    return Math.round(parts.reduce((acc, n) => acc * 60 + n, 0));
  }
  const min = Number(str);
  return Number.isFinite(min) && min >= 0 ? Math.round(min * 60) : NaN;
}

export function blockDuration(b) {
  if (b.type === 'intervals') return b.repeat * (b.onDuration + b.offDuration);
  return b.duration;
}
export const totalDuration = (w) => w.blocks.reduce((a, b) => a + blockDuration(b), 0);

export function flatten(w) {
  const segs = [];
  let t = 0;
  // hr: hocanın nabız hedefi {lo, hi} (bpm); yalnızca gösterilir, ERG hedefini etkilemez
  const push = (seg, hr) => { if (seg.duration > 0) { segs.push({ start: t, ...seg, ...(hr ? { hr } : {}) }); t += seg.duration; } };
  w.blocks.forEach((b, bi) => {
    if (b.type === 'intervals') {
      for (let r = 0; r < b.repeat; r++) {
        push({ duration: b.onDuration, from: b.onPower, to: b.onPower, kind: 'on', block: bi, label: `Interval ${r + 1}/${b.repeat} · Efor` }, b.onHr);
        push({ duration: b.offDuration, from: b.offPower, to: b.offPower, kind: 'off', block: bi, label: `Interval ${r + 1}/${b.repeat} · Dinlenme` }, b.offHr);
      }
    } else if (b.type === 'ramp') {
      push({ duration: b.duration, from: b.from, to: b.to, kind: 'ramp', block: bi, label: b.to >= b.from ? 'Isınma' : 'Soğuma' }, b.hr);
    } else if (b.type === 'range') {
      // Aralık: hedef `start`tan başlar, sürüşte ↑/↓ ile min–max içinde ayarlanır
      const u = w.unit === '%' ? '% FTP' : ' W';
      // varsayılan: taban hedef sabit, efor verince yükselir, bırakınca tabana döner; fixed: true → tamamen sabit
      const start = Number.isFinite(b.start) ? b.start : b.min;
      push({ duration: b.duration, from: start, to: start, lo: b.min, hi: b.max, freeRange: !b.fixed, kind: 'range', block: bi, label: `Aralık ${b.min}–${b.max}${u}` }, b.hr);
    } else if (b.type === 'free') {
      push({ duration: b.duration, from: null, to: null, kind: 'free', block: bi, label: 'Serbest' }, b.hr);
    } else {
      push({ duration: b.duration, from: b.power, to: b.power, kind: 'steady', block: bi, label: 'Sabit' }, b.hr);
    }
  });
  return segs;
}

// Grafik için segmentleri watt'a çevir
export function segsInWatts(segs, unit, ftp, bias = 100) {
  const c = (v) => (v == null ? null : Math.round((toWatts(v, unit, ftp) * bias) / 100));
  return segs.map((s) => ({ ...s, from: c(s.from), to: c(s.to), ...(s.lo != null ? { lo: c(s.lo), hi: c(s.hi) } : {}) }));
}

// Tahmini NP / IF / TSS (serbest bloklar FTP'nin %55'i varsayılır)
export function estimate(w, ftp) {
  const segs = segsInWatts(flatten(w), w.unit, ftp);
  const arr = [];
  for (const s of segs) {
    for (let i = 0; i < s.duration; i++) {
      arr.push(s.from == null ? ftp * 0.55 : s.from + ((s.to - s.from) * i) / s.duration);
    }
  }
  const n = arr.length;
  if (!n) return { duration: 0, np: 0, if: 0, tss: 0 };
  let q = [], sum = 0, acc = 0, k = 0;
  for (const v of arr) {
    q.push(v); sum += v;
    if (q.length > 30) sum -= q.shift();
    if (q.length === 30) { acc += (sum / 30) ** 4; k++; }
  }
  const np = k ? (acc / k) ** 0.25 : arr.reduce((a, b) => a + b, 0) / n;
  const IF = np / ftp;
  return { duration: n, np: Math.round(np), if: IF, tss: Math.round(((n * np * IF) / (ftp * 3600)) * 100) };
}

export function newBlock(type, unit, ftp) {
  const p = (pct) => (unit === '%' ? pct : Math.round((pct * ftp) / 100));
  switch (type) {
    case 'intervals': return { type, repeat: 5, onDuration: 180, onPower: p(110), offDuration: 180, offPower: p(55) };
    case 'ramp': return { type, duration: 600, from: p(45), to: p(70) };
    case 'free': return { type, duration: 600 };
    case 'range': return { type, duration: 1200, min: p(55), max: p(75), start: p(65), fixed: true };
    default: return { type: 'steady', duration: 1200, power: p(70) };
  }
}

const tpl = (id, name, description, blocks) => ({ id: 'tpl-' + id, name, description, unit: '%', blocks, template: true });
const S = (min, power) => ({ type: 'steady', duration: min * 60, power });
const R = (min, from, to) => ({ type: 'ramp', duration: min * 60, from, to });
const I = (repeat, onMin, onPower, offMin, offPower) => ({ type: 'intervals', repeat, onDuration: Math.round(onMin * 60), onPower, offDuration: Math.round(offMin * 60), offPower });

export const TEMPLATES = [
  tpl('long-plus', '1 saat sabit + 5×3 dk', '1 saat Z2, ardından VO2max intervalleri.', [R(10, 45, 70), S(60, 70), I(5, 3, 110, 3, 55), R(8, 60, 45)]),
  tpl('z2', 'Z2 Dayanıklılık · 60 dk', 'Rahat tempoda aerobik taban.', [R(10, 45, 65), S(45, 68), R(5, 60, 45)]),
  tpl('ss', 'Sweet Spot 3×12', 'Eşiğin hemen altında uzun efor blokları.', [R(10, 45, 75), I(3, 12, 90, 5, 55), R(8, 60, 45)]),
  tpl('vo2', 'VO2max 5×4', 'Kısa ve sert intervaller, eşit dinlenme.', [R(12, 45, 75), S(3, 60), I(5, 4, 115, 4, 50), R(8, 60, 45)]),
  tpl('tempo', 'Tempo 2×20', 'Uzun, kontrollü tempo blokları.', [R(10, 45, 75), I(2, 20, 85, 5, 55), R(8, 60, 45)]),
  tpl('recovery', 'Aktif toparlanma · 40 dk', 'Çok hafif, bacakları açmak için.', [R(5, 40, 50), S(30, 52), R(5, 50, 40)]),
];
