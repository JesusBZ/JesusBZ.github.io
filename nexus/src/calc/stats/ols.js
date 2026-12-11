import { chi2Cdf, fCdf, normInv, tCdf, tInv } from './distributions.js';
import { invert, matMul, transpose } from './matrix.js';
import { pearson } from './basic.js';
import { t } from '../../core/i18n.js';

function solveOlsRaw(y, X) {
  const n = y.length;
  const k = X[0].length;
  const scales = new Array(k);
  for (let j = 0; j < k; j += 1) {
    let maxA = 0;
    for (let i = 0; i < n; i += 1) {
      const av = Math.abs(X[i][j]);
      if (av > maxA) maxA = av;
    }
    if (maxA === 0) {
      throw new Error('Columna constante cero en predictores');
    }
    scales[j] = maxA;
  }

  const Xs = Array.from({ length: n }, (_, i) => X[i].map((v, j) => v / scales[j]));
  const Xt = transpose(Xs);
  const XtX = matMul(Xt, Xs);
  const invXsTXs = invert(XtX);

  const yCol = y.map((v) => [v]);
  const XtY = matMul(Xt, yCol);
  const betaScaled = matMul(invXsTXs, XtY).map((r) => r[0]);
  const beta = betaScaled.map((b, j) => b / scales[j]);
  const invXtX = invXsTXs.map((row, r) => row.map((v, c) => v / (scales[r] * scales[c])));

  const fitted = new Array(n);
  const residuals = new Array(n);
  let sse = 0;
  let sumY = 0;
  for (let i = 0; i < n; i += 1) sumY += y[i];
  const meanY = sumY / n;
  let sst = 0;

  for (let i = 0; i < n; i += 1) {
    let yh = 0;
    for (let j = 0; j < k; j += 1) yh += X[i][j] * beta[j];
    fitted[i] = yh;
    const err = y[i] - yh;
    residuals[i] = err;
    sse += err * err;
    const dy = y[i] - meanY;
    sst += dy * dy;
  }

  return { beta, invXtX, fitted, residuals, sse, sst, n, k };
}

