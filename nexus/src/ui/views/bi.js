import { esc, fmtMoney, fmtNum, fmtPct } from '../../core/format.js';
import { t } from '../../core/i18n.js';
import { aggregateColumnar, filterIndices, groupByColumnar } from '../../data/columnar.js';
import { computeUnitTableSummary } from '../../calc/kpis.js';
import { insightsBi } from '../../calc/insights.js';
import { getPalette } from '../../charts/palette.js';
import { buildTrendOption } from '../../charts/options/trend.js';
import { buildUnitsOption } from '../../charts/options/units.js';
import { buildRegionsOption } from '../../charts/options/regions.js';
import { buildBubbleOption } from '../../charts/options/bubble.js';
import { renderInsightsDom } from '../chrome.js';
import { showToast } from '../toast.js';

export function prepareBiData(table, filters, tableSort, ctx = null) {
  const mFilter = ctx?.memoFilter || filterIndices;
  const mGroup = ctx?.memoGroup || groupByColumnar;
  const mAgg = ctx?.memoAgg || aggregateColumnar;
  const calOpt = { calendar: ctx?.calendar || 'fiscal' };
  const indicesAll = ctx?.indicesAll || mFilter(table, filters, null, calOpt);

  const byMo = ctx?.pre?.byMonth
    ? ctx.pre.byMonth.slice().sort((a, b) => a.key.localeCompare(b.key))
    : mGroup(table, indicesAll, 'ym').slice().sort((a, b) => a.key.localeCompare(b.key));

  const sameUnitScope = !filters.unit || filters.unit === 'ALL';
  const indicesForUnits = sameUnitScope ? indicesAll : mFilter(table, filters, 'unit', calOpt);
  const unitStats = sameUnitScope && ctx?.pre?.byUnit
    ? ctx.pre.byUnit
    : mGroup(table, indicesForUnits, 'unit');
  const totalUnitsAgg = sameUnitScope && ctx?.pre?.agg
    ? ctx.pre.agg
    : mAgg(table, indicesForUnits);

  const indicesForReg = (!filters.region || filters.region === 'ALL')
    ? indicesAll
    : mFilter(table, filters, 'region', calOpt);
  const byReg = mGroup(table, indicesForReg, 'region');
  const tableSummary = computeUnitTableSummary(unitStats, totalUnitsAgg, tableSort.col, tableSort.asc);

  return { byMo, unitStats, totalUnitsAgg, byReg, tableSummary };
}

export function renderBiTableDom(tableSummary, selectedUnit) {
  const tbody = document.getElementById('tbBiUnits');
  const tfoot = document.getElementById('tfBiUnits');
  if (!tbody || !tfoot) return;

  tbody.innerHTML = tableSummary.rows.map((u) => {
    const barCol = u.attainment >= 1 ? 'var(--emerald)' : (u.attainment >= 0.93 ? 'var(--gold)' : 'var(--rose)');
    const selCls = selectedUnit === u.key ? 'selected-row' : '';
    return `<tr class="${selCls}" data-unit="${esc(u.key)}">` +
      `<td>${esc(u.key)}</td>` +
      `<td>${fmtNum(u.qty)}</td>` +
      `<td>$${u.avgPrice.toFixed(2)}</td>` +
      `<td>${fmtMoney(u.revReal)}</td>` +
      `<td>${fmtMoney(u.revBudget)}</td>` +
      `<td class="${u.gap >= 0 ? 'delta-pos' : 'delta-neg'}">${u.gap >= 0 ? '+' : ''}${fmtMoney(u.gap)}</td>` +
      `<td><span class="nx-bar-mini"><span style="width:${Math.min(100, Math.round(u.attainment * 100))}%;background:${barCol};"></span></span>${fmtPct(u.attainment)}</td>` +
      `<td class="${u.dQ >= 0 ? 'delta-pos' : 'delta-neg'}">${fmtMoney(u.dQ, true)}</td>` +
      `<td class="${u.dP >= 0 ? 'delta-pos' : 'delta-neg'}">${fmtMoney(u.dP, true)}</td>` +
      `<td>${fmtMoney(u.ebitdaReal)}</td>` +
      `<td class="delta-pos">${fmtPct(u.ebitdaMargin)}</td>` +
      `<td>${fmtMoney(u.fcfReal)}</td>` +
      `<td>${fmtPct(u.share)}</td>` +
      '</tr>';
  }).join('');

  const { totalAgg, tGap, totalDQ, totalDP } = tableSummary;
  tfoot.innerHTML = '<tr>' +
    `<td>${esc(t('bi.totalRow', 'TOTAL CONSOLIDADO'))}</td>` +
    `<td>${fmtNum(totalAgg.qty)}</td>` +
    `<td>$${totalAgg.avgPrice.toFixed(2)}</td>` +
    `<td>${fmtMoney(totalAgg.revReal)}</td>` +
    `<td>${fmtMoney(totalAgg.revBudget)}</td>` +
    `<td class="${tGap >= 0 ? 'delta-pos' : 'delta-neg'}">${tGap >= 0 ? '+' : ''}${fmtMoney(tGap)}</td>` +
    `<td>${fmtPct(totalAgg.attainment)}</td>` +
    `<td class="${totalDQ >= 0 ? 'delta-pos' : 'delta-neg'}">${fmtMoney(totalDQ, true)}</td>` +
    `<td class="${totalDP >= 0 ? 'delta-pos' : 'delta-neg'}">${fmtMoney(totalDP, true)}</td>` +
    `<td>${fmtMoney(totalAgg.ebitdaReal)}</td>` +
    `<td>${fmtPct(totalAgg.ebitdaMargin)}</td>` +
    `<td>${fmtMoney(totalAgg.fcfReal)}</td>` +
    '<td>100.0%</td>' +
    '</tr>';
}

