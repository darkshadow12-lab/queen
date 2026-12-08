// Sürüş istatistikleri: NP, TSS, zon dağılımı, turlar, sanal hız.
import { powerZone, hrZone } from './workout.js';

// Düz yolda güçten sanal hız (m/s): P = ½ρCdA·v³ + Crr·m·g·v
export function virtualSpeed(power, weightKg) {
  if (!power || power <= 0) return 0;
  const a = 0.5 * 1.225 * 0.32, b = 0.004 * (weightKg + 9) * 9.81, P = power * 0.975;
  let v = 8;
  for (let i = 0; i < 12; i++) v -= (a * v ** 3 + b * v - P) / (3 * a * v * v + b);
  return Math.max(0, v);
}

export function normalizedPower(arr) {
  const q = [];
  let sum = 0, acc = 0, n = 0, all = 0;
  for (const v0 of arr) {
    const v = v0 || 0;
    all += v;
    q.push(v); sum += v;
    if (q.length > 30) sum -= q.shift();
    if (q.length === 30) { acc += (sum / 30) ** 4; n++; }
  }
  if (!n) return arr.length ? all / arr.length : 0;
  return (acc / n) ** 0.25;
}

function rangeStats(S, a, b) {
  let pSum = 0, maxP = 0, hrSum = 0, hrN = 0, maxHr = 0, cSum = 0, cN = 0, tSum = 0, tN = 0;
  for (let i = a; i <= b; i++) {
    const p = S.p[i] || 0;
    pSum += p; if (p > maxP) maxP = p;
    if (S.hr[i] != null) { hrSum += S.hr[i]; hrN++; if (S.hr[i] > maxHr) maxHr = S.hr[i]; }
    if (S.cad[i] > 0) { cSum += S.cad[i]; cN++; }
    if (S.tgt[i] != null) { tSum += S.tgt[i]; tN++; }
  }
  const n = b - a + 1;
  return {
    duration: n,
    avgP: Math.round(pSum / n), maxP: Math.round(maxP),
    avgHr: hrN ? Math.round(hrSum / hrN) : null, maxHr: hrN ? maxHr : null,
    avgCad: cN ? Math.round(cSum / cN) : null,
    avgTarget: tN ? Math.round(tSum / tN) : null,
    kj: Math.round(pSum / 1000),
  };
}

export function summarize(rec) {
  const S = rec.samples, n = S.p.length, ftp = rec.ftp;
  if (!n) return null;
  const all = rangeStats(S, 0, n - 1);
  const np = normalizedPower(S.p);
  const IF = np / ftp;
  const pz = new Array(7).fill(0), hz = new Array(5).fill(0);
  for (let i = 0; i < n; i++) {
    pz[powerZone(S.p[i] || 0, ftp)]++;
    if (S.hr[i] != null) hz[hrZone(S.hr[i], rec.maxHr)]++;
  }
  // Turlar: antrenman segmenti her değiştiğinde yeni tur
  const laps = [];
  let i0 = 0;
  for (let i = 1; i <= n; i++) {
    if (i === n || S.seg[i] !== S.seg[i - 1]) {
      const seg = S.seg[i0];
      laps.push({ i0, i1: i - 1, seg, label: rec.segs?.[seg]?.label || 'Serbest', ...rangeStats(S, i0, i - 1) });
      i0 = i;
    }
  }
  return {
    ...all,
    elapsed: S.t[n - 1] - S.t[0] + 1,
    np: Math.round(np),
    if: Math.round(IF * 100) / 100,
    tss: Math.round(((n * np * IF) / (ftp * 3600)) * 100),
    distance: S.dist[n - 1] || 0,
    pz, hz, laps,
  };
}
