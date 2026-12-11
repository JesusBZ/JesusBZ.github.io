import { esc } from '../../core/format.js';
import { t } from '../../core/i18n.js';

export function buildQqOption(ols, pal) {
  if (!ols || ols.insufficient || !ols.qqPoints?.length) {
    return {
      aria: { enabled: true },
      backgroundColor: pal.plot,
      title: { text: t('ch.qqNone', 'Q-Q Plot no disponible'), left: 'center', top: 'middle', textStyle: { color: pal.muted, fontSize: 12 } }
    };
  }
  const pts = ols.qqPoints.map((q) => ({ value: [q.theoretical, q.observed], label: q.label }));
  const lo = ols.qqPoints[0].theoretical;
  const hi = ols.qqPoints[ols.qqPoints.length - 1].theoretical;
  const bound = Math.max(Math.abs(lo), Math.abs(hi), 2);

  return {
    aria: { enabled: true },
    backgroundColor: pal.plot,
    animationDuration: 200,
    tooltip: {
      trigger: 'item',
      confine: true,
      backgroundColor: pal.card,
      borderColor: pal.gold,
      textStyle: { color: pal.text, fontFamily: pal.fontSans, fontSize: 12 },
      formatter: (p) => (p.seriesIndex === 0
        ? `<strong>${esc(p.data.label)}</strong><br/>${t('chart.qq.tipTheo', 'Teórico z')}: ${p.data.value[0].toFixed(2)}<br/>${t('chart.qq.tipObs', 'Residuo est.')}: ${p.data.value[1].toFixed(2)}`
        : t('chart.qq.tipRef', 'Referencia Normal N(0,1)'))
    },
    legend: {
      type: 'scroll',
      top: 4,
      left: 8,
      right: 12,
      textStyle: { color: pal.text, fontFamily: pal.fontSans, fontSize: 10.5 }
    },
    grid: { top: 56, right: 20, bottom: 44, left: 54 },
    xAxis: {
      type: 'value',
      splitNumber: 4,
      name: t('ch.qqTheo', 'Cuantiles Teóricos N(0,1)'),
      nameLocation: 'middle',
      nameGap: 26,
      splitLine: { lineStyle: { color: pal.grid } },
      nameTextStyle: { color: pal.sub, fontSize: 10.5 },
      axisLabel: { color: pal.sub, fontSize: 10, fontFamily: pal.fontMono, hideOverlap: true }
    },
    yAxis: {
      type: 'value',
      splitNumber: 4,
      name: t('ch.qqObs', 'Residuo Estandarizado'),
      nameGap: 10,
      splitLine: { lineStyle: { color: pal.grid } },
      nameTextStyle: { color: pal.sub, fontSize: 10.5 },
      axisLabel: { color: pal.sub, fontSize: 10, fontFamily: pal.fontMono, hideOverlap: true }
    },
    series: [
      { name: t('ch.qqPts', 'Cuantiles Empíricos'), type: 'scatter', data: pts, symbolSize: 8, itemStyle: { color: pal.indigo } },
      { name: t('ch.qqRef', 'Referencia Normal'), type: 'line', data: [[-bound, -bound], [bound, bound]], showSymbol: false, lineStyle: { color: pal.rose, width: 2, type: 'dashed' } }
    ]
  };
}