export function renderComparativesDom(compData) {
  const tb = document.getElementById('tbComparatives');
  const badge = document.getElementById('compRefBadge');
  if (!tb) return;
  if (badge) {
    const calTxt = compData?.calendar === 'calendar'
      ? t('bi.calShort', 'Calendario')
      : t('bi.fiscalShort', 'Fiscal Feb–Ene');
    badge.textContent = compData?.refYm
      ? t('bi.compBadge', 'Corte {ym} ({cal})', { ym: compData.refYm, cal: calTxt })
      : t('bi.compBadgeEmpty', 'Sin datos');
  }
  const rows = compData?.rows || [];
  if (!rows.length) {
    tb.innerHTML = `<tr><td colspan="10" style="text-align:center;color:var(--text-muted);">${esc(t('bi.compEmpty', 'Sin períodos para comparativas'))}</td></tr>`;
    return;
  }

  const rowLblMap = {
    'Ingresos Netos ($)': t('bi.compRowRev', 'Ingresos Netos ($)'),
    'EBITDA Operativo ($)': t('bi.compRowEbitda', 'EBITDA Operativo ($)'),
    'Flujo de Caja Libre ($)': t('bi.compRowFcf', 'Flujo de Caja Libre ($)'),
    'Volumen Físico (Q)': t('bi.compRowQty', 'Volumen Físico (Q)')
  };

  const fmtVal = (v, isQty) => (v == null ? '—' : (isQty ? fmtNum(v) : fmtMoney(v, true)));
  const fmtDeltaCell = (pct) => {
    if (pct == null) return '<td class="delta-neu">—</td>';
    const cls = pct >= 0 ? 'delta-pos' : 'delta-neg';
    return `<td class="${cls}">${fmtPct(pct, true)}</td>`;
  };

  tb.innerHTML = rows.map((r) => (
    '<tr>' +
    `<td>${esc(rowLblMap[r.label] || r.label)}</td>` +
    `<td>${fmtVal(r.mes, r.isQty)}</td>` +
    fmtDeltaCell(r.momPct) +
    fmtDeltaCell(r.yoyPct) +
    `<td>${fmtVal(r.qtd, r.isQty)}</td>` +
    `<td>${fmtVal(r.ytd, r.isQty)}</td>` +
    `<td>${fmtVal(r.ltm, r.isQty)}</td>` +
    `<td>${fmtVal(r.pptoYtd, r.isQty)}</td>` +
    `<td>${fmtVal(r.forecastYtd, r.isQty)}</td>` +
    fmtDeltaCell(r.realVsPptoPct) +
    '</tr>'
  )).join('');
}

