import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { buildDatasetRows } from '../../src/data/generator.js';
import { aggregateColumnar, filterIndices, toColumnar } from '../../src/data/columnar.js';
import { computeWorkingCapital } from '../../src/calc/liquidity.js';
import { computeDcf } from '../../src/calc/valuation.js';
import { computeDupont } from '../../src/calc/dupont.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const valFix = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'fixtures', 'valuation.json'), 'utf8'));

function relClose(a, b, tol = 1e-6) {
  return Math.abs(a - b) / Math.max(1, Math.abs(b)) <= tol;
}

const wmtCol = toColumnar(buildDatasetRows('WALMART_WMT', 20261121));

test('WP7 computeWorkingCapital, computeDcf and computeDupont match Python fixtures and accounting identities', () => {
  const fullAgg = aggregateColumnar(wmtCol, null);
  const fullWc = computeWorkingCapital(wmtCol, null);
  const fullDcf = computeDcf(fullAgg, fullWc.nMonths, { nwcDays: fullWc.ccc });
  const fullDp = computeDupont(fullAgg, fullWc.nMonths, fullWc);

  assert.equal(fullWc.nMonths, 36);
  assert.ok(fullWc.dso >= 3 && fullWc.dso <= 12);
  assert.ok(Math.abs(fullWc.ccc - (fullWc.dso + fullWc.dio - fullWc.dpo)) <= 1e-12);
  assert.ok(relClose(fullWc.dso, valFix.full.wc.dso, 1e-6));
  assert.ok(relClose(fullWc.dio, valFix.full.wc.dio, 1e-6));
  assert.ok(relClose(fullWc.dpo, valFix.full.wc.dpo, 1e-6));
  assert.ok(relClose(fullWc.ccc, valFix.full.wc.ccc, 1e-6));
  assert.ok(fullWc.prior !== null);
  assert.ok(relClose(fullWc.delta.ccc, valFix.full.wc.delta.ccc, 1e-6));

  assert.equal(fullDcf.invalid, false);
  assert.equal(fullDcf.years.length, 5);
  assert.ok(relClose(fullDcf.sumPvFcf, valFix.full.dcf.sumPvFcf, 1e-6));
  assert.ok(relClose(fullDcf.pvTv, valFix.full.dcf.pvTv, 1e-6));
  assert.ok(relClose(fullDcf.ev, valFix.full.dcf.ev, 1e-6));
  assert.ok(Math.abs(fullDcf.tvShare - valFix.full.dcf.tvShare) <= 1e-9);

  assert.equal(fullDp.invalid, false);
  assert.ok(Math.abs(fullDp.roe - fullDp.roeDirect) <= 1e-12);
  assert.ok(relClose(fullDp.assets, valFix.full.dupont.assets, 1e-6));
  assert.ok(relClose(fullDp.equity, valFix.full.dupont.equity, 1e-6));
  assert.ok(Math.abs(fullDp.netMargin - valFix.full.dupont.netMargin) <= 1e-9);
  assert.ok(Math.abs(fullDp.assetTurnover - valFix.full.dupont.assetTurnover) <= 1e-9);
  assert.ok(Math.abs(fullDp.equityMultiplier - valFix.full.dupont.equityMultiplier) <= 1e-9);
  assert.ok(Math.abs(fullDp.roe - valFix.full.dupont.roe) <= 1e-9);

  // Filtered FY2025 check (< 24 months => prior: null, exercises filtered aggregateColumnar)
  const idxFy25 = filterIndices(wmtCol, { year: 'FY2025' }, null, { calendar: 'fiscal' });
  const fy25Agg = aggregateColumnar(wmtCol, idxFy25);
  const fy25Wc = computeWorkingCapital(wmtCol, idxFy25);
  const fy25Dcf = computeDcf(fy25Agg, fy25Wc.nMonths, { nwcDays: fy25Wc.ccc });
  const fy25Dp = computeDupont(fy25Agg, fy25Wc.nMonths, fy25Wc);

  assert.equal(fy25Wc.nMonths, 12);
  assert.equal(fy25Wc.prior, null);
  assert.equal(fy25Wc.delta, null);
  assert.ok(relClose(fy25Dcf.ev, valFix.fy25.dcf.ev, 1e-6));
  assert.ok(Math.abs(fy25Dp.roe - fy25Dp.roeDirect) <= 1e-12);
  assert.ok(Math.abs(fy25Dp.roe - valFix.fy25.dupont.roe) <= 1e-9);

  // Guard edge cases (gTerm >= WACC, zero inputs, negative EBIT)
  const invalidDcf = computeDcf(fullAgg, 36, { wacc: 6.0, gTerm: 6.0 });
  assert.equal(invalidDcf.invalid, true);
  assert.ok(invalidDcf.warning.includes('WACC'));

  const negEbitDcf = computeDcf({ revReal: 1000, ebitdaReal: -100 }, 12, { nwcDays: 10 });
  assert.equal(negEbitDcf.invalid, false);
  assert.equal(negEbitDcf.years[0].nopat, negEbitDcf.years[0].ebit);

  assert.equal(computeDupont({ revReal: 0, ebitdaReal: 0 }, 12, {}).invalid, true);
  assert.equal(computeWorkingCapital(null, null).nMonths, 0);
  const negEqDp = computeDupont({ revReal: 100, ebitdaReal: -20 }, 12, { avgAr: 0, avgInv: 0, avgAp: 9999 });
  assert.equal(negEqDp.invalid, true);
});
