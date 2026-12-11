import { createRng, randNorm } from '../../core/rng.js';
import { DEFAULT_MC_SEED } from '../../core/version.js';
import { normInv } from '../stats/distributions.js';
import { quantileSorted } from '../stats/quantile.js';
import { aggregateHistogram, evalScenario } from '../scenario.js';
import { applyCholesky, getCorrelationFactor, getCorrelationMatrix, RISK_SIGMAS } from './correlation.js';
import { clampProb, sampleMarginalFromNormZ } from './dists.js';

function generateLhsNormals(nSim, dims, rng) {
  const out = Array.from({ length: dims }, () => new Float64Array(nSim));
  const perm = new Int32Array(nSim);

  for (let d = 0; d < dims; d += 1) {
    for (let i = 0; i < nSim; i += 1) perm[i] = i;
    for (let i = nSim - 1; i > 0; i -= 1) {
      const j = Math.floor(rng() * (i + 1));
      const tmp = perm[i];
      perm[i] = perm[j];
      perm[j] = tmp;
    }
    for (let i = 0; i < nSim; i += 1) {
      const u = clampProb((perm[i] + rng()) / nSim);
      out[d][i] = normInv(u);
    }
  }
  return out;
}

export function runMonteCarlo(baseAgg, whatIf, nMonths, options = {}) {
  const nowFn = () => (typeof performance !== 'undefined' && typeof performance.now === 'function' ? performance.now() : Date.now());
  const tStart = nowFn();

  const nSim = Math.max(100, Number(options.iterations) || 2000);
  const mcSeed = Number.isFinite(Number(options.mcSeed)) ? Number(options.mcSeed) : DEFAULT_MC_SEED;
  const dist = options.dist || 'truncnorm';
  const sampling = options.sampling || 'mc';
  const corrPreset = options.corr || 'base';
  const onProgress = typeof options.onProgress === 'function' ? options.onProgress : null;
  const progressStep = Number(options.progressStep) || 500;

  const rng = createRng(mcSeed);
  const L = getCorrelationFactor(corrPreset);
  const corrMatrix = getCorrelationMatrix(corrPreset);
  const lhsZ = sampling === 'lhs' ? generateLhsNormals(nSim, 4, rng) : null;

  const mcEbitda = new Float64Array(nSim);
  let beatTarget = 0;

  const baseQ = (Number(whatIf.dQ) || 0) / 100;
  const baseP = (Number(whatIf.dP) || 0) / 100;
  const baseC = (Number(whatIf.dCogs) || 0) / 100;
  const baseO = (Number(whatIf.dOpex) || 0) / 100;
  const elast = Number.isFinite(Number(whatIf.elast)) ? Number(whatIf.elast) : -0.65;
  const wacc = Number.isFinite(Number(whatIf.wacc)) ? Number(whatIf.wacc) : 7.5;

  const checkpointSet = new Set([100, 250, 500, 1000, 2000, 4000, 6000, 8000, 10000, nSim]);
  const convergence = [];

  // Welford running stats + checkpoint P50
  let wMean = 0;
  let wM2 = 0;

  for (let i = 0; i < nSim; i += 1) {
    const zIndep = lhsZ
      ? [lhsZ[0][i], lhsZ[1][i], lhsZ[2][i], lhsZ[3][i]]
      : [randNorm(rng), randNorm(rng), randNorm(rng), randNorm(rng)];
    const zCorr = applyCholesky(L, zIndep);

    const sQ = sampleMarginalFromNormZ(zCorr[0], dist, baseQ, RISK_SIGMAS[0]);
    const sP = sampleMarginalFromNormZ(zCorr[1], dist, baseP, RISK_SIGMAS[1]);
    const sC = sampleMarginalFromNormZ(zCorr[2], dist, baseC, RISK_SIGMAS[2]);
    const sO = sampleMarginalFromNormZ(zCorr[3], dist, baseO, RISK_SIGMAS[3]);

    const rSim = evalScenario(baseAgg, sQ, sP, elast, sC, sO, wacc, nMonths);
    const val = rSim.ebitda;
    mcEbitda[i] = val;
    if (val >= baseAgg.ebitdaBudget) beatTarget += 1;

    const k = i + 1;
    const delta = val - wMean;
    wMean += delta / k;
    wM2 += delta * (val - wMean);

    if (checkpointSet.has(k) && k <= nSim) {
      const sdK = k > 1 ? Math.sqrt(wM2 / (k - 1)) : 0;
      const seK = sdK / Math.sqrt(k);
      const prefix = Float64Array.from(mcEbitda.subarray(0, k)).sort();
      convergence.push({
        n: k,
        mean: wMean,
        p50: quantileSorted(prefix, 0.50),
        se: seK,
        relHalfWidthPct: Math.abs(wMean) > 1e-6 ? ((1.96 * seK) / Math.abs(wMean)) * 100 : 0
      });
    }

    if (onProgress && (k % progressStep === 0 || k === nSim)) {
      onProgress(k, nSim);
    }
  }

  const sorted = Float64Array.from(mcEbitda).sort();
  const mean = wMean;
  const sd = nSim > 1 ? Math.sqrt(wM2 / (nSim - 1)) : 0;
  const seMean = sd / Math.sqrt(nSim);
  const relHalfWidthPct = Math.abs(mean) > 1e-6 ? ((1.96 * seMean) / Math.abs(mean)) * 100 : 0;
  const converged = relHalfWidthPct < 0.5;

  const p05 = quantileSorted(sorted, 0.05);
  const p10 = quantileSorted(sorted, 0.10);
  const p50 = quantileSorted(sorted, 0.50);
  const p90 = quantileSorted(sorted, 0.90);

  let tailSum = 0;
  let tailCount = 0;
  for (let i = 0; i < nSim; i += 1) {
    if (sorted[i] <= p05) {
      tailSum += sorted[i];
      tailCount += 1;
    } else {
      break;
    }
  }
  const tailMeanP05 = tailCount > 0 ? tailSum / tailCount : p05;
  const var95 = mean - p05;
  const cvar95 = mean - tailMeanP05;
  const probBeat = beatTarget / nSim;
  const bins = aggregateHistogram(sorted, 38);

  const nCdf = 200;
  const cdfPoints = new Array(nCdf);
  for (let j = 0; j < nCdf; j += 1) {
    const p = (j + 0.5) / nCdf;
    cdfPoints[j] = { x: quantileSorted(sorted, p), y: p };
  }

  return {
    nSim,
    mcSeed,
    dist,
    sampling,
    corr: corrPreset,
    corrMatrix,
    mean,
    sd,
    seMean,
    relHalfWidthPct,
    converged,
    p05,
    p10,
    p50,
    p90,
    tailMeanP05,
    var95,
    cvar95,
    probBeat,
    bins,
    cdfPoints,
    convergence,
    elapsedMs: nowFn() - tStart
  };
}
