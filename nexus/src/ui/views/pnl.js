import { esc, fmtMoney, fmtPct } from '../../core/format.js';
import { computePnlVariance } from '../../calc/variance.js';
import { insightsPnl } from '../../calc/insights.js';
import { getPalette } from '../../charts/palette.js';
import { buildEbitdaBridgeOption, buildPnlWaterfallOption } from '../../charts/options/waterfall.js';
import { buildPvmOption } from '../../charts/options/pvm.js';
import { renderInsightsDom } from '../chrome.js';

export function preparePnlData(table, indices) {
  return computePnlVariance(table, indices);
}

export function renderPnlTableDom(pnlData) {
  const tb = document.getElementById('tbPnl4Levels');
  if (tb) {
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

  const ins = insightsPnl(pnlData);
  renderInsightsDom('pnl', ins);
  return ins;
}

export function renderPnlCharts(pnlData, theme, echartsLib, registry) {
  const pal = getPalette(theme);
  const a = pnlData.agg;
  const bridgeMax = Math.max(
    a.ebitdaBudget,
    a.ebitdaReal,
    a.ebitdaBudget + Math.max(0, pnlData.cmVol) + Math.max(0, pnlData.cmMix) + Math.max(0, pnlData.cmPrice)
  ) * 1.18;

  registry.setOption('cPnlWaterfall', echartsLib, buildPnlWaterfallOption(pnlData.waterfall, a.revGross, pal));
  registry.setOption('cPnlBridge', echartsLib, buildEbitdaBridgeOption(pnlData.bridge, bridgeMax, pal));
  registry.setOption('cPnlPvm', echartsLib, buildPvmOption(pnlData.pvmWaterfall, pal));
}
