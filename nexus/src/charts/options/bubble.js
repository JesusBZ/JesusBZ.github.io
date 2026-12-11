import { esc, fmtMoney, shortUnitLabel } from '../../core/format.js';
import { t } from '../../core/i18n.js';

export function buildBubbleOption(unitStats, totalAgg, selectedUnit, pal) {
  const avgMarginPct = +(totalAgg.ebitdaMargin * 100).toFixed(2);
  const maxRev = Math.max(1, ...unitStats.map((u) => u.revReal));
  const xs = unitStats.map((u) => +(u.attainment * 100).toFixed(2));
  const ys = unitStats.map((u) => +(u.ebitdaMargin * 100).toFixed(2));

  const xMin = Math.floor(Math.min(...xs, 95) - 2.4);
  const xMax = Math.ceil(Math.max(...xs, 100.5) + 2.4);
  const yMin = Math.max(0, Math.floor(Math.min(...ys, 8) - 6));
  const yMax = Math.ceil(Math.max(...ys, 20) + 7.5);

  const data = unitStats.map((u, i) => {
    const x = +(u.attainment * 100).toFixed(2);
    const y = +(u.ebitdaMargin * 100).toFixed(2);
    const size = Math.max(16, Math.round(38 * Math.sqrt(u.revReal / maxRev)));
    const isMuted = selectedUnit !== 'ALL' && selectedUnit !== u.key;
    return {
      value: [x, y],
      unitName: u.key,
      revFormatted: fmtMoney(u.revReal, true),
      symbolSize: size,
      name: shortUnitLabel(u.key),
      itemStyle: {
        color: isMuted ? 'rgba(148,163,184,0.28)' : pal.series[i % pal.series.length],
        opacity: 0.90,
        borderColor: pal.goldBright,
        borderWidth: 1.6
      }
    };
  });

  return {
    aria: { enabled: true },
    backgroundColor: pal.plot,
    animationDuration: 250,
    animationDurationUpdate: 180,
    tooltip: {
      trigger: 'item',
      confine: true,
      backgroundColor: pal.card,
      borderColor: pal.gold,
      textStyle: { color: pal.text, fontFamily: pal.fontSans, fontSize: 12 },
      formatter(p) {
        const d = p.data;
        if (!d) return '';
        return `<strong>${esc(d.unitName)}</strong><br/>${t('chart.bubble.att', 'Cumplimiento')}: ${d.value[0].toFixed(1)}%<br/>${t('ch.marginPct', 'Margen EBITDA (%)')}: ${d.value[1].toFixed(1)}%<br/>${t('chart.regions.revLabel', 'Ingresos')}: ${d.revFormatted}`;
      }
    },
    grid: { top: 36, right: 24, bottom: 44, left: 56 },
    xAxis: {
      type: 'value',
      splitNumber: 4,
      name: t('chart.bubble.xName', 'Cumplimiento Presupuestario (%)'),
      nameLocation: 'middle',
      nameGap: 26,
      min: xMin,
      max: xMax,
      splitLine: { lineStyle: { color: pal.grid } },
      nameTextStyle: { color: pal.sub, fontSize: 11, fontFamily: pal.fontSans },
      axisLabel: { color: pal.sub, fontSize: 10.5, fontFamily: pal.fontMono, hideOverlap: true }
    },
    yAxis: {
      type: 'value',
      splitNumber: 4,
      name: t('ch.marginPct', 'Margen EBITDA (%)'),
      min: yMin,
      max: yMax,
      splitLine: { lineStyle: { color: pal.grid } },
      nameTextStyle: { color: pal.sub, fontSize: 11, fontFamily: pal.fontSans },
      axisLabel: { color: pal.sub, fontSize: 10.5, fontFamily: pal.fontMono, hideOverlap: true }
    },
    series: [
      {
        name: t('chart.bubble.series', 'Unidades'),
        type: 'scatter',
        data,
        label: {
          show: true,
          position: 'top',
          distance: 4,
          color: pal.text,
          fontSize: 10,
          fontFamily: pal.fontSans,
          formatter: (p) => p.data.name
        },
        labelLayout: { hideOverlap: true },
        markLine: {
          silent: true,
          symbol: 'none',
          label: { show: false },
          data: [
            { xAxis: 100, lineStyle: { color: pal.goldBright, width: 1.4, type: 'dashed' } },
            { yAxis: avgMarginPct, lineStyle: { color: pal.muted, width: 1.2, type: 'dotted' } }
          ]
        }
      }
    ]
  };
}
