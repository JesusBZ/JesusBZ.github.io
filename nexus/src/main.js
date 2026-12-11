import { csvSafeText, esc, fmtInt, fmtMoney, fmtNum } from './core/format.js';
import { createInitialState, createStore } from './core/store.js';
import { debounce } from './core/timing.js';
import { DEFAULT_BOOT_SEED, DEFAULT_MC_SEED, DEFAULT_SEED, NEXUS_VERSION } from './core/version.js';
import { initDeferredAnalytics } from './core/analytics-deferred.js';
import { applyI18n, getLang, setLang, t } from './core/i18n.js';
import { loadPrefs, resolveTheme, savePrefs, validatePrefs } from './core/prefs.js';
import { decodeHash, encodeStateToHash, mergeBootConfig, validateFiltersAgainstTable } from './core/urlState.js';
import { deleteView, listViews, saveView } from './core/savedViews.js';
import { countActiveSettings } from './core/activeSettings.js';
import { buildScenarioJson, parseScenarioJson } from './core/scenarioJson.js';
import { buildDatasetRows } from './data/generator.js';
import { DATASETS_META } from './data/datasets-meta.js';
import { extractRow, filterIndices, hydrateColumnar, serializeColumnar, subsetIndicesByValues, toColumnar } from './data/columnar.js';
import { parseCsvText } from './import/csv-parse.js';
import { buildMappedColumnar, suggestMapping } from './import/mapper.js';
import { buildXlsx } from './export/xlsx.js';
import { buildViewExport, viewSheetsToCsv } from './export/viewData.js';
import { createWorkerClient } from './workers/worker-client.js';
import { createChartRegistry } from './charts/registry.js';
import { initChartTools } from './ui/chartTools.js';
import { SVG_ICONS, showToast } from './ui/toast.js';
import { createTableMemo } from './ui/memo.js';
import { populateFilterDropdowns, renderActiveFilterChips, renderFooter, renderGlobalKpis } from './ui/chrome.js';
import { deleteScenario, saveScenario } from './ui/scenarios.js';
import { clearViewError, hideEmptyState, installRejectionGuard, setViewBusy, showEmptyState, showViewError } from './ui/states.js';
import { renderVirtualTable } from './ui/vtable.js';
import { prepareBiData, renderBiAsync, renderBiCharts, renderBiTableDom } from './ui/views/bi.js';
import { preparePnlData, renderPnlCharts, renderPnlTableDom } from './ui/views/pnl.js';
import { renderAnalyticsView } from './ui/views/analytics.js';
import { renderSavedScenariosDom, renderWhatIfAsync, renderWhatIfDeterministicSync } from './ui/views/whatif.js';
import { renderExplorerView, renderImportReportDom } from './ui/views/explorer.js';

const TAB_IDS = ['view-bi', 'view-pnl', 'view-analytics', 'view-whatif', 'view-explorer'];

const SLIDER_MAP = [
  ['slDQ', 'dQ', 'lblDQ', '%', true],
  ['slDP', 'dP', 'lblDP', '%', true],
  ['slElast', 'elast', 'lblElast', '', false],
  ['slDCogs', 'dCogs', 'lblDCogs', '%', true],
  ['slDOpex', 'dOpex', 'lblDOpex', '%', true],
  ['slWacc', 'wacc', 'lblWacc', '%', false]
];

const NEXT_PIVOT_GROUP = {
  unit: 'region',
  region: 'segment',
  segment: 'ym',
  year: 'quarter',
  quarter: 'ym'
};

const PIVOT_FILTER_KEY = {
  unit: 'unit',
  region: 'region',
  segment: 'segment',
  year: 'year',
  quarter: 'quarter'
};

function parseInitialSeedFromUrl() {
  try {
    const raw = new URLSearchParams(window.location.search).get('seed');
    if (raw !== null) {
      const parsed = parseInt(raw, 10);
      if (Number.isFinite(parsed) && parsed > 0) return parsed;
    }
  } catch {
    // ignore invalid URL
  }
  return null;
}

function syncSeedToUrl(seed) {
  try {
    const url = new URL(window.location.href);
    if (seed === DEFAULT_SEED) {
      url.searchParams.delete('seed');
    } else {
      url.searchParams.set('seed', String(seed));
    }
    const nextUrl = url.pathname + (url.search ? url.search : '') + url.hash;
    window.history.replaceState(null, '', nextUrl);
  } catch {
    // ignore history errors
  }
}

function triggerRawDownload(filename, data, mime) {
  const blob = new Blob([data], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 0);
}

function triggerCsvDownload(filename, content) {
  triggerRawDownload(filename, '\uFEFF' + content, 'text/csv;charset=utf-8;');
}

function viewKeyFromTab(tabId) {
  return String(tabId || 'view-bi').replace(/^view-/, '');
}

