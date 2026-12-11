import { createRng } from '../../core/rng.js';
import { DEFAULT_BOOT_SEED } from '../../core/version.js';
import { quantileSorted } from '../stats/quantile.js';

export function bootstrapPredictionIntervals(fitResult, options = {}) {
  const horizon = Math.max(1, Number(options.horizon) || fitResult.forecast?.length || 12);
  const ci = Number(options.ci) || 0.95;
  const B = Math.max(20, Number(options.B) || 500);
  const bootSeed = Number.isFinite(Number(options.bootSeed)) ? Number(options.bootSeed) : DEFAULT_BOOT_SEED;

  const { residuals, state } = fitResult;
  const n = residuals.length;
  const rng = createRng(bootSeed);

  const trajectories = Array.from({ length: horizon }, () => new Float64Array(B));
  const { model, alpha, beta, gamma } = state;
  const L = 12;

  for (let b = 0; b < B; b += 1) {
    let curL = state.l;
    let curB = state.b;
    const curS = state.s.slice();

    for (let h = 0; h < horizon; h += 1) {
      const idx = (state.n + h) % L;
      const lp = curL;
      const bp = curB;
      let yHat;
      let sPrev = 0;

      if (model === 'linear') {
        yHat = lp + bp;
      } else if (model === 'mul') {
        sPrev = curS[idx];
        yHat = (lp + bp) * sPrev;
      } else {
        sPrev = curS[idx];
        yHat = lp + bp + sPrev;
      }

      const err = residuals[Math.floor(rng() * n)];
      const yStar = yHat + err;
      trajectories[h][b] = yStar;

      if (model === 'linear') {
        curL = alpha * yStar + (1 - alpha) * (lp + bp);
        curB = beta * (curL - lp) + (1 - beta) * bp;
      } else if (model === 'mul') {
        const safeS = sPrev !== 0 ? sPrev : 1e-12;
        const safeDenom = (lp + bp) !== 0 ? (lp + bp) : 1e-12;
        curL = alpha * (yStar / safeS) + (1 - alpha) * (lp + bp);
        curB = beta * (curL - lp) + (1 - beta) * bp;
        curS[idx] = gamma * (yStar / safeDenom) + (1 - gamma) * sPrev;
      } else {
        curL = alpha * (yStar - sPrev) + (1 - alpha) * (lp + bp);
        curB = beta * (curL - lp) + (1 - beta) * bp;
        curS[idx] = gamma * (yStar - lp - bp) + (1 - gamma) * sPrev;
      }
    }
  }

  const alphaLo = (1 - ci) * 0.5;
  const alphaHi = 1 - alphaLo;
  const lo = new Array(horizon);
  const up = new Array(horizon);
  const mid = new Array(horizon);

  for (let h = 0; h < horizon; h += 1) {
    const arr = trajectories[h];
    arr.sort();
    lo[h] = quantileSorted(arr, alphaLo);
    up[h] = quantileSorted(arr, alphaHi);
    mid[h] = quantileSorted(arr, 0.5);
  }

  return { B, bootSeed, ci, lo, up, mid };
}
