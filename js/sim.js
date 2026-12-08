// Cihaz olmadan denemek için simülatör: ERG hedefini takip eden sahte güç, kadans ve nabız üretir.
import { Emitter } from './ble.js';

export class SimTrainer extends Emitter {
  constructor(getSettings) {
    super();
    this.kind = 'trainer';
    this.name = 'Simülatör';
    this.status = 'disconnected';
    this.getSettings = getSettings;
    this.ctl = { mode: 'sim', grade: 0 };
    this.p = 0;
    this.hr = 72;
    this.hrDevice = new SimHr();
    this.canErg = true;
  }
  setStatus(s) { this.status = s; this.emit('status', s); }
  async pick() { this.connect(); }
  connect() {
    if (this.status === 'connected') return;
    this.setStatus('connected');
    this.hrDevice.setStatus('connected');
    this._iv = setInterval(() => this.tick(), 1000);
  }
  async disconnect() {
    clearInterval(this._iv);
    this.setStatus('disconnected');
    this.hrDevice.setStatus('disconnected');
  }
  setErg(watts) { this.ctl = { mode: 'erg', watts }; }
  setSim(grade) { this.ctl = { mode: 'sim', grade }; }
  tick() {
    const { ftp } = this.getSettings();
    const target = this.ctl.mode === 'erg' ? this.ctl.watts : Math.max(60, 170 + this.ctl.grade * 25);
    this.p += (target - this.p) * 0.45;
    const power = Math.max(0, this.p + (Math.random() - 0.5) * 14);
    const cadence = 86 + Math.random() * 6;
    const hrTarget = 92 + 80 * Math.min(1.3, power / ftp);
    this.hr += (hrTarget - this.hr) * 0.04;
    this.emit('data', { power, cadence });
    this.hrDevice.emit('data', { hr: this.hr });
  }
}

class SimHr extends Emitter {
  constructor() { super(); this.kind = 'hr'; this.name = 'Simülatör'; this.status = 'disconnected'; }
  setStatus(s) { this.status = s; this.emit('status', s); }
  async pick() {}
  async disconnect() {}
}
