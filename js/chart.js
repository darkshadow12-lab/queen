// Canvas grafikleri: antrenman profili (zon renkli), gerçek güç ve nabız çizgileri.
// Saniyede en fazla bir kez çizilir; animasyon yok (pil dostu).
import { powerColor } from './workout.js';

export function setupCanvas(c) {
  const dpr = window.devicePixelRatio || 1;
  const r = c.getBoundingClientRect();
  const w = Math.max(1, Math.round(r.width)), h = Math.max(1, Math.round(r.height));
  if (c.width !== w * dpr || c.height !== h * dpr) { c.width = w * dpr; c.height = h * dpr; }
  const ctx = c.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  return { ctx, w, h };
}

// o: { segs (watt), targets[], power[], hr[], xs[], xMin, xMax, ftp, maxHr, cursor, axes, mini }
export function drawChart(canvas, o) {
  const { ctx, w, h } = setupCanvas(canvas);
  canvas._chart = o; // fareyle bilgi göstermek için
  ctx.clearRect(0, 0, w, h);
  if (w < 4 || h < 4) return;
  const padB = o.axes ? 18 : 0;
  const ph = h - padB;
  const xMin = o.xMin ?? 0, xMax = Math.max(xMin + 1, o.xMax ?? 1);
  const ftp = o.ftp;

  let maxT = ftp;
  for (const s of o.segs || []) maxT = Math.max(maxT, s.from || 0, s.to || 0);
  for (const t of o.targets || []) if (t > maxT) maxT = t;
  const yMax = Math.max(ftp * 1.5, maxT * 1.15);
  const X = (x) => ((x - xMin) / (xMax - xMin)) * w;
  const Y = (v) => ph - (Math.min(v, yMax) / yMax) * ph;

  // Antrenman blokları
  for (const s of o.segs || []) {
    const x0 = Math.max(X(s.start), 0), x1 = Math.min(X(s.start + s.duration), w);
    if (x1 <= 0 || x0 >= w) continue;
    if (s.from == null) {
      ctx.fillStyle = 'rgba(255,255,255,0.08)';
      ctx.fillRect(X(s.start), Y(ftp * 0.45), X(s.start + s.duration) - X(s.start), ph - Y(ftp * 0.45));
      continue;
    }
    if (s.lo != null) {
      // aralık: alt sınıra kadar dolu, alt–üst arası açık bant
      const xa = X(s.start), xb = X(s.start + s.duration);
      ctx.fillStyle = powerColor(s.lo, ftp);
      ctx.fillRect(xa, Y(s.lo), xb - xa, ph - Y(s.lo));
      ctx.globalAlpha = 0.4;
      ctx.fillStyle = powerColor(s.hi, ftp);
      ctx.fillRect(xa, Y(s.hi), xb - xa, Y(s.lo) - Y(s.hi));
      ctx.globalAlpha = 1;
      continue;
    }
    const steps = s.from === s.to ? 1 : Math.max(1, Math.ceil(s.duration / 15));
    for (let k = 0; k < steps; k++) {
      const t0 = s.start + (s.duration * k) / steps, t1 = s.start + (s.duration * (k + 1)) / steps;
      const w0 = s.from + ((s.to - s.from) * k) / steps, w1 = s.from + ((s.to - s.from) * (k + 1)) / steps;
      ctx.fillStyle = powerColor((w0 + w1) / 2, ftp);
      ctx.beginPath();
      ctx.moveTo(X(t0), ph); ctx.lineTo(X(t0), Y(w0)); ctx.lineTo(X(t1), Y(w1)); ctx.lineTo(X(t1), ph);
      ctx.closePath();
      ctx.fill();
    }
  }

  // Kayıttaki hedefler (özet ekranı)
  if (o.targets) {
    const T = o.targets;
    let i = 0;
    while (i < T.length) {
      let j = i;
      while (j + 1 < T.length && T[j + 1] === T[i]) j++;
      if (T[i] != null) {
        ctx.fillStyle = powerColor(T[i], ftp);
        ctx.fillRect(X(i), Y(T[i]), X(j + 1) - X(i) + 0.5, ph - Y(T[i]));
      }
      i = j + 1;
    }
  }

  // Geçmiş kısmı hafifçe karart
  if (o.cursor != null && (o.segs || o.targets)) {
    ctx.fillStyle = 'rgba(14,17,22,0.45)';
    ctx.fillRect(0, 0, Math.max(0, X(o.cursor)), ph);
  }

  // FTP çizgisi
  if (!o.mini) {
    ctx.strokeStyle = 'rgba(255,255,255,0.25)';
    ctx.setLineDash([4, 4]);
    ctx.lineWidth = 1;
    ctx.beginPath(); ctx.moveTo(0, Y(ftp) + 0.5); ctx.lineTo(w, Y(ftp) + 0.5); ctx.stroke();
    ctx.setLineDash([]);
    ctx.fillStyle = 'rgba(255,255,255,0.45)';
    ctx.font = '10px system-ui, sans-serif';
    ctx.fillText('FTP', 4, Y(ftp) - 3);
  }

  const xs = o.xs;
  const line = (arr, color, width, scale) => {
    if (!arr || !arr.length) return;
    // piksel kovaları: uzun sürüşlerde çizgi sayısını ekran genişliğiyle sınırla
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    ctx.lineJoin = 'round';
    ctx.beginPath();
    let px = null, sum = 0, cnt = 0, started = false, gap = false;
    const flush = () => {
      if (cnt) {
        const y = scale(sum / cnt);
        if (!started || gap) ctx.moveTo(px, y); else ctx.lineTo(px, y);
        started = true; gap = false;
      }
      sum = 0; cnt = 0;
    };
    for (let i = 0; i < arr.length; i++) {
      const x = xs ? xs[i] : i;
      if (x < xMin) continue;
      const p = Math.round(X(x + 0.5));
      if (px !== null && p !== px) flush();
      if (xs && i > 0 && xs[i] - xs[i - 1] > 1) gap = true;
      px = p;
      // 3 sn yumuşatma
      let s = 0, k = 0;
      for (let j = Math.max(0, i - 2); j <= i; j++) if (arr[j] != null) { s += arr[j]; k++; }
      if (k) { sum += s / k; cnt++; }
    }
    flush();
    ctx.stroke();
  };

  if (o.hr && o.maxHr) {
    const lo = 50, hi = o.maxHr * 1.05;
    line(o.hr, 'rgba(248,113,113,0.85)', 1.25, (v) => ph - ((Math.max(lo, v) - lo) / (hi - lo)) * ph);
  }
  if (o.power) line(o.power, '#f5f7fa', 1.5, Y);

  if (o.cursor != null && !o.mini) {
    ctx.fillStyle = '#2dd4bf';
    ctx.fillRect(Math.round(X(o.cursor)) - 1, 0, 2, ph);
  }

  if (o.axes) {
    const span = xMax - xMin;
    const step = span <= 1800 ? 300 : span <= 4 * 3600 ? 600 : 1800;
    ctx.fillStyle = 'rgba(255,255,255,0.45)';
    ctx.font = '10px system-ui, sans-serif';
    ctx.textAlign = 'center';
    for (let t = Math.ceil(xMin / step) * step; t <= xMax; t += step) {
      const x = X(t);
      if (x < 12 || x > w - 12) continue;
      const m = Math.round(t / 60);
      ctx.fillText(m >= 60 ? `${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')}` : `${m} dk`, x, h - 5);
    }
    ctx.textAlign = 'start';
  }
}

