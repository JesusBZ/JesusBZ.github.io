import { runHoltWinters } from './hw.js';

function sigmoid(theta) {
  const clamped = Math.max(-30, Math.min(30, theta));
  return 1 / (1 + Math.exp(-clamped));
}

function logit(p) {
  const c = Math.max(1e-6, Math.min(1 - 1e-6, p));
  return Math.log(c / (1 - c));
}

function nelderMead(fn, start, { step = 0.5, maxIter = 800, relTol = 1e-12 } = {}) {
  const dim = start.length;
  const simplex = [{ x: start.slice(), fx: fn(start) }];

  for (let i = 0; i < dim; i += 1) {
    const pt = start.slice();
    pt[i] += step;
    simplex.push({ x: pt, fx: fn(pt) });
  }

  const rho = 1.0;
  const chi = 2.0;
  const gamma = 0.5;
  const sigma = 0.5;

  for (let iter = 0; iter < maxIter; iter += 1) {
    simplex.sort((a, b) => a.fx - b.fx);
    const fMin = simplex[0].fx;
    const fMax = simplex[dim].fx;
    if (fMax - fMin <= relTol * Math.max(1, Math.abs(fMin))) {
      break;
    }

    const centroid = new Array(dim).fill(0);
    for (let i = 0; i < dim; i += 1) {
      for (let d = 0; d < dim; d += 1) centroid[d] += simplex[i].x[d] / dim;
    }

    const worst = simplex[dim];
    const xR = centroid.map((c, d) => c + rho * (c - worst.x[d]));
    const fR = fn(xR);

    if (fR >= simplex[0].fx && fR < simplex[dim - 1].fx) {
      simplex[dim] = { x: xR, fx: fR };
      continue;
    }

    if (fR < simplex[0].fx) {
      const xE = centroid.map((c, d) => c + chi * (xR[d] - c));
      const fE = fn(xE);
      simplex[dim] = fE < fR ? { x: xE, fx: fE } : { x: xR, fx: fR };
      continue;
    }

    if (fR < worst.fx) {
      const xC = centroid.map((c, d) => c + gamma * (xR[d] - c));
      const fC = fn(xC);
      if (fC <= fR) {
        simplex[dim] = { x: xC, fx: fC };
        continue;
      }
    } else {
      const xC = centroid.map((c, d) => c - gamma * (c - worst.x[d]));
      const fC = fn(xC);
      if (fC < worst.fx) {
        simplex[dim] = { x: xC, fx: fC };
        continue;
      }
    }

    for (let i = 1; i <= dim; i += 1) {
      simplex[i].x = simplex[i].x.map((v, d) => simplex[0].x[d] + sigma * (v - simplex[0].x[d]));
      simplex[i].fx = fn(simplex[i].x);
    }
  }

  simplex.sort((a, b) => a.fx - b.fx);
  return simplex[0];
}

function optimizeSingleModel(y, model, horizon) {
  const isLinear = model === 'linear';
  const startTheta = isLinear ? [logit(0.3), logit(0.1)] : [logit(0.3), logit(0.1), logit(0.2)];

  const obj = (theta) => {
    const alpha = sigmoid(theta[0]);
    const beta = sigmoid(theta[1]);
    const gamma = isLinear ? 0 : sigmoid(theta[2]);
    const res = runHoltWinters(y, { model, alpha, beta, gamma, horizon: 1 });
    return res.sse;
  };

  const pass1 = nelderMead(obj, startTheta, { step: 0.5, maxIter: 800, relTol: 1e-12 });
  const pass2 = nelderMead(obj, pass1.x, { step: 0.25, maxIter: 800, relTol: 1e-12 });
  const bestTheta = pass2.fx <= pass1.fx ? pass2.x : pass1.x;

  const alpha = sigmoid(bestTheta[0]);
  const beta = sigmoid(bestTheta[1]);
  const gamma = isLinear ? 0 : sigmoid(bestTheta[2]);
  const fit = runHoltWinters(y, { model, alpha, beta, gamma, horizon });

  const n = y.length;
  const k = isLinear ? 4 : 16; // k = 3 + 2 + 11 for seasonal; 2 + 2 for Holt linear
  const aic = n * Math.log(Math.max(1e-18, fit.sse / n)) + 2 * k;
  const aicc = n > k + 1 ? aic + (2 * k * (k + 1)) / (n - k - 1) : aic;

  return {
    ...fit,
    k,
    aic,
    aicc
  };
}

export function fitBestHoltWinters(y, options = {}) {
  const n = Array.isArray(y) ? y.length : 0;
  if (n < 4) {
    return { insufficient: true, count: n };
  }

  const horizon = Math.max(1, Number(options.horizon) || 12);
  const reqModel = options.model || 'auto';

  if (n < 24 || reqModel === 'linear') {
    const res = optimizeSingleModel(y, 'linear', horizon);
    return { ...res, label: 'Holt sin estacionalidad (n<24)' };
  }

  const allPositive = y.every((v) => v > 0);
  if (reqModel === 'add') {
    return { ...optimizeSingleModel(y, 'add', horizon), label: 'Holt-Winters Aditivo' };
  }
  if (reqModel === 'mul') {
    if (!allPositive) {
      return { ...optimizeSingleModel(y, 'add', horizon), label: 'Holt-Winters Aditivo (fallback y<=0)' };
    }
    return { ...optimizeSingleModel(y, 'mul', horizon), label: 'Holt-Winters Multiplicativo' };
  }

  // auto mode: min AIC between additive and multiplicative
  const addRes = optimizeSingleModel(y, 'add', horizon);
  if (!allPositive) {
    return { ...addRes, label: 'Holt-Winters Aditivo' };
  }
  const mulRes = optimizeSingleModel(y, 'mul', horizon);
  if (mulRes.aic < addRes.aic) {
    return { ...mulRes, label: 'Holt-Winters Multiplicativo', candidates: { addAic: addRes.aic, mulAic: mulRes.aic } };
  }
  return { ...addRes, label: 'Holt-Winters Aditivo', candidates: { addAic: addRes.aic, mulAic: mulRes.aic } };
}
