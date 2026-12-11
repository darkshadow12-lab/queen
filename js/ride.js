// Sürüş motoru: zamanlayıcı, kayıt, ERG hedefi, otomatik duraklatma, interval ses uyarıları.
// ERG hedefi her blok boyunca sabit kalır; kadansa göre değiştirilmez.
import { Emitter } from './ble.js';
import { flatten, totalDuration, toWatts, uid } from './workout.js';
import { virtualSpeed } from './stats.js';
import * as sound from './sound.js';

const newAcc = () => ({ pSum: 0, pN: 0, hrSum: 0, hrN: 0, cSum: 0, cN: 0 });
function addAcc(a, p, hr, c) {
  if (p != null) { a.pSum += p; a.pN++; }
  if (hr != null) { a.hrSum += hr; a.hrN++; }
  if (c != null && c > 0) { a.cSum += c; a.cN++; }
}
export const accAvg = (a, k) => (a[k + 'N'] ? a[k + 'Sum'] / a[k + 'N'] : null);

export class Ride extends Emitter {
  constructor({ workout, settings, getLive }) {
    super();
    this.id = uid();
    this.workout = workout ? structuredClone(workout) : null;
    this.settings = settings;
    this.getLive = getLive;
    this.ftp = settings.ftp;
    this.maxHr = settings.maxHr;
    this.unit = workout?.unit || 'W';
    this.segs = workout ? flatten(workout) : [];
    this.total = workout ? totalDuration(workout) : 0;
    this.state = 'ready';
    this.x = 0; // antrenmandaki konum (sn)
    this.bias = 100; // yoğunluk %
    this.offset = 0; // bu blok için +/- W
    this.ergOn = !!workout;
    this.freeTarget = null;
    this.grade = 0;
    this.autoPaused = false;
    this._idle = 0;
    this.completed = false;
    this.samples = { t: [], x: [], p: [], hr: [], cad: [], spd: [], dist: [], tgt: [], seg: [] };
    this.distance = 0;
    this.speed = 0;
    this.segIdx = -1;
    this.segAcc = newAcc();
    this.totAcc = newAcc();
    this.np = { q: [], sum: 0, acc: 0, n: 0 };
    this.surge = null; // efor aralığında geçici yüksek hedef (W); null → taban hedef
  }

  get isWorkout() { return this.segs.length > 0; }
  get duration() { return this.samples.t.length; }

  segIndexAt(x) {
    const s = this.segs, c = s[this.segIdx];
    if (c && x >= c.start && x < c.start + c.duration) return this.segIdx;
    for (let i = 0; i < s.length; i++) if (x >= s[i].start && x < s[i].start + s[i].duration) return i;
    return -1;
  }

  targetAt(x, noSurge = false) {
    const i = this.segIndexAt(x);
    if (i < 0) return this.ergOn ? this.freeTarget : null; // serbest sürüş / antrenman bitti
    const s = this.segs[i];
    if (s.from == null) return null; // serbest blok
    const v = s.from + ((s.to - s.from) * (x - s.start)) / s.duration;
    const t = Math.max(0, Math.round((toWatts(v, this.unit, this.ftp) * this.bias) / 100) + this.offset);
    const r = this.rangeOf(s);
    if (!r) return t;
    const base = Math.min(r.hi, Math.max(r.lo, t));
    // efor aralığı: efor algılanınca hedef geçici olarak yükselir, tabanın altına inmez
    if (!noSurge && s.freeRange && this.surge != null && s === this.currentSeg) return Math.min(r.hi, Math.max(base, this.surge));
    return base;
  }
  // Aralık bloğunun sınırları (watt, yoğunluk dahil); aralık değilse null
  rangeOf(s) {
    if (!s || s.lo == null) return null;
    const c = (v) => Math.round((toWatts(v, this.unit, this.ftp) * this.bias) / 100);
    return { lo: c(s.lo), hi: c(s.hi) };
  }
  get currentRange() { return this.rangeOf(this.currentSeg); }
  currentTarget() { return this.targetAt(this.x); }
  get inFreeRange() { return !!(this.ergOn && this.currentSeg?.freeRange); }

