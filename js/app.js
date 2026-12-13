import { Trainer, HeartRate, CadenceSensor } from './ble.js';
import { SimTrainer } from './sim.js';
import { Ride } from './ride.js';
import {
  TEMPLATES, flatten, segsInWatts, estimate, totalDuration, blockDuration, fmtDur, parseDur, newBlock, uid,
  powerColor, hrColor, POWER_ZONES, HR_ZONES, toWatts,
} from './workout.js';
import { summarize } from './stats.js';
import { drawChart, chartInfoAt } from './chart.js';
import { buildFit, fitFileName } from './fit.js';
import * as store from './storage.js';
import * as sound from './sound.js';
import * as icu from './intervals.js';
import { analyze, keyMetrics, RPE_DESC, FEELS } from './analysis.js';

// ---------- yardımcılar ----------
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const n0 = (v) => (v == null || !Number.isFinite(v) ? '--' : String(Math.round(v)));
const withUnit = (v, u) => (v == null || !Number.isFinite(v) ? '--' : `${Math.round(v)} ${u}`);
const fmtDate = (ts) => new Date(ts).toLocaleString('tr-TR', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
const setText = (sel, txt) => { const e = $(sel); if (e && e.textContent !== txt) e.textContent = txt; };

let toastTimer;
function toast(msg, ms = 3500) {
  const t = $('#toast');
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (t.hidden = true), ms);
}
function addBanner(html, actions = []) {
  const b = document.createElement('div');
  b.className = 'banner';
  b.innerHTML = `<span>${html}</span>`;
  for (const [label, fn] of actions) {
    const btn = document.createElement('button');
    btn.className = 'btn';
    btn.textContent = label;
    btn.onclick = async () => { await fn(); b.remove(); };
    b.append(btn);
  }
  $('#banners').append(b);
  return b;
}

// ---------- durum ----------
const state = {
  settings: store.loadSettings(),
  workouts: store.loadWorkouts(),
  selected: store.loadSelected() ?? TEMPLATES[0].id,
  view: 'ride',
  ride: null,
  editing: null,
  editingIsNew: false,
  summaryRec: null,
  planned: store.loadPlanned(), // intervals.icu takviminden çekilen antrenmanlar
  plannedErr: null,
  plannedLoading: false,
};
const allWorkouts = () => [...state.planned, ...state.workouts, ...TEMPLATES];
const findWorkout = (id) => allWorkouts().find((w) => w.id === id);
if (state.selected !== 'free' && !findWorkout(state.selected)) state.selected = TEMPLATES[0].id;
function select(id) { state.selected = id; store.saveSelected(id); }
// Hocanın planlı antrenmanının senin düzenlediğin kopyası (varsa)
const overrideFor = (eventId) => state.workouts.find((x) => x.fromPlan && x.icuEventId === eventId);
const effective = (p) => overrideFor(p.icuEventId) || p;
const upcomingPlanned = () => state.planned.filter((w) => w.date >= todayStr());
function editPlanned(p) {
  const o = overrideFor(p.icuEventId);
  if (o) { openBuilder(structuredClone(o), false); return; }
  const c = structuredClone(p);
  c.id = 'icu-edit-' + p.icuEventId;
  c.fromPlan = true;
  delete c.planned;
  openBuilder(c, true);
}
function resetPlanned(p) {
  const o = overrideFor(p.icuEventId);
  if (!o || !confirm(`“${p.name}” için yaptığın değişiklikler silinip hocanın orijinal antrenmanına dönülsün mü?`)) return false;
  state.workouts = state.workouts.filter((x) => x !== o);
  persistWorkouts();
  if (state.selected === o.id) select(p.id);
  toast('Orijinal antrenmana dönüldü');
  return true;
}
function persistWorkouts() { store.saveWorkouts(state.workouts); }

// ---------- cihazlar & canlı veri ----------
const real = { trainer: new Trainer(), hr: new HeartRate(), cad: new CadenceSensor() };
const sim = new SimTrainer(() => state.settings);
const dev = (kind) => (state.settings.sim ? (kind === 'trainer' ? sim : kind === 'hr' ? sim.hrDevice : null) : real[kind]);
const isConnected = (kind) => dev(kind)?.status === 'connected';
const DEV_LABEL = { trainer: 'Trainer', hr: 'Nabız', cad: 'Kadans sensörü' };

const live = { power: null, cadence: null, hr: null, ts: {}, pbuf: [] };
function ingest(src, d) {
  const now = performance.now();
  if (d.power != null && src === 'trainer') {
    live.power = d.power; live.ts.power = now;
    live.pbuf.push([now, d.power]);
    while (live.pbuf.length && now - live.pbuf[0][0] > 4000) live.pbuf.shift();
  }
  if (d.cadence != null && (src === 'cad' || !isConnected('cad'))) { live.cadence = d.cadence; live.ts.cadence = now; }
  if (d.hr != null && (src === 'hr' || !isConnected('hr'))) { live.hr = d.hr; live.ts.hr = now; }
}
function avgPower(ms) {
  const now = performance.now();
  let s = 0, n = 0;
  for (const [t, p] of live.pbuf) if (now - t <= ms) { s += p; n++; }
  return n ? s / n : null;
}
const fresh = (k) => (live.ts[k] && performance.now() - live.ts[k] < 3500 ? live[k] : null);
function getLive() {
  return { power: avgPower(1000) ?? fresh('power'), power3: avgPower(3000) ?? fresh('power'), cadence: fresh('cadence'), hr: fresh('hr') };
}

real.trainer.on('data', (d) => ingest('trainer', d));
real.hr.on('data', (d) => ingest('hr', d));
real.cad.on('data', (d) => ingest('cad', d));
sim.on('data', (d) => ingest('trainer', d));
sim.hrDevice.on('data', (d) => ingest('hr', d));
for (const d of [real.trainer, real.hr, real.cad, sim, sim.hrDevice]) d.on('status', () => renderDevices(true));
real.trainer.on('status', (s) => {
  if (s === 'connected' && !real.trainer.canErg) toast('Trainer bağlandı ama ERG kontrolü desteklemiyor; sadece güç okunacak.', 6000);
  if (s === 'reconnecting') toast('Trainer bağlantısı koptu, yeniden bağlanılıyor…');
});
real.hr.on('status', (s) => { if (s === 'reconnecting') toast('Nabız bağlantısı koptu, yeniden bağlanılıyor…'); });

function renderDevices(statusChanged) {
  const L = getLive();
  for (const kind of ['trainer', 'hr', 'cad']) {
    const d = dev(kind);
    const btn = $(`.dev[data-dev="${kind}"]`);
    const st = d ? d.status : 'disconnected';
    btn.dataset.status = st;
    btn.hidden = state.settings.sim && kind === 'cad';
    let val = '';
    if (st === 'connected') {
      if (kind === 'trainer') val = L.power != null ? `${Math.round(L.power)} W` : '';
      else if (kind === 'hr') val = L.hr != null ? `${Math.round(L.hr)}` : '';
      else val = L.cadence != null ? `${Math.round(L.cadence)} rpm` : '';
    } else if (st === 'connecting') val = 'bağlanıyor…';
    else if (st === 'reconnecting') val = 'yeniden bağlanıyor…';
    setText(`.dev[data-dev="${kind}"] .dev-val`, val);
  }
  if (statusChanged && state.view === 'ride' && !state.ride) renderSetupDevices();
}

async function onDeviceClick(kind) {
  if (state.settings.sim) { toast('Simülasyon modu açık. Gerçek cihazlar için Ayarlar\'dan kapat.'); return; }
  const d = dev(kind);
  if (d.status !== 'disconnected') {
    if (confirm(`${DEV_LABEL[kind]} bağlantısı kesilsin mi?`)) await d.disconnect();
    return;
  }
  try {
    await d.pick();
    toast(`${d.name || DEV_LABEL[kind]} bağlandı`);
  } catch (e) {
    if (e.name === 'NotFoundError') return; // listeyi kapattı
    toast(`Bağlanamadı: ${e.message}`, 6000);
  }
}
$$('.dev').forEach((b) => b.addEventListener('click', () => onDeviceClick(b.dataset.dev)));

async function setSimMode(on) {
  if (on) {
    await Promise.all(Object.values(real).map((d) => d.disconnect()));
    sim.connect();
  } else {
    await sim.disconnect();
  }
  live.ts = {}; live.pbuf = [];
  renderDevices(true);
}

// ---------- ekran yönetimi ----------
const render = {
  ride: renderRide, workouts: renderWorkouts, builder: renderBuilder,
  history: renderHistory, summary: renderSummary, settings: renderSettings,
};
function show(view) {
  state.view = view;
  $('.ctip')?.setAttribute('hidden', ''); // ekran değişince grafik ipucunu kapat
  $$('.view').forEach((v) => (v.hidden = v.id !== 'view-' + view));
  const tab = { builder: 'workouts', summary: 'history' }[view] || view;
  $$('.tabs button').forEach((b) => b.classList.toggle('active', b.dataset.view === tab));
  render[view]();
  window.scrollTo(0, 0);
}
$$('.tabs button').forEach((b) => b.addEventListener('click', () => show(b.dataset.view)));

