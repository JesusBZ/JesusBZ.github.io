import { esc, fmtMoney } from '../../core/format.js';
import { t } from '../../core/i18n.js';

export function buildResidOption(ols, xLabels, pal) {
  if (!ols || ols.insufficient) {
    return {
      aria: { enabled: true },
      backgroundColor: pal.plot,
      title: { text: t('ch.residNone', 'Sin residuos disponibles'), left: 'center', top: 'middle', textStyle: { color: pal.muted, fontSize: 12 } }
    };
  }
  const pts = ols.fitted.map((f, i) => ({
    value: [f, ols.residuals[i]],
    label: xLabels?.[i] || String(i)
  }));
  return {
    aria: { enabled: true },
    backgroundColor: pal.plot,
    animationDuration: 200,
    tooltip: {
      trigger: 'item',
      confine: true,
      backgroundColor: pal.card,
      borderColor: pal.gold,
      textStyle: { color: pal.text, fontFamily: pal.fontSans, fontSize: 12 },
      formatter: (p) => `<strong>${esc(p.data.label)}</strong><br/>${t('chart.resid.tipFitted', 'Ajustado')}: ${fmtMoney(p.data.value[0], true)}<br/>${t('chart.decomp.resAxis', 'Residuo')}: ${fmtMoney(p.data.value[1], true)}`
    },
    grid: { top: 28, right: 20, bottom: 44, left: 66 },
    xAxis: {
      type: 'value',
      splitNumber: 4,
      name: t('ch.residFitted', 'EBITDA Ajustado ($)'),
      nameLocation: 'middle',
      nameGap: 26,
      splitLine: { lineStyle: { color: pal.grid } },
      nameTextStyle: { color: pal.sub, fontSize: 10.5 },
      axisLabel: { color: pal.sub, fontSize: 10, fontFamily: pal.fontMono, hideOverlap: true, formatter: (v) => fmtMoney(v, true) }
    },
    yAxis: {
      type: 'value',
      splitNumber: 4,
      name: t('ch.residErr', 'Residuo ($)'),
      splitLine: { lineStyle: { color: pal.grid } },
      nameTextStyle: { color: pal.sub, fontSize: 10.5 },
      axisLabel: { color: pal.sub, fontSize: 10, fontFamily: pal.fontMono, hideOverlap: true, formatter: (v) => fmtMoney(v, true) }
    },
    series: [
      {
        name: t('chart.resid.series', 'Residuos vs Ajustados'),
        type: 'scatter',
        data: pts,
        symbolSize: 8,
        itemStyle: { color: pal.teal, borderColor: pal.plot, borderWidth: 1 },
        markLine: {
          silent: true,
          symbol: 'none',
          lineStyle: { color: pal.goldBright, type: 'dashed', width: 1.8 },
          data: [{ yAxis: 0 }]
        }
      }
    ]
  };
}
