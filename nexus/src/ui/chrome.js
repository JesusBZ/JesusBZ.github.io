import { esc, fmtInt, fmtMoney, fmtNum, fmtPct, shortUnitLabel } from '../core/format.js';
import { t } from '../core/i18n.js';
import { DATA_SCHEMA_VERSION, DATA_UPDATED_AT } from '../core/version.js';
import { DATASETS_META } from '../data/datasets-meta.js';
import { getDistinctValues } from '../data/columnar.js';
import { computeGlobalKpis } from '../calc/kpis.js';
import { computeKpiCards } from '../calc/kpiCards.js';
import { renderSparkline } from './sparkline.js';
import { SVG_ICONS } from './toast.js';

const STATUS_FALLBACK = {
  'kpi.statusGood': 'En Meta',
  'kpi.statusWarn': 'Atención',
  'kpi.statusBad': 'Crítico'
};

const STATUS_ICON = {
  good: '●',
  warn: '▲',
  bad: '■'
};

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
  el.title = el.options?.[el.selectedIndex]?.textContent?.trim() || '';
}

export function populateFilterDropdowns(state) {
  const table = state.columnar;
  const yearKey = state.calendar === 'calendar' ? 'calYear' : 'year';
  const years = getDistinctValues(table, yearKey).sort();
  const regions = getDistinctValues(table, 'region');
  const segments = getDistinctValues(table, 'segment');
  const units = getDistinctValues(table, 'unit');

  fillSelect(
    'selYear',
    t('slicer.yearAll', 'Todos ({min}–{max})', { min: years[0] || '', max: years[years.length - 1] || '' }),
    years,
    state.filters.year
  );
  fillSelect('selRegion', t('slicer.regAll', 'Todas las Regiones'), regions, state.filters.region);
  fillSelect('selSegment', t('slicer.segAll', 'Todos los Segmentos'), segments, state.filters.segment);

  const selCal = document.getElementById('selCalendar');
  if (selCal && selCal.value !== state.calendar) selCal.value = state.calendar;

  const selQtr = document.getElementById('selQuarter');
  if (selQtr) {
    const allOpt = selQtr.querySelector('option[value="ALL"]');
    if (allOpt) allOpt.textContent = t('slicer.qAll', 'Todos (Q1–Q4)');
    const isCal = state.calendar === 'calendar';
    const labels = isCal
      ? [
          t('slicer.q1Cal', 'Q1 (Ene–Mar)'),
          t('slicer.q2Cal', 'Q2 (Abr–Jun)'),
          t('slicer.q3Cal', 'Q3 (Jul–Sep)'),
          t('slicer.q4Cal', 'Q4 (Oct–Dic)')
        ]
      : [
          t('slicer.q1Fiscal', 'Q1 (Feb–Abr)'),
          t('slicer.q2Fiscal', 'Q2 (May–Jul)'),
          t('slicer.q3Fiscal', 'Q3 (Ago–Oct)'),
          t('slicer.q4Fiscal', 'Q4 (Nov–Ene)')
        ];
    for (let i = 0; i < 4; i += 1) {
      const opt = selQtr.querySelector(`option[value="Q${i + 1}"]`);
      if (opt) opt.textContent = labels[i];
    }
  }

  const pillBox = document.getElementById('unitPills');
  if (pillBox) {
    let html = `<button type="button" class="nx-pill ${state.filters.unit === 'ALL' ? 'active' : ''}" data-unit="ALL">${esc(t('slicer.unitsAll', 'Todas ({n})', { n: units.length }))}</button>`;
    for (let i = 0; i < units.length; i += 1) {
      const u = units[i];
      const act = state.filters.unit === u ? 'active' : '';
      html += `<button type="button" class="nx-pill ${act}" data-unit="${esc(u)}" title="${esc(u)}">${esc(shortUnitLabel(u))}</button>`;
    }
    pillBox.innerHTML = html;
  }

  const dsBadge = document.getElementById('activeDatasetLabel');
  if (dsBadge) {
    const dsMeta = DATASETS_META[state.datasetKey] || DATASETS_META.WALMART_WMT;
    dsBadge.textContent = state.datasetKey === 'CUSTOM'
      ? t('slicer.dsLabelCustom', 'CSV Local: {name}', { name: state.customName || 'Dataset Usuario' })
      : t('slicer.dsLabelParam', 'Caso Paramétrico: {name}', { name: dsMeta.name });
  }
}

