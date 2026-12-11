import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { buildDatasetRows } from '../../src/data/generator.js';
import { filterIndices, toColumnar } from '../../src/data/columnar.js';
import { computeZMadSeries, median, olsRegression, pearson } from '../../src/calc/stats.js';
import { computeGlobalKpis, computeUnitTableSummary } from '../../src/calc/kpis.js';
import { computePnlVariance } from '../../src/calc/variance.js';
import { computeAnalyticsSuite } from '../../src/calc/forecast-legacy.js';
import { aggregateHistogram, computeTornadoLevers, evalScenario, runMonteCarloLegacy } from '../../src/calc/scenario.js';
import { computePivot } from '../../src/calc/pivot.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const loadFix = (name) => JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'fixtures', name), 'utf8'));

const statsFix = loadFix('stats.json');
const hwFix = loadFix('hw_legacy.json');
const scenFix = loadFix('scenario.json');
const mcFix = loadFix('mc_reference.json');

function relClose(a, b, tol = 1e-6) {
  const denom = Math.max(1, Math.abs(b));
  return Math.abs(a - b) / denom <= tol;
}

const wmtCol = toColumnar(buildDatasetRows('WALMART_WMT', 20261121));

test('stats helpers match scipy/numpy fixtures including edge cases', () => {
  assert.equal(median([]), 0);
  assert.equal(median([3, 1, 2]), 2);
  assert.equal(median([4, 1, 2, 3]), 2.5);
  assert.deepEqual(computeZMadSeries([]), []);
  assert.equal(pearson([], []), 0);
  assert.equal(pearson([1, 1, 1], [2, 2, 2]), 0);
  assert.equal(olsRegression([], []).slope, 0);

  assert.ok(relClose(median(statsFix.moRev), statsFix.medianRev, 1e-9));
  const zm = computeZMadSeries(statsFix.moRev);
  for (let i = 0; i < zm.length; i += 1) {
    assert.ok(Math.abs(zm[i] - statsFix.zmadRev[i]) <= 1e-9);
  }

  const zmConst = computeZMadSeries(statsFix.constArr);
  for (let i = 0; i < zmConst.length; i += 1) {
    assert.ok(Math.abs(zmConst[i] - statsFix.zmadConst[i]) <= 1e-9);
  }

  assert.equal(pearson(statsFix.moRev, statsFix.moQty), statsFix.pearsonRevQty);
  const ols = olsRegression(statsFix.moRev, statsFix.moEbitda);
  assert.ok(relClose(ols.slope, statsFix.ols.slope, 1e-9));
  assert.ok(relClose(ols.intercept, statsFix.ols.intercept, 1e-6));
  assert.equal(ols.rOls, statsFix.ols.rRounded);
});

test('KPIs, BI unit table summary, and 4-level P&L variance match exact math', () => {
  const kpis = computeGlobalKpis(wmtCol, null, 2.1);
  assert.equal(kpis.hhi, 2026);
  assert.equal(kpis.anomalies, 1);

  const byUnit = kpis.agg ? computeUnitTableSummary(
    computePivot(wmtCol, null, { groupBy: 'unit' }).rows,
    kpis.agg,
    'key',
    true
  ) : null;
  assert.equal(byUnit.rows.length, 6);
  assert.ok(relClose(byUnit.totalDQ + byUnit.totalDP, kpis.gapRev, 1e-6));

  const pnl = computePnlVariance(wmtCol, null);
  assert.equal(pnl.waterfall.length, 9);
  assert.equal(pnl.bridge.length, 6);
  assert.equal(pnl.rows.length, 10);
  assert.ok(Math.abs(pnl.agg.ebitdaBudget + pnl.dVol + pnl.dPrice + pnl.dCogs + pnl.dOpex - pnl.agg.ebitdaReal) < 1e-4);
});