  // Efor aralığı: sabit çevirirken ERG taban watt'ı (başlangıç, +/− ile ayarlı) korur.
  // Ayağa kalkıp ya da sertçe basıp gücü 2 sn üst üste hedefin 12 W üstüne çıkarırsan
  // hedef o güce yükselir (en fazla üst sınır). Efor 5 sn görülmezse hedef saniyede 4 W
  // azalarak tabana döner; efor sürerse güç yine hedefin üstüne çıkar ve hedef yüksek kalır.
  updateSurge(p1, now) {
    if (!this.inFreeRange || this.state !== 'running') { this.surge = null; this._sc = 0; return; }
    const r = this.currentRange, base = this.targetAt(this.x, true), cur = this.currentTarget();
    // efor sırasında eşik düşük: hedef inerken hâlâ basıyorsan güç hemen hedefin üstüne çıkar
    const thr = this.surge != null ? 7 : 12;
    if (p1 != null && p1 > 20 && p1 - cur > thr) {
      if (++this._sc >= 2) {
        this.surge = Math.min(r.hi, Math.max(cur, Math.round(p1)));
        this.surgeUntil = now + 5000;
      }
    } else this._sc = 0;
    if (this.surge != null && now >= this.surgeUntil) {
      this.surge -= 4;
      if (this.surge <= base) this.surge = null;
    }
  }
  get ergActive() { return this.ergOn && this.currentTarget() != null; }
  get currentSeg() { const i = this.segIndexAt(this.x); return i < 0 ? null : this.segs[i]; }

  start() {
    if (this.state !== 'ready') return;
    this.startedAt ??= Date.now();
    // Otomatik duraklatma açıksa ilk pedal darbesinde başlar.
    // Yarım kalan sürüşe devam ederken her zaman duraklatılmış başlar (cihazlar bağlansın diye).
    this.state = this.settings.autoPause || this.restored ? 'paused' : 'running';
    this.autoPaused = this.settings.autoPause;
    this.segIdx = this.segIndexAt(this.x);
    this._next = Date.now() + 1000;
    this._timer = setInterval(() => this.tick(), 200);
    this.updateControl();
    this.emit('state');
  }

  tick() {
    const now = Date.now();
    if (now - this._next > 5000) this._next = now; // uyku/askı sonrası boşluğu doldurma
    while (now >= this._next) { this.step(this._next); this._next += 1000; }
  }

  step(ts) {
    const L = this.getLive();
    const p = L.power, c = L.cadence, hr = L.hr;
    // Güç verisi varsa hareket gücü belirler: pedal bırakılınca volan dönmeye devam ettiği için
    // kadans bir süre sıfır olmayabilir, güç ise hemen ~0'a düşer. Güç yoksa kadansa bakılır.
    const moving = p != null ? p > 15 : c != null && c > 10;
    if (this.state === 'running') {
      if (this.settings.autoPause && !moving) { if (++this._idle >= 3) this.pause(true); }
      else this._idle = 0;
    } else if (this.state === 'paused' && this.autoPaused && moving) {
      this.resume();
    }
    if (this.state === 'running') this.record(ts, p, c, hr);
    this.updateSurge(p, ts);
    this.updateControl();
    this.emit('step');
  }

