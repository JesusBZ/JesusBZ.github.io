import { fmtMoney } from '../../core/format.js';

export function buildMcConvOption(mc, pal) {
  const conv = mc?.convergence || [];
  const xCats = conv.map((c) => c.n.toLocaleString('en-US'));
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
        return `<strong>N = ${p0.axisValue}</strong><br/>Media EBITDA: ${fmtMoney(p0.value, true)}<br/>Semiancho IC 95%: ±${p1?.value ?? '—'}%`;
      }
    },
    legend: { top: 4, left: 8, textStyle: { color: pal.text, fontSize: 10.5 } },
    grid: { top: 38, right: 56, bottom: 40, left: 64 },
    xAxis: {
      type: 'category',
      name: 'Iteraciones (N)',
      nameLocation: 'middle',
      nameGap: 24,
      data: xCats,
      nameTextStyle: { color: pal.sub, fontSize: 10.5 },
      axisLabel: { color: pal.sub, fontSize: 10, fontFamily: pal.fontMono }
    },
    yAxis: [
      {
        type: 'value',
        name: 'Media ($)',
        splitLine: { lineStyle: { color: pal.grid } },
        nameTextStyle: { color: pal.sub, fontSize: 10 },
        axisLabel: { color: pal.sub, fontSize: 9.5, fontFamily: pal.fontMono, formatter: (v) => fmtMoney(v, true) }
      },
      {
        type: 'value',
        name: 'IC ±%',
        min: 0,
        splitLine: { show: false },
        nameTextStyle: { color: pal.sub, fontSize: 10 },
        axisLabel: { color: pal.sub, fontSize: 9.5, fontFamily: pal.fontMono, formatter: (v) => `${v}%` }
      }
    ],
    series: [
      { name: 'Media Acumulada', type: 'line', yAxisIndex: 0, data: means, lineStyle: { color: pal.sky, width: 2.2 }, itemStyle: { color: pal.sky } },
      {
        name: 'Semiancho IC 95% (%)',
        type: 'line',
        yAxisIndex: 1,
        data: relErrs,
        lineStyle: { color: pal.goldBright, width: 2, type: 'dashed' },
        itemStyle: { color: pal.goldBright },
        markLine: { silent: true, symbol: 'none', lineStyle: { color: pal.emerald, type: 'dotted' }, data: [{ yAxis: 0.5, name: 'Meta <0.5%' }] }
      }
    ]
  };
}
