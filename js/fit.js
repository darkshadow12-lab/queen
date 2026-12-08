// Strava / Garmin Connect / intervals.icu için .FIT aktivite dosyası (kapalı mekân bisikleti).

const ENUM = 0x00, U8 = 0x02, U16 = 0x84, U32 = 0x86, U32Z = 0x8c;
const SIZE = { [ENUM]: 1, [U8]: 1, [U16]: 2, [U32]: 4, [U32Z]: 4 };
const INVALID = { [ENUM]: 0xff, [U8]: 0xff, [U16]: 0xffff, [U32]: 0xffffffff, [U32Z]: 0 };
const FIT_EPOCH = 631065600; // 1989-12-31T00:00:00Z

const CRC_TABLE = [0x0000, 0xcc01, 0xd801, 0x1400, 0xf001, 0x3c00, 0x2800, 0xe401, 0xa001, 0x6c00, 0x7800, 0xb401, 0x5000, 0x9c01, 0x8801, 0x4400];
export function fitCrc(bytes, crc = 0) {
  for (const b of bytes) {
    let tmp = CRC_TABLE[crc & 0xf];
    crc = (crc >> 4) & 0x0fff;
    crc = crc ^ tmp ^ CRC_TABLE[b & 0xf];
    tmp = CRC_TABLE[crc & 0xf];
    crc = (crc >> 4) & 0x0fff;
    crc = crc ^ tmp ^ CRC_TABLE[(b >> 4) & 0xf];
  }
  return crc;
}

class FitWriter {
  constructor() { this.bytes = []; this.defs = {}; this.nextLocal = 0; }
  def(name, globalNum, fields) {
    const local = this.nextLocal++;
    this.defs[name] = { local, fields };
    this.bytes.push(0x40 | local, 0, 0, globalNum & 0xff, globalNum >> 8, fields.length);
    for (const [num, type] of fields) this.bytes.push(num, SIZE[type], type);
  }
  write(name, values) {
    const { local, fields } = this.defs[name];
    this.bytes.push(local);
    fields.forEach(([, type], i) => {
      let v = values[i];
      const inv = INVALID[type];
      if (v == null || !Number.isFinite(v)) v = inv;
      else {
        v = Math.round(v);
        const max = type === U32Z ? 0xffffffff : inv - 1;
        if (v < 0 || v > max) v = inv;
      }
      for (let k = 0; k < SIZE[type]; k++) this.bytes.push(Math.floor(v / 256 ** k) & 0xff);
    });
  }
  finish() {
    const data = Uint8Array.from(this.bytes);
    const out = new Uint8Array(14 + data.length + 2);
    const dv = new DataView(out.buffer);
    dv.setUint8(0, 14);
    dv.setUint8(1, 0x10); // protokol 1.0
    dv.setUint16(2, 2132, true); // profil 21.32
    dv.setUint32(4, data.length, true);
    out.set([0x2e, 0x46, 0x49, 0x54], 8); // ".FIT"
    dv.setUint16(12, fitCrc(out.subarray(0, 12)), true);
    out.set(data, 14);
    dv.setUint16(14 + data.length, fitCrc(out.subarray(0, 14 + data.length)), true);
    return out;
  }
}

export function buildFit(rec) {
  const S = rec.samples, sum = rec.summary, n = S.t.length;
  if (!n) throw new Error('Kayıt boş');
  const ft = (unix) => unix - FIT_EPOCH;
  const t0 = S.t[0], tEnd = S.t[n - 1];
  const w = new FitWriter();

  w.def('file_id', 0, [[0, ENUM], [1, U16], [2, U16], [3, U32Z], [4, U32]]);
  w.write('file_id', [4, 255, 1, (t0 % 2147483647) || 1, ft(t0)]); // activity, development

  w.def('event', 21, [[253, U32], [0, ENUM], [1, ENUM]]);
  w.write('event', [ft(t0), 0, 0]); // timer start

  w.def('record', 20, [[253, U32], [7, U16], [3, U8], [4, U8], [6, U16], [5, U32]]);
  for (let i = 0; i < n; i++) {
    if (i > 0 && S.t[i] - S.t[i - 1] > 1) {
      w.write('event', [ft(S.t[i - 1]), 0, 4]); // duraklatma
      w.write('event', [ft(S.t[i]), 0, 0]); // devam
    }
    w.write('record', [ft(S.t[i]), S.p[i], S.hr[i], S.cad[i], S.spd[i] != null ? S.spd[i] * 1000 : null, S.dist[i] != null ? S.dist[i] * 100 : null]);
  }
  w.write('event', [ft(tEnd), 0, 4]); // timer stop_all

  w.def('lap', 19, [[253, U32], [254, U16], [0, ENUM], [1, ENUM], [2, U32], [7, U32], [8, U32], [9, U32], [19, U16], [20, U16], [15, U8], [16, U8], [17, U8], [25, ENUM], [39, ENUM]]);
  sum.laps.forEach((L, k) => {
    const a = L.i0, b = L.i1;
    const dist = (S.dist[b] || 0) - (a > 0 ? S.dist[a - 1] || 0 : 0);
    w.write('lap', [ft(S.t[b]), k, 9, 1, ft(S.t[a]), (S.t[b] - S.t[a] + 1) * 1000, (b - a + 1) * 1000, dist * 100, L.avgP, L.maxP, L.avgHr, L.maxHr, L.avgCad, 2, 6]);
  });

  w.def('session', 18, [[253, U32], [254, U16], [0, ENUM], [1, ENUM], [2, U32], [5, ENUM], [6, ENUM], [7, U32], [8, U32], [9, U32], [11, U16], [20, U16], [21, U16], [16, U8], [17, U8], [18, U8], [25, U16], [26, U16], [34, U16], [35, U16], [36, U16]]);
  w.write('session', [ft(tEnd), 0, 8, 1, ft(t0), 2, 6, sum.elapsed * 1000, sum.duration * 1000, sum.distance * 100, sum.kj, sum.avgP, sum.maxP, sum.avgHr, sum.maxHr, sum.avgCad, 0, sum.laps.length, sum.np, sum.tss * 10, sum.if * 1000]);

  const tz = -new Date(t0 * 1000).getTimezoneOffset() * 60;
  w.def('activity', 34, [[253, U32], [0, U32], [1, U16], [2, ENUM], [3, ENUM], [4, ENUM], [5, U32]]);
  w.write('activity', [ft(tEnd), sum.duration * 1000, 1, 0, 26, 1, ft(tEnd) + tz]);

  return w.finish();
}

export function fitFileName(rec) {
  const d = new Date(rec.startedAt);
  const p = (n) => String(n).padStart(2, '0');
  return `Queen_${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}_${p(d.getHours())}${p(d.getMinutes())}.fit`;
}