export function ols(y, Xcols = [], names = [], xLabels = [], options = {}) {
  const n = Array.isArray(y) ? y.length : 0;
  const pCols = Xcols.length;
  const k = 1 + pCols;

  if (n <= k + 1) {
    return { insufficient: true, n, k };
  }

  const colNames = ['Intercepto', ...names];
  const X = Array.from({ length: n }, (_, i) => {
    const row = new Array(k);
    row[0] = 1;
    for (let j = 0; j < pCols; j += 1) {
      row[j + 1] = Xcols[j][i];
    }
    return row;
  });

  let rawSol;
  try {
    rawSol = solveOlsRaw(y, X);
  } catch (err) {
    return {
      insufficient: true,
      singular: true,
      n,
      k,
      warnings: [t('ols.warnSing', 'Matriz de diseño singular o colineal ({msg}).', { msg: err?.message || 'sin solución' })]
    };
  }
  const { beta, invXtX, fitted, residuals, sse, sst } = rawSol;
  const dfResid = n - k;
  const dfModel = Math.max(1, k - 1);
  const mse = sse / dfResid;
  const rmse = Math.sqrt(mse);
  const r2 = sst > 0 ? 1 - sse / sst : 0;
  const r2Adj = 1 - (1 - r2) * ((n - 1) / dfResid);
  const ssr = sst - sse;
  const fStat = pCols > 0 ? (ssr / dfModel) / Math.max(1e-18, mse) : 0;
  const fPval = pCols > 0 ? Math.max(0, 1 - fCdf(fStat, dfModel, dfResid)) : 1;

  const tCrit = tInv(0.975, dfResid);
  const coefficients = [];
  const se = new Array(k);
  const tStats = new Array(k);
  const pValues = new Array(k);
  const confInt = new Array(k);

  for (let j = 0; j < k; j += 1) {
    const seJ = Math.sqrt(Math.max(0, invXtX[j][j] * mse));
    const tJ = seJ > 0 ? beta[j] / seJ : 0;
    const pJ = seJ > 0 ? Math.max(0, Math.min(1, 2 * (1 - tCdf(Math.abs(tJ), dfResid)))) : 1;
    const loJ = beta[j] - tCrit * seJ;
    const hiJ = beta[j] + tCrit * seJ;
    se[j] = seJ;
    tStats[j] = tJ;
    pValues[j] = pJ;
    confInt[j] = [loJ, hiJ];
    coefficients.push({
      name: colNames[j] || `X${j}`,
      beta: beta[j],
      se: seJ,
      t: tJ,
      p: pJ,
      ciLo: loJ,
      ciHi: hiJ
    });
  }

  // Durbin-Watson
  let dwNum = 0;
  for (let i = 1; i < n; i += 1) {
    const d = residuals[i] - residuals[i - 1];
    dwNum += d * d;
  }
  const durbinWatson = sse > 0 ? dwNum / sse : 0;

  // Breusch-Pagan test (n * R^2 of e^2 ~ X)
  let bpLm = 0;
  let bpPval = 1;
  if (pCols > 0) {
    const eSq = residuals.map((e) => e * e);
    const bpRaw = solveOlsRaw(eSq, X);
    const r2Bp = bpRaw.sst > 0 ? Math.max(0, 1 - bpRaw.sse / bpRaw.sst) : 0;
    bpLm = n * r2Bp;
    bpPval = Math.max(0, 1 - chi2Cdf(bpLm, pCols));
  }

  // Jarque-Bera normality test on residuals
  let meanE = 0;
  for (let i = 0; i < n; i += 1) meanE += residuals[i];
  meanE /= n;
  let m2 = 0;
  let m3 = 0;
  let m4 = 0;
  for (let i = 0; i < n; i += 1) {
    const d = residuals[i] - meanE;
    const d2 = d * d;
    m2 += d2;
    m3 += d2 * d;
    m4 += d2 * d2;
  }
  m2 /= n;
  m3 /= n;
  m4 /= n;
  const skew = m2 > 0 ? m3 / Math.pow(m2, 1.5) : 0;
  const kurt = m2 > 0 ? m4 / (m2 * m2) : 3;
  const jbStat = (n / 6) * (skew * skew + 0.25 * Math.pow(kurt - 3, 2));
  const jbPval = Math.max(0, 1 - chi2Cdf(jbStat, 2));

  // Leverage h_ii & Cook's distance
  const hatDiag = new Array(n);
  const cooksD = new Array(n);
  const cookThresh = 4 / n;
  const influential = [];

  for (let i = 0; i < n; i += 1) {
    let h = 0;
    for (let r = 0; r < k; r += 1) {
      let rowDot = 0;
      for (let c = 0; c < k; c += 1) {
        rowDot += X[i][c] * invXtX[r][c];
      }
      h += X[i][r] * rowDot;
    }
    hatDiag[i] = h;
    const denom = 1 - h;
    const cVal = (mse > 0 && Math.abs(denom) > 1e-12)
      ? ((residuals[i] * residuals[i]) / (k * mse)) * (h / (denom * denom))
      : 0;
    cooksD[i] = cVal;
    if (cVal > cookThresh) {
      influential.push({ index: i, label: xLabels[i] || String(i), cook: cVal });
    }
  }

  // Q-Q plot points
  const residStdDev = m2 > 0 ? Math.sqrt(m2) : 1;
  const sortedStdRes = residuals
    .map((e, i) => ({ val: (e - meanE) / residStdDev, label: xLabels[i] || String(i) }))
    .sort((a, b) => a.val - b.val);
  const qqPoints = sortedStdRes.map((item, idx) => ({
    theoretical: normInv((idx + 1 - 0.375) / (n + 0.25)),
    observed: item.val,
    label: item.label
  }));

  // Automatic diagnostic warnings
  const warnings = [];
  if (pCols > 0 && bpPval < 0.05) {
    warnings.push(t('ols.warnHet', 'Heterocedasticidad detectada (Breusch-Pagan LM={lm}, p={p} < 0.05).', { lm: bpLm.toFixed(2), p: bpPval.toFixed(4) }));
  }
  if (durbinWatson < 1.5 || durbinWatson > 2.5) {
    warnings.push(t('ols.warnDw', 'Autocorrelación serial en residuos (Durbin-Watson={dw}, fuera de 1.5–2.5).', { dw: durbinWatson.toFixed(2) }));
  }
  if (influential.length > 0) {
    warnings.push(t('ols.warnCook', 'Observaciones influyentes (Cook > {thresh}): {labels}.', {
      thresh: cookThresh.toFixed(3),
      labels: influential.map((o) => o.label).join(', ')
    }));
  }
  if (jbPval < 0.05) {
    warnings.push(t('ols.warnJb', 'Residuos no normales (Jarque-Bera JB={jb}, p={p} < 0.05).', { jb: jbStat.toFixed(2), p: jbPval.toFixed(4) }));
  }
  if (options.isParametric !== false) {
    warnings.push(t('ols.warnMech', 'Relación mecánica: en el generador el EBITDA y el marketing se derivan del ingreso; la correlación no implica causalidad.'));
  }

  return {
    insufficient: false,
    n,
    k,
    dfModel,
    dfResid,
    names: colNames,
    params: beta,
    se,
    tStats,
    pValues,
    confInt,
    coefficients,
    r2,
    r2Adj,
    fStat,
    fPval,
    rmse,
    sse,
    sst,
    fitted,
    residuals,
    durbinWatson,
    breuschPagan: { lm: bpLm, pValue: bpPval },
    jarqueBera: { stat: jbStat, pValue: jbPval, skew, kurtosis: kurt },
    cooksD,
    cookThreshold: cookThresh,
    influential,
    qqPoints,
    warnings
  };
}

export function corrWithPValue(a, b) {
  const r = pearson(a, b);
  const n = a ? a.length : 0;
  if (n < 3) return { r, p: 1, stars: '' };
  const clamped = Math.max(-0.999999999999, Math.min(0.999999999999, r));
  if (Math.abs(clamped) >= 0.9999999999) {
    return { r, p: 0, stars: '***' };
  }
  const t = clamped * Math.sqrt((n - 2) / (1 - clamped * clamped));
  const p = Math.max(0, Math.min(1, 2 * (1 - tCdf(Math.abs(t), n - 2))));
  const stars = p < 0.01 ? '***' : (p < 0.05 ? '**' : (p < 0.10 ? '*' : ''));
  return { r, p, stars };
}
