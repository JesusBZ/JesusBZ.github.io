import { fmtMoney } from '../../core/format.js';
import { t } from '../../core/i18n.js';

export function buildSpiderOption(spider, pal) {
  const xCats = (spider?.stepsPct || []).map((p) => `${p > 0 ? '+' : ''}${p}%`);
  const colors = [pal.goldBright, pal.sky, pal.rose, pal.emerald];

  return {
    aria: { enabled: true },
    backgroundColor: pal.plot,
    animationDuration: 200,
    tooltip: {
      trigger: 'axis',
      confine: true,
      backgroundColor: pal.card,
      borderColor: pal.gold,
      textStyle: { color: pal.text, fontFamily: pal.fontSans, fontSize: 11.5 },
      valueFormatter: (v) => fmtMoney(v, true)
    },
    legend: { type: 'scroll', top: 4, left: 8, right: 12, textStyle: { color: pal.text, fontSize: 10.5 } },
    grid: { top: 54, right: 20, bottom: 42, left: 66 },
    xAxis: {
      type: 'category',
      name: t('ch.shockPct', 'Choque sobre Palanca (%)'),
      nameLocation: 'middle',
      nameGap: 25,
      data: xCats,
      nameTextStyle: { color: pal.sub, fontSize: 10.5 },
      axisLabel: { color: pal.sub, fontSize: 10, fontFamily: pal.fontMono, hideOverlap: true }
    },
    yAxis: {
      type: 'value',
      splitNumber: 4,
      name: t('ch.ebitda', 'EBITDA ($)'),
      splitLine: { lineStyle: { color: pal.grid } },
      nameTextStyle: { color: pal.sub, fontSize: 10.5 },
      axisLabel: { color: pal.sub, fontSize: 10, fontFamily: pal.fontMono, hideOverlap: true, formatter: (v) => fmtMoney(v, true) }
    },
    series: (spider?.series || []).map((s, idx) => ({
      name: s.label,
      type: 'line',
      data: s.points.map((pt) => pt.ebitda),
      lineStyle: { color: colors[idx % colors.length], width: 2.3 },
      itemStyle: { color: colors[idx % colors.length] }
    }))
  };
}
