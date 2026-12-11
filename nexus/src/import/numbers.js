export function detectDecimalMode(samples = []) {
  let commaScore = 0;
  let dotScore = 0;

  for (let i = 0; i < samples.length; i += 1) {
    const raw = samples[i];
    if (raw == null || typeof raw === 'number') continue;
    const s = String(raw).trim();
    if (!s) continue;

    if (/\.\d{3}(?:,\d{1,4})/.test(s) || /^-?[\d.]+,\d{1,2}%?$/.test(s)) {
      commaScore += 2;
    } else if (/,\d{3}(?:\.\d{1,4})/.test(s) || /^-?[\d,]+\.\d{1,2}%?$/.test(s)) {
      dotScore += 2;
    } else if (/,\d{1,2}$/.test(s) && !/\./.test(s)) {
      commaScore += 1;
    } else if (/\.\d{1,2}$/.test(s) && !/,/.test(s)) {
      dotScore += 1;
    }
  }

  return commaScore > dotScore ? 'comma' : 'dot';
}

export function parseLocaleNumber(raw, mode = 'auto') {
  if (typeof raw === 'number') {
    return Number.isFinite(raw) ? raw : NaN;
  }
  if (raw == null) return NaN;

  let s = String(raw).trim();
  if (!s) return NaN;

  // Accounting parentheses indicate negative value: ($1,234.50) -> -1234.50
  let sign = 1;
  if (s.startsWith('(') && s.endsWith(')')) {
    sign = -1;
    s = s.slice(1, -1).trim();
  }

  // Strip currency signs, spaces, NBSP, thin spaces, percent signs
  s = s.replace(/[$€£¥%\u00A0\u202F\s]/g, '');
  if (!s) return NaN;

  // Handle unicode minus U+2212 or en-dash U+2013
  s = s.replace(/[\u2212\u2013]/g, '-');
  if (s.startsWith('-')) {
    sign *= -1;
    s = s.slice(1);
  } else if (s.startsWith('+')) {
    s = s.slice(1);
  }
  if (!s || /[^0-9.,eE+-]/.test(s)) {
    return NaN;
  }

  const hasComma = s.includes(',');
  const hasDot = s.includes('.');

  let resolvedMode = mode;
  if (resolvedMode === 'auto') {
    if (hasComma && hasDot) {
      resolvedMode = s.lastIndexOf(',') > s.lastIndexOf('.') ? 'comma' : 'dot';
    } else if (hasComma) {
      if (/^\d{1,3}(,\d{3})+$/.test(s) || (s.match(/,/g) || []).length > 1) {
        resolvedMode = 'dot';
      } else {
        resolvedMode = 'comma';
      }
    } else if (hasDot) {
      if (/^\d{1,3}(\.\d{3})+$/.test(s) || (s.match(/\./g) || []).length > 1) {
        resolvedMode = 'comma';
      } else {
        resolvedMode = 'dot';
      }
    } else {
      resolvedMode = 'dot';
    }
  }

  let normalized;
  if (resolvedMode === 'comma') {
    if ((s.match(/,/g) || []).length > 1) return NaN;
    normalized = s.replace(/\./g, '').replace(',', '.');
  } else {
    if ((s.match(/\./g) || []).length > 1) return NaN;
    normalized = s.replace(/,/g, '');
  }

  if (!/^\d+(\.\d+)?([eE][+-]?\d+)?$/.test(normalized)) {
    return NaN;
  }

  const parsed = Number(normalized);
  return Number.isFinite(parsed) ? sign * parsed : NaN;
}
