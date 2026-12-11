import { NEXUS_VERSION } from './version.js';
import { t } from './i18n.js';

export const SCENARIO_JSON_SCHEMA = 'nexus.scenario.v1';

function clampNum(v, lo, hi, fallback) {
  const n = Number(v);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(lo, Math.min(hi, n));
}

export function buildScenarioJson(state = {}) {
  const w = state.whatIf || {};
  const d = state.dcf || {};
  return {
    schema: SCENARIO_JSON_SCHEMA,
    version: NEXUS_VERSION,
    seed: Number.isInteger(state.seed) ? state.seed : 20261121,
    mcIterations: state.mcIterations === 10000 ? 10000 : 2000,
    mcSeed: Number.isInteger(state.mcSeed) ? state.mcSeed : 777,
    mcDist: ['truncnorm', 'lognorm', 'triangular', 'triang'].includes(state.mcDist) ? state.mcDist : 'truncnorm',
    mcSampling: ['mc', 'lhs'].includes(state.mcSampling) ? state.mcSampling : 'mc',
    mcCorr: ['base', 'indep', 'stress'].includes(state.mcCorr) ? state.mcCorr : 'base',
    whatIf: {
      dQ: clampNum(w.dQ, -40, 40, 0),
      dP: clampNum(w.dP, -25, 25, 0),
      elast: clampNum(w.elast, -2.5, 0, -0.65),
      dCogs: clampNum(w.dCogs, -30, 30, 0),
      dOpex: clampNum(w.dOpex, -30, 30, 0),
      wacc: clampNum(w.wacc, 3, 25, 7.5)
    },
    dcf: {
      tax: clampNum(d.tax, 0, 60, 24),
      capex: clampNum(d.capex, 0, 30, 2.6),
      da: clampNum(d.da, 0, 30, 2.2),
      g5: clampNum(d.g5, -20, 35, 4),
      gTerm: clampNum(d.gTerm, 0, 10, 2)
    }
  };
}

export function parseScenarioJson(text) {
  let obj;
  try {
    obj = typeof text === 'string' ? JSON.parse(text) : text;
  } catch {
    throw new Error(t('scen.errJson', 'JSON de escenario malformado.'));
  }
  if (!obj || typeof obj !== 'object' || obj.schema !== SCENARIO_JSON_SCHEMA) {
    throw new Error(t('scen.errSchema', 'Esquema inválido: se esperaba nexus.scenario.v1.'));
  }
  const w = obj.whatIf || {};
  const d = obj.dcf || {};
  return {
    schema: SCENARIO_JSON_SCHEMA,
    seed: Number.isFinite(Number(obj.seed)) ? Math.max(0, Math.round(Number(obj.seed))) : undefined,
    mcIterations: Number(obj.mcIterations) === 10000 ? 10000 : 2000,
    mcSeed: Math.round(clampNum(obj.mcSeed, 0, 999999999, 777)),
    mcDist: ['truncnorm', 'lognorm', 'triangular', 'triang'].includes(obj.mcDist) ? (obj.mcDist === 'triang' ? 'triangular' : obj.mcDist) : 'truncnorm',
    mcSampling: ['mc', 'lhs'].includes(obj.mcSampling) ? obj.mcSampling : 'mc',
    mcCorr: ['base', 'indep', 'stress'].includes(obj.mcCorr) ? obj.mcCorr : 'base',
    whatIf: {
      dQ: clampNum(w.dQ, -40, 40, 0),
      dP: clampNum(w.dP, -25, 25, 0),
      elast: clampNum(w.elast, -2.5, 0, -0.65),
      dCogs: clampNum(w.dCogs, -30, 30, 0),
      dOpex: clampNum(w.dOpex, -30, 30, 0),
      wacc: clampNum(w.wacc, 3, 25, 7.5)
    },
    dcf: {
      tax: clampNum(d.tax, 0, 60, 24),
      capex: clampNum(d.capex, 0, 30, 2.6),
      da: clampNum(d.da, 0, 30, 2.2),
      g5: clampNum(d.g5, -20, 35, 4),
      gTerm: clampNum(d.gTerm, 0, 10, 2)
    }
  };
}
