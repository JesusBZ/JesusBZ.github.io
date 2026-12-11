import { DEFAULT_BOOT_SEED, DEFAULT_MC_SEED, DEFAULT_SEED } from './version.js';

export function createInitialState(overrides = {}) {
  return {
    theme: 'dark',
    themePref: 'dark',
    palette: 'brand',
    lang: 'es',
    thresholds: { green: 0, amber: -3 },
    activeTab: 'view-bi',
    datasetKey: 'WALMART_WMT',
    seed: DEFAULT_SEED,
    calendar: 'fiscal',
    mcSeed: DEFAULT_MC_SEED,
    mcIterations: 2000,
    mcDist: 'truncnorm',
    mcSampling: 'mc',
    mcCorr: 'base',
    bootSeed: DEFAULT_BOOT_SEED,
    forecastModel: 'auto',
    regModel: 'simple',
    customName: null,
    rawCsvHeaders: [],
    rawCsvRows: [],
    rawCsvFile: null,
    columnar: null,
    importReport: null,
    filters: {
      year: 'ALL',
      quarter: 'ALL',
      region: 'ALL',
      segment: 'ALL',
      unit: 'ALL'
    },
    tableSort: { col: 'revReal', asc: false },
    pivotSort: { col: 'revReal', asc: false },
    lab: {
      metric: 'revReal',
      horizon: 12,
      ci: 0.95,
      zThresh: 3.0
    },
    whatIf: {
      dQ: 0,
      dP: 0,
      elast: -0.65,
      dCogs: 0,
      dOpex: 0,
      wacc: 7.5
    },
    dcf: {
      tax: 24,
      capex: 2.6,
      da: 2.2,
      g5: 4,
      gTerm: 2
    },
    pivot: {
      groupBy: 'unit',
      search: ''
    },
    pivotCrumbs: [],
    ...overrides
  };
}

export function createStore(initialState = createInitialState()) {
  let state = initialState;
  const listeners = new Set();

  function getState() {
    return state;
  }

  function setState(updater, reason = 'update') {
    const next = typeof updater === 'function' ? updater(state) : updater;
    if (!next || next === state) return state;
    const prev = state;
    state = next;
    for (const fn of listeners) {
      fn(state, prev, reason);
    }
    return state;
  }

  function patch(partial, reason = 'patch') {
    return setState((s) => ({ ...s, ...partial }), reason);
  }

  function patchNested(key, partial, reason = key) {
    return setState((s) => ({
      ...s,
      [key]: { ...s[key], ...partial }
    }), reason);
  }

  function subscribe(fn) {
    listeners.add(fn);
    return () => listeners.delete(fn);
  }

  return { getState, setState, patch, patchNested, subscribe };
}