// ---------- sürüş: hazırlık ----------
function renderRide() {
  const active = !!state.ride;
  $('#ride-setup').hidden = active;
  $('#ride-hud').hidden = !active;
  if (active) { renderHud(); return; }
  const ftp = state.settings.ftp;
  if (state.selected !== 'free' && !findWorkout(state.selected)) select(TEMPLATES[0].id);
  const w = state.selected === 'free' ? null : findWorkout(state.selected);
  const canvas = $('#s-chart');
  refreshPlanned();
  if (w) {
    const est = estimate(w, ftp);
    $('#s-name').textContent = w.planned || w.fromPlan ? `${w.name} · ${dayLabel(w.date)}` : w.name;
    $('#s-meta').textContent = `${fmtDur(est.duration)} · TSS ~${est.tss} · IF ${est.if.toFixed(2)} · FTP ${ftp} W`;
    canvas.hidden = false;
    drawChart(canvas, { segs: segsInWatts(flatten(w), w.unit, ftp), ftp, xMin: 0, xMax: est.duration, axes: true });
  } else {
    $('#s-name').textContent = 'Serbest sürüş';
    $('#s-meta').textContent = 'Süre sınırı yok. ERG ile sabit watt ya da eğim modunda sür.';
    canvas.hidden = true;
  }
  renderSetupDevices();
  renderPlanned();
}

function renderSetupDevices() {
  const rows = [
    ['trainer', 'Trainer', 'Güç, kadans ve ERG kontrolü'],
    ['hr', 'Nabız', 'Koros saat yayını veya nabız bandı'],
    ['cad', 'Kadans sensörü', 'Opsiyonel; trainer kadans veriyorsa gerekmez'],
  ].filter(([k]) => !(state.settings.sim && k === 'cad'));
  $('#s-devices').innerHTML = rows.map(([k, label, sub]) => {
    const d = dev(k), st = d?.status || 'disconnected', con = st === 'connected';
    const subText = con ? esc(d.name || 'Bağlı') : st === 'disconnected' ? sub : 'Bağlanıyor…';
    return `<div class="devrow" data-status="${st}"><span class="dot"></span><div class="name">${label}<small>${subText}</small></div>
      <button class="btn" data-dev="${k}">${st === 'disconnected' ? 'Bağlan' : 'Ayır'}</button></div>`;
  }).join('');
}
$('#s-devices').addEventListener('click', (e) => { const b = e.target.closest('[data-dev]'); if (b) onDeviceClick(b.dataset.dev); });
$('#s-change').addEventListener('click', () => show('workouts'));
$('#s-free').addEventListener('click', () => { select('free'); renderRide(); });
$('#s-start').addEventListener('click', startRide);

// ---------- intervals.icu takvimi ----------
const todayStr = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
function dayLabel(date) {
  const t = new Date(todayStr() + 'T00:00:00'), d = new Date(date + 'T00:00:00');
  const diff = Math.round((d - t) / 86400000);
  if (diff === 0) return 'Bugün';
  if (diff === 1) return 'Yarın';
  return d.toLocaleDateString('tr-TR', { weekday: 'short', day: 'numeric', month: 'short' });
}
let plannedFetchedAt = 0;
async function refreshPlanned(force = false) {
  if (!icu.hasKey(state.settings) || state.plannedLoading) return;
  if (!force && Date.now() - plannedFetchedAt < 10 * 60 * 1000) return;
  state.plannedLoading = true;
  renderPlanned();
  try {
    state.planned = await icu.fetchPlanned(state.settings, 7);
    state.plannedErr = null;
    plannedFetchedAt = Date.now();
    store.savePlanned(state.planned);
  } catch (e) {
    state.plannedErr = e.message;
  }
  plannedFetchedAt = Date.now();
  state.plannedLoading = false;
  if (state.view === 'ride' && !state.ride) renderRide();
}
function renderPlanned() {
  const el = $('#s-plan');
  if (!icu.hasKey(state.settings)) { el.hidden = true; return; }
  el.hidden = false;
  const list = upcomingPlanned().map(effective);
  const ftp = state.settings.ftp;
  const items = list.map((w) => {
    const est = w.blocks.length ? estimate(w, ftp) : null;
    const meta = est ? `${fmtDur(est.duration)} · TSS ~${est.tss}` : 'Blokları okunamadı';
    const cls = ['pitem', w.date === todayStr() ? 'today' : '', state.selected === w.id ? 'sel' : ''].join(' ');
    return `<div class="${cls}"><span class="day">${dayLabel(w.date)}</span><div class="name">${esc(w.name)}${w.fromPlan ? ' <span class="tag">DÜZENLENDİ</span>' : ''}<small>${esc(meta)}</small></div>
      <button class="btn link" data-plan-edit="${w.icuEventId}">Düzenle</button>
      ${w.blocks.length ? `<button class="btn ${state.selected === w.id ? '' : 'primary'}" data-plan="${esc(w.id)}">${state.selected === w.id ? 'Seçili' : 'Seç'}</button>` : ''}</div>`;
  }).join('');
  const status = state.plannedLoading ? 'Yükleniyor…' : state.plannedErr ? `<span class="icu-err">${esc(state.plannedErr)}</span>` : '';
  el.innerHTML = `<div class="head"><div class="lbl" style="margin:0"><span style="text-transform:none">intervals.icu</span> takvimi · önümüzdeki 7 gün</div>
      <div class="row"><span class="muted">${status}</span><button class="btn link" data-plan-refresh>↻ Yenile</button></div></div>
    ${items ? `<div class="plist">${items}</div>` : `<p class="muted">${state.plannedLoading ? '' : 'Önümüzdeki 7 gün için planlı bisiklet antrenmanı yok.'}</p>`}`;
}
$('#s-plan').addEventListener('click', (e) => {
  if (e.target.closest('[data-plan-refresh]')) { refreshPlanned(true); return; }
  const ed = e.target.closest('[data-plan-edit]');
  if (ed) {
    const p = state.planned.find((x) => String(x.icuEventId) === ed.dataset.planEdit);
    if (p) editPlanned(p);
    return;
  }
  const b = e.target.closest('[data-plan]');
  if (!b) return;
  select(b.dataset.plan);
  renderRide();
  window.scrollTo(0, 0);
});

// ---------- intervals.icu yükleme ----------
const uploading = new Set();
async function uploadToIcu(rec, { quiet = false } = {}) {
  if (!icu.hasKey(state.settings) || uploading.has(rec.id)) return;
  uploading.add(rec.id);
  rec.icu = { status: 'uploading' };
  if (state.summaryRec?.id === rec.id && state.view === 'summary') renderSummary();
  try {
    const id = await icu.uploadRide(state.settings, rec);
    rec.icu = { status: 'done', id, at: Date.now() };
    if (!quiet) toast('intervals.icu\'ya yüklendi ✓');
    if (id && (rec.rpe || rec.feel || rec.note)) await pushFeedback(rec, { quiet: true });
  } catch (e) {
    rec.icu = { status: 'error', error: e.message };
    if (!quiet) toast(`intervals.icu'ya yüklenemedi: ${e.message}`, 6000);
  }
  uploading.delete(rec.id);
  await store.saveRide(rec).catch(() => {});
  if (state.summaryRec?.id === rec.id && state.view === 'summary') renderSummary();
  if (state.view === 'history') renderHistory();
}
// Yüklenemeyen sürüşleri sessizce tekrar dene (açılışta ve internet gelince)
async function retryPendingUploads() {
  if (!icu.hasKey(state.settings) || !state.settings.icuAuto || state.ride) return;
  const list = await store.listRides().catch(() => []);
  for (const b of list) {
    if (b.icu?.status !== 'error' && b.icu?.status !== 'pending') continue;
    const rec = await store.getRide(b.id).catch(() => null);
    if (rec) await uploadToIcu(rec, { quiet: true });
  }
}
window.addEventListener('online', () => retryPendingUploads());
function icuStatusHtml(ic) {
  if (!ic) return '';
  if (ic.status === 'done') return `<span class="icu-ok">✓ intervals.icu'ya yüklendi</span>${ic.id ? ` · <a href="${icu.activityUrl(ic.id)}" target="_blank" rel="noopener">Aç</a>` : ''}`;
  if (ic.status === 'uploading') return '<span class="muted">intervals.icu\'ya yükleniyor…</span>';
  if (ic.status === 'pending') return '<span class="muted">intervals.icu yüklemesi bekliyor</span>';
  return `<span class="icu-err">intervals.icu'ya yüklenemedi: ${esc(ic.error || '')}</span>`;
}

// ---------- sürüş: çalışırken ----------
function applyControl(ctl) {
  const t = dev('trainer');
  if (!t) return;
  if (ctl.mode === 'erg') t.setErg(ctl.watts);
  else t.setSim(ctl.grade);
}

// ERG bekçisi: pedal çevrilirken güç 15 sn boyunca hedefin belirgin altında kalırsa
// trainer komutu kaçırmış sayılır; kontrol yeniden alınır ve hedef tekrar gönderilir.
// Hedefe dokunmaz, yalnızca aynı hedefi trainer'a yeniden iletir.
let ergLagSince = null;
function ergWatchdog(r) {
  const t = dev('trainer'), c = r.control, now = performance.now();
  const p = getLive().power3;
  const lagging = t?.refresh && r.state === 'running' && c?.mode === 'erg' &&
    p != null && p >= 30 && p < c.watts - Math.max(20, c.watts * 0.15);
  if (!lagging) { ergLagSince = null; return; }
  ergLagSince ??= now;
  if (now - ergLagSince < 15000) return;
  ergLagSince = null;
  t.refresh();
  toast(`Trainer ${c.watts} W hedefini tutmadı; ERG komutu yeniden gönderildi.`);
}

function startRide() {
  sound.unlock();
  if (!isConnected('trainer') && !confirm('Trainer bağlı değil. Yine de başlatılsın mı?')) return;
  const w = state.selected === 'free' ? null : findWorkout(state.selected);
  beginRide(new Ride({ workout: w, settings: state.settings, getLive }));
}

// Taslağı (yarım kalan sürüş + devam durumu) IndexedDB'ye yazar
const saveDraftOf = (ride) => store.saveDraft({ ...ride.toRecord(), live: ride.liveState() }).catch(() => {});

