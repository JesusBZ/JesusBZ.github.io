export const SCENARIOS_KEY = 'nexus.scenarios.v1';
export const MAX_SCENARIOS = 8;

function resolveStorage(storage) {
  if (storage) return storage;
  if (typeof window !== 'undefined' && window.localStorage) return window.localStorage;
  return null;
}

export function loadSavedScenarios(storage = null) {
  const st = resolveStorage(storage);
  if (!st) return [];
  try {
    const raw = st.getItem(SCENARIOS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.slice(0, MAX_SCENARIOS) : [];
  } catch {
    return [];
  }
}

export function saveScenario(name, params, summary, storage = null) {
  const cleanName = String(name || '').trim().slice(0, 60) || `Escenario ${new Date().toISOString().slice(11, 19)}`;
  const existing = loadSavedScenarios(storage).filter((s) => s.name !== cleanName);
  const item = {
    id: `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    name: cleanName,
    savedAt: new Date().toISOString(),
    params: { ...params },
    summary: { ...summary }
  };
  const next = [item, ...existing].slice(0, MAX_SCENARIOS);
  const st = resolveStorage(storage);
  if (st) {
    try {
      st.setItem(SCENARIOS_KEY, JSON.stringify(next));
    } catch {
      // Ignore quota / private browsing errors
    }
  }
  return next;
}

export function deleteScenario(id, storage = null) {
  const next = loadSavedScenarios(storage).filter((s) => s.id !== id);
  const st = resolveStorage(storage);
  if (st) {
    try {
      st.setItem(SCENARIOS_KEY, JSON.stringify(next));
    } catch {
      // Ignore storage errors
    }
  }
  return next;
}
