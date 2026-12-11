import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { buildDatasetRows } from '../../src/data/generator.js';
import { BALANCE_PARAMS, DATASETS_META, DEFAULT_REGIONS, DEFAULT_SEGMENTS, DUPONT_PARAMS, MONTHS_SHORT } from '../../src/data/datasets-meta.js';
import {
  aggregateColumnar,
  createEmptyColumnar,
  extractRow,
  filterIndices,
  getAllIndices,
  getDistinctValues,
  groupByColumnar,
  hydrateColumnar,
  serializeColumnar,
  subsetIndicesByValues,
  toColumnar
} from '../../src/data/columnar.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const genFixture = JSON.parse(
  fs.readFileSync(path.join(__dirname, '..', 'fixtures', 'generator.json'), 'utf8')
);

function relClose(a, b, tol = 1e-6) {
  const denom = Math.max(1, Math.abs(b));
  return Math.abs(a - b) / denom <= tol;
}

test('datasets metadata and generator match Python offline fixture within 1e-6', () => {
  assert.equal(MONTHS_SHORT.length, 12);
  assert.equal(DEFAULT_REGIONS.length, 4);
  assert.equal(DEFAULT_SEGMENTS.length, 3);
  assert.ok(DATASETS_META.RETAIL_OMNI.units.length === 6);

  assert.ok(BALANCE_PARAMS['Grocery & Perecederos'].dso === 3);
  assert.ok(DUPONT_PARAMS.taxRate === 0.24);

  const rows = buildDatasetRows('WALMART_WMT', 20261121);
  assert.equal(rows.length, 2592);
  assert.equal(rows[0].ym, '2023-02');
  assert.equal(rows[0].year, 'FY2024');
  assert.equal(rows[0].quarter, 'Q1');
  assert.equal(rows[0].calYear, '2023');
  assert.equal(rows[0].calQuarter, 'Q1');
  assert.equal(rows[rows.length - 1].ym, '2026-01');
  assert.equal(rows[rows.length - 1].year, 'FY2026');
  assert.equal(rows[rows.length - 1].quarter, 'Q4');

  const col = toColumnar(rows);
  const agg = aggregateColumnar(col);
  const expected = genFixture.WALMART_WMT_20261121.total;

  for (const k of [
    'revReal', 'revBudget', 'cogsReal', 'opexReal', 'ebitdaReal', 'fcfReal', 'qty', 'qtyBgt',
    'revGrossBudget', 'discountBudget', 'mktBudget', 'sgaBudget', 'arBal', 'invBal', 'apBal'
  ]) {
    assert.ok(relClose(agg[k], expected[k], 1e-6), `Mismatch on ${k}: ${agg[k]} vs ${expected[k]}`);
  }

  const byUnit = groupByColumnar(col, null, 'unit');
  for (const u of byUnit) {
    assert.ok(relClose(u.revReal, genFixture.WALMART_WMT_20261121.byUnit[u.key].revReal, 1e-6));
  }

  const byReg = groupByColumnar(col, null, 'region');
  for (const r of byReg) {
    assert.ok(relClose(r.ebitdaReal, genFixture.WALMART_WMT_20261121.byRegion[r.key].ebitdaReal, 1e-6));
  }

  const byMo = groupByColumnar(col, null, 'ym');
  for (const m of byMo) {
    assert.ok(relClose(m.revReal, genFixture.WALMART_WMT_20261121.byMonth[m.key].revReal, 1e-6));
  }

  const clubRows = buildDatasetRows('RETAIL_CLUB', 12345);
  const clubCol = toColumnar(clubRows);
  assert.ok(relClose(aggregateColumnar(clubCol).revReal, genFixture.RETAIL_CLUB_12345.total.revReal, 1e-6));

  // Fallback on unknown dataset key
  assert.equal(buildDatasetRows('UNKNOWN_KEY', 20261121).length, 2592);
});

