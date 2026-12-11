import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { buildDatasetRows } from '../../src/data/generator.js';
import { toColumnar } from '../../src/data/columnar.js';
import { runHoltWinters } from '../../src/calc/forecast/hw.js';
import { fitBestHoltWinters } from '../../src/calc/forecast/optimize.js';
import { forecastMa3, forecastNaive, forecastSeasonalNaive } from '../../src/calc/forecast/baselines.js';
import { computeRollingBacktest } from '../../src/calc/forecast/backtest.js';
import { bootstrapPredictionIntervals } from '../../src/calc/forecast/bootstrap.js';
import { seasonalDecompose } from '../../src/calc/forecast/decompose.js';
import { detectSeriesAnomalies, explainDriver, gesd, iqrFlags, zmad } from '../../src/calc/anomalies.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const fcFix = JSON.parse(
  fs.readFileSync(path.join(__dirname, '..', 'fixtures', 'forecast.json'), 'utf8')
);

function relClose(a, b, tol = 1e-6) {
  const denom = Math.max(1, Math.abs(b));
  return Math.abs(a - b) / denom <= tol;
}

test('WP4 Holt-Winters FPP fixed recursion matches statsmodels within 1e-6 and Nelder-Mead matches SSE within 1e-3', () => {
  assert.equal(runHoltWinters([1, 2, 3]).insufficient, true);
  assert.equal(fitBestHoltWinters([1, 2]).insufficient, true);

  for (const [seriesKey, fixKey] of [['moRev', 'hwMoRev'], ['synth', 'hwSynth']]) {
    const y = fcFix[seriesKey];
    const exp = fcFix[fixKey];

    for (const model of ['add', 'mul']) {
      const resFixed = runHoltWinters(y, { model, alpha: 0.3, beta: 0.1, gamma: 0.2, horizon: 12 });
      assert.ok(relClose(resFixed.sse, exp[model].fixedSse, 1e-6), `${seriesKey}.${model}.sse`);
      for (let i = 0; i < y.length; i += 1) {
        assert.ok(relClose(resFixed.fitted[i], exp[model].fixedFitted[i], 1e-6), `${seriesKey}.${model}.fitted[${i}]`);
      }
      for (let h = 0; h < 12; h += 1) {
        assert.ok(relClose(resFixed.forecast[h], exp[model].fixedForecastTextbook12[h], 1e-6), `${seriesKey}.${model}.fcTb[${h}]`);
      }
      for (let h = 0; h < 11; h += 1) {
        assert.ok(relClose(resFixed.forecast[h], exp[model].fixedForecast12[h], 1e-6), `${seriesKey}.${model}.fcSm[${h}]`);
      }

      const resOpt = fitBestHoltWinters(y, { model, horizon: 12 });
      assert.ok(resOpt.sse <= exp[model].optSse * (1 + 1e-3), `${seriesKey}.${model}.optSse: ${resOpt.sse} vs ${exp[model].optSse}`);
    }

    const autoFit = fitBestHoltWinters(y, { model: 'auto', horizon: 12 });
    assert.ok(autoFit.model === 'add' || autoFit.model === 'mul');
  }

  // Fallback tests: non-positive values disallow multiplicative; n < 24 fits linear Holt
  const negSeries = fcFix.synth.map((v, i) => (i === 5 ? -10 : v));
  const mulFallback = fitBestHoltWinters(negSeries, { model: 'mul', horizon: 6 });
  assert.equal(mulFallback.model, 'add');

  const shortFit = fitBestHoltWinters(fcFix.moRev.slice(0, 12), { horizon: 6 });
  assert.equal(shortFit.model, 'linear');
  assert.equal(shortFit.label, 'Holt sin estacionalidad (n<24)');
});

test('WP4 seasonalDecompose matches statsmodels 2x12 MA and extrapolate_trend=freq within 1e-6', () => {
  const dec = seasonalDecompose(fcFix.moRev, 12);
  const exp = fcFix.decomposeMoRev;
  assert.equal(dec.fallback, false);

  for (let i = 0; i < fcFix.moRev.length; i += 1) {
    assert.ok(relClose(dec.trend[i], exp.trend[i], 1e-6), `trend[${i}]`);
    assert.ok(relClose(dec.seasonal[i], exp.seasonal[i], 1e-6), `seasonal[${i}]`);
    assert.ok(relClose(dec.resid[i], exp.resid[i], 1e-6), `resid[${i}]`);
  }

  // Fallback < 24 and < 2
  const shortDec = seasonalDecompose(fcFix.moRev.slice(0, 10), 12);
  assert.equal(shortDec.fallback, true);
  assert.equal(seasonalDecompose([100], 12).fallback, true);
});

