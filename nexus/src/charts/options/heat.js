import { fmtMoney } from '../../core/format.js';
import { t } from '../../core/i18n.js';

export function buildHeatOption(heatmap, pal) {
  const { dpGrid = [], dqGrid = [], matrix = [], minEbitda = 0, maxEbitda = 1 } = heatmap || {};
  const data = [];
  for (let yi = 0; yi < dqGrid.length; yi += 1) {
    for (let xi = 0; xi < dpGrid.length; xi += 1) {
      data.push([xi, yi, matrix[yi][xi]]);
    }
  }

  return {
    aria: { enabled: true },
    backgroundColor: pal.plot,
    animationDuration: 200,
    tooltip: {
      position: 'top',
      confine: true,
      backgroundColor: pal.card,
      borderColor: pal.gold,
      textStyle: { color: pal.text, fontFamily: pal.fontSans, fontSize: 12 },
      formatter(p) {
        const [xi, yi, val] = p.data;
        return `${t('chart.heat.priceLbl', 'Precio')} ${dpGrid[xi]}% × ${t('chart.heat.volLbl', 'Volumen')} ${dqGrid[yi]}%<br/>EBITDA: <strong>${fmtMoney(val, true)}</strong>`;
      }
    },
    grid: { top: 20, right: 68, bottom: 44, left: 60 },
    xAxis: {
      type: 'category',
      name: t('ch.dPricePct', 'Δ Precio (%)'),
      nameLocation: 'middle',
      nameGap: 26,
      data: dpGrid.map((v) => `${v > 0 ? '+' : ''}${v}%`),
      nameTextStyle: { color: pal.sub, fontSize: 10.5 },
      axisLabel: { color: pal.sub, fontSize: 9.5, fontFamily: pal.fontMono, hideOverlap: true }
    },
    yAxis: {
      type: 'category',
      name: t('ch.dQtyPct', 'Δ Vol. (%)'),
      data: dqGrid.map((v) => `${v > 0 ? '+' : ''}${v}%`),
      nameTextStyle: { color: pal.sub, fontSize: 10.5 },
      axisLabel: { color: pal.sub, fontSize: 9.5, fontFamily: pal.fontMono, hideOverlap: true }
    },
    visualMap: {
      min: minEbitda,
      max: maxEbitda,
      orient: 'vertical',
      right: 6,
      top: 'middle',
      itemHeight: 150,
      textStyle: { color: pal.sub, fontSize: 9.5, fontFamily: pal.fontMono },
      formatter: (v) => fmtMoney(v, true),
      inRange: { color: [pal.rose, '#eab308', pal.emerald] }
    },
    series: [
      {
        name: t('chart.heat.series', 'EBITDA 2-Vías'),
        type: 'heatmap',
        data,
        emphasis: { itemStyle: { shadowBlur: 6, shadowColor: 'rgba(0,0,0,0.4)' } }
      }
    ]
  };
}
