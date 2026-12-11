import { createInitialState } from './store.js';
import { DEFAULT_BOOT_SEED, DEFAULT_MC_SEED } from './version.js';

const TABS = new Set(['view-bi', 'view-pnl', 'view-analytics', 'view-whatif', 'view-explorer']);
const CALENDARS = new Set(['fiscal', 'calendar']);
const QUARTERS = new Set(['ALL', 'Q1', 'Q2', 'Q3', 'Q4']);
const LANGS = new Set(['es', 'en']);
const THEMES = new Set(['dark', 'light', 'auto']);
const PALETTES = new Set(['brand', 'cvd']);
const METRICS = new Set(['revReal', 'ebitdaReal', 'fcfReal', 'qty']);
const HW_MODELS = new Set(['auto', 'add', 'mul']);
const REG_MODELS = new Set(['simple', 'multi']);
const MC_DISTS = new Set(['truncnorm', 'lognorm', 'triangular']);
const MC_SAMPLINGS = new Set(['mc', 'lhs']);
const MC_CORRS = new Set(['base', 'indep', 'stress']);
const PIVOT_GROUPS = new Set(['unit', 'region', 'segment', 'year', 'quarter', 'ym']);

const DEFAULTS = createInitialState();

function clampNum(raw, min, max) {
  const n = Number(raw);
  if (!Number.isFinite(n)) return null;
  return Math.max(min, Math.min(max, n));
}

function posInt(raw) {
  const n = parseInt(raw, 10);
  return Number.isFinite(n) && n >= 1 && n <= 2147483647 ? n : null;
}

export function encodeStateToHash(state) {
  const p = new URLSearchParams();
  const s = state || DEFAULTS;
  const add = (k, val, def) => {
    if (val !== undefined && val !== null && val !== def) {
      p.set(k, String(val));
    }
  };

  add('tab', s.activeTab, DEFAULTS.activeTab);
  add('cal', s.calendar, DEFAULTS.calendar);
  add('y', s.filters?.year, 'ALL');
  add('q', s.filters?.quarter, 'ALL');
  add('r', s.filters?.region, 'ALL');
  add('s', s.filters?.segment, 'ALL');
  add('u', s.filters?.unit, 'ALL');
  add('lang', s.lang, DEFAULTS.lang);
  add('th', s.themePref, DEFAULTS.themePref);
  add('pal', s.palette, DEFAULTS.palette);
  add('m', s.lab?.metric, DEFAULTS.lab.metric);
  add('h', s.lab?.horizon, DEFAULTS.lab.horizon);
  add('ci', s.lab?.ci, DEFAULTS.lab.ci);
  add('z', s.lab?.zThresh, DEFAULTS.lab.zThresh);
  add('hw', s.forecastModel, DEFAULTS.forecastModel);
  add('bs', s.bootSeed, DEFAULT_BOOT_SEED);
  add('reg', s.regModel, DEFAULTS.regModel);
  add('dq', s.whatIf?.dQ, DEFAULTS.whatIf.dQ);
  add('dp', s.whatIf?.dP, DEFAULTS.whatIf.dP);
  add('el', s.whatIf?.elast, DEFAULTS.whatIf.elast);
  add('dc', s.whatIf?.dCogs, DEFAULTS.whatIf.dCogs);
  add('do', s.whatIf?.dOpex, DEFAULTS.whatIf.dOpex);
  add('w', s.whatIf?.wacc, DEFAULTS.whatIf.wacc);
  add('tax', s.dcf?.tax, DEFAULTS.dcf.tax);
  add('capex', s.dcf?.capex, DEFAULTS.dcf.capex);
  add('da', s.dcf?.da, DEFAULTS.dcf.da);
  add('g5', s.dcf?.g5, DEFAULTS.dcf.g5);
  add('gt', s.dcf?.gTerm, DEFAULTS.dcf.gTerm);
  add('it', s.mcIterations, DEFAULTS.mcIterations);
  add('ms', s.mcSeed, DEFAULT_MC_SEED);
  add('dist', s.mcDist, DEFAULTS.mcDist);
  add('smp', s.mcSampling, DEFAULTS.mcSampling);
  add('corr', s.mcCorr, DEFAULTS.mcCorr);
  add('pg', s.pivot?.groupBy, DEFAULTS.pivot.groupBy);
  add('ps', s.pivot?.search, DEFAULTS.pivot.search);

  const str = p.toString();
  return str ? `#${str}` : '';
}