test('columnar storage supports empty tables, serialize/hydrate, extractRow, distinct values and filter edge cases', () => {
  const empty = createEmptyColumnar();
  assert.equal(empty.length, 0);
  assert.equal(aggregateColumnar(empty).n, 0);
  assert.equal(filterIndices(empty, { year: '2025' }).length, 0);
  assert.deepEqual(groupByColumnar(empty, null, 'unit'), []);
  assert.deepEqual(getDistinctValues(empty, 'unit'), []);
  assert.equal(toColumnar([]).length, 0);
  assert.equal(hydrateColumnar(null).length, 0);

  const rows = buildDatasetRows('WALMART_WMT', 20261121);
  const col = toColumnar(rows);
  const rehydrated = hydrateColumnar(serializeColumnar(col));

  assert.equal(rehydrated.length, 2592);
  const allA = getAllIndices(rehydrated);
  const allB = getAllIndices(rehydrated);
  assert.equal(allA.length, 2592);
  assert.strictEqual(allA, allB);
  assert.equal(getDistinctValues(rehydrated, 'year').length, 3);
  assert.deepEqual(extractRow(rehydrated, 0).ym, rows[0].ym);
  assert.ok(relClose(extractRow(rehydrated, 100).revReal, rows[100].revReal, 1e-12));

  // Fiscal filter FY2025 (feb-2024..ene-2025 => 864 rows) vs Calendar 2024 (ene-2024..dic-2024 => 864 rows)
  const idxFy25 = filterIndices(rehydrated, { year: 'FY2025', quarter: 'ALL', region: 'ALL', segment: 'ALL', unit: 'ALL' }, null, { calendar: 'fiscal' });
  assert.equal(idxFy25.length, 864);
  assert.equal(idxFy25.buffer.byteLength, 864 * 4);

  const idxCal24 = filterIndices(rehydrated, { year: '2024', quarter: 'Q1', region: 'ALL', segment: 'ALL', unit: 'ALL' }, null, { calendar: 'calendar' });
  assert.equal(idxCal24.length, 216);
  assert.equal(extractRow(rehydrated, idxCal24[0]).ym, '2024-01');

  // Filter with ignoreKey='unit'
  const idxIgnoreUnit = filterIndices(rehydrated, { year: 'FY2025', unit: 'NonExistentUnit' }, 'unit', { calendar: 'fiscal' });
  assert.equal(idxIgnoreUnit.length, 864);

  // Filter with unknown value
  const idxNone = filterIndices(rehydrated, { year: '1999' });
  assert.equal(idxNone.length, 0);
  assert.equal(aggregateColumnar(rehydrated, idxNone).n, 0);

  // GroupBy on subset indices and invalid key
  assert.equal(groupByColumnar(rehydrated, idxFy25, 'quarter').length, 4);
  assert.deepEqual(groupByColumnar(rehydrated, idxFy25, 'invalidCol'), []);

  // subsetIndicesByValues matches filterIndices(unit) and handles null/unknown/empty cases
  const units = getDistinctValues(rehydrated, 'unit');
  const firstUnit = units[0];
  const byFilter = filterIndices(rehydrated, { year: 'ALL', quarter: 'ALL', region: 'ALL', segment: 'ALL', unit: firstUnit });
  const bySubset = subsetIndicesByValues(rehydrated, null, 'unit', [firstUnit]);
  assert.equal(bySubset.length, byFilter.length);
  const twoUnits = subsetIndicesByValues(rehydrated, idxFy25, 'unit', units.slice(0, 2));
  assert.equal(twoUnits.length, Math.round((idxFy25.length / units.length) * 2));
  assert.equal(subsetIndicesByValues(rehydrated, null, 'unknownCol', [firstUnit]).length, 0);
  assert.equal(subsetIndicesByValues(rehydrated, null, 'unit', []).length, 0);
  assert.equal(subsetIndicesByValues(empty, null, 'unit', [firstUnit]).length, 0);
});
