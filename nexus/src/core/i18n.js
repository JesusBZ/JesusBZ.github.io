import { EN } from './i18n-en.js';

let currentLang = 'es';

export function setLang(lang) {
  currentLang = lang === 'en' ? 'en' : 'es';
  return currentLang;
}

export function getLang() {
  return currentLang;
}

export function getLocale() {
  return currentLang === 'en' ? 'en-US' : 'es-MX';
}

export function t(key, esText, vars = null) {
  let out = currentLang === 'en' && Object.prototype.hasOwnProperty.call(EN, key)
    ? EN[key]
    : esText;
  if (vars && typeof out === 'string') {
    for (const [k, v] of Object.entries(vars)) {
      out = out.replaceAll(`{${k}}`, String(v ?? ''));
    }
  }
  return out;
}

export function applyI18n(root = typeof document !== 'undefined' ? document : null) {
  if (typeof document !== 'undefined' && document.documentElement) {
    document.documentElement.lang = currentLang;
  }
  if (!root || typeof root.querySelectorAll !== 'function') return;

  const nodes = root.querySelectorAll('[data-i18n]');
  for (let i = 0; i < nodes.length; i += 1) {
    const el = nodes[i];
    const key = el.getAttribute('data-i18n');
    if (!key) continue;
    let esSrc = el.getAttribute('data-i18n-es');
    if (esSrc === null) {
      esSrc = el.textContent;
      el.setAttribute('data-i18n-es', esSrc);
    }
    el.textContent = t(key, esSrc);
  }

  const attrNodes = root.querySelectorAll('[data-i18n-attr]');
  for (let i = 0; i < attrNodes.length; i += 1) {
    const el = attrNodes[i];
    const spec = el.getAttribute('data-i18n-attr');
    if (!spec) continue;
    const pairs = spec.split(';');
    for (let j = 0; j < pairs.length; j += 1) {
      const part = pairs[j].trim();
      if (!part) continue;
      const sep = part.indexOf(':');
      if (sep <= 0) continue;
      const attr = part.slice(0, sep).trim();
      const key = part.slice(sep + 1).trim();
      if (!attr || !key) continue;
      const cacheAttr = `data-i18n-es-${attr}`;
      let esVal = el.getAttribute(cacheAttr);
      if (esVal === null) {
        esVal = el.getAttribute(attr) || '';
        el.setAttribute(cacheAttr, esVal);
      }
      el.setAttribute(attr, t(key, esVal));
    }
  }
}
