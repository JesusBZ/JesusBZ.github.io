import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { ols, corrWithPValue } from '../../src/calc/stats/ols.js';
import { computeAnalyticsSuite } from '../../src/calc/forecast/suite.js';
import { buildDatasetRows } from '../../src/data/generator.js';
import { filterIndices, toColumnar } from '../../src/data/columnar.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const olsFix = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'fixtures', 'ols.json'), 'utf8'));

function relClose(a, b, tol = 1e-6) {
  return Math.abs(a - b) / Math.max(1, Math.abs(b)) <= tol;
}

const wmtCol = toColumnar(buildDatasetRows('WALMART_WMT', 20261121));

test('WP5 OLS simple and multivariate match statsmodels OLS and diagnostics within exact tolerances', () => {
  const { ebitda, rev, qty, price, mkt } = olsFix.vectors;

  const simple = ols(ebitda, [rev], ['Ingresos $'], olsFix.xLabels, { isParametric: true });
  const multi = ols(ebitda, [qty, price, mkt], ['Volumen Q', 'Tarifa $/Q', 'Marketing $'], olsFix.xLabels, { isParametric: true });

  for (const [res, ref, label] of [[simple, olsFix.simple, 'simple'], [multi, olsFix.multi, 'multi']]) {
    assert.equal(res.insufficient, false, label);
    assert.equal(res.n, ref.n);
    assert.equal(res.k, ref.k);
    for (let j = 0; j < ref.k; j += 1) {
      assert.ok(relClose(res.params[j], ref.params[j], 1e-6), `${label}.beta[${j}]`);
      assert.ok(relClose(res.se[j], ref.bse[j], 1e-6), `${label}.se[${j}]`);
      assert.ok(relClose(res.tStats[j], ref.tvalues[j], 1e-6), `${label}.t[${j}]`);
      assert.ok(Math.abs(res.pValues[j] - ref.pvalues[j]) <= 1e-8, `${label}.p[${j}]`);
      assert.ok(relClose(res.confInt[j][0], ref.confInt[j][0], 1e-6), `${label}.ciLo[${j}]`);
      assert.ok(relClose(res.confInt[j][1], ref.confInt[j][1], 1e-6), `${label}.ciHi[${j}]`);
    }
    assert.ok(relClose(res.r2, ref.r2, 1e-8), `${label}.r2`);
    assert.ok(relClose(res.r2Adj, ref.r2Adj, 1e-8), `${label}.r2Adj`);
    assert.ok(relClose(res.fStat, ref.fvalue, 1e-6), `${label}.fStat`);
    assert.ok(Math.abs(res.fPval - ref.fpvalue) <= 1e-8, `${label}.fPval`);
    assert.ok(relClose(res.rmse, ref.rmse, 1e-6), `${label}.rmse`);
    assert.ok(relClose(res.durbinWatson, ref.durbinWatson, 1e-6), `${label}.dw`);
    assert.ok(relClose(res.breuschPagan.lm, ref.bpLm, 1e-6), `${label}.bpLm`);
    assert.ok(Math.abs(res.breuschPagan.pValue - ref.bpPval) <= 1e-8, `${label}.bpPval`);
    assert.ok(relClose(res.jarqueBera.stat, ref.jbStat, 1e-6), `${label}.jbStat`);
    assert.ok(Math.abs(res.jarqueBera.pValue - ref.jbPval) <= 1e-8, `${label}.jbPval`);

    for (let i = 0; i < ref.n; i += 1) {
      assert.ok(relClose(res.fitted[i], ref.fitted[i], 1e-6), `${label}.fitted[${i}]`);
      assert.ok(relClose(res.cooksD[i], ref.cooksD[i], 1e-6), `${label}.cooksD[${i}]`);
    }

    assert.equal(res.qqPoints.length, ref.n);
    assert.ok(res.warnings.some((w) => w.includes('Relación mecánica')));
  }

  // Trigger heteroscedasticity, autocorrelation, Cook outlier and non-normal warnings explicitly
  const hetX = Array.from({ length: 30 }, (_, i) => i + 1);
  const hetY = hetX.map((x, i) => 10 + 2 * x + (i === 29 ? 250 : (i % 2 === 0 ? x * 1.5 : -x * 1.5)));
  const diagTriggered = ols(hetY, [hetX], ['X'], hetX.map(String), { isParametric: false });
  assert.ok(diagTriggered.warnings.some((w) => w.includes('Heterocedasticidad') || w.includes('Observaciones influyentes')));
  assert.equal(diagTriggered.warnings.some((w) => w.includes('Relación mecánica')), false);

  // Collinear / insufficient edge cases
  const insuf = ols([1, 2], [[3, 4]], ['X']);
  assert.equal(insuf.insufficient, true);
  const singular = ols([1, 2, 3, 4], [[5, 5, 5, 5]], ['X']);
  assert.equal(singular.insufficient, true);
  assert.equal(singular.singular, true);
});

test('WP5 corrWithPValue and computeAnalyticsSuite orchestrator match fixtures and edge cases', () => {
  const { qty, price, disc, mkt, rev, ebitda } = olsFix.vectors;
  const vecs = [qty, price, disc, mkt, rev, ebitda];

  for (let r = 0; r < vecs.length; r += 1) {
    for (let c = 0; c < vecs.length; c += 1) {
      const pair = corrWithPValue(vecs[r], vecs[c]);
      assert.ok(Math.abs(pair.r - olsFix.corrR[r][c]) <= 1e-10);
      assert.ok(Math.abs(pair.p - olsFix.corrP[r][c]) <= 1e-8);
    }
  }
  assert.deepEqual(corrWithPValue([1], [2]), { r: 0, p: 1, stars: '' });

  const full = computeAnalyticsSuite(wmtCol, null, { metric: 'revReal', horizon: 12, ci: 0.95, model: 'auto', regModel: 'multi' });
  assert.equal(full.insufficient, false);
  assert.equal(full.xHist.length, 36);
  assert.equal(full.xFut.length, 13);
  assert.equal(full.decompose.trend.length, 36);
  assert.equal(full.backtest.unavailable, false);
  assert.equal(full.corrDetails.length, 6);
  assert.equal(full.ols.k, 4);

  const idxFy24 = filterIndices(wmtCol, { year: 'FY2024' });
  const shortSuite = computeAnalyticsSuite(wmtCol, idxFy24, { regModel: 'simple', horizon: 6 });
  assert.equal(shortSuite.insufficient, false);
  assert.equal(shortSuite.model, 'linear');
  assert.equal(shortSuite.backtest.unavailable, true);

  const idxQ1 = filterIndices(wmtCol, { year: 'FY2025', quarter: 'Q1' });
  const insSuite = computeAnalyticsSuite(wmtCol, idxQ1, {});
  assert.equal(insSuite.insufficient, true);
  assert.equal(insSuite.count, 3);
});
