import { fmtNum } from '../../core/format.js';

export function buildDecompOption(xHist, decompose, pal) {
  const { trend = [], seasonal = [], resid = [] } = decompose || {};
  return {
    aria: { enabled: true },
    backgroundColor: pal.plot,
    animationDuration: 220,
    tooltip: {
      trigger: 'axis',
      confine: true,
      backgroundColor: pal.card,
      borderColor: pal.gold,
      textStyle: { color: pal.text, fontFamily: pal.fontSans, fontSize: 11.5 },
      valueFormatter: (v) => (v == null ? '—' : fmtNum(v))
    },
    axisPointer: { link: [{ xAxisIndex: 'all' }] },
    grid: [
      { top: '7%', height: '22%', left: 66, right: 18 },
      { top: '39%', height: '22%', left: 66, right: 18 },
      { top: '71%', height: '21%', left: 66, right: 18 }
    ],
    xAxis: [
      { type: 'category', gridIndex: 0, data: xHist, axisLabel: { show: false }, axisLine: { lineStyle: { color: pal.grid } } },
      { type: 'category', gridIndex: 1, data: xHist, axisLabel: { show: false }, axisLine: { lineStyle: { color: pal.grid } } },
      { type: 'category', gridIndex: 2, data: xHist, axisLabel: { color: pal.sub, fontSize: 9.5, fontFamily: pal.fontMono }, axisLine: { lineStyle: { color: pal.grid } } }
    ],
    yAxis: [
      { type: 'value', gridIndex: 0, name: 'Tendencia', nameTextStyle: { color: pal.sub, fontSize: 10 }, splitLine: { lineStyle: { color: pal.grid } }, axisLabel: { color: pal.sub, fontSize: 9.5, fontFamily: pal.fontMono, formatter: fmtNum } },
      { type: 'value', gridIndex: 1, name: 'Estacional', nameTextStyle: { color: pal.sub, fontSize: 10 }, splitLine: { lineStyle: { color: pal.grid } }, axisLabel: { color: pal.sub, fontSize: 9.5, fontFamily: pal.fontMono, formatter: fmtNum } },
      { type: 'value', gridIndex: 2, name: 'Residuo', nameTextStyle: { color: pal.sub, fontSize: 10 }, splitLine: { lineStyle: { color: pal.grid } }, axisLabel: { color: pal.sub, fontSize: 9.5, fontFamily: pal.fontMono, formatter: fmtNum } }
    ],
    series: [
      { name: 'Tendencia (MA 2×12)', type: 'line', xAxisIndex: 0, yAxisIndex: 0, data: trend, showSymbol: false, lineStyle: { color: pal.sky, width: 2.2 }, itemStyle: { color: pal.sky } },
      { name: 'Factor Estacional', type: 'line', xAxisIndex: 1, yAxisIndex: 1, data: seasonal, showSymbol: false, lineStyle: { color: pal.goldBright, width: 2 }, itemStyle: { color: pal.goldBright } },
      { name: 'Residuo Irregular', type: 'bar', xAxisIndex: 2, yAxisIndex: 2, data: resid, itemStyle: { color: (p) => (p.value >= 0 ? pal.emerald : pal.rose) } }
    ]
  };
}
