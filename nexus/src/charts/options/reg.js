import { esc, fmtMoney } from '../../core/format.js';
import { t } from '../../core/i18n.js';

export function buildRegOption(regPoints, ols, pal, regModel = 'simple') {
  if (!ols || ols.insufficient || !regPoints || regPoints.length === 0) {
    return {
      aria: { enabled: true },
      backgroundColor: pal.plot,
      title: {
        text: t('ch.olsInsuf', 'Muestra insuficiente o colineal para regresión MCO'),
        left: 'center',
        top: 'middle',
        textStyle: { color: pal.muted, fontSize: 12, fontFamily: pal.fontSans }
      }
    };
  }

  const isSimple = regModel !== 'multi' && ols.params.length === 2;
  const xs = regPoints.map((pt) => pt.x);
  const xMin = Math.min(...xs);
  const xMax = Math.max(...xs);
  const slope = isSimple ? ols.params[1] : 1;
  const intercept = isSimple ? ols.params[0] : 0;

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
        if (p.seriesIndex === 1) {
          return isSimple
            ? t('chart.reg.tipLine', 'Recta MCO (β₁ = {b})', { b: slope.toFixed(3) })
            : t('chart.reg.tipRef45', 'Referencia 45° (Observado = Ajustado)');
        }
        const [xv, yv] = p.data.value;
        const xLbl = isSimple ? t('chart.regions.revLabel', 'Ingresos') : t('chart.reg.xFittedShort', 'Ajustado MCO');
        return `<strong>${esc(p.data.period)}</strong><br/>${xLbl}: ${fmtMoney(xv, true)}<br/>${t('chart.reg.realEbitda', 'EBITDA Real')}: ${fmtMoney(yv, true)}`;
      }
    },
    legend: {
      type: 'scroll',
      top: 4,
      left: 8,
      right: 12,
      textStyle: { color: pal.text, fontFamily: pal.fontSans, fontSize: 11 }
    },
    grid: { top: 56, right: 20, bottom: 44, left: 66 },
    xAxis: {
      type: 'value',
      splitNumber: 4,
      name: isSimple ? t('chart.reg.xSimple', 'Ingresos Netos Mensuales ($)') : t('chart.reg.xMulti', 'EBITDA Ajustado Multivariante ($)'),
      nameLocation: 'middle',
      nameGap: 26,
      splitLine: { lineStyle: { color: pal.grid } },
      nameTextStyle: { color: pal.sub, fontSize: 10.5, fontFamily: pal.fontSans },
      axisLabel: { color: pal.sub, fontSize: 10.5, fontFamily: pal.fontMono, hideOverlap: true, formatter: (v) => fmtMoney(v, true) }
    },
    yAxis: {
      type: 'value',
      splitNumber: 4,
      name: t('chart.reg.yEbitda', 'EBITDA Real ($)'),
      nameGap: 10,
      splitLine: { lineStyle: { color: pal.grid } },
      nameTextStyle: { color: pal.sub, fontSize: 10.5, fontFamily: pal.fontSans },
      axisLabel: { color: pal.sub, fontSize: 10.5, fontFamily: pal.fontMono, hideOverlap: true, formatter: (v) => fmtMoney(v, true) }
    },
    series: [
      {
        name: t('ch.olsScatter', 'Observaciones Mensuales'),
        type: 'scatter',
        data: scatterData,
        symbolSize: 9,
        itemStyle: { color: pal.sky, opacity: 0.85, borderColor: pal.goldBright, borderWidth: 1 }
      },
      {
        name: isSimple
          ? t('ch.olsLine', 'Recta MCO (β₁ = {b})', { b: slope.toFixed(2) })
          : t('ch.olsMulti', 'Ajuste MCO (R² aj. {r}%)', { r: (ols.r2Adj * 100).toFixed(1) }),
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
