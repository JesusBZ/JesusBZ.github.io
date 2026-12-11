import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { applyI18n, getLang, getLocale, setLang, t } from '../../src/core/i18n.js';
import { EN } from '../../src/core/i18n-en.js';
import { fmtInt, fmtMoney, fmtNum, fmtPct } from '../../src/core/format.js';
import { insightsBi, insightsWhatIf } from '../../src/calc/insights.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const NEXUS_SRC = path.resolve(__dirname, '..', '..', 'src');
const HTML_PATH = path.resolve(__dirname, '..', '..', '..', 'FinancialDashboard.htm');

function walkJs(dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walkJs(full));
    else if (entry.name.endsWith('.js')) out.push(full);
  }
  return out;
}

test('WP2 i18n keys in src/**/*.js and FinancialDashboard.htm exist in EN dictionary and format matches across es-MX / en-US', () => {
  try {
    setLang('es');
    assert.equal(getLang(), 'es');
    assert.equal(getLocale(), 'es-MX');
    assert.equal(t('tab.bi', '1. Resumen BI'), '1. Resumen BI');
    assert.equal(t('missing.key', 'Hola {n}', { n: 5 }), 'Hola 5');

    const esMoney = fmtMoney(2_724_572_489, true);
    const esNum = fmtNum(40_970_000);
    const esPct = fmtPct(0.1244, true);
    const esInt = fmtInt(12345);
    const esK = fmtMoney(4560, true);

    setLang('en');
    assert.equal(getLang(), 'en');
    assert.equal(getLocale(), 'en-US');
    assert.equal(t('tab.bi', '1. Resumen BI'), '1. BI Summary');
    assert.equal(t('missing.key', 'Hola {n}', { n: 5 }), 'Hola 5');
    assert.equal(fmtMoney(2_724_572_489, true), esMoney);
    assert.equal(fmtNum(40_970_000), esNum);
    assert.equal(fmtPct(0.1244, true), esPct);
    assert.equal(fmtInt(12345), esInt);
    assert.equal(esK, '$4.6K');
    assert.equal(fmtMoney(-4560, true), '-$4.6K');

    // applyI18n mock DOM test
    const makeEl = (text, attrs = {}) => {
      const store = { ...attrs };
      return {
        textContent: text,
        getAttribute: (k) => (k in store ? store[k] : null),
        setAttribute: (k, v) => { store[k] = String(v); }
      };
    };
    const nText = makeEl('1. Resumen BI', { 'data-i18n': 'tab.bi' });
    const nAttr = makeEl('', { 'data-i18n-attr': 'placeholder:ex.pivSearchPh;title:btn.pdfTitle' });
    const fakeRoot = {
      querySelectorAll: (sel) => (sel === '[data-i18n]' ? [nText] : [nAttr])
    };
    applyI18n(fakeRoot);
    assert.equal(nText.textContent, '1. BI Summary');
    assert.equal(nAttr.getAttribute('placeholder'), 'Search category…');
    setLang('es');
    applyI18n(fakeRoot);
    assert.equal(nText.textContent, '1. Resumen BI');
    setLang('en');

    // English insights verification
    const biEn = insightsBi({ agg: { attainment: 1.02, ebitdaReal: 500, ebitdaMargin: 0.15 }, gapRev: 100, hhi: 1800, pctInControl: 1, anomalies: 0 }, null);
    assert.ok(biEn.length >= 3);
    assert.equal(biEn[0].text.includes('Cumplimiento'), false);
    assert.ok(biEn[0].text.includes('attainment'));

    const wiEn = insightsWhatIf(
      { ebitda: 500, margin: 0.12 },
      { probBeat: 0.6, nSim: 2000, p50: 510, converged: false, relHalfWidthPct: 1.8, var95: 40, cvar95: 55 },
      { breakeven: { breakevenRev: 900, safetyMarginPct: 0.25, dol: 2.1 } },
      { invalid: false, ev: 5000, tvShare: 0.72, wacc: 0.075 }
    );
    assert.equal(wiEn[0].text.includes('Presupuesto'), false);
    assert.ok(wiEn[0].text.includes('budget'));

    // Regex scan of src/**/*.js
    const jsFiles = walkJs(NEXUS_SRC);
    const reJs = /\bt\(\s*['"]([^'"]+)['"]/g;
    for (const file of jsFiles) {
      const content = fs.readFileSync(file, 'utf8');
      let m;
      while ((m = reJs.exec(content)) !== null) {
        const key = m[1];
        assert.ok(typeof EN[key] === 'string' && EN[key].length > 0, `Missing EN key "${key}" in ${path.relative(NEXUS_SRC, file)}`);
      }
    }

    // Regex scan of FinancialDashboard.htm
    if (fs.existsSync(HTML_PATH)) {
      const html = fs.readFileSync(HTML_PATH, 'utf8');
      const reHtml = /\bdata-i18n="([^"]+)"/g;
      const reAttr = /\bdata-i18n-attr="([^"]+)"/g;
      let m;
      while ((m = reHtml.exec(html)) !== null) {
        assert.ok(typeof EN[m[1]] === 'string' && EN[m[1]].length > 0, `Missing EN HTML key "${m[1]}"`);
      }
      while ((m = reAttr.exec(html)) !== null) {
        for (const pair of m[1].split(';')) {
          const idx = pair.indexOf(':');
          if (idx > 0) {
            const k = pair.slice(idx + 1).trim();
            assert.ok(typeof EN[k] === 'string' && EN[k].length > 0, `Missing EN HTML attr key "${k}"`);
          }
        }
      }
    }
  } finally {
    setLang('es');
  }
});