function beginRide(ride) {
  state.ride = ride;
  ride.on('control', applyControl);
  ride.on('step', () => {
    ergWatchdog(ride);
    if (state.view === 'ride') renderHud();
    renderDevices(false);
    if (ride.duration > 0 && ride.duration % 30 === 0 && ride._drafted !== ride.duration) {
      ride._drafted = ride.duration;
      saveDraftOf(ride);
    }
  });
  ride.on('state', () => {
    if (state.view === 'ride') renderHud();
    // duraklayınca son durumu hemen sakla (30 sn beklemeden)
    if (ride.state === 'paused' && ride.duration > 0) { ride._drafted = ride.duration; saveDraftOf(ride); }
  });
  ride.on('limit', (w) => toast(`Aralığın sınırı: ${w} W`, 1500));
  ride.on('complete', () => toast('Antrenman tamamlandı! 🎉 Serbest sürüşe geçildi. Bitirmek için “Bitir”e bas.', 7000));
  ride.start();
  wakeLock(true);
  renderRide();
}

// Yarım kalan sürüşü kaldığı yerden sürdür
function resumeDraft(draft) {
  if (state.ride) { toast('Önce süren sürüşü bitir.'); return false; }
  sound.unlock();
  beginRide(Ride.fromDraft(draft, { settings: state.settings, getLive }));
  show('ride');
  const how = state.settings.autoPause ? 'pedala basınca kayıt kaldığı yerden sürer' : 'hazır olunca “Devam”a bas';
  toast(`Sürüş duraklatılmış olarak açıldı. Önce trainer ve nabzı bağla, sonra ${how}.`, 8000);
  return true;
}

let segCache = { ride: null, bias: null, segs: [] };
function renderHud() {
  const r = state.ride;
  if (!r) return;
  const L = getLive(), s = state.settings, ftp = r.ftp;

  const p3 = L.power3;
  setText('#h-power', n0(p3));
  $('#h-power').style.color = p3 != null ? powerColor(p3, ftp) : '';
  setText('#h-wkg', p3 != null ? `${(p3 / s.weight).toFixed(2)} W/kg` : '');
  const tgt = r.currentTarget(), erg = r.ergActive;
  setText('#h-mode', erg ? 'ERG' : 'EĞİM');
  $('#h-mode').classList.toggle('off', !erg);
  const rng = r.currentRange;
  const surging = r.inFreeRange && r.surge != null, base = rng ? r.targetAt(r.x, true) : null;
  if (r.inFreeRange) setText('#h-mode', surging ? 'ERG · EFOR' : 'ERG');
  setText('#h-target', erg ? `Hedef ${tgt} W${rng ? (surging ? ` · taban ${base} · üst ${rng.hi}` : ` · aralık ${rng.lo}–${rng.hi}`) : ''}` : tgt != null ? `Hedef ${tgt} W · eğim %${r.grade}` : `Eğim %${r.grade}`);
  renderHrTarget(r);

  const hr = L.hr;
  setText('#h-hr', n0(hr));
  $('#h-hr').style.color = hr != null ? hrColor(hr, r.maxHr) : '';
  setText('#h-hr-pct', hr != null ? `bpm · maks. %${Math.round((hr / r.maxHr) * 100)}` : 'bpm');
  setText('#h-cad', n0(L.cadence));

  // aralık kartı
  const seg = r.currentSeg, ss = r.segStats();
  const remEl = $('#h-seg-rem');
  let label, rem, pct;
  if (seg) {
    const left = seg.start + seg.duration - r.x;
    label = seg.label; rem = fmtDur(left); pct = ((r.x - seg.start) / seg.duration) * 100;
    remEl.classList.toggle('soon', left <= 5);
  } else {
    label = r.isWorkout && r.completed ? 'Antrenman bitti · serbest' : 'Serbest sürüş';
    rem = fmtDur(r.isWorkout ? r.x - r.total : r.duration); pct = r.isWorkout ? 100 : 0;
    remEl.classList.remove('soon');
  }
  setText('#h-seg-label', label);
  setText('#h-seg-rem', rem);
  $('#h-seg-bar').style.width = `${Math.min(100, pct)}%`;
  setText('#h-seg-p', withUnit(ss.avgP, 'W'));
  setText('#h-seg-hr', n0(ss.avgHr));
  setText('#h-seg-c', n0(ss.avgCad));

  renderNext(r);

  const st = r.liveStats();
  setText('#t-time', fmtDur(r.duration));
  setText('#t-left', r.isWorkout ? (r.completed ? 'Bitti' : fmtDur(r.total - r.x)) : '—');
  setText('#t-avgp', withUnit(st.avgP, 'W'));
  setText('#t-np', withUnit(st.np, 'W'));
  setText('#t-avghr', n0(st.avgHr));
  setText('#t-tss', n0(st.tss));
  setText('#t-kj', n0(st.kj));
  setText('#t-dist', `${(st.distance / 1000).toFixed(1)} km`);
  setText('#t-spd', `${(st.speed * 3.6).toFixed(1)} km/sa`);

  // kontroller
  setText('#c-pause', r.state === 'paused' ? 'Devam' : 'Duraklat');
  $('#c-erg').classList.toggle('on', r.ergOn);
  setText('#c-erg', r.ergOn ? 'ERG açık' : 'ERG kapalı');
  if (erg) {
    if (rng) { setText('#c-adj-label', `${r.currentSeg?.freeRange ? 'Taban' : 'Hedef'} · ${rng.lo}–${rng.hi}`); setText('#c-adj-val', `${base} W`); }
    else if (seg) { setText('#c-adj-label', 'Bu blok'); setText('#c-adj-val', `${r.offset >= 0 ? '+' : ''}${r.offset} W`); }
    else { setText('#c-adj-label', 'Hedef'); setText('#c-adj-val', `${tgt} W`); }
  } else {
    setText('#c-adj-label', 'Eğim'); setText('#c-adj-val', `%${r.grade}`);
  }
  $('#c-bias-group').hidden = !r.isWorkout || r.completed;
  setText('#c-bias-val', `%${r.bias}`);
  $('#c-skip').hidden = !seg;

  const ov = $('#h-overlay');
  ov.hidden = r.state !== 'paused';
  if (r.state === 'paused') {
    setText('#h-overlay-text', !r.autoPaused ? 'Duraklatıldı. Devam için boşluk tuşu' :
      r.duration === 0 ? 'Hazır! Pedal çevirmeye başlayınca süre başlar' : 'Otomatik duraklatıldı. Pedal çevirince devam eder');
  }

  // grafik
  if (segCache.ride !== r || segCache.bias !== r.bias) segCache = { ride: r, bias: r.bias, segs: segsInWatts(r.segs, r.unit, r.ftp, r.bias) };
  let xMin = 0, xMax;
  if (r.isWorkout) xMax = Math.max(r.total, r.x + 30);
  else { xMax = Math.max(1200, r.x + 30); xMin = xMax - 1200; }
  renderProgress(r);
  const S = r.samples;
  drawChart($('#h-chart'), { segs: segCache.segs, ftp, maxHr: r.maxHr, xs: S.x, power: S.p, hr: S.hr, xMin, xMax, cursor: r.x, axes: true });
}

// İlerleme şeridi: bloklar süreleri oranında, biten dolu, şu anki çerçeveli ve içten doluyor
function renderProgress(r) {
  const el = $('#h-prog');
  if (!r.isWorkout) { el.hidden = true; return; }
  el.hidden = false;
  const segs = segCache.segs, ftp = r.ftp;
  const i = r.completed ? segs.length : r.segIndexAt(r.x);
  const strip = $('#h-pstrip'), key = `${r.id}|${i}|${r.bias}`;
  if (strip.dataset.key !== key) {
    strip.dataset.key = key;
    strip.innerHTML = segs.map((s, k) => {
      const w = s.from == null ? null : Math.max(s.from, s.to, s.hi ?? 0);
      const bg = w == null ? '#4b5363' : powerColor(w, ftp);
      return `<div class="ps ${k < i ? 'done' : k === i ? 'cur' : ''}" style="flex:${s.duration} 1 0;background:${bg}" title="${esc(s.label)} · ${fmtDur(s.duration)}">${k === i ? '<i></i>' : ''}</div>`;
    }).join('');
  }
  const cur = segs[i];
  const fill = strip.querySelector('.ps.cur i');
  if (fill && cur) fill.style.width = `${Math.min(100, ((r.x - cur.start) / cur.duration) * 100)}%`;
  // interval setindeyken tekrar noktaları
  let reps = '';
  const b = cur && r.workout?.blocks[cur.block];
  if (b?.type === 'intervals') {
    const ons = segs.filter((s) => s.block === cur.block && s.kind === 'on');
    const done = ons.filter((s) => s.start + s.duration <= r.x).length;
    const now = cur.kind === 'on' ? done + 1 : done;
    reps = `<span class="dots">${ons.map((_, k) => (k < done ? '●' : k === done && cur.kind === 'on' ? '◉' : '○')).join('')}</span>Interval ${Math.max(1, now)}/${ons.length}${cur.kind === 'off' ? ' · dinlenme' : ''}`;
  } else if (cur) reps = esc(cur.label);
  else reps = 'Antrenman tamamlandı 🎉';
  const pr = $('#h-preps');
  if (pr.innerHTML !== reps) pr.innerHTML = reps;
  const pct = Math.min(100, Math.round((r.x / r.total) * 100));
  setText('#h-ptotal', r.completed ? '%100' : `%${pct} · ${fmtDur(r.total - r.x)} kaldı`);
}

