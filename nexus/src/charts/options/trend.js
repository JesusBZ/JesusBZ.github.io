import { fmtMoney } from '../../core/format.js';

export function buildTrendOption(byMo, pal) {
  const xMo = byMo.map((m) => m.key);
  const yRev = byMo.map((m) => Math.round(m.revReal));
  const yBgt = byMo.map((m) => Math.round(m.revBudget));
  const yEbitda = byMo.map((m) => Math.round(m.ebitdaReal));
  const useLttb = xMo.length > 2000;

  return {
    aria: { enabled: true },
    backgroundColor: pal.plot,
    animationDuration: 250,
    animationDurationUpdate: 180,
    tooltip: {
      trigger: 'axis',
      confine: true,
      backgroundColor: pal.card,
      borderColor: pal.gold,
      textStyle: { color: pal.text, fontFamily: pal.fontSans, fontSize: 12 },
      valueFormatter: (v) => fmtMoney(v, true)
    },
    legend: {
      top: 4,
      left: 8,
      textStyle: { color: pal.text, fontFamily: pal.fontSans, fontSize: 11 }
    },
    grid: { top: 42, right: 16, bottom: 28, left: 64, containLabel: false },
    xAxis: {
      type: 'category',
      data: xMo,
      axisLine: { lineStyle: { color: pal.grid } },
      axisLabel: { color: pal.sub, fontSize: 10.5, fontFamily: pal.fontMono }
    },
    yAxis: {
      type: 'value',
      splitLine: { lineStyle: { color: pal.grid } },
      axisLabel: {
        color: pal.sub,
        fontSize: 10.5,
        fontFamily: pal.fontMono,
        formatter: (v) => fmtMoney(v, true)
      }
    },
    series: [
      {
        name: 'EBITDA Operativo ($)',
        type: 'bar',
        data: yEbitda,
        barMaxWidth: 16,
        itemStyle: { color: pal.goldBright, opacity: 0.78, borderRadius: [3, 3, 0, 0] },
        z: 1
      },
      {
        name: 'Presupuesto ($)',
        type: 'line',
        data: yBgt,
        showSymbol: false,
        sampling: useLttb ? 'lttb' : undefined,
        lineStyle: { color: pal.muted, width: 2, type: 'dotted' },
        itemStyle: { color: pal.muted },
        z: 2
      },
      {
        name: 'Ingresos Netos ($)',
        type: 'line',
        data: yRev,
        symbol: 'circle',
        symbolSize: 5,
        showSymbol: xMo.length <= 60,
        sampling: useLttb ? 'lttb' : undefined,
        lineStyle: { color: pal.sky, width: 2.5 },
        itemStyle: { color: pal.sky },
        areaStyle: { color: 'rgba(56,189,248,0.12)' },
        z: 3
      }
    ]
  };
}
