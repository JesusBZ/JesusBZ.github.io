import { DEFAULT_MC_SEED, DEFAULT_SEED } from './version.js';

export function createInitialState(overrides = {}) {
  return {
    theme: 'dark',
    activeTab: 'view-bi',
    datasetKey: 'WALMART_WMT',
    seed: DEFAULT_SEED,
    mcSeed: DEFAULT_MC_SEED,
    mcIterations: 2000,
    customName: null,
    rawCsvHeaders: [],
    rawCsvRows: [],
    rawCsvFile: null,
    columnar: null,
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
      zThresh: 2.1
    },
    whatIf: {
      dQ: 0,
      dP: 0,
      elast: -0.65,
      dCogs: 0,
      dOpex: 0,
      wacc: 7.5
    },
    pivot: {
      groupBy: 'unit',
      search: ''
    },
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
