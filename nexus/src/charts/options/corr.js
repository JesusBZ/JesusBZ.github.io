import { esc } from '../../core/format.js';
import { t } from '../../core/i18n.js';

export function buildCorrOption(corrLabels, corrMatrix, pal, corrDetails = null) {
  const showStars = typeof window === 'undefined' || window.innerWidth >= 600;
  const data = [];
  const n = corrLabels.length;
  for (let r = 0; r < n; r += 1) {
    for (let c = 0; c < n; c += 1) {
      const val = corrMatrix[r][c];
      const det = corrDetails?.[r]?.[c];
      const stars = r === c ? '' : (det?.stars || '');
      const pVal = det?.p;
      data.push({
        value: [c, r, val],
        stars,
        pVal,
        label: {
          color: Math.abs(val) > 0.55 ? '#0B1B33' : pal.text
        }
      });
    }
  }

  return {
    aria: { enabled: true },
    backgroundColor: pal.plot,
    animationDuration: 220,
    tooltip: {
      position: 'top',
      confine: true,
      backgroundColor: pal.card,
      borderColor: pal.gold,
      textStyle: { color: pal.text, fontFamily: pal.fontSans, fontSize: 12 },
      formatter(p) {
        const [c, r, v] = p.data.value;
        const pTxt = p.data.pVal != null ? ` · p = ${p.data.pVal.toFixed(4)} ${p.data.stars}` : '';
        return `<strong>${esc(corrLabels[r])} × ${esc(corrLabels[c])}</strong><br/>Pearson r = ${v.toFixed(3)}${pTxt}`;
      }
    },
    grid: { top: 14, right: 52, bottom: 52, left: 78 },
    xAxis: {
      type: 'category',
      data: corrLabels,
      splitArea: { show: true },
      axisLabel: { color: pal.sub, fontSize: 10, rotate: 20, hideOverlap: true, width: 64, overflow: 'truncate', fontFamily: pal.fontSans }
    },
    yAxis: {
      type: 'category',
      data: corrLabels,
      splitArea: { show: true },
      axisLabel: { color: pal.sub, fontSize: 10, hideOverlap: true, width: 70, overflow: 'truncate', fontFamily: pal.fontSans }
    },
    visualMap: {
      min: -1,
      max: 1,
      calculable: false,
      orient: 'vertical',
      right: 4,
      top: 'middle',
      itemWidth: 12,
      itemHeight: 150,
      textStyle: { color: pal.sub, fontSize: 10, fontFamily: pal.fontMono },
      inRange: {
        color: ['#f43f5e', pal.plot, '#38bdf8', '#B8955A']
      }
    },
    series: [
      {
        name: t('ch.corrName', 'Correlación Pearson'),
        type: 'heatmap',
        data,
        label: {
          show: true,
          fontFamily: pal.fontMono,
          fontSize: showStars ? 10.5 : 9.5,
          formatter: (p) => `${p.data.value[2].toFixed(2)}${showStars ? (p.data.stars || '') : ''}`
        },
        emphasis: {
          itemStyle: { shadowBlur: 8, shadowColor: 'rgba(0,0,0,0.4)' }
        }
      }
    ]
  };
}
