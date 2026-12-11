import { esc, fmtMoney, fmtPct } from '../../core/format.js';
import { t } from '../../core/i18n.js';

export function buildTrendOption(byMo, pal, { calendar = 'fiscal', zSeries = [], zThresh = 2.1 } = {}) {
  const xMo = byMo.map((m) => m.key);
  const yRev = byMo.map((m) => Math.round(m.revReal));
  const yBgt = byMo.map((m) => Math.round(m.revBudget));
  const yEbitda = byMo.map((m) => Math.round(m.ebitdaReal));
  const useLttb = xMo.length > 2000;

  const fiscalMarks = [];
  if (calendar === 'fiscal') {
    for (let i = 0; i < xMo.length; i += 1) {
      const m = /^(\d{4})-02$/.exec(xMo[i]);
      if (m) {
        fiscalMarks.push({
          xAxis: xMo[i],
          name: `FY${Number(m[1]) + 1}`
        });
      }
    }
  }

  const outlierPoints = [];
  if (Array.isArray(zSeries) && zSeries.length === xMo.length) {
    for (let i = 0; i < xMo.length; i += 1) {
      const z = zSeries[i];
      if (Number.isFinite(z) && Math.abs(z) > zThresh) {
        outlierPoints.push({
          name: 'Z-MAD',
          coord: [xMo[i], yRev[i]],
          value: `${z.toFixed(1)}σ`,
          itemStyle: { color: pal.rose }
        });
      }
    }
  }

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
      formatter(params) {
        if (!params || !params.length) return '';
        const idx = params[0].dataIndex;
        const m = byMo[idx];
        if (!m) return '';
        const att = m.revBudget > 0 ? m.revReal / m.revBudget : 1;
        const lines = [
          `<strong>${esc(m.key)}</strong>`,
          `${t('ch.revReal', 'Ingresos Netos ($)')}: ${fmtMoney(m.revReal, true)}`,
          `${t('ch.revBgt', 'Presupuesto ($)')}: ${fmtMoney(m.revBudget, true)} (${fmtPct(att)})`,
          `${t('ch.ebitda', 'EBITDA ($)')}: ${fmtMoney(m.ebitdaReal, true)}`
        ];
        if (Array.isArray(zSeries) && Number.isFinite(zSeries[idx]) && Math.abs(zSeries[idx]) > zThresh) {
          lines.push(`${t('ch.outliers', 'Anomalías Z-MAD')}: ${zSeries[idx].toFixed(2)}σ`);
        }
        return lines.join('<br/>');
      }
    },
    legend: {
      type: 'scroll',
      top: 4,
      left: 8,
      right: 96,
      textStyle: { color: pal.text, fontFamily: pal.fontSans, fontSize: 11 }
    },
    toolbox: {
      right: 8,
      top: 2,
      feature: {
        brush: {
          type: ['lineX', 'clear'],
          title: {
            lineX: t('ch.brushRange', 'Selección de rango'),
            clear: t('ch.brushClear', 'Limpiar selección')
          }
        }
      },
      iconStyle: { borderColor: pal.sub }
    },
    brush: {
      xAxisIndex: 0,
      throttleType: 'debounce',
      throttleDelay: 120
    },
    grid: { top: 64, right: 20, bottom: 56, left: 64, containLabel: false },
    dataZoom: [
      { type: 'inside', xAxisIndex: 0 },
      { type: 'slider', xAxisIndex: 0, height: 16, bottom: 8, borderColor: pal.grid }
    ],
    xAxis: {
      type: 'category',
      data: xMo,
      axisLine: { lineStyle: { color: pal.grid } },
      axisLabel: { color: pal.sub, fontSize: 10.5, fontFamily: pal.fontMono, hideOverlap: true }
    },
    yAxis: {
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
    series: [
      {
        name: t('chart.trend.ebitda', 'EBITDA Operativo ($)'),
        type: 'bar',
        data: yEbitda,
        barMaxWidth: 16,
        itemStyle: { color: pal.goldBright, opacity: 0.78, borderRadius: [3, 3, 0, 0] },
        z: 1
      },
      {
        name: t('ch.revBgt', 'Presupuesto ($)'),
        type: 'line',
        data: yBgt,
        showSymbol: false,
        sampling: useLttb ? 'lttb' : undefined,
        lineStyle: { color: pal.muted, width: 2, type: 'dotted' },
        itemStyle: { color: pal.muted },
        z: 2
      },
      {
        name: t('ch.revReal', 'Ingresos Netos ($)'),
        type: 'line',
        data: yRev,
        symbol: 'circle',
        symbolSize: 5,
        showSymbol: xMo.length <= 60,
        sampling: useLttb ? 'lttb' : undefined,
        lineStyle: { color: pal.sky, width: 2.5 },
        itemStyle: { color: pal.sky },
        areaStyle: { color: 'rgba(56,189,248,0.12)' },
        markLine: fiscalMarks.length
          ? {
              silent: true,
              symbol: 'none',
              lineStyle: { color: pal.gold, type: 'dashed', width: 1.2 },
              label: { position: 'insideEndTop', distance: 4, formatter: '{b}', color: pal.goldBright, fontSize: 9.5, fontFamily: pal.fontMono },
              data: fiscalMarks
            }
          : undefined,
        markPoint: outlierPoints.length
          ? {
              symbol: 'circle',
              symbolSize: 10,
              itemStyle: { borderColor: '#ffffff', borderWidth: 1.5 },
              label: { show: false },
              data: outlierPoints
            }
          : undefined,
        z: 3
      }
    ]
  };
}
