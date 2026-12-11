import { createRng, randNorm } from '../core/rng.js';
import { DEFAULT_MC_SEED } from '../core/version.js';

export function evalScenario(baseAgg, dQ, dP, elast, dCogs, dOpex, waccPct, nMonths) {
  const qMult = Math.max(0.2, (1 + dQ) * (1 + elast * dP));
  const pMult = Math.max(0.2, 1 + dP);
  const simRev = baseAgg.revReal * qMult * pMult;
  const simCogs = baseAgg.cogsReal * qMult * (1 + dCogs);
  const simOpex = baseAgg.opexReal * (1 + dOpex);
  const simEbitda = simRev - simCogs - simOpex;
  const simTaxCapex = Math.max(0, simEbitda * 0.24) + simRev * 0.026;
  const simFcf = simEbitda - simTaxCapex;

  const wacc = Math.max(0.03, waccPct / 100);
  const annualFcf = simFcf * (12 / Math.max(1, nMonths || 12));
  let npv5y = 0;
  for (let yr = 1; yr <= 5; yr += 1) {
    npv5y += (annualFcf * Math.pow(1.04, yr - 1)) / Math.pow(1 + wacc, yr);
  }
  return {
    rev: simRev,
    ebitda: simEbitda,
    margin: simRev > 0 ? simEbitda / simRev : 0,
    fcf: simFcf,
    npv5y
  };
}

export function computeTornadoLevers(baseAgg, w, nMonths, simEbitda) {
  const dQ = w.dQ / 100;
  const dP = w.dP / 100;
  const dC = w.dCogs / 100;
  const dO = w.dOpex / 100;

  return [
    {
      label: 'Precio / Tarifa (±10%)',
      lo: evalScenario(baseAgg, dQ, dP - 0.10, w.elast, dC, dO, w.wacc, nMonths).ebitda - simEbitda,
      hi: evalScenario(baseAgg, dQ, dP + 0.10, w.elast, dC, dO, w.wacc, nMonths).ebitda - simEbitda
    },
    {
      label: 'Volumen Q (±10%)',
      lo: evalScenario(baseAgg, dQ - 0.10, dP, w.elast, dC, dO, w.wacc, nMonths).ebitda - simEbitda,
      hi: evalScenario(baseAgg, dQ + 0.10, dP, w.elast, dC, dO, w.wacc, nMonths).ebitda - simEbitda
    },
    {
      label: 'Costo Directo COGS (∓10%)',
      lo: evalScenario(baseAgg, dQ, dP, w.elast, dC + 0.10, dO, w.wacc, nMonths).ebitda - simEbitda,
      hi: evalScenario(baseAgg, dQ, dP, w.elast, dC - 0.10, dO, w.wacc, nMonths).ebitda - simEbitda
    },
    {
      label: 'Gastos OPEX (∓10%)',
      lo: evalScenario(baseAgg, dQ, dP, w.elast, dC, dO + 0.10, w.wacc, nMonths).ebitda - simEbitda,
      hi: evalScenario(baseAgg, dQ, dP, w.elast, dC, dO - 0.10, w.wacc, nMonths).ebitda - simEbitda
    }
  ].sort((a, b) => Math.abs(a.hi - a.lo) - Math.abs(b.hi - b.lo));
}

export function aggregateHistogram(values, numBins = 38) {
  if (!values || values.length === 0) return [];
  const min = values[0];
  const max = values[values.length - 1];
  const span = max - min;
  if (span <= 0) {
    return [{ x0: min, x1: max, mid: min, count: values.length }];
  }
  const step = span / numBins;
  const counts = new Uint32Array(numBins);
  for (let i = 0; i < values.length; i += 1) {
    const idx = Math.min(numBins - 1, Math.max(0, Math.floor((values[i] - min) / step)));
    counts[idx] += 1;
  }
  const bins = new Array(numBins);
  for (let b = 0; b < numBins; b += 1) {
    const x0 = min + b * step;
    const x1 = x0 + step;
    bins[b] = { x0, x1, mid: (x0 + x1) * 0.5, count: counts[b] };
  }
  return bins;
}

export function runMonteCarloLegacy(baseAgg, whatIf, nMonths, options = {}) {
  const nowFn = () => (typeof performance !== 'undefined' && typeof performance.now === 'function' ? performance.now() : Date.now());
  const tStart = nowFn();
  const nSim = Math.max(100, Number(options.iterations) || 2000);
  const mcSeed = Number.isFinite(Number(options.mcSeed)) ? Number(options.mcSeed) : DEFAULT_MC_SEED;
  const onProgress = typeof options.onProgress === 'function' ? options.onProgress : null;
  const progressStep = Number(options.progressStep) || 500;

  const rng = createRng(mcSeed);
  const mcEbitda = new Float64Array(nSim);
  let beatTarget = 0;

  const baseQ = whatIf.dQ / 100;
  const baseP = whatIf.dP / 100;
  const baseC = whatIf.dCogs / 100;
  const baseO = whatIf.dOpex / 100;

  for (let i = 0; i < nSim; i += 1) {
    const sQ = baseQ + 0.085 * randNorm(rng);
    const sP = baseP + 0.042 * randNorm(rng);
    const sC = baseC + 0.048 * randNorm(rng);
    const sO = baseO + 0.038 * randNorm(rng);
    const rSim = evalScenario(baseAgg, sQ, sP, whatIf.elast, sC, sO, whatIf.wacc, nMonths);
    mcEbitda[i] = rSim.ebitda;
    if (rSim.ebitda >= baseAgg.ebitdaBudget) beatTarget += 1;
    if (onProgress && ((i + 1) % progressStep === 0 || i + 1 === nSim)) {
      onProgress(i + 1, nSim);
    }
  }

  mcEbitda.sort();
  const k05 = Math.floor(0.05 * nSim);
  const p05 = mcEbitda[k05];
  let tailSum = 0;
  for (let i = 0; i < k05; i += 1) tailSum += mcEbitda[i];
  const cvar95 = tailSum / Math.max(1, k05);
  const p50 = mcEbitda[Math.floor(0.50 * nSim)];
  const p90 = mcEbitda[Math.floor(0.90 * nSim)];
  const probBeat = beatTarget / nSim;
  const bins = aggregateHistogram(mcEbitda, 38);
  const elapsedMs = nowFn() - tStart;

  return {
    nSim,
    mcSeed,
    p05,
    cvar95,
    p50,
    p90,
    probBeat,
    bins,
    elapsedMs
  };
}
