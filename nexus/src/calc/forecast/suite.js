import { DEFAULT_BOOT_SEED } from '../../core/version.js';
import { groupByColumnar } from '../../data/columnar.js';
import { detectSeriesAnomalies } from '../anomalies.js';
import { fitBestHoltWinters } from './optimize.js';
import { computeRollingBacktest } from './backtest.js';
import { bootstrapPredictionIntervals } from './bootstrap.js';
import { seasonalDecompose } from './decompose.js';
import { corrWithPValue, ols } from '../stats/ols.js';

export const CORR_LABELS = ['Volumen Q', 'Tarifa $/Q', 'Descuento %', 'Marketing $', 'Ingresos $', 'EBITDA $'];

export function computeAnalyticsSuite(table, indices, params = {}) {
  const metric = params.metric || 'revReal';
  const horizon = Math.max(1, Number(params.horizon) || 12);
  const ci = Number(params.ci) || 0.95;
  const zThresh = Number(params.zThresh) || 3.0;
  const model = params.model || params.forecastModel || 'auto';
  const bootSeed = Number.isFinite(Number(params.bootSeed)) ? Number(params.bootSeed) : DEFAULT_BOOT_SEED;
  const regModel = params.regModel || 'simple';
  const isParametric = params.isParametric !== false;

  const byMo = groupByColumnar(table, indices, 'ym').sort((a, b) => a.key.localeCompare(b.key));
  if (byMo.length < 4) {
    return { insufficient: true, count: byMo.length };
  }

  const yHist = byMo.map((m) => m[metric]);
  const xHist = byMo.map((m) => m.key);
  const n = yHist.length;

  const forecastRes = fitBestHoltWinters(yHist, { model, horizon });
  const boot = bootstrapPredictionIntervals(forecastRes, {
    horizon,
    ci,
    B: Number(params.bootIters) || 500,
    bootSeed
  });

  const lastYm = xHist[n - 1].split('-');
  const baseYr = parseInt(lastYm[0], 10) || 2026;
  const baseMo = parseInt(lastYm[1], 10) || 1;
  const xFut = [xHist[n - 1]];
  const yFutMid = [yHist[n - 1]];
  const yFutUp = [yHist[n - 1]];
  const yFutLo = [yHist[n - 1]];

  for (let fIdx = 1; fIdx <= horizon; fIdx += 1) {
    const totalM = (baseMo - 1) + fIdx;
    const ny = baseYr + Math.floor(totalM / 12);
    const nm = (totalM % 12) + 1;
    xFut.push(`${ny}-${nm < 10 ? '0' + nm : nm}`);
    yFutMid.push(forecastRes.forecast[fIdx - 1]);
    yFutUp.push(boot.up[fIdx - 1]);
    yFutLo.push(boot.lo[fIdx - 1]);
  }

  const decompose = seasonalDecompose(yHist, 12);
  const backtest = computeRollingBacktest(yHist, { horizon: 3, optimize: true });
  const anomalyDetail = detectSeriesAnomalies({
    xHist,
    residuals: decompose.resid,
    table,
    indices,
    zThresh
  });

  const anomalies = anomalyDetail.items
    .filter((it) => it.isZMad)
    .map((it) => ({
      x: it.ym,
      y: yHist[it.index],
      resid: it.resid,
      z: it.zMad,
      isZMad: it.isZMad,
      isIqr: it.isIqr,
      isEsd: it.isEsd,
      driver: it.driver,
      text: `Z-MAD = ${it.zMad.toFixed(2)}`
    }));

  const qtyVec = byMo.map((m) => m.qty);
  const priceVec = byMo.map((m) => m.avgPrice);
  const discVec = byMo.map((m) => (m.revGross > 0 ? m.discountAmt / m.revGross : 0));
  const mktVec = byMo.map((m) => m.mktSpend);
  const revVec = byMo.map((m) => m.revReal);
  const ebitdaVec = byMo.map((m) => m.ebitdaReal);
  const vectors = [qtyVec, priceVec, discVec, mktVec, revVec, ebitdaVec];

  const corrMatrix = [];
  const corrDetails = [];
  for (let r = 0; r < CORR_LABELS.length; r += 1) {
    const row = [];
    const dRow = [];
    for (let c = 0; c < CORR_LABELS.length; c += 1) {
      const pair = corrWithPValue(vectors[r], vectors[c]);
      row.push(pair.r);
      dRow.push(pair);
    }
    corrMatrix.push(row);
    corrDetails.push(dRow);
  }

  const olsRes = regModel === 'multi'
    ? ols(ebitdaVec, [qtyVec, priceVec, mktVec], ['Volumen Q', 'Tarifa $/Q', 'Marketing $'], xHist, { isParametric })
    : ols(ebitdaVec, [revVec], ['Ingresos $'], xHist, { isParametric });

  const regPoints = olsRes.insufficient
    ? []
    : xHist.map((lbl, idx) => ({
      x: regModel === 'multi' ? olsRes.fitted[idx] : revVec[idx],
      y: ebitdaVec[idx],
      label: lbl
    }));

  return {
    insufficient: false,
    metric,
    horizon,
    ci,
    zThresh,
    model: forecastRes.model,
    modelLabel: forecastRes.label,
    bootSeed,
    regModel,
    xHist,
    yHist,
    fitted: forecastRes.fitted,
    xFut,
    yFutMid,
    yFutUp,
    yFutLo,
    rmse: forecastRes.rmse,
    mape: forecastRes.mape,
    smape: forecastRes.smape,
    r2: forecastRes.r2,
    aic: forecastRes.aic,
    aicc: forecastRes.aicc,
    alpha: forecastRes.alpha,
    beta: forecastRes.beta,
    gamma: forecastRes.gamma,
    forecastRes,
    bootstrap: boot,
    decompose,
    backtest,
    anomalies,
    anomalyDetail,
    corrLabels: CORR_LABELS,
    corrMatrix,
    corrDetails,
    regPoints,
    ols: olsRes
  };
}
