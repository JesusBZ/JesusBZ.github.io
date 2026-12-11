import { fmtMoney } from '../../core/format.js';
import { t } from '../../core/i18n.js';

export function buildTornadoOption(levers, pal) {
  const labels = levers.map((l) => l.label);

  return {
    aria: { enabled: true },
    backgroundColor: pal.plot,
    animationDuration: 220,
    tooltip: {
      trigger: 'axis',
      axisPointer: { type: 'shadow' },
      confine: true,
      backgroundColor: pal.card,
      borderColor: pal.gold,
      textStyle: { color: pal.text, fontFamily: pal.fontSans, fontSize: 12 },
      valueFormatter: (v) => (v >= 0 ? '+' : '') + fmtMoney(v, true)
    },
    legend: {
      type: 'scroll',
      top: 4,
      left: 8,
      right: 12,
      textStyle: { color: pal.text, fontFamily: pal.fontSans, fontSize: 11 }
    },
    grid: { top: 40, right: 24, bottom: 32, left: 168 },
    xAxis: {
      type: 'value',
      splitNumber: 4,
      splitLine: { lineStyle: { color: pal.grid } },
      axisLabel: {
        color: pal.sub,
        fontSize: 10.5,
        fontFamily: pal.fontMono,
        hideOverlap: true,
        formatter: (v) => fmtMoney(v, true)
      }
    },
    yAxis: {
      type: 'category',
      data: labels,
      axisLine: { lineStyle: { color: pal.grid } },
      axisLabel: { color: pal.text, fontSize: 10.5, width: 154, overflow: 'truncate', fontFamily: pal.fontSans }
    },
    series: [
      {
        name: t('chart.tornado.adverse', 'Escenario Adverso'),
        type: 'bar',
        stack: 'tornado',
        data: levers.map((l) => Math.round(l.lo)),
        barMaxWidth: 20,
        itemStyle: { color: pal.rose, borderRadius: [3, 0, 0, 3] }
      },
      {
        name: t('chart.tornado.favorable', 'Escenario Favorable'),
        type: 'bar',
        stack: 'tornado',
        data: levers.map((l) => Math.round(l.hi)),
        barMaxWidth: 20,
        itemStyle: { color: pal.emerald, borderRadius: [0, 3, 3, 0] }
      }
    ]
  };
}