  record(ts, p, c, hr) {
    const x = this.x;
    const si = this.segIndexAt(x);
    if (si !== this.segIdx) this.onSegChange(si);
    const tgt = this.currentTarget();
    this.speed = virtualSpeed(p || 0, this.settings.weight);
    this.distance += this.speed;
    const S = this.samples;
    S.t.push(Math.floor(ts / 1000));
    S.x.push(x);
    S.p.push(p == null ? null : Math.round(p));
    S.hr.push(hr == null ? null : Math.round(hr));
    S.cad.push(c == null ? null : Math.round(c));
    S.spd.push(Math.round(this.speed * 100) / 100);
    S.dist.push(Math.round(this.distance));
    S.tgt.push(this.ergActive ? tgt : null);
    S.seg.push(si);
    addAcc(this.segAcc, p, hr, c);
    addAcc(this.totAcc, p, hr, c);
    const np = this.np, pv = p || 0;
    np.q.push(pv); np.sum += pv;
    if (np.q.length > 30) np.sum -= np.q.shift();
    if (np.q.length === 30) { np.acc += (np.sum / 30) ** 4; np.n++; }

    this.x++;
    this.afterAdvance(si);
  }

  afterAdvance(prevSi) {
    if (prevSi >= 0 && this.settings.sounds) {
      const s = this.segs[prevSi], next = this.segs[prevSi + 1];
      const rem = s.start + s.duration - this.x;
      const changes = !next || next.from !== s.to || next.kind !== s.kind;
      if (changes) {
        if (rem > 0 && rem <= 3) sound.tick();
        else if (rem === 0 && next) sound.go();
      }
    }
    const si = this.segIndexAt(this.x);
    if (si !== this.segIdx) this.onSegChange(si);
    if (this.isWorkout && !this.completed && this.x >= this.total) {
      this.completed = true;
      this.ergOn = false; // bitince serbest sürüşe (eğim %0) geç
      this.offset = 0;
      if (this.settings.sounds) sound.done();
      this.emit('complete');
    }
  }

  onSegChange(i) {
    this.segIdx = i;
    this.segAcc = newAcc();
    this.offset = 0;
    this.surge = null;
    this._sc = 0;
    this.emit('segment', i);
  }

  updateControl() {
    if (this.state === 'finished') return;
    const tgt = this.currentTarget();
    this.control = this.ergOn && tgt != null ? { mode: 'erg', watts: tgt } : { mode: 'sim', grade: this.grade };
    this.emit('control', this.control);
  }

  // ---- kullanıcı kontrolleri ----
  adjust(dir) {
    if (this.ergActive) {
      const r = this.currentRange;
      if (r) {
        // aralıkta: +/− taban hedefi değiştirir, sınırların dışına çıkmaz, ofset de sınırda birikmez
        const before = this.targetAt(this.x, true);
        const want = Math.min(r.hi, Math.max(r.lo, before + 5 * dir));
        this.offset += want - before;
        if (want === before) this.emit('limit', dir > 0 ? r.hi : r.lo);
      } else if (this.segIndexAt(this.x) >= 0) this.offset += 5 * dir;
      else this.freeTarget = Math.max(0, (this.freeTarget ?? 150) + 5 * dir);
    } else {
      this.grade = Math.max(-10, Math.min(20, Math.round((this.grade + 0.5 * dir) * 10) / 10));
    }
    this.updateControl();
    this.emit('step');
  }
  setBias(dir) {
    this.bias = Math.max(50, Math.min(150, this.bias + 5 * dir));
    this.updateControl();
    this.emit('step');
  }
  toggleErg(power3) {
    this.ergOn = !this.ergOn;
    if (this.ergOn && this.segIndexAt(this.x) < 0 && this.freeTarget == null) {
      this.freeTarget = power3 ? Math.round(power3 / 5) * 5 : 150;
    }
    this.updateControl();
    this.emit('step');
  }
  skip() {
    const s = this.currentSeg;
    if (!s) return;
    const prev = this.segIdx;
    this.x = s.start + s.duration;
    this.afterAdvance(-1);
    if (this.segIdx === prev) this.onSegChange(this.segIndexAt(this.x));
    this.updateControl();
    this.emit('step');
  }
  pause(auto = false) {
    if (this.state !== 'running') return;
    this.state = 'paused';
    this.autoPaused = auto;
    this._idle = 0;
    this.emit('state');
  }
  resume() {
    if (this.state !== 'paused') return;
    this.state = 'running';
    this.autoPaused = false;
    this._idle = 0;
    this.emit('state');
  }
  togglePause() { this.state === 'running' ? this.pause(false) : this.resume(); }
  finish() {
    clearInterval(this._timer);
    this.state = 'finished';
    this.emit('state');
  }

