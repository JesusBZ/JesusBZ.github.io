import { olsRegression } from '../stats/basic.js';

export function seasonalDecompose(y, period = 12) {
  const n = Array.isArray(y) ? y.length : 0;
  if (n < 2) {
    return { observed: y || [], trend: y || [], seasonal: new Array(n).fill(0), resid: new Array(n).fill(0), fallback: true };
  }

  if (n < 2 * period) {
    const xIdx = y.map((_, i) => i);
    const { slope, intercept } = olsRegression(xIdx, y);
    const trend = xIdx.map((t) => intercept + slope * t);
    const seasonal = new Array(n).fill(0);
    const resid = y.map((v, i) => v - trend[i]);
    return { observed: y.slice(), trend, seasonal, resid, fallback: true };
  }

  const half = Math.floor(period / 2); // 6 for period=12
  const trend = new Array(n).fill(NaN);

  // Two-sided 2x12 moving average matching statsmodels convolution_filter
  for (let t = half; t <= n - half - 1; t += 1) {
    let sum = 0.5 * y[t - half] + 0.5 * y[t + half];
    for (let k = -half + 1; k <= half - 1; k += 1) {
      sum += y[t + k];
    }
    trend[t] = sum / period;
  }

  const front = half;
  const back = n - half - 1;
  const npoints = period; // extrapolate_trend = 'freq' passes period-1 + 1 = period
  const frontLast = Math.min(front + npoints, back);
  const backFirst = Math.max(front, back - npoints);

  // Front extrapolation
  const fx = [];
  const fy = [];
  for (let i = front; i < frontLast; i += 1) {
    fx.push(i);
    fy.push(trend[i]);
  }
  const frontOls = olsRegression(fx, fy);
  for (let i = 0; i < front; i += 1) {
    trend[i] = frontOls.intercept + frontOls.slope * i;
  }

  // Back extrapolation
  const bx = [];
  const by = [];
  for (let i = backFirst; i < back; i += 1) {
    bx.push(i);
    by.push(trend[i]);
  }
  const backOls = olsRegression(bx, by);
  for (let i = back + 1; i < n; i += 1) {
    trend[i] = backOls.intercept + backOls.slope * i;
  }

  const detrended = y.map((v, i) => v - trend[i]);
  const periodAverages = new Array(period).fill(0);
  for (let p = 0; p < period; p += 1) {
    let sum = 0;
    let cnt = 0;
    for (let i = p; i < n; i += period) {
      if (Number.isFinite(detrended[i])) {
        sum += detrended[i];
        cnt += 1;
      }
    }
    periodAverages[p] = cnt > 0 ? sum / cnt : 0;
  }

  const meanSeas = periodAverages.reduce((a, b) => a + b, 0) / period;
  for (let p = 0; p < period; p += 1) {
    periodAverages[p] -= meanSeas;
  }

  const seasonal = new Array(n);
  const resid = new Array(n);
  for (let i = 0; i < n; i += 1) {
    seasonal[i] = periodAverages[i % period];
    resid[i] = detrended[i] - seasonal[i];
  }

  return {
    observed: y.slice(),
    trend,
    seasonal,
    resid,
    fallback: false
  };
}
