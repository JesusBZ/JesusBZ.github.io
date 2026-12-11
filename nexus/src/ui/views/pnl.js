import { esc, fmtMoney, fmtPct } from '../../core/format.js';
import { t } from '../../core/i18n.js';
import { computePnlVariance } from '../../calc/variance.js';
import { insightsPnl } from '../../calc/insights.js';
import { getPalette } from '../../charts/palette.js';
import { buildEbitdaBridgeOption, buildPnlWaterfallOption } from '../../charts/options/waterfall.js';
import { buildPvmOption } from '../../charts/options/pvm.js';
import { renderInsightsDom } from '../chrome.js';

const PNL_ROW_KEYS = [
  'pnl.rowRevGross',
  'pnl.rowDiscount',
  'pnl.rowNetRev',
  'pnl.rowCogs',
  'pnl.rowGrossProfit',
  'pnl.rowMkt',
  'pnl.rowSga',
  'pnl.rowEbitda',
  'pnl.rowTaxCapex',
  'pnl.rowFcf'
];

export function preparePnlData(table, indices) {
  return computePnlVariance(table, indices);
}

export function renderPnlTableDom(pnlData, resultsSink = null) {
  const tb = document.getElementById('tbPnl4Levels');
  if (tb) {
    tb.innerHTML = pnlData.rows.map((r, idx) => {
      const cls = r.sub ? 'pnl-subtotal' : '';
      const dCls = r.diff >= 0 ? 'delta-pos' : 'delta-neg';
      const labelKey = PNL_ROW_KEYS[idx];
      const rowLabel = labelKey ? t(labelKey, r.name) : r.name;
      return `<tr class="${cls}">` +
        `<td>${esc(rowLabel)}</td>` +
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
  if (resultsSink) {
    if (!resultsSink.views) resultsSink.views = {};
    resultsSink.views.pnl = { pnlData };
  }
  return ins;
}

export function renderPnlCharts(pnlData, stateOrTheme, registry) {
  const pal = typeof stateOrTheme === 'string'
    ? getPalette(stateOrTheme)
    : getPalette(stateOrTheme?.resolvedTheme || stateOrTheme?.theme, stateOrTheme?.palette);
  const a = pnlData.agg;
  const bridgeMax = Math.max(
    a.ebitdaBudget,
    a.ebitdaReal,
    a.ebitdaBudget + Math.max(0, pnlData.cmVol) + Math.max(0, pnlData.cmMix) + Math.max(0, pnlData.cmPrice)
  ) * 1.18;

  registry.setOption('cPnlWaterfall', buildPnlWaterfallOption(pnlData.waterfall, a.revGross, pal));
  registry.setOption('cPnlBridge', buildEbitdaBridgeOption(pnlData.bridge, bridgeMax, pal));
  registry.setOption('cPnlPvm', buildPvmOption(pnlData.pvmWaterfall, pal));
}