// Hocanın nabız hedefi: yalnızca bilgi; uyarı yok, watt'a dokunmaz
function renderHrTarget(r) {
  const el = $('#h-hrz'), hr = r.currentSeg?.hr;
  el.hidden = !hr;
  if (hr) setText('#h-hrz', `♥ Hedef nabız ${hr.lo}–${hr.hi} bpm`);
}

function renderNext(r) {
  const el = $('#h-next');
  const i = r.segIndexAt(r.x);
  const key = `${r.isWorkout}|${r.completed}|${i}|${r.bias}`;
  if (el.dataset.key === key) return;
  el.dataset.key = key;
  if (!r.isWorkout || r.completed || i < 0) {
    el.innerHTML = r.isWorkout ? '' : '<div class="next first"><span class="muted">Serbest sürüş · ↑/↓ ile hedef veya eğim, E ile ERG aç/kapat</span></div>';
    return;
  }
  const items = r.segs.slice(i + 1, i + 3);
  if (!items.length) { el.innerHTML = '<div class="next first"><span class="muted">Son blok. Bitince antrenman tamamlanır.</span></div>'; return; }
  el.innerHTML = items.map((s, j) => {
    const w1 = s.from == null ? null : Math.round((toWatts(s.from, r.unit, r.ftp) * r.bias) / 100);
    const w2 = s.to == null ? null : Math.round((toWatts(s.to, r.unit, r.ftp) * r.bias) / 100);
    const lo = s.lo == null ? null : Math.round((toWatts(s.lo, r.unit, r.ftp) * r.bias) / 100);
    const hi = s.hi == null ? null : Math.round((toWatts(s.hi, r.unit, r.ftp) * r.bias) / 100);
    let pw = w1 == null ? 'Serbest' : lo != null ? `${lo}–${hi} W` : w1 === w2 ? `${w1} W` : `${w1} → ${w2} W`;
    if (s.hr) pw += ` · ♥ ${s.hr.lo}–${s.hr.hi}`; // yalnızca bilgi
    const color = w1 == null ? '#4b5363' : powerColor((w1 + w2) / 2, r.ftp);
    return `<div class="next ${j === 0 ? 'first' : ''}"><span class="chip" style="background:${color}"></span>
      <span class="muted">${j === 0 ? 'Sıradaki' : 'Sonra'}</span><b>${pw}</b><span>${fmtDur(s.duration)}</span><span class="muted">${esc(s.label)}</span></div>`;
  }).join('');
}

function hudButton(id, fn) {
  $(id).addEventListener('click', (e) => { e.currentTarget.blur(); if (state.ride) fn(state.ride); });
}
hudButton('#c-pause', (r) => r.togglePause());
hudButton('#c-minus', (r) => r.adjust(-1));
hudButton('#c-plus', (r) => r.adjust(1));
hudButton('#c-bias-minus', (r) => r.setBias(-1));
hudButton('#c-bias-plus', (r) => r.setBias(1));
hudButton('#c-erg', (r) => r.toggleErg(getLive().power3));
hudButton('#c-skip', (r) => r.skip());
hudButton('#c-finish', () => finishRide());

document.addEventListener('keydown', (e) => {
  const r = state.ride;
  if (!r || state.view !== 'ride' || e.target.matches?.('input, textarea, select')) return;
  if (e.code === 'Space') { e.preventDefault(); r.togglePause(); }
  else if (e.key === 'ArrowUp') { e.preventDefault(); r.adjust(1); }
  else if (e.key === 'ArrowDown') { e.preventDefault(); r.adjust(-1); }
  else if (e.key === 'e' || e.key === 'E') r.toggleErg(getLive().power3);
});

async function finishRide() {
  const r = state.ride;
  if (!r || !confirm('Sürüşü bitirmek istiyor musun?')) return;
  r.finish();
  state.ride = null;
  wakeLock(false);
  dev('trainer')?.setSim?.(0); // direnci serbest bırak
  if (r.duration === 0 || (r.duration < 30 && !confirm('Sürüş 30 saniyeden kısa. Yine de kaydedilsin mi?'))) {
    await store.clearDraft().catch(() => {});
    show('ride');
    return;
  }
  const rec = r.toRecord();
  rec.summary = summarize(rec);
  if (rec.summary) rec.summary.ana = keyMetrics(rec);
  // simülasyon sürüşleri gerçek hesaba otomatik gönderilmez
  const autoUp = icu.hasKey(state.settings) && state.settings.icuAuto && !state.settings.sim;
  if (autoUp) rec.icu = { status: 'pending' };
  try {
    await store.saveRide(rec);
    await store.clearDraft();
  } catch (e) {
    toast(`Kaydedilemedi: ${e.message}`, 6000);
  }
  state.summaryRec = rec;
  show('summary');
  if (autoUp) uploadToIcu(rec);
}

// ---------- ekran uyanık ----------
let wl = null;
async function wakeLock(on) {
  try {
    if (on && state.settings.wakeLock && 'wakeLock' in navigator) {
      if (!wl || wl.released) wl = await navigator.wakeLock.request('screen');
    } else if (wl) {
      await wl.release();
      wl = null;
    }
  } catch {}
}
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && state.ride) wakeLock(true); });
window.addEventListener('beforeunload', (e) => { if (state.ride) { e.preventDefault(); e.returnValue = ''; } });

// ---------- antrenmanlar ----------
function renderWorkouts() {
  const ftp = state.settings.ftp, el = $('#view-workouts');
  const card = (w) => {
    const est = estimate(w, ftp), sel = state.selected === w.id;
    const plan = w.planned || w.fromPlan;
    const tags = [plan ? `<span class="tag">${dayLabel(w.date).toLocaleUpperCase('tr-TR')}</span>` : '', w.fromPlan ? '<span class="tag">DÜZENLENDİ</span>' : '', sel ? '<span class="tag">SEÇİLİ</span>' : ''].join(' ');
    const actions = plan
      ? `<button class="btn" data-act="plan-edit">Düzenle</button>${w.fromPlan ? '<button class="btn" data-act="plan-reset">Orijinale dön</button>' : ''}`
      : `<button class="btn" data-act="edit">${w.template ? 'Kopyala ve düzenle' : 'Düzenle'}</button>
        ${w.template ? '' : '<button class="btn" data-act="dup">Kopyala</button><button class="btn danger" data-act="del">Sil</button>'}`;
    return `<div class="card wcard ${sel ? 'selected' : ''}" data-id="${w.id}">
      <div class="row" style="justify-content:space-between"><div class="wtitle">${esc(w.name)}</div><div class="row" style="gap:6px">${tags}</div></div>
      <div class="muted small">${fmtDur(est.duration)} · TSS ~${est.tss} · IF ${est.if.toFixed(2)}</div>
      <canvas class="mini chart"></canvas>
      ${w.description ? `<div class="muted small">${esc(w.description)}</div>` : ''}
      <div class="wactions">
        <button class="btn primary" data-act="ride">Seç</button>
        ${actions}
      </div></div>`;
  };
  const planCards = icu.hasKey(state.settings) ? upcomingPlanned().filter((p) => p.blocks.length).map(effective) : [];
  // düzenlenmiş plan kopyaları, planı hâlâ listedeyse orada görünür
  const shownPlans = new Set(planCards.map((w) => w.icuEventId));
  const mine = state.workouts.filter((w) => !(w.fromPlan && shownPlans.has(w.icuEventId)));
  el.innerHTML = `
    <div class="view-head"><h1>Antrenmanlar</h1>
      <div class="row"><button class="btn" data-act="import">İçe aktar</button><button class="btn" data-act="export">Dışa aktar</button>
      <button class="btn primary" data-act="new">+ Yeni antrenman</button></div></div>
    ${planCards.length ? `<h3>Hocanın antrenmanları <span class="muted" style="text-transform:none;letter-spacing:0;font-weight:400">· intervals.icu, önümüzdeki 7 gün</span></h3>
      <div class="wgrid">${planCards.map(card).join('')}</div>` : ''}
    <h3>Antrenmanlarım</h3>
    ${mine.length ? `<div class="wgrid">${mine.map(card).join('')}</div>`
      : '<p class="muted">Henüz kendi antrenmanın yok. “+ Yeni antrenman” ile oluştur ya da aşağıdaki bir şablonu kopyalayıp düzenle.</p>'}
    <h3>Hazır şablonlar <span class="muted" style="text-transform:none;letter-spacing:0;font-weight:400">· FTP yüzdesiyle tanımlı (FTP ${ftp} W)</span></h3>
    <div class="wgrid">${TEMPLATES.map(card).join('')}</div>`;
  $$('.wcard', el).forEach((c) => {
    const w = findWorkout(c.dataset.id);
    drawChart(c.querySelector('canvas'), { segs: segsInWatts(flatten(w), w.unit, ftp), ftp, xMin: 0, xMax: Math.max(60, totalDuration(w)), mini: true });
  });
}

function copyOf(w, suffix = ' (kopya)') {
  const c = structuredClone(w);
  c.id = uid();
  c.name = w.name + suffix;
  delete c.template; delete c.fromPlan; delete c.planned; delete c.icuEventId; delete c.date;
  return c;
}

