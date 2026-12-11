import { csvSafeText, esc } from './core/format.js';
import { createInitialState, createStore } from './core/store.js';
import { debounce } from './core/timing.js';
import { DEFAULT_BOOT_SEED, DEFAULT_MC_SEED, DEFAULT_SEED, NEXUS_VERSION } from './core/version.js';
import { initDeferredAnalytics } from './core/analytics-deferred.js';
import { buildDatasetRows } from './data/generator.js';
import { extractRow, filterIndices, hydrateColumnar, serializeColumnar, toColumnar } from './data/columnar.js';
import { parseCsvText } from './import/csv-parse.js';
import { buildMappedColumnar, suggestMapping } from './import/mapper.js';
import { createWorkerClient } from './workers/worker-client.js';
import { loadECharts } from './charts/loader.js';
import { createChartRegistry } from './charts/registry.js';
import { SVG_ICONS, showToast } from './ui/toast.js';
import { createTableMemo } from './ui/memo.js';
import { populateFilterDropdowns, renderActiveFilterChips, renderFooter, renderGlobalKpis } from './ui/chrome.js';
import { deleteScenario, saveScenario } from './ui/scenarios.js';
import { prepareBiData, renderBiAsync, renderBiCharts, renderBiTableDom } from './ui/views/bi.js';
import { preparePnlData, renderPnlCharts, renderPnlTableDom } from './ui/views/pnl.js';
import { renderAnalyticsView } from './ui/views/analytics.js';
import { renderSavedScenariosDom, renderWhatIfAsync, renderWhatIfDeterministicSync } from './ui/views/whatif.js';
import { renderExplorerView, renderImportReportDom } from './ui/views/explorer.js';

const SLIDER_MAP = [
  ['slDQ', 'dQ', 'lblDQ', '%', true],
  ['slDP', 'dP', 'lblDP', '%', true],
  ['slElast', 'elast', 'lblElast', '', false],
  ['slDCogs', 'dCogs', 'lblDCogs', '%', true],
  ['slDOpex', 'dOpex', 'lblDOpex', '%', true],
  ['slWacc', 'wacc', 'lblWacc', '%', false]
];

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
  return DEFAULT_SEED;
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
    // ignore history errors in sandboxed iframes
  }
}

function triggerCsvDownload(filename, content) {
  const blob = new Blob(['\uFEFF' + content], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 0);
}

