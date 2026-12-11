import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { transformUniformToMarginal } from '../../src/calc/montecarlo/dists.js';
import { applyCholesky, getCorrelationFactor, getCorrelationMatrix } from '../../src/calc/montecarlo/correlation.js';
import { runMonteCarlo } from '../../src/calc/montecarlo/run.js';
import { computeBreakevenAndDol, computeSpider, computeTwoWayHeatmap } from '../../src/calc/sensitivity.js';
import { deleteScenario, loadSavedScenarios, saveScenario } from '../../src/ui/scenarios.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const scenFix = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'fixtures', 'scenario.json'), 'utf8'));
const mcFix = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'fixtures', 'mc_reference.json'), 'utf8'));

function relClose(a, b, tol = 1e-6) {
  return Math.abs(a - b) / Math.max(1, Math.abs(b)) <= tol;
}

test('WP6 marginals match scipy truncnorm, lognorm and triang ppf within 1e-7', () => {
  const { u, mu, sigma, truncnorm, lognorm, triangular } = mcFix.distsScipy;
  for (let i = 0; i < u.length; i += 1) {
    assert.ok(Math.abs(transformUniformToMarginal(u[i], 'truncnorm', mu, sigma) - truncnorm[i]) <= 1e-7);
    assert.ok(Math.abs(transformUniformToMarginal(u[i], 'lognorm', mu, sigma) - lognorm[i]) <= 1e-7);
    assert.ok(Math.abs(transformUniformToMarginal(u[i], 'triangular', mu, sigma) - triangular[i]) <= 1e-10);
  }
  assert.equal(transformUniformToMarginal(0.5, 'truncnorm', 0.05, 0), 0.05);
});

test('WP6 Monte Carlo & LHS with Cholesky correlation match Python reference within 1e-6 and 200k copula SE', () => {
  const baseAgg = scenFix.baseAgg;
  const w = { dQ: 0, dP: 0, elast: -0.65, dCogs: 0, dOpex: 0, wacc: 7.5 };

  for (const sampling of ['mc', 'lhs']) {
    for (const dist of ['truncnorm', 'lognorm', 'triangular']) {
      const key = `${sampling}_${dist}_base`;
      const ref = mcFix.exactCombos[key];
      const res = runMonteCarlo(baseAgg, w, 36, {
        iterations: 2000,
        mcSeed: 987654,
        dist,
        sampling,
        corr: 'base'
      });

      assert.ok(relClose(res.mean, ref.mean, 1e-6), `${key}.mean`);
      assert.ok(relClose(res.p05, ref.p05, 1e-6), `${key}.p05`);
      assert.ok(relClose(res.p10, ref.p10, 1e-6), `${key}.p10`);
      assert.ok(relClose(res.p50, ref.p50, 1e-6), `${key}.p50`);
      assert.ok(relClose(res.p90, ref.p90, 1e-6), `${key}.p90`);
      assert.ok(relClose(res.var95, ref.var95, 1e-6), `${key}.var95`);
      assert.ok(relClose(res.cvar95, ref.cvar95, 1e-6), `${key}.cvar95`);
      assert.ok(Math.abs(res.probBeat - ref.probBeat) <= 1e-9, `${key}.probBeat`);
      assert.equal(res.cdfPoints.length, 200);
      assert.ok(res.convergence.length >= 4);
      assert.ok(res.relHalfWidthPct > 0 && res.relHalfWidthPct < 3.5);
    }
  }

  const res10k = runMonteCarlo(baseAgg, w, 36, {
    iterations: 10000,
    mcSeed: 987654,
    dist: 'truncnorm',
    sampling: 'lhs',
    corr: 'base'
  });
  assert.ok(res10k.relHalfWidthPct < 1.5);
  assert.ok(res10k.convergence[res10k.convergence.length - 1].se < res10k.convergence[0].se);

  // Stress correlation test & Gaussian copula check against 200k scipy reference
  const Lstress = getCorrelationFactor('stress');
  const zOut = applyCholesky(Lstress, [1, 0, 0, 0]);
  assert.equal(zOut[0], 1);
  assert.equal(getCorrelationMatrix('indep')[0][1], 0);

  const bigLhs = runMonteCarlo(baseAgg, w, 36, {
    iterations: 2000,
    mcSeed: 12345,
    dist: 'truncnorm',
    sampling: 'lhs',
    corr: 'base'
  });
  const ref200k = mcFix.numpy_200k_reference;
  assert.ok(Math.abs(bigLhs.mean - ref200k.mean) <= 2 * ref200k.seMeanAt2000);
});

test('WP6 sensitivity spider, 9x9 heatmap, breakeven/DOL and local scenario storage work cleanly', () => {
  const baseAgg = scenFix.baseAgg;
  const w = { dQ: 0, dP: 0, elast: -0.65, dCogs: 0, dOpex: 0, wacc: 7.5 };

  const spider = computeSpider(baseAgg, w, 36);
  assert.equal(spider.series.length, 4);
  assert.equal(spider.series[0].points.length, 9);
  assert.equal(spider.series[0].points[4].deltaVsBase, 0);

  const heat = computeTwoWayHeatmap(baseAgg, w, 36);
  assert.equal(heat.matrix.length, 9);
  assert.equal(heat.matrix[0].length, 9);
  assert.ok(heat.maxEbitda > heat.minEbitda);

  const be = computeBreakevenAndDol(baseAgg, w, 36);
  assert.ok(relClose(be.cmRatio, mcFix.breakeven.cmRatio, 1e-9));
  assert.ok(relClose(be.breakevenRev, mcFix.breakeven.breakevenRev, 1e-6));
  assert.ok(relClose(be.safetyMarginPct, mcFix.breakeven.safetyMarginPct, 1e-9));
  assert.ok(relClose(be.dol, mcFix.breakeven.dol, 1e-9));

  // Local storage scenario manager with mock storage (capped at 8)
  const mem = new Map();
  const mockStore = {
    getItem: (k) => mem.get(k) ?? null,
    setItem: (k, v) => mem.set(k, v)
  };
  for (let i = 1; i <= 10; i += 1) {
    saveScenario(`Escenario ${i}`, w, { rev: 100 + i, ebitda: 20 + i }, mockStore);
  }
  const saved = loadSavedScenarios(mockStore);
  assert.equal(saved.length, 8);
  assert.equal(saved[0].name, 'Escenario 10');
  const afterDel = deleteScenario(saved[0].id, mockStore);
  assert.equal(afterDel.length, 7);
});
