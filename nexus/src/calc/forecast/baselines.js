export function forecastNaive(y, horizon = 12) {
  if (!y || !y.length) return [];
  const last = y[y.length - 1];
  return new Array(horizon).fill(last);
}

export function forecastSeasonalNaive(y, horizon = 12, period = 12) {
  if (!y || !y.length) return [];
  const n = y.length;
  if (n < period) return forecastNaive(y, horizon);
  const out = new Array(horizon);
  for (let h = 1; h <= horizon; h += 1) {
    const idx = n - period + ((h - 1) % period);
    out[h - 1] = y[idx];
  }
  return out;
}

export function forecastMa3(y, horizon = 12) {
  if (!y || !y.length) return [];
  const n = y.length;
  const k = Math.min(3, n);
  let sum = 0;
  for (let i = n - k; i < n; i += 1) sum += y[i];
  return new Array(horizon).fill(sum / k);
}
