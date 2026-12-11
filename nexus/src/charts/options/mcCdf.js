import { fmtMoney, fmtPct } from '../../core/format.js';
import { t } from '../../core/i18n.js';

export function buildMcCdfOption(mc, budgetEbitda, pal) {
  const pts = (mc?.cdfPoints || []).map((c) => [c.x, c.y * 100]);
  return {
    aria: { enabled: true },
    backgroundColor: pal.plot,
    animationDuration: 200,
    tooltip: {
      trigger: 'axis',
      confine: true,
      backgroundColor: pal.card,
      borderColor: pal.gold,
      textStyle: { color: pal.text, fontFamily: pal.fontSans, fontSize: 12 },
      formatter(params) {
        const p = params?.[0];
        if (!p) return '';
        return `EBITDA ≤ ${fmtMoney(p.data[0], true)}<br/>${t('chart.cdf.tipProb', 'Prob. acumulada')}: ${p.data[1].toFixed(1)}%`;
      }
    },
    grid: { top: 36, right: 22, bottom: 44, left: 56 },
    xAxis: {
      type: 'value',
      splitNumber: 4,
      name: t('ch.simEbitda', 'EBITDA Simulado ($)'),
      nameLocation: 'middle',
      nameGap: 26,
      splitLine: { lineStyle: { color: pal.grid } },
      nameTextStyle: { color: pal.sub, fontSize: 10.5 },
      axisLabel: { color: pal.sub, fontSize: 10, fontFamily: pal.fontMono, hideOverlap: true, formatter: (v) => fmtMoney(v, true) }
    },
    yAxis: {
      type: 'value',
      min: 0,
      max: 100,
      name: t('ch.cdfProb', 'Prob. Acumulada (%)'),
      splitLine: { lineStyle: { color: pal.grid } },
      nameTextStyle: { color: pal.sub, fontSize: 10.5 },
      axisLabel: { color: pal.sub, fontSize: 10, fontFamily: pal.fontMono, hideOverlap: true, formatter: (v) => `${v}%` }
    },
    series: [
      {
        name: t('ch.cdfName', 'FDA Empírica (CDF)'),
        type: 'line',
        data: pts,
        showSymbol: false,
        lineStyle: { color: pal.sky, width: 2.5 },
        areaStyle: { color: 'rgba(56, 189, 248, 0.14)' },
        markLine: {
          silent: true,
          symbol: 'none',
          data: [
            { xAxis: budgetEbitda, lineStyle: { color: pal.rose, type: 'dashed', width: 2 }, label: { position: 'end', formatter: t('chart.cdf.bgtMark', 'Ppto ({p})', { p: fmtPct(mc.probBeat) }), color: pal.rose, fontSize: 9.5 } },
            { xAxis: mc.p10, lineStyle: { color: pal.indigo, type: 'dotted', width: 1.6 }, label: { position: 'insideStartTop', formatter: 'P10', color: pal.indigo, fontSize: 9.5 } },
            { xAxis: mc.p50, lineStyle: { color: pal.goldBright, width: 2 }, label: { position: 'middle', formatter: 'P50', color: pal.goldBright, fontSize: 9.5 } },
            { xAxis: mc.p90, lineStyle: { color: pal.emerald, type: 'dotted', width: 1.6 }, label: { position: 'insideEndTop', formatter: 'P90', color: pal.emerald, fontSize: 9.5 } }
          ]
        }
      }
    ]
  };
}
