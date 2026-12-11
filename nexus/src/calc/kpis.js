import { aggregateColumnar, filterIndices, groupByColumnar } from '../data/columnar.js';
import { zmad } from './anomalies.js';
import { seasonalDecompose } from './forecast/decompose.js';
import { computeUnitPvmAndBridge } from './variance.js';

export function computeGlobalKpis(table, indices, zThresh = 3.0, pre = null) {
  const agg = pre?.agg || aggregateColumnar(table, indices);
  const byMonthRaw = pre?.byMonth || groupByColumnar(table, indices, 'ym');
  const byMonth = byMonthRaw.slice().sort((a, b) => a.key.localeCompare(b.key));
  const zSeries = pre?.zSeries || (
    byMonth.length >= 4
      ? zmad(seasonalDecompose(byMonth.map((m) => m.revReal), 12).resid)
      : byMonth.map(() => 0)
  );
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
  const pvm = computeUnitPvmAndBridge(unitRows);
  const dir = sortAsc ? 1 : -1;
  const sorted = unitRows.slice().sort((a, b) => {
    if (sortCol === 'key') return a.key.localeCompare(b.key) * dir;
    return ((a[sortCol] || 0) - (b[sortCol] || 0)) * dir;
  });

  const rows = sorted.map((u) => {
    const gap = u.revReal - u.revBudget;
    const d = pvm.byUnitMap.get(u.key) || { vol: 0, mix: 0, price: 0 };
    const share = totalAgg.revReal > 0 ? u.revReal / totalAgg.revReal : 0;
    return {
      ...u,
      gap,
      dQ: d.vol,
      dMix: d.mix,
      dP: d.price,
      share
    };
  });

  return {
    rows,
    totalDQ: pvm.revVol,
    totalDMix: pvm.revMix,
    totalDP: pvm.revPrice,
    tGap: totalAgg.revReal - totalAgg.revBudget,
    totalAgg
  };
}

export { filterIndices };
