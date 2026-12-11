import { fmtMoney } from '../../core/format.js';

export function buildRegOption(regPoints, ols, pal) {
  const { slope, intercept, xMin, xMax } = ols;
  const scatterData = regPoints.map((pt) => ({
    value: [pt.x, pt.y],
    period: pt.label
  }));

  return {
    aria: { enabled: true },
    backgroundColor: pal.plot,
    animationDuration: 220,
    tooltip: {
      trigger: 'item',
      confine: true,
      backgroundColor: pal.card,
      borderColor: pal.gold,
      textStyle: { color: pal.text, fontFamily: pal.fontSans, fontSize: 12 },
      formatter(p) {
        if (p.seriesIndex === 1) return `Recta MCO (β₁ = ${slope.toFixed(3)})`;
        const [xv, yv] = p.data.value;
        return `<strong>${p.data.period}</strong><br/>Ingresos: ${fmtMoney(xv, true)}<br/>EBITDA: ${fmtMoney(yv, true)}`;
      }
    },
    legend: {
      top: 4,
      left: 8,
      textStyle: { color: pal.text, fontFamily: pal.fontSans, fontSize: 11 }
    },
    grid: { top: 40, right: 20, bottom: 44, left: 66 },
    xAxis: {
      type: 'value',
      name: 'Ingresos Netos Mensuales ($)',
      nameLocation: 'middle',
      nameGap: 26,
      splitLine: { lineStyle: { color: pal.grid } },
      nameTextStyle: { color: pal.sub, fontSize: 10.5, fontFamily: pal.fontSans },
      axisLabel: {
        color: pal.sub,
        fontSize: 10.5,
        fontFamily: pal.fontMono,
        formatter: (v) => fmtMoney(v, true)
      }
    },
    yAxis: {
      type: 'value',
      name: 'EBITDA ($)',
      splitLine: { lineStyle: { color: pal.grid } },
      nameTextStyle: { color: pal.sub, fontSize: 10.5, fontFamily: pal.fontSans },
      axisLabel: {
        color: pal.sub,
        fontSize: 10.5,
        fontFamily: pal.fontMono,
        formatter: (v) => fmtMoney(v, true)
      }
    },
    series: [
      {
        name: 'Observaciones Mensuales',
        type: 'scatter',
        data: scatterData,
        symbolSize: 9,
        itemStyle: {
          color: pal.sky,
          opacity: 0.85,
          borderColor: pal.goldBright,
          borderWidth: 1
        }
      },
      {
        name: `Recta MCO (β₁ = ${slope.toFixed(2)})`,
        type: 'line',
        data: [
          [xMin, intercept + slope * xMin],
          [xMax, intercept + slope * xMax]
        ],
        showSymbol: false,
        lineStyle: { color: pal.goldBright, width: 2.8 },
        itemStyle: { color: pal.goldBright }
      }
    ]
  };
}
