// Bluetooth katmanı: FTMS trainer (ERG + veri), nabız (Koros yayını dahil), kadans sensörü.
// Web Bluetooth yalnızca Chrome/Edge'de ve localhost/https üzerinde çalışır.

export class Emitter {
  constructor() { this._l = {}; }
  on(ev, fn) { (this._l[ev] ??= []).push(fn); return this; }
  emit(ev, data) { (this._l[ev] || []).forEach((fn) => fn(data)); }
}

// Krank devir verisinden kadans hesabı (CPS ve CSC için ortak)
class CrankCalc {
  constructor() { this.revs = null; this.time = null; this.last = 0; this.lastChange = 0; }
  update(revs, time) {
    const now = performance.now();
    let cad;
    if (this.revs != null) {
      const dr = (revs - this.revs + 65536) % 65536;
      const dt = ((time - this.time + 65536) % 65536) / 1024;
      if (dr > 0 && dt > 0) {
        cad = Math.min(250, (dr * 60) / dt);
        this.last = cad;
        this.lastChange = now;
      } else {
        cad = now - this.lastChange > 2500 ? 0 : this.last;
      }
    }
    this.revs = revs;
    this.time = time;
    return cad;
  }
}

class BleSensor extends Emitter {
  constructor(kind) {
    super();
    this.kind = kind;
    this.device = null;
    this.status = 'disconnected';
    this.want = false;
    this.retries = 0;
  }
  get name() { return this.device?.name || ''; }
  setStatus(s) { this.status = s; this.emit('status', s); }

  async pick() {
    if (!navigator.bluetooth) throw new Error('Bu tarayıcı Bluetooth desteklemiyor (Chrome kullan).');
    const device = await navigator.bluetooth.requestDevice(this.requestOptions());
    if (this.device && this.device !== device) await this.disconnect();
    this.device = device;
    if (!device._ritimBound) {
      device.addEventListener('gattserverdisconnected', () => this.onDisconnect());
      device._ritimBound = true;
    }
    this.want = true;
    try {
      await this.connect();
    } catch (e) {
      this.want = false;
      this.setStatus('disconnected');
      throw e;
    }
  }

  async connect() {
    this.setStatus('connecting');
    const server = await this.device.gatt.connect();
    await this.setup(server);
    this.retries = 0;
    this.setStatus('connected');
  }

  onDisconnect() {
    if (!this.want) { this.setStatus('disconnected'); return; }
    this.setStatus('reconnecting');
    this.scheduleReconnect();
  }

  scheduleReconnect() {
    clearTimeout(this._rt);
    const delay = Math.min(1000 * 2 ** this.retries++, 10000);
    this._rt = setTimeout(async () => {
      if (!this.want) return;
      try { await this.connect(); } catch (e) { console.warn(this.kind, 'yeniden bağlanamadı', e); this.scheduleReconnect(); }
    }, delay);
  }

  async disconnect() {
    this.want = false;
    clearTimeout(this._rt);
    try { this.device?.gatt?.connected && this.device.gatt.disconnect(); } catch {}
    this.setStatus('disconnected');
  }

  // Aynı karakteristiğe yeniden bağlanınca dinleyici çoğalmasın
  async subscribe(ch, handler) {
    ch.removeEventListener('characteristicvaluechanged', handler);
    ch.addEventListener('characteristicvaluechanged', handler);
    await ch.startNotifications();
  }
}

// ---------- Trainer (FTMS, yoksa Cycling Power) ----------
const FTMS = 0x1826, CPS = 0x1818;
const IBD = 0x2AD2, FTMS_CP = 0x2AD9, POWER_RANGE = 0x2AD8, CPS_MEAS = 0x2A63;

export class Trainer extends BleSensor {
  constructor() {
    super('trainer');
    this.mode = null; // 'ftms' | 'cps'
    this.cp = null;
    this.desired = null;
    this.applied = null;
    this.crank = new CrankCalc();
    this._onIbd = (e) => this.onIbd(e.target.value);
    this._onCps = (e) => this.onCps(e.target.value);
    this._onCp = (e) => this.onCpResponse(e.target.value);
  }

  get canErg() { return this.mode === 'ftms' && !!this.cp; }

