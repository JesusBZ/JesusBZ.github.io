import { createInitialState } from './store.js';

export function countActiveSettings(state, defaults = createInitialState()) {
  const s = state || defaults;
  const f = s.filters || {};
  let global = 0;
  for (const key of ['year', 'quarter', 'region', 'segment', 'unit']) {
    if (f[key] && f[key] !== 'ALL') global += 1;
  }

  let analytics = 0;
  if (s.lab) {
    if (s.lab.metric !== defaults.lab.metric) analytics += 1;
    if (Number(s.lab.horizon) !== Number(defaults.lab.horizon)) analytics += 1;
    if (Number(s.lab.ci) !== Number(defaults.lab.ci)) analytics += 1;
    if (Number(s.lab.zThresh) !== Number(defaults.lab.zThresh)) analytics += 1;
  }
  if (s.forecastModel !== defaults.forecastModel) analytics += 1;
  if (s.regModel !== defaults.regModel) analytics += 1;
  if (Number(s.bootSeed) !== Number(defaults.bootSeed)) analytics += 1;

  let whatif = 0;
  if (s.whatIf) {
    for (const k of ['dQ', 'dP', 'elast', 'dCogs', 'dOpex', 'wacc']) {
      if (Number(s.whatIf[k]) !== Number(defaults.whatIf[k])) whatif += 1;
    }
  }
  if (s.dcf) {
    for (const k of ['tax', 'capex', 'da', 'g5', 'gTerm']) {
      if (Number(s.dcf[k]) !== Number(defaults.dcf[k])) whatif += 1;
    }
  }
  if (Number(s.mcIterations) !== Number(defaults.mcIterations)) whatif += 1;
  if (Number(s.mcSeed) !== Number(defaults.mcSeed)) whatif += 1;
  if (s.mcDist !== defaults.mcDist) whatif += 1;
  if (s.mcSampling !== defaults.mcSampling) whatif += 1;
  if (s.mcCorr !== defaults.mcCorr) whatif += 1;

  let explorer = 0;
  if (s.pivot?.groupBy && s.pivot.groupBy !== defaults.pivot.groupBy) explorer += 1;
  if (s.pivot?.search && String(s.pivot.search).trim() !== '') explorer += 1;

  return {
    global,
    perTab: {
      bi: 0,
      pnl: 0,
      analytics,
      whatif,
      explorer
    }
  };
}
