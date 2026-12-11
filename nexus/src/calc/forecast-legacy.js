import { groupByColumnar } from '../data/columnar.js';
import { computeZMadSeries, olsRegression, pearson } from './stats.js';

export const CORR_LABELS = ['Volumen Q', 'Tarifa $/Q', 'Descuento %', 'Marketing $', 'Ingresos $', 'EBITDA $'];

export function computeAnalyticsSuite(table, indices, params = {}) {
  const metric = params.metric || 'revReal';
  const horizon = Number(params.horizon) || 12;
  const ci = Number(params.ci) || 0.95;
  const zThresh = Number(params.zThresh) || 2.1;
  const zCrit = ci >= 0.94 ? 1.96 : (ci >= 0.89 ? 1.645 : 1.282);

  const byMo = groupByColumnar(table, indices, 'ym').sort((a, b) => a.key.localeCompare(b.key));
  if (byMo.length < 4) {
    return { insufficient: true, count: byMo.length };
  }

  const yHist = byMo.map((m) => m[metric]);
  const xHist = byMo.map((m) => m.key);
  const n = yHist.length;

  const L = 12;
  const fitted = [];
  const fcVals = [];

  if (n >= 24) {
    const alpha = 0.42;
    const beta = 0.14;
    const gamma = 0.35;
    const seasonals = new Array(L);
    let firstYearSum = 0;
    for (let i = 0; i < L; i += 1) firstYearSum += yHist[i];
    const firstYearAvg = firstYearSum / L;
    for (let i = 0; i < L; i += 1) seasonals[i] = yHist[i] - firstYearAvg;
    let level = firstYearAvg;
    let trend = (yHist[L] - yHist[0]) / L;

    for (let t = 0; t < n; t += 1) {
      const val = yHist[t];
      const sPrev = seasonals[t % L];
      const pred = level + trend + sPrev;
      fitted.push(pred);
      const lastLevel = level;
      level = alpha * (val - sPrev) + (1 - alpha) * (level + trend);
      trend = beta * (level - lastLevel) + (1 - beta) * trend;
      seasonals[t % L] = gamma * (val - level) + (1 - gamma) * sPrev;
    }
    for (let h = 1; h <= horizon; h += 1) {
      fcVals.push(Math.max(0, level + h * trend * Math.pow(0.96, h) + seasonals[(n + h - 1) % L]));
    }
  } else {
    let lvl = yHist[0];
    let trd = (yHist[n - 1] - yHist[0]) / Math.max(1, n - 1);
    for (let k = 0; k < n; k += 1) {
      fitted.push(lvl + trd);
      const prevL = lvl;
      lvl = 0.5 * yHist[k] + 0.5 * (lvl + trd);
      trd = 0.2 * (lvl - prevL) + 0.8 * trd;
    }
    for (let hh = 1; hh <= horizon; hh += 1) {
      fcVals.push(Math.max(0, lvl + hh * trd));
    }
  }

  let sqErr = 0;
  let absPct = 0;
  let sumY = 0;
  for (let i = 0; i < n; i += 1) sumY += yHist[i];
  const meanY = sumY / n;
  let ssTot = 0;
  const residuals = new Array(n);

  for (let j = 0; j < n; j += 1) {
    const err = yHist[j] - fitted[j];
    residuals[j] = err;
    sqErr += err * err;
    absPct += Math.abs(err) / Math.max(1, Math.abs(yHist[j]));
    ssTot += (yHist[j] - meanY) * (yHist[j] - meanY);
  }
  const rmse = Math.sqrt(sqErr / n);
  const mape = absPct / n;
  const r2 = Math.max(0, 1 - sqErr / Math.max(1, ssTot));

  const lastYm = xHist[n - 1].split('-');
  const baseYr = parseInt(lastYm[0], 10) || 2026;
  const baseMo = parseInt(lastYm[1], 10) || 12;
  const xFut = [xHist[n - 1]];
  const yFutMid = [yHist[n - 1]];
  const yFutUp = [yHist[n - 1]];
  const yFutLo = [yHist[n - 1]];

  for (let fIdx = 1; fIdx <= horizon; fIdx += 1) {
    const totalM = (baseMo - 1) + fIdx;
    const ny = baseYr + Math.floor(totalM / 12);
    const nm = (totalM % 12) + 1;
    xFut.push(ny + '-' + (nm < 10 ? '0' + nm : nm));
    const spread = zCrit * rmse * Math.sqrt(1 + 0.22 * fIdx);
    yFutMid.push(fcVals[fIdx - 1]);
    yFutUp.push(fcVals[fIdx - 1] + spread);
    yFutLo.push(Math.max(0, fcVals[fIdx - 1] - spread));
  }

  const zScores = computeZMadSeries(residuals);
  const anomalies = [];
  for (let idx = 0; idx < zScores.length; idx += 1) {
    if (Math.abs(zScores[idx]) > zThresh) {
      anomalies.push({
        x: xHist[idx],
        y: yHist[idx],
        z: zScores[idx],
        text: 'Z-MAD = ' + zScores[idx].toFixed(2)
      });
    }
  }

  const vectors = [
    byMo.map((m) => m.qty),
    byMo.map((m) => m.avgPrice),
    byMo.map((m) => (m.revGross > 0 ? m.discountAmt / m.revGross : 0)),
    byMo.map((m) => m.mktSpend),
    byMo.map((m) => m.revReal),
    byMo.map((m) => m.ebitdaReal)
  ];

  const corrMatrix = [];
  for (let r = 0; r < CORR_LABELS.length; r += 1) {
    const row = [];
    for (let c = 0; c < CORR_LABELS.length; c += 1) {
      row.push(pearson(vectors[r], vectors[c]));
    }
    corrMatrix.push(row);
  }

  const xReg = vectors[4];
  const yReg = vectors[5];
  const ols = olsRegression(xReg, yReg);

  return {
    insufficient: false,
    metric,
    horizon,
    ci,
    zThresh,
    xHist,
    yHist,
    fitted,
    xFut,
    yFutMid,
    yFutUp,
    yFutLo,
    rmse,
    mape,
    r2,
    anomalies,
    corrLabels: CORR_LABELS,
    corrMatrix,
    regPoints: xReg.map((xv, idx) => ({ x: xv, y: yReg[idx], label: xHist[idx] })),
    ols
  };
}
