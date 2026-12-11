export function buildCorrOption(corrLabels, corrMatrix, pal) {
  const data = [];
  const n = corrLabels.length;
  for (let r = 0; r < n; r += 1) {
    for (let c = 0; c < n; c += 1) {
      const val = corrMatrix[r][c];
      data.push({
        value: [c, r, val],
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
        return `<strong>${corrLabels[r]} × ${corrLabels[c]}</strong><br/>Pearson r = ${v.toFixed(2)}`;
      }
    },
    grid: { top: 18, right: 64, bottom: 56, left: 92 },
    xAxis: {
      type: 'category',
      data: corrLabels,
      splitArea: { show: true },
      axisLabel: { color: pal.sub, fontSize: 10, rotate: 20, fontFamily: pal.fontSans }
    },
    yAxis: {
      type: 'category',
      data: corrLabels,
      splitArea: { show: true },
      axisLabel: { color: pal.sub, fontSize: 10, fontFamily: pal.fontSans }
    },
    visualMap: {
      min: -1,
      max: 1,
      calculable: false,
      orient: 'vertical',
      right: 8,
      top: 'middle',
      itemHeight: 160,
      textStyle: { color: pal.sub, fontSize: 10, fontFamily: pal.fontMono },
      inRange: {
        color: ['#f43f5e', pal.plot, '#38bdf8', '#B8955A']
      }
    },
    series: [
      {
        name: 'Correlación Pearson',
        type: 'heatmap',
        data,
        label: {
          show: true,
          fontFamily: pal.fontMono,
          fontSize: 11,
          formatter: (p) => p.data.value[2].toFixed(2)
        },
        emphasis: {
          itemStyle: { shadowBlur: 8, shadowColor: 'rgba(0,0,0,0.4)' }
        }
      }
    ]
  };
}