function bootstrapNexus() {
  const prefs = loadPrefs();
  setLang(prefs.lang);

  const urlSeed = parseInitialSeedFromUrl();
  const initialSeed = urlSeed || DEFAULT_SEED;
  const bootRows = buildDatasetRows('WALMART_WMT', initialSeed);
  const bootCol = toColumnar(bootRows);
  const mergedBoot = mergeBootConfig({
    prefs,
    hash: window.location.hash,
    urlSeed: initialSeed,
    table: bootCol
  });

  setLang(mergedBoot.lang);
  document.documentElement.lang = mergedBoot.lang;

  const store = createStore({ ...mergedBoot, columnar: bootCol });
  const client = createWorkerClient();
  const registry = createChartRegistry();
  const { memoFilter, memoGroup, memoAgg, memoZMadResid } = createTableMemo();

  const metrics = {
    lastFilterMs: 0,
    lastFilterBreakdown: null,
    mcProgressEvents: 0,
    lastMcMs: 0,
    get chartsRendered() {
      return registry.renderedCount();
    }
  };

  const results = {
    kpis: null,
    bridge: null,
    pvm: null,
    comparatives: null,
    forecast: null,
    backtest: null,
    anomalies: null,
    ols: null,
    mc: null,
    sensitivity: null,
    dcf: null,
    liquidity: null,
    dupont: null,
    insights: { bi: [], pnl: [], analytics: [], whatif: [], explorer: [] },
    importReport: null,
    views: {}
  };

  let pendingCount = 0;
  let mcDebounceQueued = false;
  let pivotDebounceQueued = false;
  let idleWaiters = [];
  let lastDrillRows = [];
  let lastCsvMeta = null;

  const checkIdle = () => {
    if (pendingCount === 0 && !mcDebounceQueued && !pivotDebounceQueued && idleWaiters.length > 0) {
      const resolveList = idleWaiters.slice();
      idleWaiters = [];
      requestAnimationFrame(() => {
        for (const res of resolveList) res();
      });
    }
  };

  const trackPending = async (fn) => {
    pendingCount += 1;
    setViewBusy(viewKeyFromTab(store.getState().activeTab), true);
    try {
      return await fn();
    } finally {
      pendingCount -= 1;
      setViewBusy(viewKeyFromTab(store.getState().activeTab), pendingCount > 0);
      checkIdle();
    }
  };

  const whenIdle = () => {
    if (pendingCount === 0 && !mcDebounceQueued && !pivotDebounceQueued) {
      return new Promise((resolve) => requestAnimationFrame(() => resolve()));
    }
    return new Promise((resolve) => idleWaiters.push(resolve));
  };

  const syncHashNow = () => {
    try {
      const h = encodeStateToHash(store.getState());
      const base = window.location.pathname + window.location.search;
      window.history.replaceState(null, '', h ? `${base}${h}` : base);
    } catch {
      // ignore history errors
    }
  };

  const debouncedHashSync = debounce(syncHashNow, 150);

  function applyRenderPrefs() {
    const rm = typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia('(prefers-reduced-motion: reduce)').matches
      : false;
    registry.setRenderPrefs({
      reducedMotion: rm,
      decal: store.getState().palette === 'cvd'
    });
  }

  function renderThemeButton(pref) {
    const btnTheme = document.getElementById('btnToggleTheme');
    if (!btnTheme) return;
    const resolved = resolveTheme(pref);
    const labelKey = pref === 'auto' ? 'btn.themeAuto' : (pref === 'light' ? 'btn.themeLight' : 'btn.themeDark');
    const labelDef = pref === 'auto' ? 'Tema Auto' : (pref === 'light' ? 'Modo Claro' : 'Navy Oscuro');
    const icon = resolved === 'dark' ? SVG_ICONS.sun : SVG_ICONS.moon;
    btnTheme.innerHTML = `${icon}<span id="themeLabel" class="nx-btn-label" data-i18n="${labelKey}">${esc(t(labelKey, labelDef))}</span>`;
  }

  function syncSelectTitles() {
    if (typeof document === 'undefined') return;
    for (const sel of document.querySelectorAll('select.nx-select')) {
      const opt = sel.options?.[sel.selectedIndex];
      sel.title = opt ? opt.textContent.trim() : '';
    }
  }

  function applyTheme(pref, { persist = true } = {}) {
    const cleanPref = ['dark', 'light', 'auto'].includes(pref) ? pref : 'dark';
    const resolved = resolveTheme(cleanPref);
    document.documentElement.setAttribute('data-theme', resolved);
    store.patch({ theme: resolved, themePref: cleanPref }, 'theme');
    renderThemeButton(cleanPref);
    if (persist) {
      const st = store.getState();
      savePrefs({ theme: cleanPref, lang: st.lang, palette: st.palette, thresholds: st.thresholds });
    }
    applyRenderPrefs();
  }

  function applyPalette(palMode, { persist = true } = {}) {
    const cleanPal = palMode === 'cvd' ? 'cvd' : 'brand';
    document.documentElement.setAttribute('data-palette', cleanPal);
    store.patch({ palette: cleanPal }, 'palette');
    if (persist) {
      const st = store.getState();
      savePrefs({ theme: st.themePref, lang: st.lang, palette: cleanPal, thresholds: st.thresholds });
    }
    applyRenderPrefs();
  }

  function syncSliderDomFromState(whatIf) {
    for (const [id, key, lblId, suffix, showPlus] of SLIDER_MAP) {
      const el = document.getElementById(id);
      const lbl = document.getElementById(lblId);
      const v = whatIf[key];
      if (el) el.value = String(v);
      if (lbl) lbl.textContent = (showPlus && v > 0 ? '+' : '') + v.toFixed(key === 'elast' ? 2 : 1) + suffix;
    }
  }

  function syncAllControlsFromState(st) {
    const setVal = (id, v) => {
      const el = document.getElementById(id);
      if (el && v != null) el.value = String(v);
    };
    setVal('selCalendar', st.calendar);
    setVal('inpSeed', st.seed);
    setVal('labMetric', st.lab?.metric);
    setVal('labModel', st.forecastModel);
    setVal('labHorizon', st.lab?.horizon);
    setVal('labCi', st.lab?.ci);
    setVal('labZThresh', st.lab?.zThresh != null ? Number(st.lab.zThresh).toFixed(1) : null);
    setVal('inpBootSeed', st.bootSeed);
    setVal('selRegModel', st.regModel);
    setVal('selMcIter', st.mcIterations);
    setVal('inpMcSeed', st.mcSeed);
    setVal('selMcDist', st.mcDist);
    setVal('selMcSampling', st.mcSampling);
    setVal('selMcCorr', st.mcCorr);
    setVal('inpTax', st.dcf?.tax);
    setVal('inpCapex', st.dcf?.capex);
    setVal('inpDa', st.dcf?.da);
    setVal('inpG5', st.dcf?.g5);
    setVal('inpGTerm', st.dcf?.gTerm);
    setVal('pivGroupBy', st.pivot?.groupBy);
    setVal('pivSearch', st.pivot?.search || '');
    syncSliderDomFromState(st.whatIf);
  }

  function renderSavedViewsSelect() {
    const sel = document.getElementById('selSavedViews');
    if (!sel) return;
    const views = listViews();
    const curVal = sel.value;
    let html = `<option value="" data-i18n="slicer.savedViewsPh">${esc(t('slicer.savedViewsPh', 'Vistas guardadas...'))}</option>`;
    for (const v of views) {
      html += `<option value="${esc(v.id)}"${v.id === curVal ? ' selected' : ''}>${esc(v.name)}</option>`;
    }
    sel.innerHTML = html;
  }

  function updateTabBadges(st) {
    const counts = countActiveSettings(st, createInitialState());
    for (const key of ['bi', 'pnl', 'analytics', 'whatif', 'explorer']) {
      const badge = document.querySelector(`.nx-tab-badge[data-badge-for="${key}"]`);
      if (!badge) continue;
      const n = counts.perTab[key] || 0;
      if (n > 0) {
        badge.hidden = false;
        badge.textContent = String(n);
        badge.setAttribute('aria-label', t('tab.activeSettingsAria', '{count} filtros/ajustes activos', { count: n }));
      } else {
        badge.hidden = true;
        badge.textContent = '';
        badge.removeAttribute('aria-label');
      }
    }
  }

  function toggleUnitFilter(u) {
    const cur = store.getState().filters.unit;
    const next = cur === u && u !== 'ALL' ? 'ALL' : u;
    store.patchNested('filters', { unit: next }, 'filter');
    refreshAll({ measureFilter: true });
    return next;
  }

  function toggleRegionFilter(reg) {
    const cur = store.getState().filters.region;
    const next = cur === reg && reg !== 'ALL' ? 'ALL' : reg;
    store.patchNested('filters', { region: next }, 'filter');
    refreshAll({ measureFilter: true });
    return next;
  }

  function resetDimensionalFilters() {
    store.patch({
      filters: { year: 'ALL', quarter: 'ALL', region: 'ALL', segment: 'ALL', unit: 'ALL' },
      pivotCrumbs: []
    }, 'reset-filters');
    refreshAll({ measureFilter: true });
    showToast(t('toast.filtersReset', 'Filtros dimensionales restablecidos'));
  }

  function openDrill({ ym = null, unit = null } = {}) {
    const st = store.getState();
    const table = st.columnar;
    if (!table) return;
    let idx = memoFilter(table, st.filters, null, { calendar: st.calendar });
    if (ym) idx = subsetIndicesByValues(table, idx, 'ym', [ym]);
    if (unit) idx = subsetIndicesByValues(table, idx, 'unit', [unit]);

    lastDrillRows = [];
    for (let i = 0; i < idx.length; i += 1) {
      lastDrillRows.push(extractRow(table, idx[i]));
    }

    const titleEl = document.getElementById('drillTitle');
    const countEl = document.getElementById('drillCount');
    if (titleEl) {
      const parts = [t('dlg.drillTitle', 'Detalle de Registros')];
      if (ym) parts.push(ym);
      if (unit) parts.push(unit);
      titleEl.textContent = parts.join(' · ');
    }
    if (countEl) {
      countEl.textContent = t('dlg.drillCount', '{n} registros en la selección', { n: fmtInt(lastDrillRows.length) });
    }

    const tb = document.getElementById('tbDrill');
    renderVirtualTable({
      tbody: tb,
      rows: lastDrillRows,
      colCount: 9,
      renderRowHtml: (r) => (
        '<tr>' +
        `<td>${esc(r.ym)}</td>` +
        `<td>${esc(r.unit)}</td>` +
        `<td>${esc(r.region)}</td>` +
        `<td>${esc(r.segment)}</td>` +
        `<td>${fmtNum(r.qty)}</td>` +
        `<td>${fmtMoney(r.revReal)}</td>` +
        `<td>${fmtMoney(r.revBudget)}</td>` +
        `<td>${fmtMoney(r.ebitdaReal)}</td>` +
        `<td>${fmtMoney(r.fcfReal)}</td>` +
        '</tr>'
      ),
      threshold: 200,
      rowHeight: 36,
      overscan: 8
    });

    const dlg = document.getElementById('drillDrawer');
    if (dlg && !dlg.open) dlg.showModal();
  }

  function onPivotRowSelect(key) {
    const st = store.getState();
    const grp = st.pivot.groupBy;
    if (grp === 'ym') {
      openDrill({ ym: key });
      return;
    }
    const filterKey = PIVOT_FILTER_KEY[grp];
    const nextGrp = NEXT_PIVOT_GROUP[grp] || 'ym';
    const crumbs = [...(st.pivotCrumbs || []), { groupBy: grp, value: key }];
    if (filterKey) {
      store.patchNested('filters', { [filterKey]: key }, 'pivot-drill');
    }
    store.patch({ pivotCrumbs: crumbs }, 'pivot-crumbs');
    store.patchNested('pivot', { groupBy: nextGrp }, 'pivot-drill-group');
    const sel = document.getElementById('pivGroupBy');
    if (sel) sel.value = nextGrp;
    refreshAll();
  }

  function onCrumbNavigate(idx) {
    const st = store.getState();
    const crumbs = st.pivotCrumbs || [];
    if (!crumbs.length) return;
    const removed = idx < 0 ? crumbs : crumbs.slice(idx + 1);
    const filterPatch = {};
    for (const c of removed) {
      const fk = PIVOT_FILTER_KEY[c.groupBy];
      if (fk) filterPatch[fk] = 'ALL';
    }
    if (idx < 0 && crumbs[0]) {
      const fk0 = PIVOT_FILTER_KEY[crumbs[0].groupBy];
      if (fk0) filterPatch[fk0] = 'ALL';
    }
    const kept = idx < 0 ? [] : crumbs.slice(0, idx + 1);
    const nextGrp = idx < 0 ? (crumbs[0]?.groupBy || 'unit') : (NEXT_PIVOT_GROUP[crumbs[idx].groupBy] || 'ym');
    if (Object.keys(filterPatch).length) {
      store.patchNested('filters', filterPatch, 'pivot-crumb-filter');
    }
    store.patch({ pivotCrumbs: kept }, 'pivot-crumbs');
    store.patchNested('pivot', { groupBy: nextGrp }, 'pivot-crumb-group');
    const sel = document.getElementById('pivGroupBy');
    if (sel) sel.value = nextGrp;
    refreshAll();
  }

  function renderBiTabSync(st, indicesAll, pre = null, bd = null) {
    const tBi0 = performance.now();
    const biData = prepareBiData(st.columnar, st.filters, st.tableSort, {
      memoFilter,
      memoGroup,
      memoAgg,
      calendar: st.calendar,
      indicesAll,
      pre
    });
    const tBi1 = performance.now();
    renderBiTableDom(biData.tableSummary, st.filters.unit);
    const tDom = performance.now();
    results.views.bi = {
      byMo: biData.byMo,
      tableSummary: biData.tableSummary,
      unitStats: biData.unitStats,
      byReg: biData.byReg,
      comparatives: results.views.bi?.comparatives || null
    };
    renderBiCharts(biData, st, registry, {
      onUnitSelect: toggleUnitFilter,
      onRegionSelect: toggleRegionFilter,
      onTrendClick: (ym) => openDrill({ ym }),
      onTrendBrush: () => {},
      zSeries: pre?.zSeries
    });
    const tCharts = performance.now();
    if (bd) {
      bd.biData = +(tBi1 - tBi0).toFixed(3);
      bd.dom = +(tDom - tBi1).toFixed(3);
      bd.charts = +(tCharts - tDom).toFixed(3);
    }
    return indicesAll;
  }

  function renderPnlTabSync(st, indices) {
    const pnlData = preparePnlData(st.columnar, indices);
    const ins = renderPnlTableDom(pnlData, results);
    results.bridge = pnlData.bridge;
    results.pvm = pnlData.pvm;
    results.insights.pnl = ins;
    renderPnlCharts(pnlData, st, registry);
  }

  function refreshAll(opts = {}) {
    const t0 = performance.now();
    const st = store.getState();
    const table = st.columnar;
    if (!table) return;

    const indices = memoFilter(table, st.filters, null, { calendar: st.calendar });
    const tFilter = performance.now();

    renderActiveFilterChips(st.filters, indices.length);
    updateTabBadges(st);

    const noTimeFilters = { ...st.filters, year: 'ALL', quarter: 'ALL' };
    const noTimeIdx = memoFilter(table, noTimeFilters, null, { calendar: st.calendar });
    const byMonthNoTime = memoGroup(table, noTimeIdx, 'ym').slice().sort((a, b) => a.key.localeCompare(b.key));
    const byMonth = memoGroup(table, indices, 'ym').slice().sort((a, b) => a.key.localeCompare(b.key));
    const zSeries = memoZMadResid(table, indices, byMonth);
    const preKpi = {
      agg: memoAgg(table, indices),
      byMonth,
      byUnit: memoGroup(table, indices, 'unit'),
      zSeries
    };
    const kpiRes = renderGlobalKpis(table, indices, st.lab.zThresh, preKpi, {
      byMonthNoTime,
      zSeries,
      thresholds: st.thresholds
    });
    results.kpis = kpiRes;
    const tKpi = performance.now();

    const bd = {
      filter: +(tFilter - t0).toFixed(3),
      kpis: +(tKpi - tFilter).toFixed(3),
      biData: 0,
      dom: 0,
      charts: 0
    };

    const mainEl = document.querySelector('main.nx-shell');
    const activeViewKey = viewKeyFromTab(st.activeTab);
    clearViewError(activeViewKey);

    if (indices.length === 0) {
      showEmptyState(resetDimensionalFilters);
      if (mainEl) mainEl.classList.add('nx-is-empty');
      for (const el of document.querySelectorAll('.nx-view.active .nx-plot, .nx-view.active .nx-plot-tall')) {
        if (el.id) registry.clear(el.id);
      }
      if (opts.measureFilter) {
        metrics.lastFilterMs = performance.now() - t0;
        metrics.lastFilterBreakdown = bd;
      }
      if (opts.debounceHash) debouncedHashSync();
      else {
        debouncedHashSync.cancel();
        syncHashNow();
      }
      syncSelectTitles();
      return;
    }

    if (mainEl) mainEl.classList.remove('nx-is-empty');
    hideEmptyState();

    try {
      if (st.activeTab === 'view-bi') {
        renderBiTabSync(st, indices, preKpi, bd);
        renderBiAsync(st, kpiRes, client, trackPending, results).catch((err) => showViewError('bi', err, () => refreshAll()));
      } else if (st.activeTab === 'view-pnl') {
        renderPnlTabSync(st, indices);
      } else if (st.activeTab === 'view-analytics') {
        renderAnalyticsView(st, client, registry, trackPending, results, {
          onForecastClick: (ym) => openDrill({ ym })
        }).catch((err) => showViewError('analytics', err, () => refreshAll()));
      } else if (st.activeTab === 'view-whatif') {
        renderWhatIfDeterministicSync(table, indices, st);
        renderWhatIfAsync(st, client, registry, trackPending, metrics, results).catch((err) => showViewError('whatif', err, () => refreshAll()));
      } else if (st.activeTab === 'view-explorer') {
        renderExplorerView(st, client, trackPending, results, {
          onPivotRowSelect,
          onCrumbNavigate
        }).catch((err) => showViewError('explorer', err, () => refreshAll()));
      }
    } catch (err) {
      showViewError(activeViewKey, err, () => refreshAll());
    }

    if (opts.measureFilter) {
      metrics.lastFilterMs = performance.now() - t0;
      metrics.lastFilterBreakdown = bd;
    }
    if (opts.debounceHash) debouncedHashSync();
    else {
      debouncedHashSync.cancel();
      syncHashNow();
    }
    syncSelectTitles();
  }

  const debouncedSliderMc = debounce(() => {
    mcDebounceQueued = false;
    const st = store.getState();
    if (st.activeTab === 'view-whatif') {
      renderWhatIfAsync(st, client, registry, trackPending, metrics, results).catch((err) => showViewError('whatif', err, () => refreshAll()));
    } else {
      checkIdle();
    }
  }, 120);

  const debouncedPivotSearch = debounce(() => {
    pivotDebounceQueued = false;
    const st = store.getState();
    if (st.activeTab === 'view-explorer') {
      renderExplorerView(st, client, trackPending, results, {
        onPivotRowSelect,
        onCrumbNavigate
      }).catch((err) => showViewError('explorer', err, () => refreshAll()));
    } else {
      checkIdle();
    }
  }, 120);

  function switchTab(viewId) {
    const cleanId = TAB_IDS.includes(viewId) ? viewId : 'view-bi';
    store.patch({ activeTab: cleanId }, 'tab');
    document.querySelectorAll('.nx-tab').forEach((b) => {
      const isAct = b.getAttribute('data-view') === cleanId;
      b.classList.toggle('active', isAct);
      b.setAttribute('aria-selected', String(isAct));
      b.setAttribute('tabindex', isAct ? '0' : '-1');
    });
    document.querySelectorAll('.nx-view').forEach((v) => {
      v.classList.toggle('active', v.id === cleanId);
    });
    refreshAll();
    requestAnimationFrame(() => registry.resizeVisible());
  }

  function loadGeneratedDataset(datasetKey, seed) {
    const rows = buildDatasetRows(datasetKey, seed);
    const col = toColumnar(rows);
    store.patch({ datasetKey, seed, customName: null, importReport: null, columnar: col, pivotCrumbs: [] }, 'dataset');
    results.importReport = null;
    renderImportReportDom(null);
    const inpSeed = document.getElementById('inpSeed');
    if (inpSeed) inpSeed.value = String(seed);
    populateFilterDropdowns(store.getState());
    syncSelectTitles();
    renderFooter(store.getState());
    trackPending(() => client.setDataset(serializeColumnar(col))).catch((err) => showViewError(viewKeyFromTab(store.getState().activeTab), err, () => refreshAll()));
  }

  function exportFilteredCsv() {
    const st = store.getState();
    const table = st.columnar;
    const indices = filterIndices(table, st.filters, null, { calendar: st.calendar });
    const headers = ['Periodo', 'Anio', 'Trimestre', 'Unidad', 'Region', 'Segmento', 'Volumen_Q', 'Tarifa_USD', 'Ingresos_Reales', 'Presupuesto', 'COGS', 'OPEX', 'EBITDA', 'Flujo_Caja_Libre'];
    const lines = [headers.join(',')];
    for (let k = 0; k < indices.length; k += 1) {
      const r = extractRow(table, indices[k]);
      lines.push([
        r.ym, r.year, r.quarter, csvSafeText(r.unit),
        csvSafeText(r.region), csvSafeText(r.segment),
        Math.round(r.qty), r.price.toFixed(2), Math.round(r.revReal), Math.round(r.revBudget),
        Math.round(r.cogsReal), Math.round(r.opexReal), Math.round(r.ebitdaReal), Math.round(r.fcfReal)
      ].join(','));
    }
    triggerCsvDownload(`nexus_analytics_export_${st.datasetKey.toLowerCase()}.csv`, lines.join('\n'));
    showToast(t('toast.csvExported', 'Archivo CSV exportado ({n} registros)', { n: indices.length }));
  }

  function downloadSampleTemplateCsv() {
    const sample = [
      'Fecha,Unidad,Region,Ingresos_Reales,Presupuesto,Costo_Total,Volumen_Q',
      '2026-01,Grocery & Perecederos,Walmart U.S. (Norteamerica),9850000,9550000,8890000,180700',
      '2026-01,Walmart eCommerce & Pickup,Walmart U.S. (Norteamerica),4620000,4400000,4115000,74000',
      '2026-02,Grocery & Perecederos,Mexico & Centroamerica (Walmex),3420000,3300000,3085000,62750',
      '2026-02,Sams Club (Mayorista),Walmart U.S. (Norteamerica),5180000,5020000,4680000,43700',
      '2026-03,Mercancia General & Hogar,Walmart U.S. (Norteamerica),5640000,5450000,4990000,82900',
      '2026-03,Walmart Connect & Marketplace,Walmart U.S. (Norteamerica),2190000,2010000,1390000,23300'
    ].join('\n');
    triggerCsvDownload('plantilla_retail_walmart_nexus.csv', sample);
    showToast(t('toast.tplDownloaded', 'Plantilla CSV Retail (Walmart) descargada — puedes arrastrarla al cargador'));
  }

  function renderCsvMapperBox(headers, rowCount, fileName, suggested) {
    lastCsvMeta = { headers, rowCount, fileName, suggested };
    store.patch({ customName: String(fileName || 'Dataset.csv').slice(0, 48), rawCsvHeaders: headers }, 'csv-meta');
    const box = document.getElementById('csvMapperBox');
    if (!box) return;
    box.style.display = 'grid';
    const labelKeyMap = {
      mapDate: 'imp.mapDate',
      mapUnit: 'imp.mapUnit',
      mapRegion: 'imp.mapRegion',
      mapRev: 'imp.mapRev',
      mapBgt: 'imp.mapBgt',
      mapCost: 'imp.mapCost',
      mapQty: 'imp.mapQty',
      mapOpex: 'imp.mapOpex',
      mapEbitda: 'imp.mapEbitda'
    };
    const noneLbl = esc(t('imp.noneCol', '(Sin columna / Derivar)'));
    const fieldsHtml = suggested.map((md) => {
      const opts = `<option value="__NONE__">${noneLbl}</option>` + headers.map((h) => (
        `<option value="${esc(h)}"${h === md.guess ? ' selected' : ''}>${esc(h)}</option>`
      )).join('');
      const lbl = t(labelKeyMap[md.id] || 'imp.mapGeneric', md.label);
      return `<div class="nx-field"><label class="nx-label" for="${md.id}">${esc(lbl)}</label>` +
        `<select class="nx-select" id="${md.id}">${opts}</select></div>`;
    }).join('');
    const optsHtml =
      `<div class="nx-field"><label class="nx-label" for="mapDecimal">${esc(t('imp.decLabel', 'Formato Decimal'))}</label>` +
      '<select class="nx-select" id="mapDecimal">' +
      `<option value="auto" selected>${esc(t('imp.decAuto', 'Auto-detectar (. / ,)'))}</option>` +
      `<option value="dot">${esc(t('imp.decDot', 'Punto decimal (1,234.56)'))}</option>` +
      `<option value="comma">${esc(t('imp.decComma', 'Coma decimal (1.234,56)'))}</option>` +
      '</select></div>' +
      `<div class="nx-field"><label class="nx-label" for="mapCostSplit">${esc(t('imp.splitLabel', 'Reparto Costo COGS (%)'))}</label>` +
      '<input type="number" class="nx-input" id="mapCostSplit" min="5" max="95" value="58" /></div>';

    box.innerHTML = fieldsHtml + optsHtml +
      `<div class="nx-field" style="justify-content:flex-end;"><button type="button" class="nx-btn nx-btn-gold" id="btnApplyCsvMap">${SVG_ICONS.check}<span>${esc(t('imp.applyRows', 'Cargar Registros en el Tablero ({n} filas)', { n: fmtInt(rowCount) }))}</span></button></div>`;
    syncSelectTitles();
  }

  async function handleFileUpload(file) {
    if (!file) return;
    const res = await trackPending(() => client.parseFile(file));
    if (!res || res.cancelled || !res.result) return;
    const { headers, rowCount, fileName, suggested } = res.result;
    renderCsvMapperBox(headers, rowCount, fileName, suggested);
    syncSelectTitles();
    if (/\.json$/i.test(file.name)) {
      showToast(t('toast.jsonRead', 'JSON leído ({n} registros). Confirma columnas.', { n: rowCount }));
    } else {
      showToast(t('toast.csvRead', 'CSV leído ({n} filas). Haz clic en Cargar Registros.', { n: rowCount }));
    }
  }

  async function applyMappedCsv() {
    const readVal = (id, def = '__NONE__') => {
      const el = document.getElementById(id);
      return el ? el.value : def;
    };
    const mapping = {
      mapDate: readVal('mapDate'),
      mapUnit: readVal('mapUnit'),
      mapRegion: readVal('mapRegion'),
      mapRev: readVal('mapRev'),
      mapBgt: readVal('mapBgt'),
      mapCost: readVal('mapCost'),
      mapQty: readVal('mapQty'),
      mapOpex: readVal('mapOpex'),
      mapEbitda: readVal('mapEbitda')
    };
    const decimal = readVal('mapDecimal', 'auto');
    const splitPct = parseFloat(readVal('mapCostSplit', '58'));
    const costSplit = Number.isFinite(splitPct) ? splitPct / 100 : 0.58;

    const res = await trackPending(() => client.applyMapping(mapping, { decimal, costSplit }));
    if (!res || res.cancelled || !res.result) return;

    const col = hydrateColumnar(res.result.columnar);
    const report = res.result.report || null;
    results.importReport = report;
    store.patch({
      datasetKey: 'CUSTOM',
      columnar: col,
      importReport: report,
      pivotCrumbs: [],
      filters: { year: 'ALL', quarter: 'ALL', region: 'ALL', segment: 'ALL', unit: 'ALL' }
    }, 'csv-applied');

    renderImportReportDom(report);

    const selDs = document.getElementById('selDataset');
    if (selDs) {
      if (!selDs.querySelector('option[value="CUSTOM"]')) {
        const opt = document.createElement('option');
        opt.value = 'CUSTOM';
        opt.setAttribute('data-i18n', 'slicer.dsCustom');
        opt.textContent = t('slicer.dsCustom', 'CSV Local Cargado');
        selDs.appendChild(opt);
      }
      selDs.value = 'CUSTOM';
    }

    populateFilterDropdowns(store.getState());
    syncSelectTitles();
    renderFooter(store.getState());
    switchTab('view-bi');
    showToast(t('toast.csvLoaded', 'CSV cargado ({n} válidas)', { n: fmtInt(report?.validRows || col.length) }));
  }

  function cycleTheme() {
    const cur = store.getState().themePref;
    const next = cur === 'dark' ? 'light' : (cur === 'light' ? 'auto' : 'dark');
    applyTheme(next, { persist: true });
    refreshAll();
  }

  function toggleLang() {
    const nextLang = getLang() === 'es' ? 'en' : 'es';
    setLang(nextLang);
    document.documentElement.lang = nextLang;
    const st = store.patch({ lang: nextLang }, 'lang');
    savePrefs({ theme: st.themePref, lang: nextLang, palette: st.palette, thresholds: st.thresholds });
    applyI18n(document);
    renderThemeButton(st.themePref);
    populateFilterDropdowns(st);
    syncSelectTitles();
    renderSavedViewsSelect();
    renderFooter(st);
    if (lastCsvMeta) renderCsvMapperBox(lastCsvMeta.headers, lastCsvMeta.rowCount, lastCsvMeta.fileName, lastCsvMeta.suggested);
    refreshAll();
  }

  function shareActiveLink() {
    syncHashNow();
    const url = window.location.href;
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      navigator.clipboard.writeText(url).catch(() => {});
    } else {
      try {
        const ta = document.createElement('textarea');
        ta.value = url;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        ta.remove();
      } catch {
        // ignore copy errors
      }
    }
    showToast(t('toast.linkCopied', 'Enlace compartible copiado al portapapeles'));
  }

  async function handlePrint() {
    const prevPref = store.getState().themePref;
    const wasDark = store.getState().theme !== 'light';
    if (wasDark) {
      applyTheme('light', { persist: false });
      refreshAll();
    }
    const st = store.getState();
    const hdr = document.getElementById('printHeader');
    if (hdr) {
      const dsName = DATASETS_META[st.datasetKey]?.name || st.customName || st.datasetKey;
      const flts = Object.entries(st.filters).filter(([, v]) => v !== 'ALL').map(([k, v]) => `${k}=${v}`).join(', ') || 'ALL';
      hdr.textContent = t('print.meta', 'Dataset: {ds} · Calendario: {cal} · Filtros: {flt} · Semilla: {seed} · Versión: {ver} · Fecha: {dt}', {
        ds: dsName,
        cal: st.calendar,
        flt: flts,
        seed: st.seed,
        ver: NEXUS_VERSION,
        dt: new Date().toISOString().slice(0, 10)
      });
    }
    await whenIdle();
    await registry.flush();
    await whenIdle();
    if (wasDark) {
      window.addEventListener('afterprint', () => {
        applyTheme(prevPref, { persist: false });
        refreshAll();
      }, { once: true });
    }
    window.print();
  }

  function initEvents() {
    const tabsEl = document.querySelector('.nx-tabs');
    if (tabsEl) {
      tabsEl.addEventListener('click', (e) => {
        const btn = e.target.closest('.nx-tab[data-view]');
        if (btn) switchTab(btn.getAttribute('data-view'));
      });
      tabsEl.addEventListener('keydown', (e) => {
        const tabs = Array.from(tabsEl.querySelectorAll('.nx-tab[data-view]'));
        const curIdx = tabs.indexOf(document.activeElement);
        if (curIdx === -1) return;
        let nextIdx = -1;
        if (e.key === 'ArrowRight') nextIdx = (curIdx + 1) % tabs.length;
        else if (e.key === 'ArrowLeft') nextIdx = (curIdx - 1 + tabs.length) % tabs.length;
        else if (e.key === 'Home') nextIdx = 0;
        else if (e.key === 'End') nextIdx = tabs.length - 1;
        if (nextIdx >= 0) {
          e.preventDefault();
          tabs[nextIdx].focus();
          switchTab(tabs[nextIdx].getAttribute('data-view'));
        }
      });
    }

    document.addEventListener('keydown', (e) => {
      if (e.target && typeof e.target.closest === 'function' && e.target.closest('input, select, textarea')) {
        return;
      }
      if (e.altKey && !e.ctrlKey && !e.metaKey) {
        const lower = e.key.toLowerCase();
        if (['1', '2', '3', '4', '5'].includes(e.key)) {
          e.preventDefault();
          switchTab(TAB_IDS[Number(e.key) - 1]);
          return;
        }
        if (lower === 'r') {
          e.preventDefault();
          resetDimensionalFilters();
          return;
        }
        if (lower === 't') {
          e.preventDefault();
          cycleTheme();
          return;
        }
        if (lower === 'l') {
          e.preventDefault();
          toggleLang();
          return;
        }
        if (lower === 's') {
          e.preventDefault();
          shareActiveLink();
        }
      } else if (!e.ctrlKey && !e.metaKey && !e.altKey && e.key === '?') {
        e.preventDefault();
        document.getElementById('dlgShortcuts')?.showModal();
      }
    });

    if (typeof window.matchMedia === 'function') {
      const mqlTheme = window.matchMedia('(prefers-color-scheme: dark)');
      mqlTheme.addEventListener?.('change', () => {
        if (store.getState().themePref === 'auto') {
          applyTheme('auto', { persist: false });
          refreshAll();
        }
      });
      const mqlMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
      mqlMotion.addEventListener?.('change', () => applyRenderPrefs());
    }

    const selCal = document.getElementById('selCalendar');
    if (selCal) {
      selCal.addEventListener('change', () => {
        store.patch({ calendar: selCal.value }, 'calendar');
        store.patchNested('filters', { year: 'ALL', quarter: 'ALL' }, 'calendar-reset');
        populateFilterDropdowns(store.getState());
        refreshAll({ measureFilter: true });
      });
    }

    for (const [id, key] of [['selYear', 'year'], ['selQuarter', 'quarter'], ['selRegion', 'region'], ['selSegment', 'segment']]) {
      const el = document.getElementById(id);
      if (el) {
        el.addEventListener('change', () => {
          store.patchNested('filters', { [key]: el.value }, 'filter');
          refreshAll({ measureFilter: true });
        });
      }
    }

    const unitPills = document.getElementById('unitPills');
    if (unitPills) {
      unitPills.addEventListener('click', (e) => {
        const btn = e.target.closest('.nx-pill[data-unit]');
        if (!btn) return;
        toggleUnitFilter(btn.getAttribute('data-unit'));
      });
    }

    const strip = document.getElementById('activeFilterStrip');
    if (strip) {
      strip.addEventListener('click', (e) => {
        if (e.target.closest('#btnClearFilters')) {
          resetDimensionalFilters();
          return;
        }
        const chip = e.target.closest('[data-clear-filter]');
        if (chip) {
          const fk = chip.getAttribute('data-clear-filter');
          if (fk) {
            store.patchNested('filters', { [fk]: 'ALL' }, 'chip-clear');
            refreshAll({ measureFilter: true });
          }
        }
      });
    }

    const selDs = document.getElementById('selDataset');
    if (selDs) {
      selDs.addEventListener('change', () => {
        const key = selDs.value;
        if (key === 'CUSTOM') return;
        store.patch({ filters: { year: 'ALL', quarter: 'ALL', region: 'ALL', segment: 'ALL', unit: 'ALL' } }, 'dataset-reset');
        loadGeneratedDataset(key, store.getState().seed);
        refreshAll();
        showToast(t('toast.datasetUpdated', 'Conjunto de datos actualizado'));
      });
    }

    const applySeedValue = (raw) => {
      const nextSeed = Math.max(1, parseInt(raw, 10) || DEFAULT_SEED) >>> 0;
      const safeSeed = nextSeed || DEFAULT_SEED;
      syncSeedToUrl(safeSeed);
      const curKey = store.getState().datasetKey === 'CUSTOM' ? 'WALMART_WMT' : store.getState().datasetKey;
      if (selDs && selDs.value === 'CUSTOM') selDs.value = curKey;
      loadGeneratedDataset(curKey, safeSeed);
      refreshAll();
      showToast(t('toast.seedApplied', 'Semilla aplicada: {seed}', { seed: safeSeed }));
    };

    const btnApplySeed = document.getElementById('btnApplySeed');
    const inpSeed = document.getElementById('inpSeed');
    if (inpSeed) {
      inpSeed.value = String(store.getState().seed);
      inpSeed.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') applySeedValue(inpSeed.value);
      });
    }
    if (btnApplySeed && inpSeed) {
      btnApplySeed.addEventListener('click', () => applySeedValue(inpSeed.value));
    }

    const btnRand = document.getElementById('btnRandomSeed');
    if (btnRand) {
      btnRand.addEventListener('click', () => {
        const nextSeed = 1 + Math.floor(Math.random() * 2147483646);
        syncSeedToUrl(nextSeed);
        const curKey = store.getState().datasetKey === 'CUSTOM' ? 'WALMART_WMT' : store.getState().datasetKey;
        if (selDs && selDs.value === 'CUSTOM') selDs.value = curKey;
        loadGeneratedDataset(curKey, nextSeed);
        refreshAll();
        showToast(t('toast.randomSeed', 'Nuevo escenario estocástico Retail generado (36M × 6 divisiones)'));
      });
    }

    document.getElementById('btnToggleTheme')?.addEventListener('click', cycleTheme);
    document.getElementById('btnLang')?.addEventListener('click', toggleLang);
    document.getElementById('btnShareLink')?.addEventListener('click', shareActiveLink);
    document.getElementById('btnPrint')?.addEventListener('click', handlePrint);
    document.getElementById('btnExportCsv')?.addEventListener('click', exportFilteredCsv);
    document.getElementById('btnExportCsv2')?.addEventListener('click', exportFilteredCsv);
    document.getElementById('btnDownloadTemplate')?.addEventListener('click', downloadSampleTemplateCsv);

    // Saved Views CRUD
    const selViews = document.getElementById('selSavedViews');
    const inpViewName = document.getElementById('inpViewName');
    document.getElementById('btnSaveView')?.addEventListener('click', () => {
      const st = store.getState();
      const name = inpViewName?.value || '';
      const hash = encodeStateToHash(st);
      const next = saveView(name, hash);
      if (inpViewName) inpViewName.value = '';
      renderSavedViewsSelect();
      if (selViews && next[0]) selViews.value = next[0].id;
      showToast(t('toast.viewSaved', 'Vista guardada actualizada: {name}', { name: next[0]?.name || name }));
    });
    selViews?.addEventListener('change', () => {
      const id = selViews.value;
      if (!id) return;
      const item = listViews().find((v) => v.id === id);
      if (!item) return;
      const { patch } = decodeHash(item.hash);
      const st = store.getState();
      const calendar = patch.calendar || 'fiscal';
      const validFilters = validateFiltersAgainstTable(patch.filters || {}, st.columnar, calendar);
      store.patch({
        ...patch,
        calendar,
        filters: validFilters,
        lab: { ...createInitialState().lab, ...(patch.lab || {}) },
        whatIf: { ...createInitialState().whatIf, ...(patch.whatIf || {}) },
        dcf: { ...createInitialState().dcf, ...(patch.dcf || {}) },
        pivot: { ...createInitialState().pivot, ...(patch.pivot || {}) },
        pivotCrumbs: []
      }, 'load-view');
      const updated = store.getState();
      if (updated.lang !== getLang()) {
        setLang(updated.lang);
        document.documentElement.lang = updated.lang;
        applyI18n(document);
      }
      applyTheme(updated.themePref, { persist: true });
      applyPalette(updated.palette, { persist: true });
      populateFilterDropdowns(updated);
      syncAllControlsFromState(updated);
      refreshAll();
      showToast(t('toast.viewLoaded', 'Vista guardada cargada: {name}', { name: item.name }));
    });
    document.getElementById('btnDeleteView')?.addEventListener('click', () => {
      const id = selViews?.value;
      if (!id) return;
      deleteView(id);
      renderSavedViewsSelect();
      showToast(t('toast.viewDeleted', 'Vista guardada eliminada'));
    });

    // Prefs dialog
    const dlgPrefs = document.getElementById('dlgPrefs');
    document.getElementById('btnPrefs')?.addEventListener('click', () => {
      const cur = store.getState();
      const thEl = document.getElementById('prefTheme');
      const palEl = document.getElementById('prefPalette');
      const gEl = document.getElementById('prefGreen');
      const aEl = document.getElementById('prefAmber');
      if (thEl) thEl.value = cur.themePref;
      if (palEl) palEl.value = cur.palette;
      if (gEl) gEl.value = String(cur.thresholds?.green ?? 0);
      if (aEl) aEl.value = String(cur.thresholds?.amber ?? -3);
      dlgPrefs?.showModal();
    });
    document.getElementById('btnClosePrefs')?.addEventListener('click', () => dlgPrefs?.close());
    document.getElementById('btnSavePrefs')?.addEventListener('click', () => {
      const raw = {
        theme: document.getElementById('prefTheme')?.value,
        lang: store.getState().lang,
        palette: document.getElementById('prefPalette')?.value,
        thresholds: {
          green: document.getElementById('prefGreen')?.value,
          amber: document.getElementById('prefAmber')?.value
        }
      };
      const clean = validatePrefs(raw);
      savePrefs(clean);
      store.patch({ thresholds: clean.thresholds }, 'thresholds');
      applyTheme(clean.theme, { persist: false });
      applyPalette(clean.palette, { persist: false });
      dlgPrefs?.close();
      refreshAll();
      showToast(t('toast.prefsSaved', 'Preferencias actualizadas'));
    });

    // Shortcuts & Drill dialogs
    const dlgShortcuts = document.getElementById('dlgShortcuts');
    document.getElementById('btnCloseShortcuts')?.addEventListener('click', () => dlgShortcuts?.close());
    const dlgDrill = document.getElementById('drillDrawer');
    document.getElementById('btnCloseDrill')?.addEventListener('click', () => dlgDrill?.close());
    document.getElementById('btnDrillCsv')?.addEventListener('click', () => {
      const headers = ['Periodo', 'Unidad', 'Region', 'Segmento', 'Volumen_Q', 'Ingresos_Real', 'Presupuesto', 'EBITDA', 'FCF'];
      const lines = [headers.join(',')];
      for (const r of lastDrillRows) {
        lines.push([
          r.ym, csvSafeText(r.unit), csvSafeText(r.region), csvSafeText(r.segment),
          Math.round(r.qty), Math.round(r.revReal), Math.round(r.revBudget), Math.round(r.ebitdaReal), Math.round(r.fcfReal)
        ].join(','));
      }
      triggerCsvDownload(`nexus_drill_${store.getState().seed}.csv`, lines.join('\r\n'));
      showToast(t('toast.csvExported', 'Archivo CSV exportado ({n} registros)', { n: lastDrillRows.length }));
    });

    // Per-view CSV & XLSX exports
    document.addEventListener('click', (e) => {
      const btn = e.target.closest('button[data-export-view]');
      if (!btn) return;
      const viewId = btn.getAttribute('data-export-view');
      const fmt = btn.getAttribute('data-export-fmt');
      const st = store.getState();
      const sheets = buildViewExport(viewId, results.views[viewId] || {}, st);
      if (fmt === 'xlsx') {
        const bin = buildXlsx(sheets);
        const fname = `nexus_${viewId}_${st.seed}.xlsx`;
        triggerRawDownload(fname, bin, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
        showToast(t('toast.xlsxExported', 'Libro Excel exportado ({name})', { name: fname }));
      } else {
        const csvStr = viewSheetsToCsv(sheets);
        const fname = `nexus_${viewId}_${st.seed}.csv`;
        triggerRawDownload(fname, csvStr, 'text/csv;charset=utf-8;');
        showToast(t('toast.viewCsvExported', 'CSV de vista exportado ({name})', { name: fname }));
      }
    });

    const tbBi = document.getElementById('tbBiUnits');
    if (tbBi) {
      tbBi.addEventListener('click', (e) => {
        const tr = e.target.closest('tr[data-unit]');
        if (tr) toggleUnitFilter(tr.getAttribute('data-unit'));
      });
    }
    const biHead = document.querySelector('#tblBiUnits thead');
    if (biHead) {
      biHead.addEventListener('click', (e) => {
        const th = e.target.closest('th[data-col]');
        if (!th) return;
        const c = th.getAttribute('data-col');
        const ts = store.getState().tableSort;
        store.patch({ tableSort: { col: c, asc: ts.col === c ? !ts.asc : false } }, 'bi-sort');
        refreshAll();
      });
    }

    // Analytics Lab controls
    const updateLab = () => {
      const bsRaw = parseInt(document.getElementById('inpBootSeed')?.value || String(DEFAULT_BOOT_SEED), 10);
      store.patch({
        lab: {
          metric: document.getElementById('labMetric')?.value || 'revReal',
          horizon: parseInt(document.getElementById('labHorizon')?.value || '12', 10),
          ci: parseFloat(document.getElementById('labCi')?.value || '0.95'),
          zThresh: parseFloat(document.getElementById('labZThresh')?.value || '3.0')
        },
        forecastModel: document.getElementById('labModel')?.value || 'auto',
        bootSeed: Number.isFinite(bsRaw) && bsRaw > 0 ? bsRaw : DEFAULT_BOOT_SEED,
        regModel: document.getElementById('selRegModel')?.value || 'simple'
      }, 'lab');
      refreshAll();
    };
    for (const id of ['labMetric', 'labHorizon', 'labCi', 'labZThresh', 'labModel', 'inpBootSeed', 'selRegModel']) {
      document.getElementById(id)?.addEventListener('change', updateLab);
    }

    // What-If Sliders
    for (const [id, key, lblId, suffix, showPlus] of SLIDER_MAP) {
      const el = document.getElementById(id);
      if (!el) continue;
      el.addEventListener('input', () => {
        const v = parseFloat(el.value);
        store.patchNested('whatIf', { [key]: v }, 'whatif');
        const lbl = document.getElementById(lblId);
        if (lbl) lbl.textContent = (showPlus && v > 0 ? '+' : '') + v.toFixed(key === 'elast' ? 2 : 1) + suffix;
        const st = store.getState();
        renderWhatIfDeterministicSync(st.columnar, filterIndices(st.columnar, st.filters, null, { calendar: st.calendar }), st);
        debouncedHashSync();
        mcDebounceQueued = true;
        debouncedSliderMc();
      });
    }

    const triggerWhatIf = () => {
      debouncedSliderMc.cancel();
      mcDebounceQueued = false;
      const st = store.getState();
      updateTabBadges(st);
      debouncedHashSync();
      if (st.activeTab === 'view-whatif') {
        renderWhatIfAsync(st, client, registry, trackPending, metrics, results).catch((err) => showViewError('whatif', err, () => refreshAll()));
      }
    };

    document.getElementById('selMcIter')?.addEventListener('change', (e) => {
      store.patch({ mcIterations: parseInt(e.target.value, 10) || 2000 }, 'mc-iter');
      triggerWhatIf();
    });
    const inpMcSeed = document.getElementById('inpMcSeed');
    if (inpMcSeed) {
      inpMcSeed.addEventListener('change', () => {
        const nextMc = parseInt(inpMcSeed.value, 10);
        const safeMc = Number.isFinite(nextMc) && nextMc > 0 ? nextMc : DEFAULT_MC_SEED;
        inpMcSeed.value = String(safeMc);
        store.patch({ mcSeed: safeMc }, 'mc-seed');
        triggerWhatIf();
      });
    }
    for (const [id, key] of [['selMcDist', 'mcDist'], ['selMcSampling', 'mcSampling'], ['selMcCorr', 'mcCorr']]) {
      document.getElementById(id)?.addEventListener('change', (e) => {
        store.patch({ [key]: e.target.value }, key);
        triggerWhatIf();
      });
    }
    for (const [id, dcfKey] of [['inpTax', 'tax'], ['inpCapex', 'capex'], ['inpDa', 'da'], ['inpG5', 'g5'], ['inpGTerm', 'gTerm']]) {
      document.getElementById(id)?.addEventListener('change', (e) => {
        const val = parseFloat(e.target.value);
        if (Number.isFinite(val)) {
          store.patchNested('dcf', { [dcfKey]: val }, 'dcf');
          triggerWhatIf();
        }
      });
    }

    // Scenario save & JSON export/import
    const inpScenName = document.getElementById('inpScenarioName');
    document.getElementById('btnSaveScenario')?.addEventListener('click', () => {
      const st = store.getState();
      const name = inpScenName?.value || '';
      saveScenario(
        name,
        { ...st.whatIf, ...st.dcf, mcDist: st.mcDist, mcSampling: st.mcSampling, mcCorr: st.mcCorr },
        results.lastSimSummary || { ebitda: 0, ev: 0, probBeat: 0, var95: 0 }
      );
      if (inpScenName) inpScenName.value = '';
      renderSavedScenariosDom();
      showToast(t('toast.scenSaved', 'Escenario guardado en comparación local'));
    });

    document.getElementById('btnExportScenario')?.addEventListener('click', () => {
      const st = store.getState();
      const payload = JSON.stringify(buildScenarioJson(st), null, 2);
      triggerRawDownload(`nexus_scenario_${st.seed}.json`, payload, 'application/json;charset=utf-8;');
    });

    const inpImportScen = document.getElementById('inpImportScenario');
    document.getElementById('btnImportScenario')?.addEventListener('click', () => inpImportScen?.click());
    inpImportScen?.addEventListener('change', async () => {
      const file = inpImportScen.files?.[0];
      inpImportScen.value = '';
      if (!file) return;
      try {
        const text = await file.text();
        const parsed = parseScenarioJson(text);
        store.patch({
          whatIf: parsed.whatIf,
          dcf: parsed.dcf,
          mcIterations: parsed.mcIterations,
          mcSeed: parsed.mcSeed,
          mcDist: parsed.mcDist,
          mcSampling: parsed.mcSampling,
          mcCorr: parsed.mcCorr
        }, 'scenario-import');
        syncAllControlsFromState(store.getState());
        const st = store.getState();
        renderWhatIfDeterministicSync(st.columnar, filterIndices(st.columnar, st.filters, null, { calendar: st.calendar }), st);
        triggerWhatIf();
        showToast(t('toast.scenJsonImported', 'Escenario JSON importado correctamente'));
      } catch (err) {
        showToast(t('toast.scenJsonInvalid', 'JSON de escenario inválido: {err}', { err: err?.message || 'Error' }));
      }
    });

    document.getElementById('tbScenarios')?.addEventListener('click', (e) => {
      const btn = e.target.closest('button[data-del-scenario]');
      if (!btn) return;
      deleteScenario(btn.getAttribute('data-del-scenario'));
      renderSavedScenariosDom();
    });

    // What-If Presets
    const applyPreset = (vals, label) => {
      debouncedSliderMc.cancel();
      mcDebounceQueued = false;
      store.patch({ whatIf: { ...vals } }, 'preset');
      syncSliderDomFromState(vals);
      const st = store.getState();
      renderWhatIfDeterministicSync(st.columnar, filterIndices(st.columnar, st.filters, null, { calendar: st.calendar }), st);
      triggerWhatIf();
      showToast(t('toast.scenApplied', 'Escenario aplicado: {name}', { name: label }));
    };

    document.getElementById('preBase')?.addEventListener('click', () => applyPreset({ dQ: 0, dP: 0, elast: -0.65, dCogs: 0, dOpex: 0, wacc: 7.5 }, t('wi.preBaseMsg', 'Caso Base Retail (WMT)')));
    document.getElementById('preBull')?.addEventListener('click', () => applyPreset({ dQ: 12, dP: 3.5, elast: -0.50, dCogs: -2.5, dOpex: -2, wacc: 7.0 }, t('wi.preBullMsg', 'Expansión Omnicanal & Holiday +12%')));
    document.getElementById('preStress')?.addEventListener('click', () => applyPreset({ dQ: -8, dP: -2.5, elast: -0.95, dCogs: 4.5, dOpex: 4, wacc: 9.5 }, t('wi.preStressMsg', 'Choque Inflación Cadena de Suministro')));
    document.getElementById('preLean')?.addEventListener('click', () => applyPreset({ dQ: 3, dP: 2, elast: -0.55, dCogs: -3.5, dOpex: -8, wacc: 7.5 }, t('wi.preLeanMsg', 'Automatización Logística & Retail Media')));

    // Explorer Pivot Controls
    const pivGrp = document.getElementById('pivGroupBy');
    pivGrp?.addEventListener('change', () => {
      store.patch({ pivotCrumbs: [] }, 'pivot-crumbs-clear');
      store.patchNested('pivot', { groupBy: pivGrp.value }, 'pivot-group');
      refreshAll();
    });
    const pivSrch = document.getElementById('pivSearch');
    pivSrch?.addEventListener('input', () => {
      store.patchNested('pivot', { search: pivSrch.value }, 'pivot-search');
      debouncedHashSync();
      pivotDebounceQueued = true;
      debouncedPivotSearch();
    });
    document.querySelector('#tblPivot thead')?.addEventListener('click', (e) => {
      const th = e.target.closest('th[data-col]');
      if (!th) return;
      const c = th.getAttribute('data-col');
      const ps = store.getState().pivotSort;
      store.patch({ pivotSort: { col: c, asc: ps.col === c ? !ps.asc : false } }, 'pivot-sort');
      refreshAll();
    });

    // CSV Dropzone & Mapper
    const dz = document.getElementById('csvDropzone');
    const fi = document.getElementById('csvFileInput');
    if (dz && fi) {
      dz.addEventListener('click', () => fi.click());
      dz.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          fi.click();
        }
      });
      fi.addEventListener('change', () => {
        if (fi.files && fi.files[0]) handleFileUpload(fi.files[0]);
      });
      dz.addEventListener('dragover', (e) => {
        e.preventDefault();
        dz.classList.add('dragover');
      });
      dz.addEventListener('dragleave', () => dz.classList.remove('dragover'));
      dz.addEventListener('drop', (e) => {
        e.preventDefault();
        dz.classList.remove('dragover');
        if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0]) {
          handleFileUpload(e.dataTransfer.files[0]);
        }
      });
    }

    document.getElementById('csvMapperBox')?.addEventListener('click', (e) => {
      if (e.target.closest('#btnApplyCsvMap')) {
        applyMappedCsv();
      }
    });

    if (window.self !== window.top) {
      const backBtn = document.getElementById('btnBackToPost');
      if (backBtn) backBtn.style.display = 'none';
    }
  }

  installRejectionGuard((err) => showViewError(viewKeyFromTab(store.getState().activeTab), err, () => refreshAll()));

  window.__NEXUS__ = {
    version: NEXUS_VERSION,
    getState: () => store.getState(),
    whenIdle,
    metrics,
    results,
    registry,
    utils: { parseCsvText, suggestMapping, buildMappedColumnar },
    debug: {
      injectFailure: (ch) => client.injectFailure(ch),
      simulateChartClick: (domId, params) => {
        const h = registry.getHandler(domId);
        if (typeof h === 'function') return h(params);
        if (h && typeof h.click === 'function') return h.click(params);
        return null;
      }
    }
  };

  trackPending(() => client.setDataset(serializeColumnar(bootCol))).catch(() => {});
  applyTheme(mergedBoot.themePref, { persist: false });
  applyPalette(mergedBoot.palette, { persist: false });
  applyI18n(document);
  populateFilterDropdowns(store.getState());
  syncAllControlsFromState(store.getState());
  syncSelectTitles();
  renderSavedViewsSelect();
  renderFooter(store.getState());
  initChartTools(document, registry, { onToast: showToast });
  initEvents();
  switchTab(mergedBoot.activeTab);
  initDeferredAnalytics();
}

if (typeof document !== 'undefined') {
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', bootstrapNexus);
  } else {
    bootstrapNexus();
  }
}
