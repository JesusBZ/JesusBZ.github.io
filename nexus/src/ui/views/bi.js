import { esc, fmtMoney, fmtNum, fmtPct } from '../../core/format.js';
import { aggregateColumnar, filterIndices, groupByColumnar } from '../../data/columnar.js';
import { computeUnitTableSummary } from '../../calc/kpis.js';
import { getPalette } from '../../charts/palette.js';
import { buildTrendOption } from '../../charts/options/trend.js';
import { buildUnitsOption } from '../../charts/options/units.js';
import { buildRegionsOption } from '../../charts/options/regions.js';
import { buildBubbleOption } from '../../charts/options/bubble.js';
import { showToast } from '../toast.js';

export function prepareBiData(table, filters, tableSort, ctx = null) {
  const mFilter = ctx?.memoFilter || filterIndices;
  const mGroup = ctx?.memoGroup || groupByColumnar;
  const mAgg = ctx?.memoAgg || aggregateColumnar;
  const indicesAll = ctx?.indicesAll || mFilter(table, filters);

  const byMo = ctx?.pre?.byMonth
    ? ctx.pre.byMonth
    : mGroup(table, indicesAll, 'ym').slice().sort((a, b) => a.key.localeCompare(b.key));

  const sameUnitScope = !filters.unit || filters.unit === 'ALL';
  const indicesForUnits = sameUnitScope ? indicesAll : mFilter(table, filters, 'unit');
  const unitStats = sameUnitScope && ctx?.pre?.byUnit
    ? ctx.pre.byUnit
    : mGroup(table, indicesForUnits, 'unit');
  const totalUnitsAgg = sameUnitScope && ctx?.pre?.agg
    ? ctx.pre.agg
    : mAgg(table, indicesForUnits);

  const indicesForReg = (!filters.region || filters.region === 'ALL')
    ? indicesAll
    : mFilter(table, filters, 'region');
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
    '<td>TOTAL CONSOLIDADO</td>' +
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

export function renderBiCharts(biData, state, echartsLib, registry, onUnitSelect, onRegionSelect) {
  const pal = getPalette(state.theme);

  registry.setOption('cBiTrend', echartsLib, buildTrendOption(biData.byMo, pal));

  registry.setOption(
    'cBiUnits',
    echartsLib,
    buildUnitsOption(biData.unitStats, state.filters.unit, pal),
    (params) => {
      const clicked = params?.data?.unitName;
      if (clicked) {
        const nextUnit = onUnitSelect(clicked);
        showToast(nextUnit === 'ALL' ? 'Filtro por unidad restablecido' : ('Unidad seleccionada: ' + clicked));
      }
    }
  );

  registry.setOption(
    'cBiRegions',
    echartsLib,
    buildRegionsOption(biData.byReg, state.filters.region, pal),
    (params) => {
      const clicked = params?.name;
      if (clicked) {
        const nextReg = onRegionSelect(clicked);
        showToast(nextReg === 'ALL' ? 'Filtro regional restablecido' : ('Región seleccionada: ' + clicked));
      }
    }
  );

  registry.setOption(
    'cBiBubble',
    echartsLib,
    buildBubbleOption(biData.unitStats, biData.totalUnitsAgg, state.filters.unit, pal),
    (params) => {
      const clicked = params?.data?.unitName;
      if (clicked) {
        const nextUnit = onUnitSelect(clicked);
        showToast(nextUnit === 'ALL' ? 'Filtro por unidad restablecido' : ('Unidad seleccionada: ' + clicked));
      }
    }
  );
}