$('#view-workouts').addEventListener('click', (e) => {
  const b = e.target.closest('[data-act]');
  if (!b) return;
  const id = b.closest('.wcard')?.dataset.id;
  const w = id && findWorkout(id);
  const ftp = state.settings.ftp;
  switch (b.dataset.act) {
    case 'new':
      openBuilder({ id: uid(), name: 'Yeni antrenman', description: '', unit: 'W', blocks: [newBlock('ramp', 'W', ftp), newBlock('steady', 'W', ftp)] }, true);
      break;
    case 'ride':
      if (state.ride) { toast('Önce devam eden sürüşü bitir.'); return; }
      select(id);
      show('ride');
      break;
    case 'edit':
      w.template ? openBuilder(copyOf(w, ''), true) : openBuilder(structuredClone(w), false);
      break;
    case 'plan-edit': {
      const p = state.planned.find((x) => x.icuEventId === w.icuEventId);
      p ? editPlanned(p) : openBuilder(structuredClone(w), false);
      break;
    }
    case 'plan-reset': {
      const p = state.planned.find((x) => x.icuEventId === w.icuEventId);
      if (p && resetPlanned(p)) renderWorkouts();
      break;
    }
    case 'dup':
      state.workouts.unshift(copyOf(w));
      persistWorkouts();
      renderWorkouts();
      break;
    case 'del':
      if (!confirm(`“${w.name}” silinsin mi?`)) return;
      state.workouts = state.workouts.filter((x) => x.id !== id);
      persistWorkouts();
      if (state.selected === id) select(TEMPLATES[0].id);
      renderWorkouts();
      break;
    case 'export':
      downloadBlob(new Blob([JSON.stringify(state.workouts, null, 2)], { type: 'application/json' }), 'queen-antrenmanlar.json');
      break;
    case 'import':
      importWorkouts();
      break;
  }
});

function importWorkouts() {
  const input = document.createElement('input');
  input.type = 'file';
  input.accept = '.json,application/json';
  input.onchange = async () => {
    try {
      const data = JSON.parse(await input.files[0].text());
      const list = (Array.isArray(data) ? data : [data]).filter((w) => w && typeof w.name === 'string' && Array.isArray(w.blocks));
      const ids = new Set(state.workouts.map((w) => w.id));
      for (const w of list) {
        if (!w.id || ids.has(w.id)) w.id = uid();
        w.unit = w.unit === '%' ? '%' : 'W';
        delete w.template;
        state.workouts.push(w);
      }
      persistWorkouts();
      renderWorkouts();
      toast(`${list.length} antrenman içe aktarıldı`);
    } catch (e) {
      toast(`İçe aktarılamadı: ${e.message}`);
    }
  };
  input.click();
}

// ---------- antrenman oluşturucu ----------
const TYPE_NAMES = { steady: 'Sabit', intervals: 'Interval', ramp: 'Rampa', range: 'Aralık', free: 'Serbest' };
const POWER_FIELDS = { steady: ['power'], ramp: ['from', 'to'], intervals: ['onPower', 'offPower'], range: ['min', 'max', 'start'], free: [] };

function openBuilder(w, isNew) {
  state.editing = w;
  state.editingIsNew = isNew;
  show('builder');
}

function renderBuilder() {
  const w = state.editing;
  if (!w) { show('workouts'); return; }
  $('#view-builder').innerHTML = `<div class="builder">
    <div class="view-head"><h1>${state.editing.fromPlan ? 'Hocanın antrenmanını düzenle' : state.editingIsNew ? 'Yeni antrenman' : 'Antrenmanı düzenle'}</h1>
      <div class="row"><button class="btn link" data-act="cancel">İptal</button><button class="btn" data-act="save">Kaydet</button>
      <button class="btn primary" data-act="save-ride">Kaydet ve seç</button></div></div>
    <div class="card b-head">
      <label class="field"><span>Ad</span><input type="text" id="b-name" maxlength="60" value="${esc(w.name)}"></label>
      <label class="field"><span>Açıklama (opsiyonel)</span><input type="text" id="b-desc" maxlength="140" value="${esc(w.description || '')}"></label>
      <div class="field"><span>Hedef birimi</span><div class="seg-toggle">
        <button data-unit="W" class="${w.unit === 'W' ? 'on' : ''}">Watt</button><button data-unit="%" class="${w.unit === '%' ? 'on' : ''}">% FTP</button></div></div>
    </div>
    <div class="card b-preview"><div class="b-stats" id="b-stats"></div><canvas class="chart" id="b-chart"></canvas></div>
    <div class="blocks" id="b-blocks"></div>
    <div class="add-row"><span class="muted" style="align-self:center">Blok ekle:</span>
      <button class="btn" data-add="steady">+ Sabit</button><button class="btn" data-add="intervals">+ Interval</button>
      <button class="btn" data-add="ramp">+ Rampa</button><button class="btn" data-add="range">+ Aralık</button><button class="btn" data-add="free">+ Serbest</button></div>
    <p class="hint">Süreleri dakika (<b>60</b>), dk:sn (<b>4:30</b>) ya da sa:dk:sn (<b>1:15:00</b>) olarak yazabilirsin. Watt her blok boyunca sabit kalır; rampa bloğu başlangıçtan bitişe kademeli artar.</p>
  </div>`;
  renderBlocks();
  updatePreview();
}

function blockColor(b) {
  const ftp = state.settings.ftp, u = state.editing.unit;
  const v = b.type === 'steady' ? b.power : b.type === 'intervals' ? b.onPower : b.type === 'ramp' ? Math.max(b.from, b.to) : b.type === 'range' ? b.max : null;
  return v == null ? '#4b5363' : powerColor(toWatts(v, u, ftp), ftp);
}

function renderBlocks() {
  const w = state.editing;
  const u = w.unit === '%' ? '% FTP' : 'W';
  const pf = (i, f, v, label) => `<label class="field"><span>${label} (${u})</span><input type="number" min="0" step="1" data-i="${i}" data-f="${f}" value="${v}"></label>`;
  const df = (i, f, v, label) => `<label class="field"><span>${label}</span><input type="text" inputmode="decimal" data-i="${i}" data-f="${f}" data-dur="1" value="${fmtDur(v)}"></label>`;
  $('#b-blocks').innerHTML = w.blocks.map((b, i) => {
    let f = '';
    switch (b.type) {
      case 'steady': f = df(i, 'duration', b.duration, 'Süre') + pf(i, 'power', b.power, 'Güç'); break;
      case 'ramp': f = df(i, 'duration', b.duration, 'Süre') + pf(i, 'from', b.from, 'Başlangıç') + pf(i, 'to', b.to, 'Bitiş'); break;
      case 'free': f = df(i, 'duration', b.duration, 'Süre') + '<span class="x">ERG kapalı, eğim %0</span>'; break;
      case 'range': f = df(i, 'duration', b.duration, 'Süre') + pf(i, 'min', b.min, 'En düşük') + pf(i, 'max', b.max, 'En yüksek') + pf(i, 'start', b.start ?? b.min, 'Başlangıç')
        + `<label class="field"><span>Hissiyat</span><select data-i="${i}" data-mode="1">
            <option value="surge" ${b.fixed ? '' : 'selected'}>Sabit taban, efor verince artsın</option>
            <option value="fixed" ${b.fixed ? 'selected' : ''}>Tamamen sabit</option></select></label>`
        + (b.min > b.max ? '<span class="x icu-err">En düşük, en yüksekten büyük olamaz</span>' : ''); break;
      case 'intervals':
        f = `<label class="field narrow"><span>Tekrar</span><input type="number" min="1" max="50" step="1" data-i="${i}" data-f="repeat" value="${b.repeat}"></label><span class="x">×</span>`
          + df(i, 'onDuration', b.onDuration, 'Efor süresi') + pf(i, 'onPower', b.onPower, 'Efor gücü')
          + df(i, 'offDuration', b.offDuration, 'Dinlenme') + pf(i, 'offPower', b.offPower, 'Dinlenme gücü');
    }
    return `<div class="block" data-i="${i}" style="--zone:${blockColor(b)}">
      <div><div class="btype">${TYPE_NAMES[b.type]}</div><div class="muted small bdur">${fmtDur(blockDuration(b))}</div></div>
      <div class="bfields">${f}</div>
      <div class="bact"><button class="btn" data-bact="up" title="Yukarı taşı" ${i === 0 ? 'disabled' : ''}>↑</button>
        <button class="btn" data-bact="down" title="Aşağı taşı" ${i === w.blocks.length - 1 ? 'disabled' : ''}>↓</button>
        <button class="btn" data-bact="dup" title="Kopyala">⧉</button><button class="btn" data-bact="del" title="Sil">✕</button></div>
    </div>`;
  }).join('') || '<p class="muted">Henüz blok yok. Aşağıdan ekle.</p>';
}

function updatePreview() {
  const w = state.editing, ftp = state.settings.ftp;
  const est = estimate(w, ftp);
  $('#b-stats').innerHTML = [
    ['Toplam süre', fmtDur(est.duration)], ['Tahmini TSS', est.tss], ['IF', est.if.toFixed(2)], ['NP', `${est.np} W`], ['FTP', `${ftp} W`],
  ].map(([k, v]) => `<div><span class="k">${k}</span><span class="v">${v}</span></div>`).join('');
  drawChart($('#b-chart'), { segs: segsInWatts(flatten(w), w.unit, ftp), ftp, xMin: 0, xMax: Math.max(60, est.duration), axes: true });
}

function saveEditing() {
  const w = state.editing;
  w.name = w.name.trim();
  if (!w.name) { toast('Antrenmana bir ad ver.'); return false; }
  if (!w.blocks.length || totalDuration(w) <= 0) { toast('En az bir blok ekle.'); return false; }
  if ($('#view-builder input.bad')) { toast('Kırmızı alanları düzelt.'); return false; }
  if (w.blocks.some((b) => b.type === 'range' && b.min > b.max)) { toast('Aralık bloğunda en düşük, en yüksekten büyük olamaz.'); return false; }
  // başlangıç aralığın dışındaysa sınıra çek
  for (const b of w.blocks) if (b.type === 'range') b.start = Math.min(b.max, Math.max(b.min, Number.isFinite(b.start) ? b.start : b.min));
  const copy = structuredClone(w);
  const i = state.workouts.findIndex((x) => x.id === w.id);
  if (i >= 0) state.workouts[i] = copy; else state.workouts.unshift(copy);
  persistWorkouts();
  // planlı antrenman seçiliyse artık düzenlenmiş hâli kullanılsın
  if (copy.fromPlan && state.selected === 'icu-' + copy.icuEventId && !state.ride) select(copy.id);
  state.editingIsNew = false;
  toast('Kaydedildi');
  return true;
}

