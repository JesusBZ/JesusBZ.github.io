import { runHoltWinters } from './hw.js';
import { fitBestHoltWinters } from './optimize.js';
import { forecastMa3, forecastNaive, forecastSeasonalNaive } from './baselines.js';

export function computeRollingBacktest(y, options = {}) {
  const n = Array.isArray(y) ? y.length : 0;
  const H = Number(options.horizon) || 3;
  const optimize = options.optimize !== false;
  const fixedParams = options.fixedParams || { alpha: 0.3, beta: 0.1, gamma: 0.2 };

  if (n < 24 + H) {
    return { unavailable: true, reason: `Se requieren al menos ${24 + H} meses (actual: ${n})`, models: [] };
  }

  const acc = new Map();
  const modelOrder = ['hw_add', 'hw_mul', 'snaive', 'naive', 'ma3'];
  const labels = {
    hw_add: 'Holt-Winters Aditivo',
    hw_mul: 'Holt-Winters Multiplicativo',
    snaive: 'Naive Estacional (m=12)',
    naive: 'Naive (Último Valor)',
    ma3: 'Media Móvil (3M)'
  };
  for (const id of modelOrder) {
    acc.set(id, { ape: [], smape: [], mase: [] });
  }

  for (let t0 = 24; t0 <= n - H; t0 += 1) {
    const yTrain = y.slice(0, t0);
    const actuals = y.slice(t0, t0 + H);

    // In-sample seasonal naive scale for MASE
    let scaleSum = 0;
    const scaleCount = t0 - 12;
    for (let t = 12; t < t0; t += 1) {
      scaleSum += Math.abs(yTrain[t] - yTrain[t - 12]);
    }
    const scaleT0 = Math.max(1e-9, scaleSum / Math.max(1, scaleCount));

    const predsByModel = {};
    if (optimize) {
      predsByModel.hw_add = fitBestHoltWinters(yTrain, { model: 'add', horizon: H }).forecast;
      if (yTrain.every((v) => v > 0)) {
        predsByModel.hw_mul = fitBestHoltWinters(yTrain, { model: 'mul', horizon: H }).forecast;
      }
    } else {
      predsByModel.hw_add = runHoltWinters(yTrain, { model: 'add', horizon: H, ...fixedParams }).forecast;
      if (yTrain.every((v) => v > 0)) {
        predsByModel.hw_mul = runHoltWinters(yTrain, { model: 'mul', horizon: H, ...fixedParams }).forecast;
      }
    }
    predsByModel.snaive = forecastSeasonalNaive(yTrain, H, 12);
    predsByModel.naive = forecastNaive(yTrain, H);
    predsByModel.ma3 = forecastMa3(yTrain, H);

    for (const id of Object.keys(predsByModel)) {
      const preds = predsByModel[id];
      const bucket = acc.get(id);
      for (let h = 0; h < H; h += 1) {
        const a = actuals[h];
        const f = preds[h];
        const absErr = Math.abs(a - f);
        bucket.ape.push(absErr / Math.max(1e-9, Math.abs(a)));
        bucket.smape.push((2 * absErr) / Math.max(1e-9, Math.abs(a) + Math.abs(f)));
        bucket.mase.push(absErr / scaleT0);
      }
    }
  }

  const meanArr = (arr) => (arr.length ? arr.reduce((s, v) => s + v, 0) / arr.length : null);
  const models = [];
  for (const id of modelOrder) {
    const b = acc.get(id);
    if (!b.ape.length) continue;
    models.push({
      id,
      label: labels[id],
      nErrors: b.ape.length,
      mape: meanArr(b.ape),
      smape: meanArr(b.smape),
      mase: meanArr(b.mase)
    });
  }

  models.sort((a, b) => a.mape - b.mape);
  const bestModelId = models.length ? models[0].id : null;

  return {
    unavailable: false,
    horizon: H,
    origins: (n - H) - 24 + 1,
    bestModelId,
    models
  };
}