test('WP4 rolling backtest, baselines and residual bootstrap match Python fixtures within 1e-6', () => {
  assert.equal(computeRollingBacktest([1, 2, 3], { horizon: 3 }).unavailable, true);
  assert.deepEqual(forecastNaive([], 3), []);
  assert.deepEqual(forecastSeasonalNaive([1, 2, 3], 2, 12), [1, 3].slice(-1).concat([3])); // delegates to naive when n < 12
  assert.deepEqual(forecastMa3([], 2), []);

  const btFixed = computeRollingBacktest(fcFix.moRev, { horizon: 3, optimize: false });
  assert.equal(btFixed.unavailable, false);
  for (const m of btFixed.models) {
    const exp = fcFix.backtestFixed[m.id];
    assert.ok(relClose(m.mape, exp.mape, 1e-6), `bt.${m.id}.mape`);
    assert.ok(relClose(m.smape, exp.smape, 1e-6), `bt.${m.id}.smape`);
    assert.ok(relClose(m.mase, exp.mase, 1e-6), `bt.${m.id}.mase`);
  }

  // Optimized backtest exercises optimizer path
  const btOpt = computeRollingBacktest(fcFix.moRev.slice(0, 28), { horizon: 3, optimize: true });
  assert.equal(btOpt.origins, 2);

  // Bootstrap exact replication
  const fitFixed = runHoltWinters(fcFix.moRev, { model: 'add', alpha: 0.3, beta: 0.1, gamma: 0.2, horizon: 12 });
  const boot = bootstrapPredictionIntervals(fitFixed, { horizon: 12, ci: 0.95, B: 500, bootSeed: 20261211 });
  for (let h = 0; h < 12; h += 1) {
    assert.ok(relClose(boot.lo[h], fcFix.bootstrapFixed.lo[h], 1e-6), `boot.lo[${h}]`);
    assert.ok(relClose(boot.up[h], fcFix.bootstrapFixed.up[h], 1e-6), `boot.up[${h}]`);
  }

  // Linear and mul bootstrap coverage
  const fitMul = fitBestHoltWinters(fcFix.moRev, { model: 'mul', horizon: 4 });
  assert.equal(bootstrapPredictionIntervals(fitMul, { horizon: 4, B: 30 }).lo.length, 4);
  const fitLin = fitBestHoltWinters(fcFix.moRev.slice(0, 12), { horizon: 3 });
  assert.equal(bootstrapPredictionIntervals(fitLin, { horizon: 3, B: 30 }).lo.length, 3);
});

test('WP4 anomalies (zmad without floor, IQR, GESD) and driver explanation match Python fixtures', () => {
  const resid = fcFix.decomposeMoRev.resid;
  const zm = zmad(resid);
  for (let i = 0; i < zm.length; i += 1) {
    assert.ok(Math.abs(zm[i] - fcFix.anomalies.zmadDec[i]) <= 1e-9);
  }
  assert.deepEqual(zmad([5, 5, 5, 10]), [0, 0, 0, 0]);
  assert.deepEqual(iqrFlags(resid), fcFix.anomalies.iqrDec);

  const esd = gesd(fcFix.anomalies.esdTestVec, 0.05);
  assert.deepEqual(esd.outlierFlags, fcFix.anomalies.esdFlags);
  assert.equal(esd.outliers.length, 2);
  for (let i = 0; i < esd.rStats.length; i += 1) {
    assert.ok(Math.abs(esd.rStats[i] - fcFix.anomalies.esdR[i]) <= 1e-9);
    assert.ok(Math.abs(esd.lambdas[i] - fcFix.anomalies.esdLambda[i]) <= 1e-6);
  }
  assert.equal(gesd([1, 1, 1, 1], 0.05).outliers.length, 0);
  assert.equal(gesd([1, 2], 0.05).outliers.length, 0);

  const wmtCol = toColumnar(buildDatasetRows('WALMART_WMT', 20261121));
  const drv = explainDriver(wmtCol, null, '2025-11');
  assert.ok(drv && drv.topUnit && drv.topRegion && drv.text.includes('%'));
  assert.equal(explainDriver(wmtCol, null, '1999-01'), null);

  const suiteAnom = detectSeriesAnomalies({
    xHist: Array.from({ length: resid.length }, (_, idx) => `2023-${String(idx + 1).padStart(2, '0')}`),
    residuals: resid,
    table: wmtCol,
    indices: null,
    zThresh: 2.5
  });
  assert.equal(suiteAnom.zScores.length, resid.length);
});
