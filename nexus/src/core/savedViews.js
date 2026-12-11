export const VIEWS_KEY = 'nexus.views.v1';
export const MAX_VIEWS = 12;

function resolveStorage(storage) {
  if (storage) return storage;
  if (typeof window !== 'undefined' && window.localStorage) return window.localStorage;
  return null;
}

export function listViews(storage = null) {
  const st = resolveStorage(storage);
  if (!st) return [];
  try {
    const raw = st.getItem(VIEWS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.slice(0, MAX_VIEWS) : [];
  } catch {
    return [];
  }
}

export function saveView(name, hash, storage = null) {
  const cleanName = String(name || '').trim().slice(0, 60);
  if (!cleanName) return listViews(storage);
  const existing = listViews(storage).filter((v) => v.name !== cleanName);
  const item = {
    id: `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    name: cleanName,
    hash: String(hash || ''),
    savedAt: new Date().toISOString()
  };
  const next = [item, ...existing].slice(0, MAX_VIEWS);
  const st = resolveStorage(storage);
  if (st) {
    try {
      st.setItem(VIEWS_KEY, JSON.stringify(next));
    } catch {
      // ignore storage errors
    }
  }
  return next;
}

export function deleteView(id, storage = null) {
  const next = listViews(storage).filter((v) => v.id !== id);
  const st = resolveStorage(storage);
  if (st) {
    try {
      st.setItem(VIEWS_KEY, JSON.stringify(next));
    } catch {
      // ignore storage errors
    }
  }
  return next;
}
