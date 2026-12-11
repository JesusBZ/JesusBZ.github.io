import { fmtNum } from '../../core/format.js';
import { t } from '../../core/i18n.js';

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
    legend: {
      type: 'scroll',
      top: 4,
      left: 8,
      right: 12,
      textStyle: { color: pal.text, fontFamily: pal.fontSans, fontSize: 10.5 }
    },
    axisPointer: { link: [{ xAxisIndex: 'all' }] },
    dataZoom: [{ type: 'inside', xAxisIndex: [0, 1, 2] }],
    grid: [
      { top: '18%', height: '18%', left: 66, right: 18 },
      { top: '46%', height: '18%', left: 66, right: 18 },
      { top: '74%', height: '17%', left: 66, right: 18 }
    ],
    xAxis: [
      { type: 'category', gridIndex: 0, data: xHist, axisLabel: { show: false }, axisLine: { lineStyle: { color: pal.grid } } },
      { type: 'category', gridIndex: 1, data: xHist, axisLabel: { show: false }, axisLine: { lineStyle: { color: pal.grid } } },
      { type: 'category', gridIndex: 2, data: xHist, axisLabel: { color: pal.sub, fontSize: 9.5, fontFamily: pal.fontMono, hideOverlap: true }, axisLine: { lineStyle: { color: pal.grid } } }
    ],
    yAxis: [
      { type: 'value', gridIndex: 0, name: t('chart.decomp.trendAxis', 'Tendencia'), nameTextStyle: { color: pal.sub, fontSize: 10 }, splitLine: { lineStyle: { color: pal.grid } }, axisLabel: { color: pal.sub, fontSize: 9.5, fontFamily: pal.fontMono, formatter: fmtNum } },
      { type: 'value', gridIndex: 1, name: t('chart.decomp.seasAxis', 'Estacional'), nameTextStyle: { color: pal.sub, fontSize: 10 }, splitLine: { lineStyle: { color: pal.grid } }, axisLabel: { color: pal.sub, fontSize: 9.5, fontFamily: pal.fontMono, formatter: fmtNum } },
      { type: 'value', gridIndex: 2, name: t('chart.decomp.resAxis', 'Residuo'), nameTextStyle: { color: pal.sub, fontSize: 10 }, splitLine: { lineStyle: { color: pal.grid } }, axisLabel: { color: pal.sub, fontSize: 9.5, fontFamily: pal.fontMono, formatter: fmtNum } }
    ],
    series: [
      { name: t('ch.trend', 'Tendencia (MA 2×12)'), type: 'line', xAxisIndex: 0, yAxisIndex: 0, data: trend, showSymbol: false, lineStyle: { color: pal.sky, width: 2.2 }, itemStyle: { color: pal.sky } },
      { name: t('ch.seasonal', 'Factor Estacional'), type: 'line', xAxisIndex: 1, yAxisIndex: 1, data: seasonal, showSymbol: false, lineStyle: { color: pal.goldBright, width: 2 }, itemStyle: { color: pal.goldBright } },
      { name: t('ch.resid', 'Residuo Irregular'), type: 'bar', xAxisIndex: 2, yAxisIndex: 2, data: resid, itemStyle: { color: (p) => (p.value >= 0 ? pal.emerald : pal.rose) } }
    ]
  };
}