const vb = $('#view-builder');
vb.addEventListener('input', (e) => {
  const t = e.target, w = state.editing;
  if (t.id === 'b-name') { w.name = t.value; return; }
  if (t.id === 'b-desc') { w.description = t.value; return; }
  if (t.dataset.mode) { const b = w.blocks[+t.dataset.i]; b.fixed = t.value === 'fixed'; delete b.erg; delete b.follow; updatePreview(); return; }
  if (!t.dataset.f) return;
  const b = w.blocks[+t.dataset.i], f = t.dataset.f;
  let bad;
  if (f === 'start' && t.value.trim() === '') { b.start = b.min; t.classList.remove('bad'); updatePreview(); return; } // boş → en düşük
  if (t.dataset.dur) {
    const sec = parseDur(t.value);
    bad = !Number.isFinite(sec) || (f === 'offDuration' ? sec < 0 : sec <= 0);
    if (!bad) b[f] = sec;
  } else {
    const n = Number(t.value);
    bad = t.value === '' || !Number.isFinite(n) || n < 0 || (f === 'repeat' && (!Number.isInteger(n) || n < 1 || n > 50));
    if (!bad) b[f] = f === 'repeat' ? n : Math.round(n);
  }
  t.classList.toggle('bad', bad);
  const row = t.closest('.block');
  row.querySelector('.bdur').textContent = fmtDur(blockDuration(b));
  row.style.setProperty('--zone', blockColor(b));
  updatePreview();
});
vb.addEventListener('change', (e) => {
  const t = e.target;
  if (t.dataset.dur && !t.classList.contains('bad')) t.value = fmtDur(state.editing.blocks[+t.dataset.i][t.dataset.f]);
});
vb.addEventListener('click', (e) => {
  const w = state.editing, ftp = state.settings.ftp;
  const unitBtn = e.target.closest('[data-unit]');
  if (unitBtn) {
    const nu = unitBtn.dataset.unit;
    if (nu === w.unit) return;
    const conv = nu === '%' ? (v) => Math.round((v / ftp) * 100) : (v) => Math.round((v * ftp) / 100);
    for (const b of w.blocks) for (const f of POWER_FIELDS[b.type]) b[f] = conv(b[f]);
    w.unit = nu;
    renderBuilder();
    return;
  }
  const add = e.target.closest('[data-add]');
  if (add) {
    w.blocks.push(newBlock(add.dataset.add, w.unit, ftp));
    renderBlocks(); updatePreview();
    $('#b-blocks').lastElementChild?.scrollIntoView({ block: 'nearest' });
    return;
  }
  const bact = e.target.closest('[data-bact]');
  if (bact) {
    const i = +bact.closest('.block').dataset.i;
    const B = w.blocks;
    switch (bact.dataset.bact) {
      case 'up': [B[i - 1], B[i]] = [B[i], B[i - 1]]; break;
      case 'down': [B[i + 1], B[i]] = [B[i], B[i + 1]]; break;
      case 'dup': B.splice(i + 1, 0, structuredClone(B[i])); break;
      case 'del': B.splice(i, 1); break;
    }
    renderBlocks(); updatePreview();
    return;
  }
  const act = e.target.closest('[data-act]');
  if (!act) return;
  if (act.dataset.act === 'cancel') { state.editing = null; show('workouts'); }
  else if (act.dataset.act === 'save') { if (saveEditing()) { state.editing = null; show('workouts'); } }
  else if (act.dataset.act === 'save-ride') {
    if (!saveEditing()) return;
    if (!state.ride) select(w.id);
    state.editing = null;
    show('ride');
  }
});

// ---------- geçmiş ----------
async function renderHistory() {
  const el = $('#view-history');
  let list = [];
  try { list = await store.listRides(); } catch (e) { toast(`Geçmiş okunamadı: ${e.message}`); }
  if (state.view !== 'history') return;
  list.sort((a, b) => b.startedAt - a.startedAt);
  const rows = list.map((r) => {
    const s = r.summary || {};
    return `<tr class="click" data-id="${r.id}"><td>${fmtDate(r.startedAt)}</td><td>${esc(r.name)}</td>
      <td class="num">${fmtDur(s.duration)}</td><td class="num">${s.avgP ?? '--'} W</td><td class="num">${s.np ?? '--'} W</td>
      <td class="num">${s.tss ?? '--'}</td><td class="num">${r.rpe ?? '–'}</td><td class="num">${s.avgHr ?? '--'}</td><td class="num">${s.kj ?? '--'}</td>
      <td class="num">${r.icu?.status === 'done' ? '<span class="icu-ok" title="intervals.icu\'ya yüklendi">✓</span>' : icu.hasKey(state.settings) ? `<button class="btn" data-act="icu" title="intervals.icu'ya gönder">${r.icu?.status === 'error' ? '↻ intervals' : '→ intervals'}</button>` : ''}
      <button class="btn" data-act="fit">.FIT</button></td></tr>`;
  }).join('');
  el.innerHTML = `<div class="view-head"><h1>Geçmiş</h1><span class="muted">${list.length} sürüş</span></div><br>` + (list.length
    ? `<div class="card table-wrap"><table><thead><tr><th>Tarih</th><th>Antrenman</th><th class="num">Süre</th><th class="num">Ort. güç</th>
       <th class="num">NP</th><th class="num">TSS</th><th class="num">RPE</th><th class="num">Ort. nabız</th><th class="num">kJ</th><th></th></tr></thead><tbody>${rows}</tbody></table></div>`
    : '<div class="card"><p class="muted">Henüz kayıtlı sürüş yok. İlk antrenmanını bitirdiğinde burada görünecek.</p></div>');
}
$('#view-history').addEventListener('click', async (e) => {
  const tr = e.target.closest('tr[data-id]');
  if (!tr) return;
  const rec = await store.getRide(tr.dataset.id);
  if (!rec) { toast('Kayıt bulunamadı'); return; }
  if (e.target.closest('[data-act="fit"]')) downloadFit(rec);
  else if (e.target.closest('[data-act="icu"]')) uploadToIcu(rec);
  else { state.summaryRec = rec; show('summary'); }
});

// ---------- özet ----------
function zoneRows(counts, zones, total) {
  return counts.map((c, i) => {
    const pct = total ? (c / total) * 100 : 0;
    return `<div class="zrow"><span>${zones[i].name}</span><div class="zbar"><div style="width:${pct}%;background:${zones[i].color}"></div></div><span class="muted" style="text-align:right">${fmtDur(c)}</span></div>`;
  }).join('');
}

