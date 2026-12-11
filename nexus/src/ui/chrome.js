import { esc, fmtMoney, fmtNum, fmtPct, shortUnitLabel } from '../core/format.js';
import { DATA_SCHEMA_VERSION, DATA_UPDATED_AT } from '../core/version.js';
import { DATASETS_META } from '../data/datasets-meta.js';
import { getDistinctValues } from '../data/columnar.js';
import { computeGlobalKpis } from '../calc/kpis.js';
import { SVG_ICONS } from './toast.js';

export function fillSelect(id, allLabel, items, currentVal) {
  const el = document.getElementById(id);
  if (!el) return;
  let cur = currentVal;
  if (cur !== 'ALL' && !items.includes(cur)) {
    cur = 'ALL';
  }
  let h = `<option value="ALL">${esc(allLabel)}</option>`;
  for (let i = 0; i < items.length; i += 1) {
    const it = items[i];
    h += `<option value="${esc(it)}"${it === cur ? ' selected' : ''}>${esc(it)}</option>`;
  }
  el.innerHTML = h;
}

export function populateFilterDropdowns(state) {
  const table = state.columnar;
  const yearKey = state.calendar === 'calendar' ? 'calYear' : 'year';
  const years = getDistinctValues(table, yearKey).sort();
  const regions = getDistinctValues(table, 'region');
  const segments = getDistinctValues(table, 'segment');
  const units = getDistinctValues(table, 'unit');

  fillSelect('selYear', `Todos (${years[0] || ''}–${years[years.length - 1] || ''})`, years, state.filters.year);
  fillSelect('selRegion', 'Todas las Regiones', regions, state.filters.region);
  fillSelect('selSegment', 'Todos los Segmentos', segments, state.filters.segment);

  const selCal = document.getElementById('selCalendar');
  if (selCal && selCal.value !== state.calendar) selCal.value = state.calendar;

  const selQtr = document.getElementById('selQuarter');
  if (selQtr) {
    const isCal = state.calendar === 'calendar';
    const labels = isCal
      ? ['Q1 (Ene–Mar)', 'Q2 (Abr–Jun)', 'Q3 (Jul–Sep)', 'Q4 (Oct–Dic)']
      : ['Q1 (Feb–Abr)', 'Q2 (May–Jul)', 'Q3 (Ago–Oct)', 'Q4 (Nov–Ene)'];
    for (let i = 0; i < 4; i += 1) {
      const opt = selQtr.querySelector(`option[value="Q${i + 1}"]`);
      if (opt) opt.textContent = labels[i];
    }
  }

  const pillBox = document.getElementById('unitPills');
  if (pillBox) {
    let html = `<button type="button" class="nx-pill ${state.filters.unit === 'ALL' ? 'active' : ''}" data-unit="ALL">Todas (${units.length})</button>`;
    for (let i = 0; i < units.length; i += 1) {
      const u = units[i];
      const act = state.filters.unit === u ? 'active' : '';
      html += `<button type="button" class="nx-pill ${act}" data-unit="${esc(u)}" title="${esc(u)}">${esc(shortUnitLabel(u))}</button>`;
    }
    pillBox.innerHTML = html;
  }

  const dsBadge = document.getElementById('activeDatasetLabel');
  if (dsBadge) {
    dsBadge.textContent = state.datasetKey === 'CUSTOM'
      ? ('CSV Local: ' + (state.customName || 'Dataset Usuario'))
      : ('Caso Paramétrico: ' + (DATASETS_META[state.datasetKey] || DATASETS_META.WALMART_WMT).name);
  }
}

export function renderActiveFilterChips(filters, filteredCount) {
  const box = document.getElementById('activeFilterStrip');
  if (box) {
    const chips = [];
    if (filters.year !== 'ALL') chips.push(['Año', filters.year]);
    if (filters.quarter !== 'ALL') chips.push(['Trim.', filters.quarter]);
    if (filters.unit !== 'ALL') chips.push(['Unidad', shortUnitLabel(filters.unit)]);
    if (filters.region !== 'ALL') chips.push(['Región', filters.region]);
    if (filters.segment !== 'ALL') chips.push(['Segm.', filters.segment]);

    if (chips.length > 0) {
      box.innerHTML = '<div style="display:flex;align-items:center;gap:5px;flex-wrap:wrap;">' +
        chips.map((c) => `<span class="nx-filter-chip">${esc(c[0])}: ${esc(c[1])}</span>`).join('') +
        `<span style="font-family:var(--font-mono);">(${filteredCount.toLocaleString('en-US')} reg.)</span></div>` +
        `<button type="button" class="nx-reset-btn" id="btnClearFilters">${SVG_ICONS.close}<span>Limpiar Filtros</span></button>`;
    } else {
      box.innerHTML = `<span style="font-family:var(--font-mono);">Registros: <strong>${filteredCount.toLocaleString('en-US')}</strong> &middot; <span style="color:var(--gold);">Sin filtros restrictivos (100%)</span></span>`;
    }
  }

  const selectMap = {
    selYear: filters.year,
    selQuarter: filters.quarter,
    selRegion: filters.region,
    selSegment: filters.segment
  };
  for (const [id, val] of Object.entries(selectMap)) {
    const el = document.getElementById(id);
    if (el && el.value !== val) el.value = val;
  }

  document.querySelectorAll('#unitPills .nx-pill').forEach((b) => {
    b.classList.toggle('active', b.getAttribute('data-unit') === filters.unit);
  });
}

