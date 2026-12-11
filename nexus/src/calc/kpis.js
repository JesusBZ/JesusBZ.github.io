import { aggregateColumnar, groupByColumnar } from '../data/columnar.js';
import { computeZMadSeries } from './stats.js';

export function computeGlobalKpis(table, indices, zThresh = 2.1, pre = null) {
  const agg = pre?.agg || aggregateColumnar(table, indices);
  const byMonthRaw = pre?.byMonth || groupByColumnar(table, indices, 'ym');
  const byMonth = byMonthRaw.slice().sort((a, b) => a.key.localeCompare(b.key));
  const zSeries = computeZMadSeries(byMonth.map((m) => m.revReal));
  let anomalies = 0;
  for (let i = 0; i < zSeries.length; i += 1) {
    if (Math.abs(zSeries[i]) > zThresh) anomalies += 1;
  }
  const pctInControl = byMonth.length > 0 ? ((byMonth.length - anomalies) / byMonth.length) : 1;

  const byUnit = pre?.byUnit || groupByColumnar(table, indices, 'unit');
  let hhiSum = 0;
  for (let i = 0; i < byUnit.length; i += 1) {
    const s = agg.revReal > 0 ? byUnit[i].revReal / agg.revReal : 0;
    hhiSum += s * s * 10000;
  }
  const hhi = Math.round(hhiSum);

  return {
    agg,
    byMonth,
    byUnit,
    anomalies,
    pctInControl,
    hhi,
    gapRev: agg.revReal - agg.revBudget,
    gapEbitda: agg.ebitdaReal - agg.ebitdaBudget,
    fcfConv: agg.ebitdaReal > 0 ? agg.fcfReal / agg.ebitdaReal : 0
  };
}

export function computeUnitTableSummary(unitRows, totalAgg, sortCol = 'revReal', sortAsc = false) {
  const dir = sortAsc ? 1 : -1;
  const sorted = unitRows.slice().sort((a, b) => {
    if (sortCol === 'key') return a.key.localeCompare(b.key) * dir;
    return ((a[sortCol] || 0) - (b[sortCol] || 0)) * dir;
  });

  let totalDQ = 0;
  let totalDP = 0;
  const rows = sorted.map((u) => {
    const gap = u.revReal - u.revBudget;
    const dQ = (u.qty - u.qtyBgt) * u.avgPriceBgt;
    const dP = (u.avgPrice - u.avgPriceBgt) * u.qty;
    totalDQ += dQ;
    totalDP += dP;
    const share = totalAgg.revReal > 0 ? u.revReal / totalAgg.revReal : 0;
    return {
      ...u,
      gap,
      dQ,
      dP,
      share
    };
  });

  return {
    rows,
    totalDQ,
    totalDP,
    tGap: totalAgg.revReal - totalAgg.revBudget,
    totalAgg
  };
}