export function renderActiveFilterChips(filters, filteredCount) {
  const box = document.getElementById('activeFilterStrip');
  if (box) {
    const chips = [];
    if (filters.year !== 'ALL') chips.push(['year', t('slicer.chipYear', 'Año'), filters.year]);
    if (filters.quarter !== 'ALL') chips.push(['quarter', t('slicer.chipQuarter', 'Trim.'), filters.quarter]);
    if (filters.unit !== 'ALL') chips.push(['unit', t('slicer.chipUnit', 'Unidad'), shortUnitLabel(filters.unit)]);
    if (filters.region !== 'ALL') chips.push(['region', t('slicer.chipRegion', 'Región'), filters.region]);
    if (filters.segment !== 'ALL') chips.push(['segment', t('slicer.chipSegment', 'Segm.'), filters.segment]);

    if (chips.length > 0) {
      const recWord = t('slicer.recordsShort', 'reg.');
      box.innerHTML = '<div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">' +
        chips.map(([k, lbl, v]) => (
          `<button type="button" class="nx-filter-chip" data-clear-filter="${esc(k)}">${esc(lbl)}: ${esc(v)} <span aria-hidden="true">&times;</span></button>`
        )).join('') +
        `<span class="nx-rec-count">(${fmtInt(filteredCount)} ${esc(recWord)})</span></div>` +
        `<button type="button" class="nx-reset-btn" id="btnClearFilters">${SVG_ICONS.close}<span>${esc(t('btn.clearFilters', 'Limpiar Filtros'))}</span></button>`;
    } else {
      box.innerHTML =
        `<span class="nx-rec-count">${esc(t('slicer.records', 'Registros:'))} <strong>${fmtInt(filteredCount)}</strong> &middot; ` +
        `<span class="nx-no-filter-note">${esc(t('slicer.noFilters', 'Sin filtros restrictivos (100%)'))}</span></span>`;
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

function updateCardExtras(key, card, labelText) {
  const sparkEl = document.querySelector(`.nx-kpi-spark[data-spark="${key}"]`);
  if (sparkEl && card) {
    renderSparkline(sparkEl, card.spark, {
      label: t('kpi.sparkLabel', 'Sparkline mensual de {name}', { name: labelText })
    });
  }
  const semEl = document.querySelector(`.nx-semaforo[data-semaforo="${key}"]`);
  if (semEl && card) {
    semEl.setAttribute('data-status', card.status);
    const lbl = t(card.statusLabelKey, STATUS_FALLBACK[card.statusLabelKey] || card.status);
    semEl.textContent = `${STATUS_ICON[card.status] || '●'} ${lbl}`;
  }
}

export function renderGlobalKpis(table, indices, zThresh, pre = null, opts = {}) {
  const kpiRes = computeGlobalKpis(table, indices, zThresh, pre);
  const { agg, anomalies, pctInControl, hhi, gapRev, gapEbitda, fcfConv } = kpiRes;

  const cards = computeKpiCards({
    byMonth: pre?.byMonth,
    byMonthNoTime: opts.byMonthNoTime || pre?.byMonth,
    agg,
    zSeries: opts.zSeries,
    zThresh,
    thresholds: opts.thresholds
  });

  const prevBadge = (card) => (
    card?.deltaPrev != null
      ? `<span class="${card.deltaPrev >= 0 ? 'delta-pos' : 'delta-neg'}">${esc(t('kpi.vsPrev', 'vs per. ant.: {val}', { val: fmtPct(card.deltaPrev, true) }))}</span>`
      : ''
  );

  setKpi(
    'kpiRevVal',
    fmtMoney(agg.revReal, true),
    `<span class="${gapRev >= 0 ? 'delta-pos' : 'delta-neg'}">${esc(t('kpi.vsPpto', 'vs Ppto: {val}', { val: `${gapRev >= 0 ? '+' : ''}${fmtMoney(gapRev, true)}` }))}</span>` +
    (cards.rev.deltaPrev != null ? prevBadge(cards.rev) : `<span>Ppto: ${fmtMoney(agg.revBudget, true)}</span>`)
  );
  updateCardExtras('rev', cards.rev, t('kpi.rev', 'Ingresos Netos ($)'));

  setKpi(
    'kpiEbitdaVal',
    fmtMoney(agg.ebitdaReal, true),
    `<span class="${gapEbitda >= 0 ? 'delta-pos' : 'delta-neg'}">${esc(t('kpi.margin', 'Margen {val}', { val: fmtPct(agg.ebitdaMargin) }))}</span>` +
    (cards.ebitda.deltaPrev != null ? prevBadge(cards.ebitda) : `<span>${gapEbitda >= 0 ? '+' : ''}${fmtMoney(gapEbitda, true)}</span>`)
  );
  updateCardExtras('ebitda', cards.ebitda, t('kpi.ebitda', 'EBITDA Operativo ($)'));

  setKpi(
    'kpiFcfVal',
    fmtMoney(agg.fcfReal, true),
    `<span class="delta-pos">${esc(t('kpi.conv', 'Conv. {val}', { val: fmtPct(fcfConv) }))}</span>` +
    (cards.fcf.deltaPrev != null ? prevBadge(cards.fcf) : `<span>${esc(t('kpi.fcfRev', 'FCF/Ing: {val}', { val: fmtPct(agg.fcfMargin) }))}</span>`)
  );
  updateCardExtras('fcf', cards.fcf, t('kpi.fcf', 'Flujo de Caja Libre (FCF)'));

  setKpi(
    'kpiAttVal',
    fmtPct(agg.attainment),
    `<span class="${agg.attainment >= 1 ? 'delta-pos' : 'delta-neg'}">${esc(agg.attainment >= 1 ? t('kpi.onBudget', 'Sobre Presupuesto') : t('kpi.negGap', 'Brecha Negativa'))}</span>` +
    `<span>${esc(t('kpi.gross', 'Bruto: {val}', { val: fmtPct(agg.grossMargin) }))}</span>`
  );
  updateCardExtras('att', cards.att, t('kpi.att', 'Cumplimiento Ppto (%)'));

  setKpi(
    'kpiQtyVal',
    fmtNum(agg.qty),
    `<span class="delta-neu">${esc(t('kpi.rate', 'Tarifa $/Q: ${val}', { val: agg.avgPrice.toFixed(2) }))}</span>` +
    (cards.qty.deltaPrev != null ? prevBadge(cards.qty) : `<span>vs ${fmtNum(agg.qtyBgt)}</span>`)
  );
  updateCardExtras('qty', cards.qty, t('kpi.qty', 'Volumen Transacciones (Q)'));

  setKpi(
    'kpiHealthVal',
    fmtPct(pctInControl),
    `<span class="${anomalies === 0 ? 'delta-pos' : 'delta-neu'}">${esc(t('kpi.outliers', 'Atípicos |Z|>{z}: {n}', { z: zThresh, n: anomalies }))}</span>` +
    `<span>HHI: ${fmtInt(hhi)}</span>`
  );
  updateCardExtras('health', cards.health, t('kpi.health', 'Control Estadístico Z-MAD'));

  return { ...kpiRes, cards };
}

export function renderInsightsDom(viewKey, items = []) {
  const el = document.querySelector(`.nx-insights[data-view="${viewKey}"]`);
  if (!el) return;
  if (!items || !items.length) {
    el.innerHTML = '';
    return;
  }
  const sevLabel = {
    good: t('ins.sev.good', 'Favorable'),
    info: t('ins.sev.info', 'Referencia'),
    warn: t('ins.sev.warn', 'Atención'),
    risk: t('ins.sev.risk', 'Riesgo')
  };
  el.innerHTML = `<div class="nx-insights-hdr">${esc(t('ins.hdr', 'Hallazgos Deterministas Trazables'))}</div>` +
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
  const rowsCount = state.columnar ? fmtInt(state.columnar.length) : '0';
  const isCustom = state.datasetKey === 'CUSTOM' && state.importReport;
  const verVal = isCustom ? 'custom-import-v1' : DATA_SCHEMA_VERSION;
  const dateVal = isCustom ? (state.importReport.importedAt || DATA_UPDATED_AT) : DATA_UPDATED_AT;
  const seedVal = isCustom ? `local (${state.customName || 'CSV/JSON'})` : state.seed;
  const leftTxt = t('footer.left', 'Versión datos: {ver} · Actualizado: {dt} · Semilla: {seed} · Registros totales: {n}', {
    ver: `<strong>${esc(verVal)}</strong>`,
    dt: `<strong>${esc(dateVal)}</strong>`,
    seed: `<strong id="footerSeedVal">${esc(seedVal)}</strong>`,
    n: `<strong>${esc(rowsCount)}</strong>`
  });
  const rightTxt = isCustom
    ? esc(t('footer.rightCustom', 'Procesamiento 100% en navegador · Datos cargados localmente (Calidad {s}/100)', {
        s: state.importReport.quality?.score ?? 0
      }))
    : esc(t('footer.right', 'Procesamiento 100% en navegador · Datos paramétricos simulados; no son cifras reportadas por Walmart'));
  el.innerHTML = `<span>${leftTxt}</span><span>${rightTxt}</span>`;
}
