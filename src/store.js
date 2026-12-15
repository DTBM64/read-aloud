// Saved documents and reading positions, kept in this browser (IndexedDB),
// with an in-memory fallback where storage is unavailable.
const mem = new Map();
let dbp = null;
function db() {
  if (!dbp) dbp = new Promise((res) => {
    try {
      const r = indexedDB.open('read-aloud', 1);
      r.onupgradeneeded = () => r.result.createObjectStore('docs', { keyPath: 'id' });
      r.onsuccess = () => res(r.result);
      r.onerror = () => res(null);
    } catch { res(null); }
  });
  return dbp;
}
async function tx(mode, fn) {
  const d = await db();
  if (!d) return fn(null);
  return new Promise((res, rej) => {
    const t = d.transaction('docs', mode);
    const out = fn(t.objectStore('docs'));
    t.oncomplete = () => res(out && 'result' in out ? out.result : out);
    t.onerror = () => rej(t.error);
  });
}
const lsGet = (k) => { try { return localStorage.getItem(k); } catch { return null; } };
const lsSet = (k, v) => { try { localStorage.setItem(k, v); } catch {} };

export async function add(title, text) {
  const d = { id: `d${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`, title, text, pos: 0, total: 0, updated: Date.now() };
  mem.set(d.id, d);
  await tx('readwrite', (s) => s && s.put(d)).catch(() => {});
  return d;
}
export async function get(id) {
  if (mem.has(id)) return mem.get(id);
  const d = await tx('readonly', (s) => s && s.get(id)).catch(() => null);
  if (d) mem.set(id, d);
  return d || null;
}
export async function list() {
  const all = (await tx('readonly', (s) => s && s.getAll()).catch(() => null)) || [...mem.values()];
  return all.sort((a, b) => b.updated - a.updated).map((d) => ({
    id: d.id, title: d.title,
    words: d.text.split(/\s+/).filter(Boolean).length,
    pct: d.total ? Math.round(((d.pos + 1) / d.total) * 100) : 0,
  }));
}
export async function remove(id) {
  mem.delete(id);
  await tx('readwrite', (s) => s && s.delete(id)).catch(() => {});
}
const timers = new Map();
export function savePos(id, pos, total) {
  const d = mem.get(id);
  if (!d) return;
  d.pos = pos; if (total) d.total = total; d.updated = Date.now();
  clearTimeout(timers.get(id));
  timers.set(id, setTimeout(() => tx('readwrite', (s) => s && s.put(d)).catch(() => {}), 800));
}
export function setCurrent(id) { lsSet('vr.current', id); }
export async function current() { const id = lsGet('vr.current'); return id ? get(id) : null; }
