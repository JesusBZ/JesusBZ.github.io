export const PREFS_KEY = 'nexus.prefs.v1';

export const DEFAULT_PREFS = {
  theme: 'dark',
  lang: 'es',
  palette: 'brand',
  thresholds: { green: 0, amber: -3 }
};

function resolveStorage(storage) {
  if (storage) return storage;
  if (typeof window !== 'undefined' && window.localStorage) return window.localStorage;
  return null;
}

export function validatePrefs(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const theme = ['dark', 'light', 'auto'].includes(src.theme) ? src.theme : DEFAULT_PREFS.theme;
  const lang = ['es', 'en'].includes(src.lang) ? src.lang : DEFAULT_PREFS.lang;
  const palette = ['brand', 'cvd'].includes(src.palette) ? src.palette : DEFAULT_PREFS.palette;
  const thrRaw = src.thresholds && typeof src.thresholds === 'object' ? src.thresholds : {};
  const gVal = Number(thrRaw.green);
  const aVal = Number(thrRaw.amber);
  const green = Number.isFinite(gVal) ? Math.max(-50, Math.min(100, gVal)) : DEFAULT_PREFS.thresholds.green;
  const amber = Number.isFinite(aVal) ? Math.max(-100, Math.min(green, aVal)) : Math.min(green, DEFAULT_PREFS.thresholds.amber);

  return {
    theme,
    lang,
    palette,
    thresholds: { green, amber }
  };
}

export function loadPrefs(storage = null) {
  const st = resolveStorage(storage);
  if (!st) return validatePrefs(DEFAULT_PREFS);
  try {
    const raw = st.getItem(PREFS_KEY);
    if (!raw) return validatePrefs(DEFAULT_PREFS);
    return validatePrefs(JSON.parse(raw));
  } catch {
    return validatePrefs(DEFAULT_PREFS);
  }
}

export function savePrefs(prefs, storage = null) {
  const clean = validatePrefs(prefs);
  const st = resolveStorage(storage);
  if (st) {
    try {
      st.setItem(PREFS_KEY, JSON.stringify(clean));
    } catch {
      // Ignore storage quota or private-mode errors
    }
  }
  return clean;
}

export function resolveTheme(pref = 'dark', matchMediaFn = typeof window !== 'undefined' && typeof window.matchMedia === 'function' ? window.matchMedia.bind(window) : null) {
  if (pref === 'light') return 'light';
  if (pref === 'auto' && matchMediaFn) {
    try {
      return matchMediaFn('(prefers-color-scheme: light)')?.matches ? 'light' : 'dark';
    } catch {
      return 'dark';
    }
  }
  return 'dark';
}