export function renderBiCharts(biData, state, registry, { onUnitSelect, onRegionSelect, onTrendClick, onTrendBrush, zSeries } = {}) {
  const pal = getPalette(state.resolvedTheme || state.theme, state.palette);
  const zThresh = state.lab?.zThresh || 2.1;

  const handleUnitPick = (clicked) => {
    if (!clicked || !onUnitSelect) return;
    const nextUnit = onUnitSelect(clicked);
    showToast(
      nextUnit === 'ALL'
        ? t('toast.unitReset', 'Filtro por unidad restablecido')
        : t('toast.unitSel', 'Unidad seleccionada: {name}', { name: clicked })
    );
  };

  registry.setOption(
    'cBiTrend',
    buildTrendOption(biData.byMo, pal, { calendar: state.calendar, zSeries, zThresh }),
    {
      click(params) {
        const idx = params?.dataIndex;
        const ym = (typeof idx === 'number' && biData.byMo[idx]?.key) || params?.name;
        if (ym && typeof onTrendClick === 'function') onTrendClick(ym);
      },
      brushSelected(params) {
        const sumEl = document.getElementById('trendBrushSummary');
        const areas = params?.batch?.[0]?.areas;
        if (!areas || !areas.length || !Array.isArray(areas[0]?.coordRange)) {
          if (sumEl) sumEl.textContent = '';
          if (typeof onTrendBrush === 'function') onTrendBrush([]);
          return;
        }
        const [rawA, rawB] = areas[0].coordRange;
        const lo = Math.max(0, Math.min(Math.round(rawA), Math.round(rawB)));
        const hi = Math.min(biData.byMo.length - 1, Math.max(Math.round(rawA), Math.round(rawB)));
        const slice = biData.byMo.slice(lo, hi + 1);
        if (!slice.length) {
          if (sumEl) sumEl.textContent = '';
          if (typeof onTrendBrush === 'function') onTrendBrush([]);
          return;
        }
        const sumRev = slice.reduce((acc, m) => acc + m.revReal, 0);
        const sumEb = slice.reduce((acc, m) => acc + m.ebitdaReal, 0);
        if (sumEl) {
          sumEl.textContent = t('bi.brushInfo', 'Selección {from} → {to} ({n} mes.): Ing {rev} · EBITDA {eb}', {
            from: slice[0].key,
            to: slice[slice.length - 1].key,
            n: slice.length,
            rev: fmtMoney(sumRev, true),
            eb: fmtMoney(sumEb, true)
          });
        }
        if (typeof onTrendBrush === 'function') onTrendBrush(slice.map((m) => m.key));
      }
    }
  );

  registry.setOption(
    'cBiUnits',
    buildUnitsOption(biData.unitStats, state.filters.unit, pal),
    (params) => handleUnitPick(params?.data?.unitName)
  );

  registry.setOption(
    'cBiRegions',
    buildRegionsOption(biData.byReg, state.filters.region, pal),
    (params) => {
      const clicked = params?.name;
      if (clicked && onRegionSelect) {
        const nextReg = onRegionSelect(clicked);
        showToast(
          nextReg === 'ALL'
            ? t('toast.regReset', 'Filtro regional restablecido')
            : t('toast.regSel', 'Región seleccionada: {name}', { name: clicked })
        );
      }
    }
  );

  registry.setOption(
    'cBiBubble',
    buildBubbleOption(biData.unitStats, biData.totalUnitsAgg, state.filters.unit, pal),
    (params) => handleUnitPick(params?.data?.unitName)
  );
}

export async function renderBiAsync(state, kpiRes, client, trackPending, resultsSink) {
  const res = await trackPending(async () => {
    await new Promise((r) => setTimeout(r, 0));
    return client.runComparatives(state.filters, state.calendar, state.forecastModel);
  });
  if (!res || res.cancelled) return;
  const comp = res.result;
  renderComparativesDom(comp);
  const ins = insightsBi(kpiRes, comp);
  renderInsightsDom('bi', ins);
  if (resultsSink) {
    resultsSink.comparatives = comp;
    resultsSink.insights.bi = ins;
    if (!resultsSink.views) resultsSink.views = {};
    if (resultsSink.views.bi) {
      resultsSink.views.bi.comparatives = comp;
    }
  }
}
