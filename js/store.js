// Saved plans live in this browser's localStorage.

const KEY = 'walkplan.plans.v1';

export function list() {
  try { return JSON.parse(localStorage.getItem(KEY)) || []; } catch { return []; }
}

export function save(entry) {
  const all = list().filter(p => p.id !== entry.id);
  all.unshift(entry);
  try { localStorage.setItem(KEY, JSON.stringify(all)); }
  catch { // probably out of space: drop the scan underlays and retry
    for (const p of all) delete p.underlay;
    localStorage.setItem(KEY, JSON.stringify(all));
  }
}

export function remove(id) {
  localStorage.setItem(KEY, JSON.stringify(list().filter(p => p.id !== id)));
}

export function setting(name, fallback) {
  const v = localStorage.getItem('walkplan.' + name);
  return v === null ? fallback : JSON.parse(v);
}
export function setSetting(name, value) {
  localStorage.setItem('walkplan.' + name, JSON.stringify(value));
}
