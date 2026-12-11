import { getLocale } from './i18n.js';

export const SHORT_UNIT_NAMES = {
  'Mercancía General & Hogar': 'Mercancía General',
  'Salud, Farmacia & Óptica': 'Salud & Farmacia',
  'Walmart eCommerce & Pickup': 'Walmart eCommerce',
  "Sam's Club (Mayorista)": "Sam's Club",
  'Walmart Connect & Marketplace': 'Walmart Connect'
};

const nfCache = new Map();

function getNf(decimals = 0, useGrouping = true) {
  const loc = getLocale();
  const key = `${loc}|${decimals}|${useGrouping ? 1 : 0}`;
  let nf = nfCache.get(key);
  if (!nf) {
    nf = new Intl.NumberFormat(loc, {
      minimumFractionDigits: decimals,
      maximumFractionDigits: decimals,
      useGrouping
    });
    nfCache.set(key, nf);
  }
  return nf;
}

export function fmtInt(v) {
  if (!Number.isFinite(v)) return '0';
  return getNf(0, true).format(Math.round(v));
}

export function esc(str) {
  return String(str == null ? '' : str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function fmtMoney(v, compact = false) {
  if (!Number.isFinite(v)) return '$0';
  const sign = v < 0 ? '-' : '';
  const abs = Math.abs(v);
  if (compact) {
    if (abs >= 1e9) return `${sign}$${getNf(2, true).format(abs / 1e9)}B`;
    if (abs >= 1e6) return `${sign}$${getNf(2, true).format(abs / 1e6)}M`;
    if (abs >= 1e3) return `${sign}$${getNf(1, true).format(abs / 1e3)}K`;
  }
  return `${sign}$${getNf(0, true).format(Math.round(abs))}`;
}

export function fmtNum(v) {
  if (!Number.isFinite(v)) return '0';
  const sign = v < 0 ? '-' : '';
  const abs = Math.abs(v);
  if (abs >= 1e9) return `${sign}${getNf(2, true).format(abs / 1e9)}B`;
  if (abs >= 1e6) return `${sign}${getNf(2, true).format(abs / 1e6)}M`;
  return `${sign}${getNf(0, true).format(Math.round(abs))}`;
}

export function fmtPct(v, plus = false) {
  if (!Number.isFinite(v)) return '0.0%';
  const p = `${getNf(1, false).format(v * 100)}%`;
  return plus && v > 0 ? `+${p}` : p;
}

export function shortUnitLabel(name) {
  if (SHORT_UNIT_NAMES[name]) return SHORT_UNIT_NAMES[name];
  const s = String(name || '');
  return s.length > 22 ? `${s.slice(0, 20)}...` : s;
}

export function csvSafeText(str) {
  let v = String(str == null ? '' : str).replace(/"/g, '""');
  if (/^[=+\-@\t\r]/.test(v)) v = `'${v}`;
  return `"${v}"`;
}