  requestOptions() {
    return {
      filters: [{ services: [FTMS] }, { services: [CPS] }],
      optionalServices: [FTMS, CPS, 'device_information'],
    };
  }

  async setup(server) {
    this.cp = null;
    this.applied = null;
    this.pending = null;
    this._needControl = false;
    this.ibdCadence = false;
    let ftms = null;
    try { ftms = await server.getPrimaryService(FTMS); } catch {}

    if (ftms) {
      this.mode = 'ftms';
      await this.subscribe(await ftms.getCharacteristic(IBD), this._onIbd);
      try {
        const v = await (await ftms.getCharacteristic(POWER_RANGE)).readValue();
        this.powerRange = { min: v.getInt16(0, true), max: v.getInt16(2, true) };
      } catch {}
      try {
        this.cp = await ftms.getCharacteristic(FTMS_CP);
        await this.subscribe(this.cp, this._onCp);
        await this.command([0x00]); // kontrol iste
        await this.command([0x07]).catch(() => {}); // başlat/devam
      } catch (e) {
        console.warn('FTMS kontrol noktası kullanılamıyor', e);
        this.cp = null;
      }
      // Bazı trainer'lar kadansı yalnızca Cycling Power servisinde verir
      try {
        const cps = await server.getPrimaryService(CPS);
        await this.subscribe(await cps.getCharacteristic(CPS_MEAS), this._onCps);
      } catch {}
    } else {
      this.mode = 'cps';
      const cps = await server.getPrimaryService(CPS);
      await this.subscribe(await cps.getCharacteristic(CPS_MEAS), this._onCps);
    }
    // Bağlantı koptuysa son hedefi tekrar uygula
    setTimeout(() => this.pump(), 0);
  }

  onIbd(dv) {
    const f = dv.getUint16(0, true);
    let i = 2;
    const d = {};
    if (!(f & 0x0001)) { d.speed = dv.getUint16(i, true) / 100; i += 2; }
    if (f & 0x0002) i += 2;
    if (f & 0x0004) { d.cadence = dv.getUint16(i, true) / 2; i += 2; this.ibdCadence = true; }
    if (f & 0x0008) i += 2;
    if (f & 0x0010) i += 3;
    if (f & 0x0020) i += 2;
    if (f & 0x0040) { d.power = dv.getInt16(i, true); i += 2; }
    if (f & 0x0080) i += 2;
    if (f & 0x0100) i += 5;
    if (f & 0x0200) { d.hr = dv.getUint8(i); i += 1; if (!d.hr) delete d.hr; }
    this.emit('data', d);
  }

  onCps(dv) {
    const f = dv.getUint16(0, true);
    let i = 2;
    const d = {};
    const power = dv.getInt16(i, true); i += 2;
    if (f & 0x01) i += 1;
    if (f & 0x04) i += 2;
    if (f & 0x10) i += 6;
    if (f & 0x20) {
      const c = this.crank.update(dv.getUint16(i, true), dv.getUint16(i + 2, true));
      if (c !== undefined) d.cadence = c;
      i += 4;
    }
    if (this.mode === 'cps') d.power = power;
    else if (this.ibdCadence) delete d.cadence; // FTMS kadansı varsa onu kullan
    if (Object.keys(d).length) this.emit('data', d);
  }

  onCpResponse(dv) {
    if (dv.byteLength < 3 || dv.getUint8(0) !== 0x80) return;
    const op = dv.getUint8(1), result = dv.getUint8(2);
    if (this.pending && this.pending.op === op) {
      const p = this.pending;
      this.pending = null;
      p.resolve(result);
    }
  }

