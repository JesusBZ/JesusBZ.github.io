export function runHoltWinters(y, options = {}) {
  const n = Array.isArray(y) ? y.length : 0;
  const horizon = Math.max(1, Number(options.horizon) || 12);
  let model = options.model || 'add';
  const alpha = options.alpha ?? 0.3;
  const beta = options.beta ?? 0.1;
  const gamma = options.gamma ?? 0.2;

  if (n < 4) {
    return { insufficient: true, count: n };
  }

  const L = 12;
  if (n < 24 || model === 'linear') {
    model = 'linear';
    let l = y[0];
    let b = y[1] - y[0];
    const fitted = new Array(n);
    for (let t = 0; t < n; t += 1) {
      fitted[t] = l + b;
      const lp = l;
      const bp = b;
      l = alpha * y[t] + (1 - alpha) * (lp + bp);
      b = beta * (l - lp) + (1 - beta) * bp;
    }
    const forecast = new Array(horizon);
    for (let h = 1; h <= horizon; h += 1) {
      forecast[h - 1] = l + h * b;
    }
    return buildMetrics(y, fitted, forecast, { l, b, s: [], n, model, alpha, beta, gamma: 0 });
  }

  if (model === 'mul' && y.some((v) => v <= 0)) {
    model = 'add';
  }

  let sum0 = 0;
  let sum1 = 0;
  for (let i = 0; i < L; i += 1) {
    sum0 += y[i];
    sum1 += y[L + i];
  }
  const l0 = sum0 / L;
  const b0 = (sum1 / L - l0) / L;
  const s = new Array(L);
  for (let i = 0; i < L; i += 1) {
    s[i] = model === 'mul' ? (l0 !== 0 ? y[i] / l0 : 1) : (y[i] - l0);
  }

  let l = l0;
  let b = b0;
  const fitted = new Array(n);

  if (model === 'mul') {
    for (let t = 0; t < n; t += 1) {
      const idx = t % L;
      const sPrev = s[idx] || 1e-12;
      const lp = l;
      const bp = b;
      const pred = (lp + bp) * sPrev;
      fitted[t] = pred;
      l = alpha * (y[t] / sPrev) + (1 - alpha) * (lp + bp);
      b = beta * (l - lp) + (1 - beta) * bp;
      const denom = lp + bp;
      s[idx] = gamma * (denom !== 0 ? y[t] / denom : sPrev) + (1 - gamma) * sPrev;
    }
    const forecast = new Array(horizon);
    for (let h = 1; h <= horizon; h += 1) {
      forecast[h - 1] = (l + h * b) * s[(n + h - 1) % L];
    }
    return buildMetrics(y, fitted, forecast, { l, b, s, n, model, alpha, beta, gamma });
  }

  for (let t = 0; t < n; t += 1) {
    const idx = t % L;
    const sPrev = s[idx];
    const lp = l;
    const bp = b;
    const pred = lp + bp + sPrev;
    fitted[t] = pred;
    l = alpha * (y[t] - sPrev) + (1 - alpha) * (lp + bp);
    b = beta * (l - lp) + (1 - beta) * bp;
    s[idx] = gamma * (y[t] - lp - bp) + (1 - gamma) * sPrev;
  }
  const forecast = new Array(horizon);
  for (let h = 1; h <= horizon; h += 1) {
    forecast[h - 1] = l + h * b + s[(n + h - 1) % L];
  }
  return buildMetrics(y, fitted, forecast, { l, b, s, n, model, alpha, beta, gamma });
}

function buildMetrics(y, fitted, forecast, state) {
  const n = y.length;
  const residuals = new Array(n);
  let sse = 0;
  let absPct = 0;
  let meanY = 0;
  for (let i = 0; i < n; i += 1) meanY += y[i];
  meanY /= n;
  let ssTot = 0;

  for (let i = 0; i < n; i += 1) {
    const err = y[i] - fitted[i];
    residuals[i] = err;
    sse += err * err;
    absPct += Math.abs(err) / Math.max(1e-9, Math.abs(y[i]));
    const d = y[i] - meanY;
    ssTot += d * d;
  }

  const rmse = Math.sqrt(sse / n);
  const mape = absPct / n;
  const r2 = ssTot > 0 ? 1 - sse / ssTot : 0;

  return {
    insufficient: false,
    model: state.model,
    alpha: state.alpha,
    beta: state.beta,
    gamma: state.gamma,
    fitted,
    forecast,
    residuals,
    sse,
    rmse,
    mape,
    r2,
    state
  };
}
