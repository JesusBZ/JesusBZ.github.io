import { fmtInt, fmtMoney } from '../../core/format.js';
import { t } from '../../core/i18n.js';

export function buildMcConvOption(mc, pal) {
  const conv = mc?.convergence || [];
  const xCats = conv.map((c) => fmtInt(c.n));
  const means = conv.map((c) => c.mean);
  const relErrs = conv.map((c) => +c.relHalfWidthPct.toFixed(3));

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
        if (!params?.length) return '';
        const p0 = params[0];
        const p1 = params[1];
        return `<strong>N = ${p0.axisValue}</strong><br/>${t('chart.mcConv.tipMean', 'Media EBITDA')}: ${fmtMoney(p0.value, true)}<br/>${t('chart.mcConv.tipHw', 'Semiancho IC 95%')}: ±${p1?.value ?? '—'}%`;
      }
    },
    legend: { type: 'scroll', top: 4, left: 8, right: 12, textStyle: { color: pal.text, fontSize: 10.5 } },
    grid: { top: 54, right: 56, bottom: 40, left: 64 },
    xAxis: {
      type: 'category',
      name: t('ch.iters', 'Iteraciones (N)'),
      nameLocation: 'middle',
      nameGap: 24,
      data: xCats,
      nameTextStyle: { color: pal.sub, fontSize: 10.5 },
      axisLabel: { color: pal.sub, fontSize: 10, fontFamily: pal.fontMono, hideOverlap: true }
    },
    yAxis: [
      {
        type: 'value',
        splitNumber: 4,
        name: t('chart.mcConv.yMean', 'Media ($)'),
        splitLine: { lineStyle: { color: pal.grid } },
        nameTextStyle: { color: pal.sub, fontSize: 10 },
        axisLabel: { color: pal.sub, fontSize: 9.5, fontFamily: pal.fontMono, hideOverlap: true, formatter: (v) => fmtMoney(v, true) }
      },
      {
        type: 'value',
        splitNumber: 4,
        name: t('chart.mcConv.yCi', 'IC ±%'),
        min: 0,
        splitLine: { show: false },
        nameTextStyle: { color: pal.sub, fontSize: 10 },
        axisLabel: { color: pal.sub, fontSize: 9.5, fontFamily: pal.fontMono, hideOverlap: true, formatter: (v) => `${v}%` }
      }
    ],
    series: [
      { name: t('ch.cumMean', 'Media Acumulada'), type: 'line', yAxisIndex: 0, data: means, lineStyle: { color: pal.sky, width: 2.2 }, itemStyle: { color: pal.sky } },
      {
        name: t('ch.ciHalf', 'Semiancho IC 95% (%)'),
        type: 'line',
        yAxisIndex: 1,
        data: relErrs,
        lineStyle: { color: pal.goldBright, width: 2, type: 'dashed' },
        itemStyle: { color: pal.goldBright },
        markLine: { silent: true, symbol: 'none', lineStyle: { color: pal.emerald, type: 'dotted' }, data: [{ yAxis: 0.5, name: t('chart.mcConv.goal', 'Meta <0.5%') }] }
      }
    ]
  };
}