export function setKpi(id, valTxt, subHtml) {
  const v = document.getElementById(id);
  const s = document.getElementById(id + 'Sub');
  if (v) v.textContent = valTxt;
  if (s) s.innerHTML = subHtml;
}

export function renderGlobalKpis(table, indices, zThresh, pre = null) {
  const kpiRes = computeGlobalKpis(table, indices, zThresh, pre);
  const { agg, anomalies, pctInControl, hhi, gapRev, gapEbitda, fcfConv } = kpiRes;

  setKpi(
    'kpiRevVal',
    fmtMoney(agg.revReal, true),
    `<span class="${gapRev >= 0 ? 'delta-pos' : 'delta-neg'}">${gapRev >= 0 ? '+' : ''}${fmtMoney(gapRev, true)} vs Ppto</span>` +
    `<span>Ppto: ${fmtMoney(agg.revBudget, true)}</span>`
  );

  setKpi(
    'kpiEbitdaVal',
    fmtMoney(agg.ebitdaReal, true),
    `<span class="${gapEbitda >= 0 ? 'delta-pos' : 'delta-neg'}">Margen ${fmtPct(agg.ebitdaMargin)}</span>` +
    `<span>${gapEbitda >= 0 ? '+' : ''}${fmtMoney(gapEbitda, true)}</span>`
  );

  setKpi(
    'kpiFcfVal',
    fmtMoney(agg.fcfReal, true),
    `<span class="delta-pos">Conv. ${fmtPct(fcfConv)}</span>` +
    `<span>FCF/Ing: ${fmtPct(agg.fcfMargin)}</span>`
  );

  setKpi(
    'kpiAttVal',
    fmtPct(agg.attainment),
    `<span class="${agg.attainment >= 1 ? 'delta-pos' : 'delta-neg'}">${agg.attainment >= 1 ? 'Sobre Presupuesto' : 'Brecha Negativa'}</span>` +
    `<span>Bruto: ${fmtPct(agg.grossMargin)}</span>`
  );

  setKpi(
    'kpiQtyVal',
    fmtNum(agg.qty),
    `<span class="delta-neu">Tarifa $/Q: $${agg.avgPrice.toFixed(2)}</span>` +
    `<span>vs ${fmtNum(agg.qtyBgt)}</span>`
  );

  setKpi(
    'kpiHealthVal',
    fmtPct(pctInControl),
    `<span class="${anomalies === 0 ? 'delta-pos' : 'delta-neu'}">Atípicos |Z|&gt;${zThresh}: ${anomalies}</span>` +
    `<span>HHI: ${hhi}</span>`
  );

  return kpiRes;
}

export function renderInsightsDom(viewKey, items = []) {
  const el = document.querySelector(`.nx-insights[data-view="${viewKey}"]`);
  if (!el) return;
  if (!items || !items.length) {
    el.innerHTML = '';
    return;
  }
  const sevLabel = { good: 'Favorable', info: 'Referencia', warn: 'Atención', risk: 'Riesgo' };
  el.innerHTML = '<div class="nx-insights-hdr">Hallazgos Deterministas Trazables</div>' +
    '<ul class="nx-insight-list">' +
    items.map((it) => (
      `<li class="nx-insight-item sev-${esc(it.severity)}" title="${esc(it.source)}">` +
      `<span class="nx-insight-badge">${esc(sevLabel[it.severity] || 'Dato')}</span>` +
      `<span>${esc(it.text)}</span>` +
      '</li>'
    )).join('') +
    '</ul>';
}

export function renderFooter(state) {
  const el = document.getElementById('nxFooter');
  if (!el) return;
  const rowsCount = state.columnar ? state.columnar.length.toLocaleString('en-US') : '0';
  el.innerHTML =
    `<span>Versión datos: <strong>${esc(DATA_SCHEMA_VERSION)}</strong> &middot; Actualizado: <strong>${esc(DATA_UPDATED_AT)}</strong> &middot; Semilla: <strong id="footerSeedVal">${esc(state.seed)}</strong> &middot; Registros totales: <strong>${rowsCount}</strong></span>` +
    '<span>Procesamiento 100% en navegador · Datos paramétricos simulados; no son cifras reportadas por Walmart</span>';
}