  // Kontrol noktasına sıralı komut gönder, yanıtı bekle (yanıt gelmezse 2 sn sonra devam)
  command(bytes) {
    const run = async () => {
      if (!this.cp) throw new Error('kontrol yok');
      const op = bytes[0];
      // Zamanlayıcı yalnızca kendi beklemesini temizler: önceki komutun zamanlayıcısı aynı türdeki
      // sonraki komutun beklemesini silerse kuyruk sonsuza dek kilitlenirdi (hedef trainer'a gitmezdi).
      const resp = new Promise((resolve) => {
        const me = { op, resolve };
        this.pending = me;
        setTimeout(() => { if (this.pending === me) this.pending = null; resolve(null); }, 2000);
      });
      const data = new Uint8Array(bytes);
      if (this.cp.writeValueWithResponse) await this.cp.writeValueWithResponse(data);
      else await this.cp.writeValue(data);
      const r = await resp;
      if (r != null && r !== 0x01) { const e = new Error(`FTMS komutu ${op} reddedildi (${r})`); e.code = r; throw e; }
      return r;
    };
    this._q = (this._q || Promise.resolve()).then(run, run);
    return this._q;
  }

  async controlled(bytes) {
    try { return await this.command(bytes); }
    catch (e) {
      if (e.code === 0x05) { await this.command([0x00]); return await this.command(bytes); } // kontrol kaybolduysa tekrar al
      throw e;
    }
  }

  // Trainer hedefi tutmuyorsa: kontrolü yeniden al ve son hedefi baştan gönder
  refresh() {
    this.applied = null;
    this._needControl = true;
    this.pump();
  }

  setErg(watts) { this.desired = { mode: 'erg', watts: Math.max(0, Math.round(watts)) }; this.pump(); }
  setSim(grade) { this.desired = { mode: 'sim', grade: Math.round(grade * 10) / 10 }; this.pump(); }

  // Her zaman en güncel hedefi gönder; araya giren eski komutlar atlanır
  async pump() {
    if (this._pumping || !this.canErg || this.status === 'reconnecting') return;
    this._pumping = true;
    try {
      while (this.desired && JSON.stringify(this.desired) !== JSON.stringify(this.applied)) {
        const d = this.desired;
        try {
          if (this._needControl) {
            await this.command([0x00]); // kontrol iste
            await this.command([0x07]).catch(() => {}); // başlat/devam
            this._needControl = false;
          }
          let r;
          if (d.mode === 'erg') {
            r = await this.controlled([0x05, d.watts & 0xff, (d.watts >> 8) & 0xff]);
          } else {
            const g = Math.round(d.grade * 100); // 0.01% çözünürlük
            r = await this.controlled([0x11, 0x00, 0x00, g & 0xff, (g >> 8) & 0xff, 40, 51]); // rüzgar 0, crr 0.004, cw 0.51
          }
          // Yanıt gelmediyse uygulandı sayma: bir sonraki saniyede kontrolü yeniden alıp tekrar gönder
          if (r == null) { this._needControl = true; break; }
          this.applied = d;
        } catch (e) {
          console.warn('Trainer komutu başarısız', e);
          break;
        }
      }
    } finally {
      this._pumping = false;
    }
  }
}

// ---------- Nabız (bant veya Koros saat yayını) ----------
export class HeartRate extends BleSensor {
  constructor() {
    super('hr');
    this._onHr = (e) => {
      const v = e.target.value;
      const hr = v.getUint8(0) & 0x01 ? v.getUint16(1, true) : v.getUint8(1);
      if (hr > 0) this.emit('data', { hr });
    };
  }
  requestOptions() { return { filters: [{ services: ['heart_rate'] }] }; }
  async setup(server) {
    const svc = await server.getPrimaryService('heart_rate');
    await this.subscribe(await svc.getCharacteristic('heart_rate_measurement'), this._onHr);
  }
}

// ---------- Kadans sensörü (CSC) ----------
export class CadenceSensor extends BleSensor {
  constructor() {
    super('cad');
    this.crank = new CrankCalc();
    this._onCsc = (e) => {
      const v = e.target.value;
      const f = v.getUint8(0);
      let i = 1;
      if (f & 0x01) i += 6;
      if (f & 0x02) {
        const c = this.crank.update(v.getUint16(i, true), v.getUint16(i + 2, true));
        if (c !== undefined) this.emit('data', { cadence: c });
      }
    };
  }
  requestOptions() { return { filters: [{ services: ['cycling_speed_and_cadence'] }] }; }
  async setup(server) {
    const svc = await server.getPrimaryService('cycling_speed_and_cadence');
    await this.subscribe(await svc.getCharacteristic('csc_measurement'), this._onCsc);
  }
}
