// Kısa uyarı sesleri (Web Audio). İlk kullanıcı tıklamasında unlock() çağrılır.
let ctx;
function ac() {
  ctx ??= new (window.AudioContext || window.webkitAudioContext)();
  if (ctx.state === 'suspended') ctx.resume();
  return ctx;
}
export function unlock() { try { ac(); } catch {} }

function beep(freq, dur, vol = 0.25) {
  try {
    const c = ac(), o = c.createOscillator(), g = c.createGain();
    o.type = 'sine';
    o.frequency.value = freq;
    g.gain.setValueAtTime(vol, c.currentTime);
    g.gain.exponentialRampToValueAtTime(0.001, c.currentTime + dur);
    o.connect(g).connect(c.destination);
    o.start();
    o.stop(c.currentTime + dur + 0.02);
  } catch {}
}
export const tick = () => beep(660, 0.12);
export const go = () => beep(990, 0.45, 0.3);
export const done = () => { beep(660, 0.15); setTimeout(() => beep(880, 0.15), 180); setTimeout(() => beep(1175, 0.4), 360); };
