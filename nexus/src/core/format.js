export const SHORT_UNIT_NAMES = {
  'Mercancía General & Hogar': 'Mercancía General',
  'Salud, Farmacia & Óptica': 'Salud & Farmacia',
  'Walmart eCommerce & Pickup': 'Walmart eCommerce',
  "Sam's Club (Mayorista)": "Sam's Club",
  'Walmart Connect & Marketplace': 'Walmart Connect'
};

export function esc(str) {
  return String(str == null ? '' : str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function fmtMoney(v, compact = false) {
  if (!isFinite(v)) return '$0';
  const sign = v < 0 ? '-' : '';
  const abs = Math.abs(v);
  if (compact) {
    if (abs >= 1e9) return sign + '$' + (abs / 1e9).toFixed(2) + 'B';
    if (abs >= 1e6) return sign + '$' + (abs / 1e6).toFixed(2) + 'M';
    if (abs >= 1e3) return sign + '$' + (abs / 1e3).toFixed(1) + 'k';
  }
  return sign + '$' + Math.round(abs).toLocaleString('en-US');
}

export function fmtNum(v) {
  if (!isFinite(v)) return '0';
  if (Math.abs(v) >= 1e9) return (v / 1e9).toFixed(2) + 'B';
  if (Math.abs(v) >= 1e6) return (v / 1e6).toFixed(2) + 'M';
  return Math.round(v).toLocaleString('en-US');
}

export function fmtPct(v, plus = false) {
  if (!isFinite(v)) return '0.0%';
  const p = (v * 100).toFixed(1) + '%';
  return (plus && v > 0) ? '+' + p : p;
}

export function shortUnitLabel(name) {
  if (SHORT_UNIT_NAMES[name]) return SHORT_UNIT_NAMES[name];
  const s = String(name || '');
  return s.length > 22 ? (s.slice(0, 20) + '...') : s;
}

export function csvSafeText(str) {
  let v = String(str == null ? '' : str).replace(/"/g, '""');
  if (/^[=+\-@\t\r]/.test(v)) v = "'" + v;
  return '"' + v + '"';
}
