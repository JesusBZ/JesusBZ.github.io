import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { buildDatasetRows } from '../../src/data/generator.js';
import { filterIndices, toColumnar } from '../../src/data/columnar.js';
import { computeZMadSeries } from '../../src/calc/anomalies.js';
import { median, olsRegression, pearson } from '../../src/calc/stats/basic.js';
import { computeGlobalKpis, computeUnitTableSummary } from '../../src/calc/kpis.js';
import { computePnlVariance } from '../../src/calc/variance.js';
import { computeAnalyticsSuite } from '../../src/calc/forecast/suite.js';
import { aggregateHistogram, computeTornadoLevers, evalScenario } from '../../src/calc/scenario.js';
import { runMonteCarlo } from '../../src/calc/montecarlo/run.js';
import { computePivot } from '../../src/calc/pivot.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const loadFix = (name) => JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'fixtures', name), 'utf8'));

const statsFix = loadFix('stats.json');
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

  assert.ok(Math.abs(pearson(statsFix.moRev, statsFix.moQty) - statsFix.pearsonRevQtyRaw) <= 1e-12);
  const ols = olsRegression(statsFix.moRev, statsFix.moEbitda);
  assert.ok(relClose(ols.slope, statsFix.ols.slope, 1e-9));
  assert.ok(relClose(ols.intercept, statsFix.ols.intercept, 1e-6));
  assert.ok(Math.abs(ols.rOls - statsFix.ols.rRaw) <= 1e-12);
});

test('KPIs and BI unit table summary aggregate fiscal v2 data cleanly', () => {
  const kpis = computeGlobalKpis(wmtCol, null, 2.1);
  assert.ok(kpis.hhi > 1500 && kpis.hhi < 2500);
  assert.ok(kpis.byMonth.length === 36);

  const byUnit = kpis.agg ? computeUnitTableSummary(
    computePivot(wmtCol, null, { groupBy: 'unit' }).rows,
    kpis.agg,
    'key',
    true
  ) : null;
  assert.equal(byUnit.rows.length, 6);
  assert.ok(relClose(byUnit.totalDQ + byUnit.totalDMix + byUnit.totalDP, kpis.gapRev, 1e-6));

  const pnl = computePnlVariance(wmtCol, null);
  assert.equal(pnl.waterfall.length, 9);
  assert.equal(pnl.bridge.length, 7);
  assert.equal(pnl.pvmWaterfall.length, 5);
  assert.equal(pnl.rows.length, 10);
  assert.ok(relClose(
    pnl.agg.ebitdaBudget + pnl.cmVol + pnl.cmMix + pnl.cmPrice + pnl.cmCost + pnl.dOpex,
    pnl.agg.ebitdaReal,
    1e-6
  ));
});

test('forecast suite handles insufficient (<4) and damped (<24) series cleanly', () => {
  const idxFy24 = filterIndices(wmtCol, { year: 'FY2024' });
  const res12 = computeAnalyticsSuite(wmtCol, idxFy24, { metric: 'revReal', horizon: 6, ci: 0.80, zThresh: 2.1 });
  assert.equal(res12.insufficient, false);
  assert.equal(res12.xHist.length, 12);

  const idxQ1 = filterIndices(wmtCol, { year: 'FY2025', quarter: 'Q1' });
  const resInsuff = computeAnalyticsSuite(wmtCol, idxQ1, {});
  assert.equal(resInsuff.insufficient, true);
  assert.equal(resInsuff.count, 3);
});

test('evalScenario, Tornado and Monte Carlo match Python reference and numpy 200k ±2 SE', () => {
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
  const mc = runMonteCarlo(
    baseAgg,
    { dQ: 0, dP: 0, elast: -0.65, dCogs: 0, dOpex: 0, wacc: 7.5 },
    36,
    {
      iterations: 2000,
      mcSeed: 987654,
      dist: 'truncnorm',
      sampling: 'mc',
      corr: 'base',
      progressStep: 500,
      onProgress: () => { progEvents += 1; }
    }
  );

  assert.equal(progEvents, 4);
  assert.ok(mc.elapsedMs >= 0);
  assert.equal(mc.bins.length, 38);

  const ref = mcFix.numpy_200k_reference;
  assert.ok(Math.abs(mc.p50 - ref.p50) <= 2 * ref.seP50At2000);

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