const fmt = (sec) => {
  sec = Math.max(0, Math.round(sec));
  const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60;
  return h ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}` : `${m}:${String(s).padStart(2, '0')}`;
};
const pct = (w, ftp) => (ftp ? ` · %${Math.round((w / ftp) * 100)} FTP` : '');

// Grafikte fare konumundaki bilgi: [{text, strong?, color?}] satırları, yoksa null
export function chartInfoAt(canvas, clientX) {
  const o = canvas._chart;
  if (!o) return null;
  const r = canvas.getBoundingClientRect();
  if (r.width < 4) return null;
  const xMin = o.xMin ?? 0, xMax = Math.max(xMin + 1, o.xMax ?? 1);
  const t = xMin + ((clientX - r.left) / r.width) * (xMax - xMin);
  const lines = [];
  if (o.segs) {
    const s = o.segs.find((g) => t >= g.start && t < g.start + g.duration);
    if (!s) return null;
    lines.push({ text: s.lo != null ? 'Aralık' : s.label, strong: true });
    if (s.from == null) lines.push({ text: 'Serbest · ERG kapalı' });
    else if (s.lo != null) {
      lines.push({ text: `${s.lo}–${s.hi} W`, big: true, color: powerColor(s.hi, o.ftp) });
      lines.push({ text: s.freeRange ? `taban ${s.from} W · efor verince ${s.hi} W'a kadar artar` : `sabit ${s.from} W · +/− ile aralıkta ayarla` });
    }
    else if (s.from === s.to) lines.push({ text: `${s.from} W${pct(s.from, o.ftp)}`, big: true, color: powerColor(s.from, o.ftp) });
    else {
      const now = Math.round(s.from + ((s.to - s.from) * (t - s.start)) / s.duration);
      lines.push({ text: `${s.from} → ${s.to} W`, big: true, color: powerColor(now, o.ftp) });
      lines.push({ text: `bu noktada ~${now} W${pct(now, o.ftp)}` });
    }
    lines.push({ text: `${fmt(s.duration)} · ${fmt(s.start)}–${fmt(s.start + s.duration)}`, muted: true });
    return lines;
  }
  if (o.targets || o.power) {
    const i = Math.floor(t);
    const at = (a) => (a && a[i] != null ? a[i] : null);
    const avg3 = (a) => {
      if (!a) return null;
      let sum = 0, k = 0;
      for (let j = Math.max(0, i - 2); j <= i; j++) if (a[j] != null) { sum += a[j]; k++; }
      return k ? Math.round(sum / k) : null;
    };
    if (i < 0 || i >= (o.power || o.targets).length) return null;
    lines.push({ text: fmt(i), strong: true });
    const tg = at(o.targets), p = avg3(o.power), hr = at(o.hr);
    lines.push({ text: tg != null ? `Hedef ${tg} W${pct(tg, o.ftp)}` : 'Hedef yok (serbest)', color: tg != null ? powerColor(tg, o.ftp) : null });
    if (p != null) lines.push({ text: `Güç ${p} W`, big: true });
    if (hr) lines.push({ text: `Nabız ${hr} bpm` });
    return lines;
  }
  return null;
}