function bootstrapNexus() {
  const initialSeed = parseInitialSeedFromUrl();
  const store = createStore(createInitialState({
    seed: initialSeed,
    mcSeed: DEFAULT_MC_SEED,
    bootSeed: DEFAULT_BOOT_SEED
  }));
  const client = createWorkerClient();
  const registry = createChartRegistry();
  const { memoFilter, memoGroup, memoAgg, memoZMadResid } = createTableMemo();

  const metrics = {
    lastFilterMs: 0,
    lastFilterBreakdown: null,
    mcProgressEvents: 0,
    lastMcMs: 0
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
    importReport: null
  };

  let cachedEcharts = null;
  let pendingCount = 0;
  let mcDebounceQueued = false;
  let pivotDebounceQueued = false;
  let idleWaiters = [];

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
    try {
      return await fn();
    } finally {
      pendingCount -= 1;
      checkIdle();
    }
  };

  const ensureECharts = async () => {
    if (cachedEcharts) return cachedEcharts;
    cachedEcharts = await loadECharts();
    return cachedEcharts;
  };

  const whenIdle = () => {
    if (pendingCount === 0 && !mcDebounceQueued && !pivotDebounceQueued) {
      return new Promise((resolve) => requestAnimationFrame(() => resolve()));
    }
    return new Promise((resolve) => idleWaiters.push(resolve));
  };

  const toggleUnitFilter = (u) => {
    const cur = store.getState().filters.unit;
    const next = cur === u && u !== 'ALL' ? 'ALL' : u;
    store.patchNested('filters', { unit: next }, 'filter');
    refreshAll({ measureFilter: true });
    return next;
  };

  const toggleRegionFilter = (reg) => {
    const cur = store.getState().filters.region;
    const next = cur === reg && reg !== 'ALL' ? 'ALL' : reg;
    store.patchNested('filters', { region: next }, 'filter');
    refreshAll({ measureFilter: true });
    return next;
  };

  function syncSliderDomFromState(whatIf) {
    for (const [id, key, lblId, suffix, showPlus] of SLIDER_MAP) {
      const el = document.getElementById(id);
      const lbl = document.getElementById(lblId);
      const v = whatIf[key];
      if (el) el.value = String(v);
      if (lbl) lbl.textContent = (showPlus && v > 0 ? '+' : '') + v.toFixed(key === 'elast' ? 2 : 1) + suffix;
    }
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
    if (cachedEcharts) {
      renderBiCharts(biData, st, cachedEcharts, registry, toggleUnitFilter, toggleRegionFilter);
    } else {
      trackPending(() =>
        ensureECharts().then((ec) => {
          const cur = store.getState();
          if (cur.activeTab === 'view-bi') {
            const curIdx = memoFilter(cur.columnar, cur.filters, null, { calendar: cur.calendar });
            return renderBiCharts(
              prepareBiData(cur.columnar, cur.filters, cur.tableSort, {
                memoFilter,
                memoGroup,
                memoAgg,
                calendar: cur.calendar,
                indicesAll: curIdx
              }),
              cur,
              ec,
              registry,
              toggleUnitFilter,
              toggleRegionFilter,
              { chunked: true }
            );
          }
          return null;
        })
      );
    }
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
    const ins = renderPnlTableDom(pnlData);
    results.bridge = pnlData.bridge;
    results.pvm = pnlData.pvm;
    results.insights.pnl = ins;
    if (cachedEcharts) {
      renderPnlCharts(pnlData, st.theme, cachedEcharts, registry);
    } else {
      trackPending(() =>
        ensureECharts().then((ec) => {
          const cur = store.getState();
          if (cur.activeTab === 'view-pnl') {
            renderPnlCharts(
              preparePnlData(cur.columnar, memoFilter(cur.columnar, cur.filters, null, { calendar: cur.calendar })),
              cur.theme,
              ec,
              registry
            );
          }
        })
      );
    }
  }

  function refreshAll(opts = {}) {
    const t0 = performance.now();
    const st = store.getState();
    const table = st.columnar;
    if (!table) return;

    const indices = memoFilter(table, st.filters, null, { calendar: st.calendar });
    const tFilter = performance.now();

    renderActiveFilterChips(st.filters, indices.length);
    const byMonth = memoGroup(table, indices, 'ym');
    const preKpi = {
      agg: memoAgg(table, indices),
      byMonth,
      byUnit: memoGroup(table, indices, 'unit'),
      zSeries: memoZMadResid(table, indices, byMonth)
    };
    const kpiRes = renderGlobalKpis(table, indices, st.lab.zThresh, preKpi);
    results.kpis = kpiRes;
    const tKpi = performance.now();

    const bd = {
      filter: +(tFilter - t0).toFixed(3),
      kpis: +(tKpi - tFilter).toFixed(3),
      biData: 0,
      dom: 0,
      charts: 0
    };

    if (st.activeTab === 'view-bi') {
      renderBiTabSync(st, indices, kpiRes, bd);
      renderBiAsync(st, kpiRes, client, trackPending, results);
    } else if (st.activeTab === 'view-pnl') {
      renderPnlTabSync(st, indices);
    } else if (st.activeTab === 'view-analytics') {
      renderAnalyticsView(st, client, ensureECharts, registry, trackPending, results);
    } else if (st.activeTab === 'view-whatif') {
      renderWhatIfDeterministicSync(table, indices, st);
      renderWhatIfAsync(st, client, ensureECharts, registry, trackPending, metrics, results);
    } else if (st.activeTab === 'view-explorer') {
      renderExplorerView(st, client, trackPending, results);
    }

    if (opts.measureFilter) {
      metrics.lastFilterMs = performance.now() - t0;
      metrics.lastFilterBreakdown = bd;
    }
  }

  const debouncedSliderMc = debounce(() => {
    mcDebounceQueued = false;
    const st = store.getState();
    if (st.activeTab === 'view-whatif') {
      renderWhatIfAsync(st, client, ensureECharts, registry, trackPending, metrics, results);
    } else {
      checkIdle();
    }
  }, 120);

  const debouncedPivotSearch = debounce(() => {
    pivotDebounceQueued = false;
    const st = store.getState();
    if (st.activeTab === 'view-explorer') {
      renderExplorerView(st, client, trackPending, results);
    } else {
      checkIdle();
    }
  }, 120);

  function switchTab(viewId) {
    store.patch({ activeTab: viewId }, 'tab');
    document.querySelectorAll('.nx-tab').forEach((b) => {
      b.classList.toggle('active', b.getAttribute('data-view') === viewId);
    });
    document.querySelectorAll('.nx-view').forEach((v) => {
      v.classList.toggle('active', v.id === viewId);
    });
    refreshAll();
    requestAnimationFrame(() => registry.resizeVisible());
  }

  function loadGeneratedDataset(datasetKey, seed) {
    const rows = buildDatasetRows(datasetKey, seed);
    const col = toColumnar(rows);
    store.patch({ datasetKey, seed, customName: null, importReport: null, columnar: col }, 'dataset');
    results.importReport = null;
    renderImportReportDom(null);
    const inpSeed = document.getElementById('inpSeed');
    if (inpSeed) inpSeed.value = String(seed);
    populateFilterDropdowns(store.getState());
    renderFooter(store.getState());
    trackPending(() => client.setDataset(serializeColumnar(col)));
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
    showToast(`Archivo CSV exportado (${indices.length} registros)`);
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
    showToast('Plantilla CSV Retail (Walmart) descargada — puedes arrastrarla al cargador');
  }

  function renderCsvMapperBox(headers, rowCount, fileName, suggested) {
    store.patch({ customName: String(fileName || 'Dataset.csv').slice(0, 48), rawCsvHeaders: headers }, 'csv-meta');
    const box = document.getElementById('csvMapperBox');
    if (!box) return;
    box.style.display = 'grid';
    const fieldsHtml = suggested.map((md) => {
      const opts = '<option value="__NONE__">(Sin columna / Derivar)</option>' + headers.map((h) => (
        `<option value="${esc(h)}"${h === md.guess ? ' selected' : ''}>${esc(h)}</option>`
      )).join('');
      return `<div class="nx-field"><label class="nx-label" for="${md.id}">${esc(md.label)}</label>` +
        `<select class="nx-select" id="${md.id}">${opts}</select></div>`;
    }).join('');
    const optsHtml =
      '<div class="nx-field"><label class="nx-label" for="mapDecimal">Formato Decimal</label>' +
      '<select class="nx-select" id="mapDecimal">' +
      '<option value="auto" selected>Auto-detectar (. / ,)</option>' +
      '<option value="dot">Punto decimal (1,234.56)</option>' +
      '<option value="comma">Coma decimal (1.234,56)</option>' +
      '</select></div>' +
      '<div class="nx-field"><label class="nx-label" for="mapCostSplit">Reparto Costo COGS (%)</label>' +
      '<input type="number" class="nx-input" id="mapCostSplit" min="5" max="95" value="58" /></div>';

    box.innerHTML = fieldsHtml + optsHtml +
      `<div class="nx-field" style="justify-content:flex-end;"><button type="button" class="nx-btn nx-btn-gold" id="btnApplyCsvMap">${SVG_ICONS.check}<span>Cargar Registros en el Tablero (${rowCount.toLocaleString('en-US')} filas)</span></button></div>`;
  }

  async function handleFileUpload(file) {
    if (!file) return;
    const res = await trackPending(() => client.parseFile(file));
    if (!res || res.cancelled || !res.result) return;
    const { headers, rowCount, fileName, suggested } = res.result;
    renderCsvMapperBox(headers, rowCount, fileName, suggested);
    if (/\.json$/i.test(file.name)) {
      showToast(`JSON leído (${rowCount} registros). Confirma columnas.`);
    } else {
      showToast(`CSV leído (${rowCount} filas). Haz clic en Cargar Registros.`);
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
      mapQty: readVal('mapQty')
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
      filters: { year: 'ALL', quarter: 'ALL', region: 'ALL', segment: 'ALL', unit: 'ALL' }
    }, 'csv-applied');

    renderImportReportDom(report);

    const selDs = document.getElementById('selDataset');
    if (selDs) {
      if (!selDs.querySelector('option[value="CUSTOM"]')) {
        const opt = document.createElement('option');
        opt.value = 'CUSTOM';
        opt.textContent = 'CSV Local Cargado';
        selDs.appendChild(opt);
      }
      selDs.value = 'CUSTOM';
    }

    populateFilterDropdowns(store.getState());
    renderFooter(store.getState());
    switchTab('view-bi');
    showToast(`CSV cargado (${report?.validRows?.toLocaleString('en-US') || col.length} válidas)`);
  }

  function initEvents() {
    const tabsEl = document.querySelector('.nx-tabs');
    if (tabsEl) {
      tabsEl.addEventListener('click', (e) => {
        const btn = e.target.closest('.nx-tab[data-view]');
        if (btn) switchTab(btn.getAttribute('data-view'));
      });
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
          store.patch({ filters: { year: 'ALL', quarter: 'ALL', region: 'ALL', segment: 'ALL', unit: 'ALL' } }, 'reset-filters');
          refreshAll({ measureFilter: true });
          showToast('Filtros dimensionales restablecidos');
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
        showToast('Conjunto de datos actualizado');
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
      showToast(`Semilla aplicada: ${safeSeed}`);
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
        showToast('Nuevo escenario estocástico Retail generado (36 meses × 6 divisiones)');
      });
    }

    const btnTheme = document.getElementById('btnToggleTheme');
    if (btnTheme) {
      btnTheme.addEventListener('click', () => {
        const nextTheme = store.getState().theme === 'dark' ? 'light' : 'dark';
        store.patch({ theme: nextTheme }, 'theme');
        document.documentElement.setAttribute('data-theme', nextTheme);
        btnTheme.innerHTML = nextTheme === 'dark'
          ? (SVG_ICONS.sun + '<span>Modo Claro</span>')
          : (SVG_ICONS.moon + '<span>Navy &amp; Gold</span>');
        refreshAll();
      });
    }

    const btnPrint = document.getElementById('btnPrint');
    if (btnPrint) btnPrint.addEventListener('click', () => window.print());
    const btnExp = document.getElementById('btnExportCsv');
    if (btnExp) btnExp.addEventListener('click', exportFilteredCsv);
    const btnExp2 = document.getElementById('btnExportCsv2');
    if (btnExp2) btnExp2.addEventListener('click', exportFilteredCsv);
    const btnTpl = document.getElementById('btnDownloadTemplate');
    if (btnTpl) btnTpl.addEventListener('click', downloadSampleTemplateCsv);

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

    // Analytics Lab controls (incl. #labModel, #inpBootSeed, #selRegModel)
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
      const el = document.getElementById(id);
      if (el) el.addEventListener('change', updateLab);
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
        mcDebounceQueued = true;
        debouncedSliderMc();
      });
    }

    // What-If MC & DCF & Scenario Controls
    const triggerWhatIf = () => {
      debouncedSliderMc.cancel();
      mcDebounceQueued = false;
      const st = store.getState();
      if (st.activeTab === 'view-whatif') {
        renderWhatIfAsync(st, client, ensureECharts, registry, trackPending, metrics, results);
      }
    };

    const selMcIter = document.getElementById('selMcIter');
    if (selMcIter) {
      selMcIter.addEventListener('change', () => {
        store.patch({ mcIterations: parseInt(selMcIter.value, 10) || 2000 }, 'mc-iter');
        triggerWhatIf();
      });
    }
    const inpMcSeed = document.getElementById('inpMcSeed');
    if (inpMcSeed) {
      inpMcSeed.value = String(store.getState().mcSeed);
      inpMcSeed.addEventListener('change', () => {
        const nextMc = parseInt(inpMcSeed.value, 10);
        const safeMc = Number.isFinite(nextMc) && nextMc > 0 ? nextMc : DEFAULT_MC_SEED;
        inpMcSeed.value = String(safeMc);
        store.patch({ mcSeed: safeMc }, 'mc-seed');
        triggerWhatIf();
      });
    }
    for (const [id, key] of [['selMcDist', 'mcDist'], ['selMcSampling', 'mcSampling'], ['selMcCorr', 'mcCorr']]) {
      const el = document.getElementById(id);
      if (el) {
        el.addEventListener('change', () => {
          store.patch({ [key]: el.value }, key);
          triggerWhatIf();
        });
      }
    }
    for (const [id, dcfKey] of [['inpTax', 'tax'], ['inpCapex', 'capex'], ['inpDa', 'da'], ['inpG5', 'g5'], ['inpGTerm', 'gTerm']]) {
      const el = document.getElementById(id);
      if (el) {
        el.addEventListener('change', () => {
          const val = parseFloat(el.value);
          if (Number.isFinite(val)) {
            store.patchNested('dcf', { [dcfKey]: val }, 'dcf');
            triggerWhatIf();
          }
        });
      }
    }

    const btnSaveScen = document.getElementById('btnSaveScenario');
    const inpScenName = document.getElementById('inpScenarioName');
    if (btnSaveScen) {
      btnSaveScen.addEventListener('click', () => {
        const st = store.getState();
        const name = inpScenName?.value || '';
        saveScenario(
          name,
          { ...st.whatIf, ...st.dcf, mcDist: st.mcDist, mcSampling: st.mcSampling, mcCorr: st.mcCorr },
          results.lastSimSummary || { ebitda: 0, ev: 0, probBeat: 0, var95: 0 }
        );
        if (inpScenName) inpScenName.value = '';
        renderSavedScenariosDom();
        showToast('Escenario guardado en comparación local');
      });
    }
    const tbScen = document.getElementById('tbScenarios');
    if (tbScen) {
      tbScen.addEventListener('click', (e) => {
        const btn = e.target.closest('button[data-del-scenario]');
        if (!btn) return;
        deleteScenario(btn.getAttribute('data-del-scenario'));
        renderSavedScenariosDom();
      });
    }

    // What-If Presets
    const applyPreset = (vals, label) => {
      debouncedSliderMc.cancel();
      mcDebounceQueued = false;
      store.patch({ whatIf: { ...vals } }, 'preset');
      syncSliderDomFromState(vals);
      const st = store.getState();
      renderWhatIfDeterministicSync(st.columnar, filterIndices(st.columnar, st.filters, null, { calendar: st.calendar }), st);
      renderWhatIfAsync(st, client, ensureECharts, registry, trackPending, metrics, results);
      showToast('Escenario aplicado: ' + label);
    };

    const pBase = document.getElementById('preBase');
    if (pBase) pBase.addEventListener('click', () => applyPreset({ dQ: 0, dP: 0, elast: -0.65, dCogs: 0, dOpex: 0, wacc: 7.5 }, 'Caso Base Retail (WMT)'));
    const pBull = document.getElementById('preBull');
    if (pBull) pBull.addEventListener('click', () => applyPreset({ dQ: 12, dP: 3.5, elast: -0.50, dCogs: -2.5, dOpex: -2, wacc: 7.0 }, 'Expansión Omnicanal & Holiday +12%'));
    const pStress = document.getElementById('preStress');
    if (pStress) pStress.addEventListener('click', () => applyPreset({ dQ: -8, dP: -2.5, elast: -0.95, dCogs: 4.5, dOpex: 4, wacc: 9.5 }, 'Choque Inflación Cadena de Suministro'));
    const pLean = document.getElementById('preLean');
    if (pLean) pLean.addEventListener('click', () => applyPreset({ dQ: 3, dP: 2, elast: -0.55, dCogs: -3.5, dOpex: -8, wacc: 7.5 }, 'Automatización Logística & Retail Media'));

    // Explorer Pivot Controls
    const pivGrp = document.getElementById('pivGroupBy');
    if (pivGrp) {
      pivGrp.addEventListener('change', () => {
        store.patchNested('pivot', { groupBy: pivGrp.value }, 'pivot-group');
        renderExplorerView(store.getState(), client, trackPending, results);
      });
    }
    const pivSrch = document.getElementById('pivSearch');
    if (pivSrch) {
      pivSrch.addEventListener('input', () => {
        store.patchNested('pivot', { search: pivSrch.value }, 'pivot-search');
        pivotDebounceQueued = true;
        debouncedPivotSearch();
      });
    }
    const pivHead = document.querySelector('#tblPivot thead');
    if (pivHead) {
      pivHead.addEventListener('click', (e) => {
        const th = e.target.closest('th[data-col]');
        if (!th) return;
        const c = th.getAttribute('data-col');
        const ps = store.getState().pivotSort;
        store.patch({ pivotSort: { col: c, asc: ps.col === c ? !ps.asc : false } }, 'pivot-sort');
        renderExplorerView(store.getState(), client, trackPending, results);
      });
    }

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

    const mapperBox = document.getElementById('csvMapperBox');
    if (mapperBox) {
      mapperBox.addEventListener('click', (e) => {
        if (e.target.closest('#btnApplyCsvMap')) {
          applyMappedCsv();
        }
      });
    }

    if (window.self !== window.top) {
      const backBtn = document.getElementById('btnBackToPost');
      if (backBtn) backBtn.style.display = 'none';
    }
  }

  window.__NEXUS__ = {
    version: NEXUS_VERSION,
    getState: () => store.getState(),
    whenIdle,
    metrics,
    results,
    utils: { parseCsvText, suggestMapping, buildMappedColumnar }
  };

  loadGeneratedDataset(store.getState().datasetKey, store.getState().seed);
  initEvents();
  refreshAll();
  initDeferredAnalytics();
}

if (typeof document !== 'undefined') {
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', bootstrapNexus);
  } else {
    bootstrapNexus();
  }
}
