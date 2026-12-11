import { esc, fmtMoney, fmtPct } from '../../core/format.js';
import { computePnlVariance } from '../../calc/variance.js';
import { getPalette } from '../../charts/palette.js';
import { buildEbitdaBridgeOption, buildPnlWaterfallOption } from '../../charts/options/waterfall.js';

export function preparePnlData(table, indices) {
  return computePnlVariance(table, indices);
}

export function renderPnlTableDom(pnlData) {
  const tb = document.getElementById('tbPnl4Levels');
  if (!tb) return;

  tb.innerHTML = pnlData.rows.map((r) => {
    const cls = r.sub ? 'pnl-subtotal' : '';
    const dCls = r.diff >= 0 ? 'delta-pos' : 'delta-neg';
    return `<tr class="${cls}">` +
      `<td>${esc(r.name)}</td>` +
      `<td>${fmtMoney(r.real)}</td>` +
      `<td>${fmtPct(r.vPct)}</td>` +
      `<td>${fmtMoney(r.bgt)}</td>` +
      `<td class="${dCls}">${r.diff >= 0 ? '+' : ''}${fmtMoney(r.diff)}</td>` +
      `<td class="${dCls}">${fmtPct(r.diffPct, true)}</td>` +
      '</tr>';
  }).join('');
}

export function renderPnlCharts(pnlData, theme, echartsLib, registry) {
  const pal = getPalette(theme);
  const a = pnlData.agg;
  const bridgeMax = Math.max(
    a.ebitdaBudget,
    a.ebitdaReal,
    a.ebitdaBudget + Math.max(0, pnlData.dVol) + Math.max(0, pnlData.dPrice)
  ) * 1.18;

  registry.setOption('cPnlWaterfall', echartsLib, buildPnlWaterfallOption(pnlData.waterfall, a.revGross, pal));
  registry.setOption('cPnlBridge', echartsLib, buildEbitdaBridgeOption(pnlData.bridge, bridgeMax, pal));
}
