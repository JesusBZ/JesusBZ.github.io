import { fmtNum } from '../../core/format.js';
import { t } from '../../core/i18n.js';

export function buildForecastOption(analytics, pal) {
  const { xHist, yHist, fitted, xFut, yFutMid, yFutUp, yFutLo, anomalies, horizon, ci, modelLabel = 'HW' } = analytics;
  const futTailX = xFut.slice(1);
  const xAll = xHist.concat(futTailX);
  const nHist = xHist.length;

  const obsSeries = yHist.concat(new Array(futTailX.length).fill(null));
  const fitSeries = fitted.concat(new Array(futTailX.length).fill(null));

  const fcSeries = new Array(nHist - 1).fill(null).concat(yFutMid);
  const ciLoSeries = new Array(nHist - 1).fill(null).concat(yFutLo);
  const ciBandSeries = new Array(nHist - 1).fill(null).concat(
    yFutUp.map((up, idx) => Math.max(0, up - yFutLo[idx]))
  );

  const anomMap = new Map(anomalies.map((a) => [a.x, a]));
  const anomSeries = xAll.map((x) => {
    const a = anomMap.get(x);
    return a ? { value: a.y, zText: a.text } : null;
  });

  const ciBandName = t('ch.ciBand', 'Banda IC {pct}%', { pct: Math.round(ci * 100) });
  const obsName = t('ch.obs', 'Serie Observada');
  const fitName = t('ch.fit', 'Ajuste Holt-Winters ({model})', { model: modelLabel });
  const fcName = t('ch.fc', 'Pronóstico (+{h}m)', { h: horizon });
  const anomName = t('ch.outliers', 'Anomalías Z-MAD');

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
      valueFormatter: (v) => (v == null ? '—' : fmtNum(v))
    },
    legend: {
      type: 'scroll',
      top: 4,
      left: 8,
      right: 12,
      data: [obsName, fitName, fcName, ciBandName, anomName],
      textStyle: { color: pal.text, fontFamily: pal.fontSans, fontSize: 11 }
    },
    grid: { top: 44, right: 20, bottom: 52, left: 66 },
    dataZoom: [
      { type: 'inside', xAxisIndex: 0 },
      { type: 'slider', xAxisIndex: 0, height: 16, bottom: 6, borderColor: pal.grid }
    ],
    xAxis: {
      type: 'category',
      data: xAll,
      axisLine: { lineStyle: { color: pal.grid } },
      axisLabel: { color: pal.sub, fontSize: 10.5, fontFamily: pal.fontMono, hideOverlap: true }
    },
    yAxis: {
      type: 'value',
      splitLine: { lineStyle: { color: pal.grid } },
      axisLabel: {
        color: pal.sub,
        fontSize: 10.5,
        fontFamily: pal.fontMono,
        formatter: (v) => fmtNum(v)
      }
    },
    series: [
      {
        name: 'IC Base',
        type: 'line',
        stack: 'ci-band',
        stackStrategy: 'all',
        data: ciLoSeries,
        showSymbol: false,
        silent: true,
        lineStyle: { opacity: 0 },
        itemStyle: { opacity: 0 },
        tooltip: { show: false }
      },
      {
        name: ciBandName,
        type: 'line',
        stack: 'ci-band',
        stackStrategy: 'all',
        data: ciBandSeries,
        showSymbol: false,
        lineStyle: { opacity: 0 },
        areaStyle: { color: 'rgba(184, 149, 90, 0.22)' },
        itemStyle: { color: pal.goldBright }
      },
      {
        name: obsName,
        type: 'line',
        data: obsSeries,
        symbol: 'circle',
        symbolSize: 5,
        lineStyle: { color: pal.sky, width: 2.5 },
        itemStyle: { color: pal.sky }
      },
      {
        name: fitName,
        type: 'line',
        data: fitSeries,
        showSymbol: false,
        lineStyle: { color: pal.emerald, width: 1.6, type: 'dotted' },
        itemStyle: { color: pal.emerald }
      },
      {
        name: fcName,
        type: 'line',
        data: fcSeries,
        symbol: 'circle',
        symbolSize: 5.5,
        lineStyle: { color: pal.goldBright, width: 2.8 },
        itemStyle: { color: pal.goldBright }
      },
      {
        name: anomName,
        type: 'scatter',
        data: anomSeries,
        symbol: 'diamond',
        symbolSize: 12,
        itemStyle: {
          color: pal.rose,
          borderColor: '#ffffff',
          borderWidth: 1.5
        }
      }
    ]
  };
}
