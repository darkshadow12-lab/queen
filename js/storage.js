// Kalıcı veri: ayarlar ve antrenmanlar localStorage'da, sürüşler IndexedDB'de.

export const DEFAULT_SETTINGS = {
  ftp: 200,
  maxHr: 190,
  weight: 75,
  autoPause: true,
  sounds: true,
  wakeLock: true,
  sim: false,
  icuKey: '',
  icuAuto: true,
};

const lsGet = (k, d) => { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : d; } catch { return d; } };
const lsSet = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} };

export const loadSettings = () => ({ ...DEFAULT_SETTINGS, ...lsGet('ritim.settings', {}) });
export const saveSettings = (s) => lsSet('ritim.settings', s);
export const loadWorkouts = () => lsGet('ritim.workouts', []);
export const saveWorkouts = (w) => lsSet('ritim.workouts', w);
export const loadSelected = () => lsGet('ritim.selected', null);
export const saveSelected = (id) => lsSet('ritim.selected', id);
export const loadPlanned = () => lsGet('ritim.icuPlanned', []);
export const savePlanned = (p) => lsSet('ritim.icuPlanned', p);

let dbp;
function db() {
  dbp ??= new Promise((resolve, reject) => {
    const r = indexedDB.open('ritim', 1);
    r.onupgradeneeded = () => {
      const d = r.result;
      d.createObjectStore('rides', { keyPath: 'id' });
      d.createObjectStore('summaries', { keyPath: 'id' });
      d.createObjectStore('meta');
    };
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
  return dbp;
}
async function tx(stores, mode, fn) {
  const d = await db();
  return new Promise((resolve, reject) => {
    const t = d.transaction(stores, mode);
    let out;
    const res = fn(t);
    if (res && 'onsuccess' in res) res.onsuccess = () => (out = res.result);
    t.oncomplete = () => resolve(out);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error);
  });
}

export function saveRide(rec) {
  const brief = { id: rec.id, startedAt: rec.startedAt, name: rec.name, icu: rec.icu, rpe: rec.rpe, summary: { ...rec.summary, laps: undefined, pz: undefined, hz: undefined } };
  return tx(['rides', 'summaries'], 'readwrite', (t) => { t.objectStore('rides').put(rec); t.objectStore('summaries').put(brief); });
}
export const getRide = (id) => tx('rides', 'readonly', (t) => t.objectStore('rides').get(id));
export const listRides = () => tx('summaries', 'readonly', (t) => t.objectStore('summaries').getAll());
export const deleteRide = (id) => tx(['rides', 'summaries'], 'readwrite', (t) => { t.objectStore('rides').delete(id); t.objectStore('summaries').delete(id); });

// Sürüş sırasında çökmeye karşı taslak
export const saveDraft = (rec) => tx('meta', 'readwrite', (t) => t.objectStore('meta').put(rec, 'draft'));
export const getDraft = () => tx('meta', 'readonly', (t) => t.objectStore('meta').get('draft'));
export const clearDraft = () => tx('meta', 'readwrite', (t) => t.objectStore('meta').delete('draft'));