function renderSummary() {
  const rec = state.summaryRec, el = $('#view-summary');
  const s = rec?.summary;
  if (!s) { el.innerHTML = '<p class="muted">Özet yok.</p>'; return; }
  const tiles = [
    ['Süre', fmtDur(s.duration)], ['Ort. güç', `${s.avgP} W`], ['NP', `${s.np} W`], ['Maks. güç', `${s.maxP} W`],
    ['IF', s.if.toFixed(2)], ['TSS', s.tss], ['Ort. nabız', s.avgHr ?? '--'], ['Maks. nabız', s.maxHr ?? '--'],
    ['Ort. kadans', s.avgCad ?? '--'], ['İş', `${s.kj} kJ`], ['Mesafe', `${(s.distance / 1000).toFixed(1)} km`], ['W/kg', (s.avgP / rec.weight).toFixed(2)],
  ];
  const hrZoneNames = HR_ZONES.map((z, i) => {
    const lo = i ? HR_ZONES[i - 1].max : null;
    const range = lo == null ? `<%${z.max}` : z.max === Infinity ? `%${lo}+` : `%${lo}–${z.max}`;
    return { ...z, name: `${z.name} · ${range}` };
  });
  const hasHr = s.hz.some((c) => c > 0);
  const laps = s.laps.length > 1 ? `<div class="card table-wrap"><div class="lbl">Bloklar</div><table><thead><tr><th>#</th><th>Blok</th><th class="num">Süre</th>
      <th class="num">Hedef</th><th class="num">Ort. güç</th><th class="num">Maks.</th><th class="num">Ort. nabız</th><th class="num">Ort. kadans</th></tr></thead><tbody>
      ${s.laps.map((L, i) => `<tr><td>${i + 1}</td><td>${esc(L.label)}</td><td class="num">${fmtDur(L.duration)}</td><td class="num">${L.avgTarget != null ? L.avgTarget + ' W' : '—'}</td>
      <td class="num">${L.avgP} W</td><td class="num">${L.maxP} W</td><td class="num">${L.avgHr ?? '--'}</td><td class="num">${L.avgCad ?? '--'}</td></tr>`).join('')}
      </tbody></table></div>` : '';
  el.innerHTML = `
    <div class="view-head"><div><h1>${esc(rec.name)}</h1><div class="muted">${fmtDate(rec.startedAt)} · FTP ${rec.ftp} W</div></div>
      <div class="row"><button class="btn link" data-act="back">← Geçmiş</button><button class="btn danger" data-act="del">Sil</button>
      ${icu.hasKey(state.settings) && rec.icu?.status !== 'done' && rec.icu?.status !== 'uploading' ? '<button class="btn" data-act="icu">intervals.icu\'ya gönder</button>' : ''}
      <button class="btn primary" data-act="fit">.FIT indir</button></div></div>
    ${rec.icu ? `<p class="icu-line">${icuStatusHtml(rec.icu)}</p>` : ''}
    <div class="sum-grid">${tiles.map(([k, v]) => `<div class="tile"><span class="k">${k}</span><span class="v">${v}</span></div>`).join('')}</div>
    ${rpeCard(rec)}<br>
    <div id="ana"></div>
    <div class="card"><canvas class="chart sum-chart" id="sum-chart"></canvas></div><br>
    <div class="zones">
      <div class="card"><div class="lbl">Güç zonları</div>${zoneRows(s.pz, POWER_ZONES, s.duration)}</div>
      <div class="card"><div class="lbl">Nabız zonları</div>${hasHr ? zoneRows(s.hz, hrZoneNames, s.duration) : '<p class="muted">Nabız verisi yok.</p>'}</div>
    </div><br>
    ${laps}
    <p class="hint">${icu.hasKey(state.settings) ? 'intervals.icu\'ya yüklenen sürüşler oradaki bağlantıların üzerinden diğer hesaplarına da gider. ' : ''}Elle yüklemek için: strava.com → sağ üstte <b>+</b> → <b>Aktivite yükle</b> → <b>Dosya</b> → indirdiğin .fit dosyasını seç.</p>`;
  loadAnalysis(rec);
  const S = rec.samples;
  drawChart($('#sum-chart'), { targets: S.tgt, power: S.p, hr: S.hr, ftp: rec.ftp, maxHr: rec.maxHr, xMin: 0, xMax: S.p.length, axes: true });
}
$('#view-summary').addEventListener('click', async (e) => {
  const rec = state.summaryRec;
  const rb = e.target.closest('[data-rpe]'), fb = e.target.closest('[data-feel]');
  if (rb || fb) {
    if (rb) rec.rpe = Number(rb.dataset.rpe);
    if (fb) rec.feel = Number(fb.dataset.feel);
    $$('#view-summary [data-rpe]').forEach((b) => b.classList.toggle('on', Number(b.dataset.rpe) === rec.rpe));
    $$('#view-summary [data-feel]').forEach((b) => b.classList.toggle('on', Number(b.dataset.feel) === rec.feel));
    if (rec.rpe) $('#rpe-desc').textContent = `${rec.rpe} · ${RPE_DESC[rec.rpe]}`;
    $('#rpe-status').innerHTML = '<span class="muted">Kaydetmeyi unutma</span>';
    return;
  }
  const act = e.target.closest('[data-act]')?.dataset.act;
  if (act === 'back') show('history');
  else if (act === 'fit') downloadFit(rec);
  else if (act === 'icu') uploadToIcu(rec);
  else if (act === 'rpe-save') {
    rec.note = $('#rpe-note').value.trim();
    await store.saveRide(rec).catch(() => {});
    $('#rpe-status').innerHTML = '<span class="icu-ok">Kaydedildi</span>';
    renderAnalysis(rec, null); loadAnalysis(rec);
    if (rec.icu?.status === 'done') { await pushFeedback(rec); $('#rpe-status').innerHTML = rec.icuFeedback === 'done' ? '<span class="icu-ok">✓ Kaydedildi, intervals.icu\'ya da gönderildi</span>' : '<span class="icu-err">Kaydedildi; intervals.icu\'ya gönderilemedi</span>'; }
  }
  else if (act === 'del' && confirm('Bu sürüş kalıcı olarak silinsin mi? Geri alınamaz.')) {
    await store.deleteRide(rec.id);
    toast('Sürüş silindi');
    show('history');
  }
});

// ---------- his puanı (RPE), his ve not ----------
function rpeCard(rec) {
  const btns = Array.from({ length: 10 }, (_, k) => k + 1).map((n) => `<button class="btn ${rec.rpe === n ? 'on' : ''}" data-rpe="${n}" title="${esc(RPE_DESC[n])}">${n}</button>`).join('');
  const feels = FEELS.map(([v, t]) => `<button class="btn ${rec.feel === v ? 'on' : ''}" data-feel="${v}">${t}</button>`).join('');
  const fb = rec.icuFeedback === 'done' ? '<span class="icu-ok">✓ intervals.icu\'ya da gönderildi</span>' : rec.icuFeedback === 'error' ? '<span class="icu-err">intervals.icu\'ya gönderilemedi</span>' : '';
  return `<div class="card rpe-card"><div class="lbl">Nasıl hissettin?</div>
    <div class="muted small">Efor algı puanı (RPE, 1–10): seansın geneli için, bitirdikten ~10–30 dk sonra verilen puan en güvenilirdir.</div>
    <div class="rpe-row">${btns}</div>
    <div class="muted small rpe-desc" id="rpe-desc">${rec.rpe ? `${rec.rpe} · ${esc(RPE_DESC[rec.rpe])}` : ''}</div>
    <div class="muted small" style="margin-top:10px">Bugün bacakların / genel hissin</div>
    <div class="feel-row">${feels}</div>
    <textarea id="rpe-note" placeholder="Not: uyku, beslenme, stres, bacak hissi, hocana iletmek istediklerin…">${esc(rec.note || '')}</textarea>
    <div class="row" style="margin-top:8px"><button class="btn primary" data-act="rpe-save">Kaydet</button><span class="small" id="rpe-status">${fb}</span></div></div>`;
}
async function pushFeedback(rec, { quiet = false } = {}) {
  if (!icu.hasKey(state.settings) || rec.icu?.status !== 'done' || !rec.icu.id) return;
  try {
    await icu.updateActivity(state.settings, rec.icu.id, { rpe: rec.rpe, feel: rec.feel, note: rec.note || '' });
    rec.icuFeedback = 'done';
    if (!quiet) toast('RPE ve not intervals.icu\'ya gönderildi ✓');
  } catch (e) {
    rec.icuFeedback = 'error';
    if (!quiet) toast(`intervals.icu'ya gönderilemedi: ${e.message}`, 6000);
  }
  await store.saveRide(rec).catch(() => {});
}

// ---------- antrenman analizi ----------
async function loadAnalysis(rec) {
  let prev = null;
  try {
    const list = await store.listRides();
    prev = list.filter((b) => b.name === rec.name && b.id !== rec.id && b.startedAt < rec.startedAt && b.summary?.ana)
      .sort((a, b) => b.startedAt - a.startedAt)[0] || null;
  } catch {}
  if (state.summaryRec !== rec) return;
  renderAnalysis(rec, prev);
}
function renderAnalysis(rec, prev) {
  const el = $('#ana');
  if (!el) return;
  const a = analyze(rec, prev);
  if (a.short) { el.innerHTML = '<div class="card"><div class="lbl">Antrenman analizi</div><p class="muted">Analiz için sürüş en az 10 dakika olmalı.</p></div>'; return; }
  const ex = a.exec, ld = a.load;
  const m = [];
  if (ex.compliance != null) m.push(['Hedefe uyum', `%${ex.compliance}`, 'Gücün ERG hedefinin ±%5\'inde kaldığı süre']);
  if (ex.cad) m.push(['Kadans (iş)', `${ex.cad.avg} rpm`, `değişkenlik ±${ex.cad.sd}${ex.cad.lowMin ? ` · ${ex.cad.lowMin} dk <70 rpm` : ''}`]);
  if (ex.reps) m.push(['Tekrarlar', `${ex.reps.n} tekrar`, `kadans ${ex.reps.cadFirst ?? '–'} → ${ex.reps.cadLast ?? '–'} · tepe nabız ${ex.reps.hrPeakFirst ?? '–'} → ${ex.reps.hrPeakLast ?? '–'}`]);
  if (ex.hrr != null) m.push(['Dinlenmede nabız düşüşü', `${ex.hrr} atım/dk`, 'eforun sonundan dinlenmenin 60. sn\'sine']);
  if (ex.decoupling != null) m.push(['Nabız-güç kayması', `%${ex.decoupling}`, `${ex.decouplingMin} dk sabit blok · <%5 iyi dayanıklılık`]);
  if (a.keys?.ef) m.push(['Verimlilik faktörü', a.keys.ef.toFixed(2), 'NP / ort. nabız · aynı seansta zamanla artmalı']);
  const loadLine = [`TSS ${ld.tss} (${ld.label})`, `IF ${ld.if.toFixed(2)}`];
  if (ld.srpe) loadLine.push(`seans RPE yükü ${ld.srpe}`);
  el.innerHTML = `<div class="card ana">
    <div class="lbl">Antrenman analizi</div>
    <div class="ana-head"><span class="tag">${esc(a.type.zone)}</span><h3>${esc(a.type.name)}${a.secondaryName ? ` <span class="muted">+ ${esc(a.secondaryName)}</span>` : ''}</h3></div>
    <div class="ana-sec"><div class="k">Fizyolojik uyaran</div>${a.physiology.map((t) => `<p>${esc(t)}</p>`).join('')}</div>
    ${m.length ? `<div class="ana-sec"><div class="k">Uygulama kalitesi</div><div class="ana-grid">${m.map(([k, v, d]) => `<div><span class="k">${k}</span><span class="v">${v}</span><small>${esc(d)}</small></div>`).join('')}</div></div>` : ''}
    <div class="ana-sec"><div class="k">Yük ve enerji</div><p>${loadLine.join(' · ')}</p>
      <p>≈ ${a.energy.kcal} kcal · ≈ ${a.energy.cho} g karbonhidrat · ≈ ${a.energy.fat} g yağ (tahmini)</p>
      ${ld.srpe ? '' : '<p class="muted small">RPE girersen iç yük (seans RPE) ve beklenen eforla karşılaştırma da eklenir.</p>'}</div>
    <div class="ana-sec"><div class="k">Bir sonraki sefer için</div><ul>${a.tips.map((t) => `<li>${esc(t)}</li>`).join('')}</ul></div>
    <div class="ana-sec"><div class="k">Toparlanma</div>${a.recovery.map((t) => `<p>${esc(t)}</p>`).join('')}</div>
    ${a.cmp ? `<div class="ana-sec"><div class="k">Geçen sefere göre · ${fmtDate(a.cmp.date)}</div><ul>${a.cmp.items.map((t) => `<li>${esc(t)}</li>`).join('')}</ul></div>` : ''}
    <p class="hint">${a.notes.map(esc).join(' ')} Bu analiz bilgilendirme amaçlıdır; planı hocan belirler.</p>
  </div>`;
}

