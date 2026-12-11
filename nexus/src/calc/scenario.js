export function evalScenario(baseAgg, dQ, dP, elast, dCogs, dOpex, waccPct, nMonths) {
  const pMult = Math.max(0.2, 1 + dP);
  const qMult = Math.max(0.2, (1 + dQ) * Math.pow(pMult, elast));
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
    cogs: simCogs,
    opex: simOpex,
    cm: simRev - simCogs,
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
    return [{ x0: min, x1: max, mid: min, count: values.length, relFreq: 1 }];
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
    bins[b] = { x0, x1, mid: (x0 + x1) * 0.5, count: counts[b], relFreq: counts[b] / values.length };
  }
  return bins;
}