test('Holt-Winters legacy analytics matches Python fixture for n>=24, n<24, and insufficient data', () => {
  const res36 = computeAnalyticsSuite(wmtCol, null, { metric: 'revReal', horizon: 12, ci: 0.95, zThresh: 2.1 });
  assert.equal(res36.insufficient, false);
  assert.ok(relClose(res36.rmse, hwFix.hw36.rmse, 1e-6));
  assert.ok(relClose(res36.mape, hwFix.hw36.mape, 1e-6));
  assert.ok(relClose(res36.r2, hwFix.hw36.r2, 1e-6));
  for (let i = 0; i < 12; i += 1) {
    assert.ok(relClose(res36.yFutMid[i + 1], hwFix.hw36.fcVals[i], 1e-6));
    assert.ok(relClose(res36.yFutUp[i + 1], hwFix.hw36.up[i], 1e-6));
    assert.ok(relClose(res36.yFutLo[i + 1], hwFix.hw36.lo[i], 1e-6));
  }

  // n = 12 branch (< 24)
  const idx2024 = filterIndices(wmtCol, { year: '2024' });
  const res12 = computeAnalyticsSuite(wmtCol, idx2024, { metric: 'revReal', horizon: 6, ci: 0.80, zThresh: 2.1 });
  assert.equal(res12.insufficient, false);
  assert.ok(relClose(res12.rmse, hwFix.hw12.rmse, 1e-6));
  assert.ok(relClose(res12.yFutMid[1], hwFix.hw12.fcVals[0], 1e-6));

  // Insufficient (< 4 months: year=2025 & quarter=Q1 => 3 months)
  const idxQ1 = filterIndices(wmtCol, { year: '2025', quarter: 'Q1' });
  const resInsuff = computeAnalyticsSuite(wmtCol, idxQ1, {});
  assert.equal(resInsuff.insufficient, true);
  assert.equal(resInsuff.count, 3);
});

test('evalScenario, Tornado and Monte Carlo match Python exact reference and numpy 200k ±2 SE', () => {
  const baseAgg = scenFix.baseAgg;
  const cases = [
    ['base', 0, 0, -0.65, 0, 0, 7.5],
    ['bull', 0.12, 0.035, -0.50, -0.025, -0.02, 7.0],
    ['stress', -0.08, -0.025, -0.95, 0.045, 0.04, 9.5],
    ['clampFloor', -0.95, -0.95, -0.50, 0.10, 0.10, 1.0]
  ];
  for (const [name, dQ, dP, el, dC, dO, wacc] of cases) {
    const out = evalScenario(baseAgg, dQ, dP, el, dC, dO, wacc, 36);
    assert.ok(relClose(out.rev, scenFix.cases[name].rev, 1e-6));
    assert.ok(relClose(out.ebitda, scenFix.cases[name].ebitda, 1e-6));
    assert.ok(relClose(out.npv5y, scenFix.cases[name].npv5y, 1e-6));
  }

  const levers = computeTornadoLevers(baseAgg, { dQ: 0, dP: 0, elast: -0.65, dCogs: 0, dOpex: 0, wacc: 7.5 }, 36, baseAgg.ebitdaReal);
  assert.equal(levers.length, 4);

  let progEvents = 0;
  const mc = runMonteCarloLegacy(
    baseAgg,
    { dQ: 0, dP: 0, elast: -0.65, dCogs: 0, dOpex: 0, wacc: 7.5 },
    36,
    {
      iterations: 2000,
      mcSeed: 987654,
      progressStep: 500,
      onProgress: () => { progEvents += 1; }
    }
  );

  assert.equal(progEvents, 4);
  assert.ok(mc.elapsedMs >= 0);
  assert.equal(mc.bins.length, 38);
  assert.ok(relClose(mc.p05, mcFix.exact_987654_2000.p05, 1e-6));
  assert.ok(relClose(mc.cvar95, mcFix.exact_987654_2000.cvar95, 1e-6));
  assert.ok(relClose(mc.p50, mcFix.exact_987654_2000.p50, 1e-6));
  assert.ok(relClose(mc.probBeat, mcFix.exact_987654_2000.probBeat, 1e-6));

  // Verify against independent 200k-sample numpy reference within ±2 standard errors
  const ref = mcFix.numpy_200k_reference;
  assert.ok(Math.abs(mc.p50 - ref.p50) <= 2 * ref.seP50At2000);

  // Histogram edge case: empty and zero-span
  assert.deepEqual(aggregateHistogram([]), []);
  const flatBins = aggregateHistogram(new Float64Array([100, 100, 100]), 10);
  assert.equal(flatBins.length, 1);
  assert.equal(flatBins[0].count, 3);
});

test('pivot computation handles grouping, search filtering, sorting and Pareto 80/20', () => {
  const res = computePivot(wmtCol, null, { groupBy: 'unit', sortCol: 'key', sortAsc: true });
  assert.equal(res.rows.length, 6);
  const top80Count = res.rows.filter((r) => r.isTop80).length;
  assert.ok(top80Count >= 2);

  const filtered = computePivot(wmtCol, null, { groupBy: 'unit', search: 'grocery', sortCol: 'revReal', sortAsc: false });
  assert.equal(filtered.rows.length, 1);
  assert.ok(filtered.rows[0].key.includes('Grocery'));
});