function downloadBlob(blob, name) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}
function downloadFit(rec) {
  try { downloadBlob(new Blob([buildFit(rec)], { type: 'application/vnd.ant.fit' }), fitFileName(rec)); }
  catch (e) { toast(`FIT oluşturulamadı: ${e.message}`); }
}

// ---------- ayarlar ----------
function renderSettings() {
  const s = state.settings;
  const check = (k, title, sub) => `<label class="check"><input type="checkbox" data-k="${k}" ${s[k] ? 'checked' : ''}><span>${title}<small>${sub}</small></span></label>`;
  $('#view-settings').innerHTML = `<div class="view-head"><h1>Ayarlar</h1></div><br>
    <div class="settings">
      <div class="card"><div class="lbl">Sporcu</div>
        <label class="field"><span>FTP (W)</span><input type="number" data-k="ftp" min="50" max="600" value="${s.ftp}"></label>
        <label class="field"><span>Maksimum nabız (bpm)</span><input type="number" data-k="maxHr" min="120" max="230" value="${s.maxHr}"></label>
        <label class="field"><span>Kilo (kg)</span><input type="number" data-k="weight" min="30" max="200" step="0.1" value="${s.weight}"></label>
        <p class="hint">FTP güç zonlarını ve %FTP antrenmanlarını, maksimum nabız nabız zonlarını belirler. Kilo W/kg ve sanal hız için kullanılır.</p>
      </div>
      <div class="card"><div class="lbl">Sürüş</div>
        ${check('autoPause', 'Otomatik duraklat', 'Güç 0 W\'a düşünce 3 sn sonra süre durur, pedal çevirince kendiliğinden devam eder.')}
        ${check('sounds', 'Sesli uyarılar', 'Blok bitmeden 3-2-1 bip, geçişte uzun bip.')}
        ${check('wakeLock', 'Ekranı uyanık tut', 'Sürüş sırasında Mac ekranı kararmaz.')}
      </div>
      <div class="card"><div class="lbl">intervals.icu</div>
        <label class="field"><span>API anahtarı</span><input type="password" id="icu-key" autocomplete="off" spellcheck="false" placeholder="intervals.icu → Settings → Developer Settings" value="${esc(s.icuKey)}"></label>
        <div class="row"><button class="btn" id="icu-test">Kaydet ve bağlantıyı test et</button>${s.icuKey ? '<button class="btn link" id="icu-remove">Anahtarı kaldır</button>' : ''}</div>
        <p class="hint" id="icu-status"></p>
        ${check('icuAuto', 'Sürüş bitince otomatik yükle', 'Bitir\'e basınca sürüş intervals.icu\'ya gönderilir; internet yoksa sonra tekrar denenir.')}
        <p class="hint">Anahtar sadece bu Mac'teki Chrome'da saklanır, proje dosyalarına yazılmaz ve yalnızca intervals.icu'ya gönderilir. Takvimindeki planlı antrenmanlar Sürüş ekranında listelenir.</p>
      </div>
      <div class="card"><div class="lbl">Test</div>
        ${check('sim', 'Simülasyon modu', 'Cihaz olmadan denemek için sahte trainer ve nabız verisi üretir.')}
      </div>
    </div>`;
}
$('#view-settings').addEventListener('click', async (e) => {
  const s = state.settings;
  if (e.target.closest('#icu-remove')) {
    if (!confirm('intervals.icu API anahtarı bu tarayıcıdan silinsin mi?')) return;
    s.icuKey = '';
    store.saveSettings(s);
    state.planned = []; store.savePlanned([]);
    if (findWorkout(state.selected) == null && state.selected !== 'free') select(TEMPLATES[0].id);
    renderSettings();
    toast('Anahtar kaldırıldı');
    return;
  }
  if (!e.target.closest('#icu-test')) return;
  const key = $('#icu-key').value.trim(), st = $('#icu-status');
  if (!key) { st.innerHTML = '<span class="icu-err">Önce API anahtarını yapıştır.</span>'; return; }
  st.textContent = 'Bağlanılıyor…';
  try {
    const info = await icu.testConnection({ ...s, icuKey: key });
    s.icuKey = key;
    store.saveSettings(s);
    plannedFetchedAt = 0;
    refreshPlanned(true);
    renderSettings();
    $('#icu-status').innerHTML = `<span class="icu-ok">✓ Bağlandı: ${esc(info.name)}</span>${info.ftp && info.ftp !== s.ftp ? ` · intervals.icu'daki FTP ${info.ftp} W, buradaki ${s.ftp} W. <button class="btn link" id="icu-ftp" data-ftp="${info.ftp}">FTP'yi ${info.ftp} W yap</button>` : ''}`;
  } catch (err) {
    st.innerHTML = `<span class="icu-err">${esc(err.message)}</span>`;
  }
});
$('#view-settings').addEventListener('click', (e) => {
  const b = e.target.closest('#icu-ftp');
  if (!b) return;
  state.settings.ftp = Number(b.dataset.ftp);
  store.saveSettings(state.settings);
  renderSettings();
  toast(`FTP ${state.settings.ftp} W olarak kaydedildi`);
});
$('#view-settings').addEventListener('change', async (e) => {
  const t = e.target, k = t.dataset.k, s = state.settings;
  if (!k) return;
  if (t.type === 'checkbox') {
    if (k === 'sim' && state.ride) { t.checked = s.sim; toast('Sürüş sırasında değiştirilemez.'); return; }
    s[k] = t.checked;
    store.saveSettings(s);
    if (k === 'sim') await setSimMode(s.sim);
    if (k === 'wakeLock' && state.ride) wakeLock(s.wakeLock);
  } else {
    const v = Number(t.value), min = Number(t.min), max = Number(t.max);
    if (!Number.isFinite(v) || v < min || v > max) { toast(`${min}–${max} arasında bir değer gir.`); t.value = s[k]; return; }
    s[k] = k === 'weight' ? Math.round(v * 10) / 10 : Math.round(v);
    store.saveSettings(s);
    toast('Kaydedildi', 1500);
  }
});

// ---------- grafik ipucu: fareyle üzerine gelince o aralığın watt'ı ----------
const tip = document.createElement('div');
tip.className = 'ctip';
tip.hidden = true;
document.body.append(tip);
function showTip(e) {
  const c = e.target.closest?.('canvas.chart');
  if (!c) { tip.hidden = true; return; }
  const lines = chartInfoAt(c, e.clientX);
  if (!lines) { tip.hidden = true; return; }
  tip.innerHTML = lines.map((l) => `<div class="${l.strong ? 'st' : ''}${l.big ? ' bg' : ''}${l.muted ? ' mu' : ''}"${l.color ? ` style="color:${l.color}"` : ''}>${esc(l.text)}</div>`).join('');
  tip.hidden = false;
  const r = tip.getBoundingClientRect();
  let x = e.clientX + 14, y = e.clientY - r.height - 12;
  if (x + r.width > innerWidth - 8) x = e.clientX - r.width - 14;
  if (y < 8) y = e.clientY + 16;
  tip.style.transform = `translate(${Math.round(x)}px, ${Math.round(y)}px)`;
}
document.addEventListener('pointermove', showTip, { passive: true });
document.addEventListener('pointerdown', showTip, { passive: true });
document.addEventListener('pointerleave', () => (tip.hidden = true));
window.addEventListener('scroll', () => (tip.hidden = true), { passive: true });

// ---------- başlangıç ----------
let resizeT;
window.addEventListener('resize', () => {
  clearTimeout(resizeT);
  resizeT = setTimeout(() => (state.view === 'builder' ? updatePreview() : render[state.view]()), 150);
});
setInterval(() => { if (!state.ride) renderDevices(false); }, 1000);

async function init() {
  if (!navigator.bluetooth) {
    addBanner('Bu tarayıcı Bluetooth desteklemiyor. Uygulamayı <b>Google Chrome</b> ile aç (Safari desteklemez). Cihaz olmadan denemek için Ayarlar → Simülasyon modu.');
  } else if (navigator.bluetooth.getAvailability && !(await navigator.bluetooth.getAvailability().catch(() => true))) {
    addBanner('Bluetooth kapalı ya da kullanılamıyor görünüyor. Mac\'te Bluetooth\'u aç ve Chrome\'a Bluetooth izni ver.');
  }
  if (state.settings.sim) sim.connect();
  show('ride');
  renderDevices(true);
  refreshPlanned();
  setTimeout(retryPendingUploads, 3000);

  const draft = await store.getDraft().catch(() => null);
  if (draft?.samples?.t?.length >= 30) {
    addBanner(`Yarım kalmış bir sürüş bulundu: <b>${esc(draft.name)}</b> (${fmtDur(draft.samples.t.length)}).`, [
      ['Devam et', async () => { resumeDraft(draft); }],
      ['Geçmişe kaydet', async () => { delete draft.live; draft.summary = summarize(draft); await store.saveRide(draft); await store.clearDraft(); toast('Sürüş kaydedildi'); }],
      ['Sil', async () => { await store.clearDraft(); }],
    ]);
  } else if (draft) {
    store.clearDraft().catch(() => {});
  }
}
init();
