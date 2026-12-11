import { esc, fmtMoney, fmtPct, shortUnitLabel } from '../../core/format.js';
import { t } from '../../core/i18n.js';

export function buildUnitsOption(byUnit, selectedUnit, pal) {
  const sorted = byUnit.slice().sort((a, b) => a.revReal - b.revReal);
  const fullNames = sorted.map((u) => u.key);
  const shortNames = fullNames.map(shortUnitLabel);
  const maxX = Math.max(1, ...sorted.map((u) => Math.max(u.revReal, u.revBudget)));

  const budgetData = sorted.map((u) => ({
    value: Math.round(u.revBudget),
    unitName: u.key
  }));

  const realData = sorted.map((u) => {
    let color = pal.sky;
    if (selectedUnit !== 'ALL') {
      color = selectedUnit === u.key ? pal.goldBright : 'rgba(148,163,184,0.32)';
    }
    return {
      value: Math.round(u.revReal),
      unitName: u.key,
      marginText: `${fmtPct(u.ebitdaMargin)} EBITDA`,
      itemStyle: {
        color,
        borderColor: pal.goldBright,
        borderWidth: 1,
        borderRadius: [0, 3, 3, 0]
      }
    };
  });

  return {
    aria: { enabled: true },
    backgroundColor: pal.plot,
    animationDuration: 250,
    animationDurationUpdate: 180,
    tooltip: {
      trigger: 'axis',
      axisPointer: { type: 'shadow' },
      confine: true,
      backgroundColor: pal.card,
      borderColor: pal.gold,
      textStyle: { color: pal.text, fontFamily: pal.fontSans, fontSize: 12 },
      formatter(params) {
        if (!params || !params.length) return '';
        const unitName = params[0]?.data?.unitName || params[0].name;
        const lines = [`<strong>${esc(unitName)}</strong>`];
        for (const p of params) {
          lines.push(`${p.marker} ${esc(p.seriesName)}: ${fmtMoney(p.value)}`);
        }
        return lines.join('<br/>');
      }
    },
    legend: {
      type: 'scroll',
      top: 4,
      left: 8,
      right: 12,
      textStyle: { color: pal.text, fontFamily: pal.fontSans, fontSize: 11 }
    },
    grid: { top: 40, right: 86, bottom: 26, left: 136, containLabel: false },
    xAxis: {
      type: 'value',
      splitNumber: 4,
      max: Math.round(maxX * 1.28),
      splitLine: { lineStyle: { color: pal.grid } },
      axisLabel: {
        color: pal.sub,
        fontSize: 10,
        fontFamily: pal.fontMono,
        hideOverlap: true,
        formatter: (v) => fmtMoney(v, true)
      }
    },
    yAxis: {
      type: 'category',
      data: shortNames,
      axisLine: { lineStyle: { color: pal.grid } },
      axisLabel: { color: pal.text, fontSize: 10.5, fontFamily: pal.fontSans, width: 124, overflow: 'truncate' }
    },
    series: [
      {
        name: t('chart.units.budget', 'Presupuesto'),
        type: 'bar',
        data: budgetData,
        barGap: '-100%',
        barMaxWidth: 18,
        itemStyle: { color: 'rgba(148,163,184,0.28)', borderRadius: [0, 3, 3, 0] },
        z: 1
      },
      {
        name: t('chart.units.real', 'Ejecución Real'),
        type: 'bar',
        data: realData,
        barMaxWidth: 18,
        labelLayout: { hideOverlap: true },
        label: {
          show: true,
          position: 'right',
          color: pal.text,
          fontSize: 10,
          fontFamily: pal.fontMono,
          formatter: (p) => p.data?.marginText || ''
        },
        z: 2
      }
    ]
  };
}
