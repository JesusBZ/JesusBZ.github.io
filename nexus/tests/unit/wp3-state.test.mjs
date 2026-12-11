import test from 'node:test';
import assert from 'node:assert/strict';

import { loadPrefs, resolveTheme, savePrefs, validatePrefs } from '../../src/core/prefs.js';
import { decodeHash, encodeStateToHash, mergeBootConfig } from '../../src/core/urlState.js';
import { deleteView, listViews, saveView } from '../../src/core/savedViews.js';
import { countActiveSettings } from '../../src/core/activeSettings.js';
import { createInitialState } from '../../src/core/store.js';
import { buildDatasetRows } from '../../src/data/generator.js';
import { toColumnar } from '../../src/data/columnar.js';

function makeMockStorage() {
  const m = new Map();
  return {
    getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => m.set(k, String(v))
  };
}

test('WP3 prefs validation, persistence and auto theme resolution work cleanly', () => {
  const st = makeMockStorage();
  const def = loadPrefs(st);
  assert.equal(def.theme, 'dark');
  assert.equal(def.palette, 'brand');
  assert.deepEqual(def.thresholds, { green: 0, amber: -3 });

  const invalid = validatePrefs({ theme: 'neon', lang: 'fr', palette: 'x', thresholds: { green: 2, amber: 10 } });
  assert.equal(invalid.theme, 'dark');
  assert.equal(invalid.lang, 'es');
  assert.equal(invalid.thresholds.green, 2);
  assert.equal(invalid.thresholds.amber, 2); // clamped to <= green
  assert.equal(validatePrefs({ thresholds: { green: 2, amber: 'bad' } }).thresholds.amber, -3);

  const corrupt = { getItem: () => '{bad json', setItem: () => { throw new Error('quota'); } };
  assert.equal(loadPrefs(corrupt).theme, 'dark');
  savePrefs({ theme: 'light' }, corrupt);

  savePrefs({ theme: 'auto', lang: 'en', palette: 'cvd', thresholds: { green: 1, amber: -5 } }, st);
  const loaded = loadPrefs(st);
  assert.equal(loaded.theme, 'auto');
  assert.equal(loaded.lang, 'en');
  assert.equal(loaded.palette, 'cvd');

  assert.equal(resolveTheme('light'), 'light');
  assert.equal(resolveTheme('dark'), 'dark');
  assert.equal(resolveTheme('auto', () => ({ matches: true })), 'light');
  assert.equal(resolveTheme('auto', () => ({ matches: false })), 'dark');
});

test('WP3 urlState round-trip, validation clamps, precedence (defaults < prefs < hash < ?seed=) and non-seed key', () => {
  const base = createInitialState();
  assert.equal(encodeStateToHash(base), '');

  const modified = createInitialState({
    activeTab: 'view-whatif',
    calendar: 'calendar',
    lang: 'en',
    themePref: 'auto',
    palette: 'cvd',
    filters: { year: '2025', quarter: 'Q3', region: 'ALL', segment: 'ALL', unit: 'ALL' },
    lab: { metric: 'ebitdaReal', horizon: 18, ci: 0.90, zThresh: 2.1 },
    forecastModel: 'mul',
    bootSeed: 12345,
    regModel: 'multi',
    whatIf: { dQ: 12, dP: 3.5, elast: -0.5, dCogs: -2.5, dOpex: -2, wacc: 8.5 },
    dcf: { tax: 26, capex: 3.0, da: 2.5, g5: 5, gTerm: 2.5 },
    mcIterations: 10000,
    mcSeed: 55555,
    mcDist: 'lognorm',
    mcSampling: 'lhs',
    mcCorr: 'stress'
  });
  modified.pivot.search = 'Grocery';

  const hash = encodeStateToHash(modified);
  assert.ok(hash.startsWith('#'));
  assert.equal(hash.includes('seed='), false);

  const { patch } = decodeHash(hash);
  assert.equal(patch.activeTab, 'view-whatif');
  assert.equal(patch.calendar, 'calendar');
  assert.equal(patch.lang, 'en');
  assert.equal(patch.whatIf.dQ, 12);
  assert.equal(patch.mcSampling, 'lhs');

  // Clamping & invalid drops
  const bad = decodeHash('#tab=hack&dq=999&w=1&ms=abc&pg=invalid');
  assert.equal(bad.patch.activeTab, undefined);
  assert.equal(bad.patch.whatIf.dQ, 40);
  assert.equal(bad.patch.whatIf.wacc, 5);
  assert.equal(bad.patch.mcSeed, undefined);

  // Precedence defaults < prefs < hash < ?seed= + filter validation against table
  const wmtCol = toColumnar(buildDatasetRows('WALMART_WMT', 20261121));
  const booted = mergeBootConfig({
    prefs: { theme: 'light', lang: 'es', palette: 'cvd', thresholds: { green: 2, amber: -4 } },
    hash: '#lang=en&cal=calendar&y=2025&r=NoExiste',
    urlSeed: 777,
    table: wmtCol
  });
  assert.equal(booted.lang, 'en'); // hash overrides prefs
  assert.equal(booted.themePref, 'light'); // from prefs
  assert.equal(booted.palette, 'cvd'); // from prefs
  assert.equal(booted.seed, 777); // from ?seed=
  assert.equal(booted.filters.year, '2025'); // exists in calYear
  assert.equal(booted.filters.region, 'ALL'); // unknown dropped to ALL
});

test('WP3 savedViews cap at 12 and activeSettings counts global + perTab cleanly', () => {
  const st = makeMockStorage();
  for (let i = 1; i <= 15; i += 1) {
    saveView(`Vista ${i}`, `#q=Q${(i % 4) + 1}`, st);
  }
  const views = listViews(st);
  assert.equal(views.length, 12);
  assert.equal(views[0].name, 'Vista 15');
  // Overwrite by same name keeps max 12
  saveView('Vista 15', '#tab=view-pnl', st);
  assert.equal(listViews(st).length, 12);
  assert.equal(listViews(st)[0].hash, '#tab=view-pnl');
  deleteView(views[1].id, st);
  assert.equal(listViews(st).length, 11);

  const s = createInitialState({
    filters: { year: 'FY2025', quarter: 'ALL', region: 'ALL', segment: 'ALL', unit: 'Grocery & Perecederos' },
    forecastModel: 'mul',
    regModel: 'multi',
    mcIterations: 10000,
    pivot: { groupBy: 'region', search: 'US' }
  });
  const counts = countActiveSettings(s);
  assert.equal(counts.global, 2);
  assert.equal(counts.perTab.analytics, 2);
  assert.equal(counts.perTab.whatif, 1);
  assert.equal(counts.perTab.explorer, 2);
});