export function decodeHash(hash = '') {
  const clean = String(hash || '').replace(/^#/, '').trim();
  const patch = {};
  if (!clean) return { hasParams: false, patch };

  const p = new URLSearchParams(clean);
  const filters = {};
  const lab = {};
  const whatIf = {};
  const dcf = {};
  const pivot = {};

  if (TABS.has(p.get('tab'))) patch.activeTab = p.get('tab');
  if (CALENDARS.has(p.get('cal'))) patch.calendar = p.get('cal');
  if (p.has('y')) filters.year = p.get('y').slice(0, 20);
  if (QUARTERS.has(p.get('q'))) filters.quarter = p.get('q');
  if (p.has('r')) filters.region = p.get('r').slice(0, 60);
  if (p.has('s')) filters.segment = p.get('s').slice(0, 60);
  if (p.has('u')) filters.unit = p.get('u').slice(0, 60);

  if (LANGS.has(p.get('lang'))) patch.lang = p.get('lang');
  if (THEMES.has(p.get('th'))) patch.themePref = p.get('th');
  if (PALETTES.has(p.get('pal'))) patch.palette = p.get('pal');

  if (METRICS.has(p.get('m'))) lab.metric = p.get('m');
  if (p.has('h')) {
    const hv = parseInt(p.get('h'), 10);
    if ([6, 12, 18].includes(hv)) lab.horizon = hv;
  }
  if (p.has('ci')) {
    const cv = Number(p.get('ci'));
    if ([0.8, 0.9, 0.95].includes(cv)) lab.ci = cv;
  }
  if (p.has('z')) {
    const zv = clampNum(p.get('z'), 1.0, 5.0);
    if (zv !== null) lab.zThresh = zv;
  }

  if (HW_MODELS.has(p.get('hw'))) patch.forecastModel = p.get('hw');
  if (p.has('bs')) {
    const bs = posInt(p.get('bs'));
    if (bs !== null) patch.bootSeed = bs;
  }
  if (REG_MODELS.has(p.get('reg'))) patch.regModel = p.get('reg');

  for (const [hk, sk, lo, hi] of [
    ['dq', 'dQ', -30, 40],
    ['dp', 'dP', -20, 30],
    ['el', 'elast', -1.8, 0],
    ['dc', 'dCogs', -20, 25],
    ['do', 'dOpex', -25, 25],
    ['w', 'wacc', 5, 22]
  ]) {
    if (p.has(hk)) {
      const val = clampNum(p.get(hk), lo, hi);
      if (val !== null) whatIf[sk] = val;
    }
  }

  for (const [hk, dk, lo, hi] of [
    ['tax', 'tax', 0, 60],
    ['capex', 'capex', 0, 30],
    ['da', 'da', 0, 25],
    ['g5', 'g5', -20, 30],
    ['gt', 'gTerm', -5, 15]
  ]) {
    if (p.has(hk)) {
      const val = clampNum(p.get(hk), lo, hi);
      if (val !== null) dcf[dk] = val;
    }
  }

  if (p.has('it')) {
    const it = parseInt(p.get('it'), 10);
    if (it === 2000 || it === 10000) patch.mcIterations = it;
  }
  if (p.has('ms')) {
    const ms = posInt(p.get('ms'));
    if (ms !== null) patch.mcSeed = ms;
  }
  if (MC_DISTS.has(p.get('dist'))) patch.mcDist = p.get('dist');
  if (MC_SAMPLINGS.has(p.get('smp'))) patch.mcSampling = p.get('smp');
  if (MC_CORRS.has(p.get('corr'))) patch.mcCorr = p.get('corr');

  if (PIVOT_GROUPS.has(p.get('pg'))) pivot.groupBy = p.get('pg');
  if (p.has('ps')) pivot.search = p.get('ps').slice(0, 80);

  if (Object.keys(filters).length) patch.filters = filters;
  if (Object.keys(lab).length) patch.lab = lab;
  if (Object.keys(whatIf).length) patch.whatIf = whatIf;
  if (Object.keys(dcf).length) patch.dcf = dcf;
  if (Object.keys(pivot).length) patch.pivot = pivot;

  return { hasParams: Object.keys(patch).length > 0, patch };
}

export function validateFiltersAgainstTable(filters, table, calendar = 'fiscal') {
  const base = { year: 'ALL', quarter: 'ALL', region: 'ALL', segment: 'ALL', unit: 'ALL', ...filters };
  if (!table || !table.dicts) return base;
  const yearDict = table.dicts[calendar === 'calendar' ? 'calYear' : 'year'] || [];
  const check = (val, list) => (val && val !== 'ALL' && list.includes(val) ? val : 'ALL');
  return {
    year: check(base.year, yearDict),
    quarter: QUARTERS.has(base.quarter) ? base.quarter : 'ALL',
    region: check(base.region, table.dicts.region || []),
    segment: check(base.segment, table.dicts.segment || []),
    unit: check(base.unit, table.dicts.unit || [])
  };
}

export function mergeBootConfig({ prefs = {}, hash = '', urlSeed = null, table = null } = {}) {
  const { patch } = decodeHash(hash);
  const calendar = patch.calendar || DEFAULTS.calendar;
  const merged = createInitialState({
    ...patch,
    lang: patch.lang || prefs.lang || DEFAULTS.lang,
    themePref: patch.themePref || prefs.theme || DEFAULTS.themePref,
    palette: patch.palette || prefs.palette || DEFAULTS.palette,
    thresholds: prefs.thresholds || DEFAULTS.thresholds,
    calendar,
    seed: urlSeed || DEFAULTS.seed,
    filters: validateFiltersAgainstTable(patch.filters || DEFAULTS.filters, table, calendar),
    lab: { ...DEFAULTS.lab, ...(patch.lab || {}) },
    whatIf: { ...DEFAULTS.whatIf, ...(patch.whatIf || {}) },
    dcf: { ...DEFAULTS.dcf, ...(patch.dcf || {}) },
    pivot: { ...DEFAULTS.pivot, ...(patch.pivot || {}) }
  });
  return merged;
}