  // ---- canlı istatistikler ----
  liveStats() {
    const a = this.totAcc, np = this.np;
    const avgP = accAvg(a, 'p');
    const npv = np.n ? (np.acc / np.n) ** 0.25 : avgP || 0;
    const IF = npv / this.ftp;
    return {
      avgP, np: npv,
      avgHr: accAvg(a, 'hr'),
      kj: a.pSum / 1000,
      tss: ((this.duration * npv * IF) / (this.ftp * 3600)) * 100,
      distance: this.distance,
      speed: this.speed,
    };
  }
  segStats() {
    const a = this.segAcc;
    return { avgP: accAvg(a, 'p'), avgHr: accAvg(a, 'hr'), avgCad: accAvg(a, 'c') };
  }

  // Taslakla birlikte saklanan, kaldığı yerden devam etmek için gereken durum
  liveState() {
    return {
      x: this.x, bias: this.bias, offset: this.offset, ergOn: this.ergOn, freeTarget: this.freeTarget,
      grade: this.grade, completed: this.completed, distance: this.distance,
    };
  }

  // Yarım kalmış sürüşü (taslak) kaldığı yerden sürdürmek için yeniden kurar.
  // Kayıt aynı kalır (aynı id, başlangıç zamanı ve örnekler); aradaki kesinti mola gibi görünür.
  static fromDraft(d, { settings, getLive }) {
    const r = new Ride({ workout: d.workout, settings, getLive });
    const S = d.samples, n = S.t.length, L = d.live || {};
    r.restored = true;
    r.id = d.id;
    r.startedAt = d.startedAt;
    r.ftp = d.ftp ?? r.ftp;
    r.maxHr = d.maxHr ?? r.maxHr;
    r.unit = d.unit || r.unit;
    r.samples = S;
    r.x = L.x ?? (n ? S.x[n - 1] + 1 : 0);
    r.bias = L.bias ?? 100;
    r.offset = L.offset ?? 0;
    r.ergOn = L.ergOn ?? r.ergOn;
    r.freeTarget = L.freeTarget ?? null;
    r.grade = L.grade ?? 0;
    r.completed = L.completed ?? (r.isWorkout && r.x >= r.total);
    if (r.completed) r.ergOn = L.ergOn ?? false;
    r.distance = L.distance ?? (n ? S.dist[n - 1] : 0);
    r.speed = 0;
    // canlı ortalamalar ve NP birikimini örneklerden yeniden hesapla
    const np = r.np;
    for (let i = 0; i < n; i++) {
      addAcc(r.totAcc, S.p[i], S.hr[i], S.cad[i]);
      const pv = S.p[i] || 0;
      np.q.push(pv); np.sum += pv;
      if (np.q.length > 30) np.sum -= np.q.shift();
      if (np.q.length === 30) { np.acc += (np.sum / 30) ** 4; np.n++; }
    }
    r.segIdx = r.segIndexAt(r.x);
    for (let i = n - 1; i >= 0 && S.seg[i] === r.segIdx; i--) addAcc(r.segAcc, S.p[i], S.hr[i], S.cad[i]);
    return r;
  }

  toRecord() {
    return {
      id: this.id,
      startedAt: this.startedAt,
      name: this.workout?.name || 'Serbest sürüş',
      workout: this.workout,
      unit: this.unit,
      segs: this.segs.map((s) => ({ label: s.label, kind: s.kind })),
      ftp: this.ftp,
      maxHr: this.maxHr,
      weight: this.settings.weight,
      samples: this.samples,
    };
  }
}
