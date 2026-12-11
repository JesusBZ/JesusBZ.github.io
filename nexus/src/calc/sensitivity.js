import { evalScenario } from './scenario.js';

export const SENS_GRID_STEPS = [-20, -15, -10, -5, 0, 5, 10, 15, 20];

export function computeSpider(baseAgg, whatIf, nMonths) {
  const baseQ = (Number(whatIf.dQ) || 0) / 100;
  const baseP = (Number(whatIf.dP) || 0) / 100;
  const baseC = (Number(whatIf.dCogs) || 0) / 100;
  const baseO = (Number(whatIf.dOpex) || 0) / 100;
  const elast = Number(whatIf.elast ?? -0.65);
  const wacc = Number(whatIf.wacc ?? 7.5);
  const baseRes = evalScenario(baseAgg, baseQ, baseP, elast, baseC, baseO, wacc, nMonths);

  const levers = [
    { key: 'price', label: 'Precio / Tarifa', evalAt: (s) => evalScenario(baseAgg, baseQ, baseP + s, elast, baseC, baseO, wacc, nMonths) },
    { key: 'qty', label: 'Volumen Q', evalAt: (s) => evalScenario(baseAgg, baseQ + s, baseP, elast, baseC, baseO, wacc, nMonths) },
    { key: 'cogs', label: 'Costo COGS', evalAt: (s) => evalScenario(baseAgg, baseQ, baseP, elast, baseC + s, baseO, wacc, nMonths) },
    { key: 'opex', label: 'Gastos OPEX', evalAt: (s) => evalScenario(baseAgg, baseQ, baseP, elast, baseC, baseO + s, wacc, nMonths) }
  ];

  const series = levers.map((lv) => ({
    key: lv.key,
    label: lv.label,
    points: SENS_GRID_STEPS.map((pct) => {
      const e = lv.evalAt(pct / 100).ebitda;
      return { pct, ebitda: e, deltaVsBase: e - baseRes.ebitda };
    })
  }));

  return { stepsPct: SENS_GRID_STEPS, baseEbitda: baseRes.ebitda, series };
}

export function computeTwoWayHeatmap(baseAgg, whatIf, nMonths) {
  const elast = Number(whatIf.elast ?? -0.65);
  const dC = (Number(whatIf.dCogs) || 0) / 100;
  const dO = (Number(whatIf.dOpex) || 0) / 100;
  const wacc = Number(whatIf.wacc ?? 7.5);

  const dpGrid = SENS_GRID_STEPS;
  const dqGrid = SENS_GRID_STEPS;
  const matrix = [];
  let minEbitda = Infinity;
  let maxEbitda = -Infinity;

  for (let yi = 0; yi < dqGrid.length; yi += 1) {
    const dq = dqGrid[yi] / 100;
    const row = [];
    for (let xi = 0; xi < dpGrid.length; xi += 1) {
      const dp = dpGrid[xi] / 100;
      const val = evalScenario(baseAgg, dq, dp, elast, dC, dO, wacc, nMonths).ebitda;
      row.push(val);
      if (val < minEbitda) minEbitda = val;
      if (val > maxEbitda) maxEbitda = val;
    }
    matrix.push(row);
  }

  return { dpGrid, dqGrid, matrix, minEbitda, maxEbitda };
}

export function computeBreakevenAndDol(baseAgg, whatIf, nMonths) {
  const sim = evalScenario(
    baseAgg,
    (Number(whatIf.dQ) || 0) / 100,
    (Number(whatIf.dP) || 0) / 100,
    Number(whatIf.elast ?? -0.65),
    (Number(whatIf.dCogs) || 0) / 100,
    (Number(whatIf.dOpex) || 0) / 100,
    Number(whatIf.wacc ?? 7.5),
    nMonths
  );
  const cmRatio = sim.rev > 0 ? sim.cm / sim.rev : 0;
  const breakevenRev = cmRatio > 0 ? sim.opex / cmRatio : Infinity;
  const safetyMarginUsd = Number.isFinite(breakevenRev) ? sim.rev - breakevenRev : -sim.opex;
  const safetyMarginPct = sim.rev > 0 && Number.isFinite(breakevenRev) ? safetyMarginUsd / sim.rev : 0;
  const dol = Math.abs(sim.ebitda) > 1e-6 ? sim.cm / sim.ebitda : (sim.cm > 0 ? Infinity : 0);

  return {
    rev: sim.rev,
    cm: sim.cm,
    cmRatio,
    opex: sim.opex,
    ebitda: sim.ebitda,
    breakevenRev,
    safetyMarginUsd,
    safetyMarginPct,
    dol
  };
}
