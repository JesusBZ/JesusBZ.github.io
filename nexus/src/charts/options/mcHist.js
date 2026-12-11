import { fmtInt, fmtMoney } from '../../core/format.js';
import { t } from '../../core/i18n.js';

function nearestBinIndex(bins, target) {
  if (!bins.length) return 0;
  let best = 0;
  let bestDiff = Infinity;
  for (let i = 0; i < bins.length; i += 1) {
    const diff = Math.abs(bins[i].mid - target);
    if (diff < bestDiff) {
      bestDiff = diff;
      best = i;
    }
  }
  return best;
}

export function buildMcHistOption(mc, pal) {
  const { bins, p05, p10, p50, p90, nSim } = mc;
  const cats = bins.map((b) => fmtMoney(b.mid, true));
  const counts = bins.map((b) => ({
    value: b.count,
    x0: b.x0,
    x1: b.x1
  }));

  const idxP05 = nearestBinIndex(bins, p05);
  const idxP10 = nearestBinIndex(bins, p10 ?? p05);
  const idxP50 = nearestBinIndex(bins, p50);
  const idxP90 = nearestBinIndex(bins, p90);

  return {
    aria: { enabled: true },
    backgroundColor: pal.plot,
    animationDuration: 220,
    tooltip: {
      trigger: 'axis',
      axisPointer: { type: 'shadow' },
      confine: true,
      backgroundColor: pal.card,
      borderColor: pal.gold,
      textStyle: { color: pal.text, fontFamily: pal.fontSans, fontSize: 12 },
      formatter(params) {
        const p = params?.[0];
        if (!p) return '';
        const d = p.data;
        return `${t('chart.mc.range', 'Rango EBITDA')}: ${fmtMoney(d.x0, true)} – ${fmtMoney(d.x1, true)}<br/>${t('ch.freq', 'Frecuencia')}: ${d.value} / ${fmtInt(nSim)}`;
      }
    },
    grid: { top: 44, right: 20, bottom: 42, left: 54 },
    xAxis: {
      type: 'category',
      name: t('ch.simEbitda', 'EBITDA Simulado ($)'),
      nameLocation: 'middle',
      nameGap: 25,
      data: cats,
      nameTextStyle: { color: pal.sub, fontSize: 10.5, fontFamily: pal.fontSans },
      axisLine: { lineStyle: { color: pal.grid } },
      axisLabel: { color: pal.sub, fontSize: 9.5, fontFamily: pal.fontMono, interval: Math.max(0, Math.floor(cats.length / 7)) }
    },
    yAxis: {
      type: 'value',
      name: t('ch.freq', 'Frecuencia'),
      splitLine: { lineStyle: { color: pal.grid } },
      nameTextStyle: { color: pal.sub, fontSize: 10.5, fontFamily: pal.fontSans },
      axisLabel: { color: pal.sub, fontSize: 10.5, fontFamily: pal.fontMono }
    },
    series: [
      {
        name: t('ch.histSeries', '{n} Trayectorias EBITDA', { n: fmtInt(nSim) }),
        type: 'bar',
        data: counts,
        barCategoryGap: '6%',
        itemStyle: {
          color: 'rgba(56, 189, 248, 0.65)',
          borderColor: pal.sky,
          borderWidth: 1,
          borderRadius: [2, 2, 0, 0]
        },
        markLine: {
          silent: true,
          symbol: 'none',
          data: [
            {
              xAxis: idxP05,
              lineStyle: { color: pal.rose, width: 2, type: 'dashed' },
              label: { show: true, position: 'end', formatter: `P5: ${fmtMoney(p05, true)}`, color: pal.rose, fontSize: 9.5, fontFamily: pal.fontMono }
            },
            {
              xAxis: idxP10,
              lineStyle: { color: pal.indigo, width: 1.8, type: 'dotted' },
              label: { show: true, position: 'insideEndTop', formatter: `P10: ${fmtMoney(p10 ?? p05, true)}`, color: pal.indigo, fontSize: 9.5, fontFamily: pal.fontMono }
            },
            {
              xAxis: idxP50,
              lineStyle: { color: pal.goldBright, width: 2.4 },
              label: { show: true, position: 'middle', formatter: `P50: ${fmtMoney(p50, true)}`, color: pal.goldBright, fontSize: 10, fontFamily: pal.fontMono }
            },
            {
              xAxis: idxP90,
              lineStyle: { color: pal.emerald, width: 2, type: 'dotted' },
              label: { show: true, position: 'end', formatter: `P90: ${fmtMoney(p90, true)}`, color: pal.emerald, fontSize: 9.5, fontFamily: pal.fontMono }
            }
          ]
        }
      }
    ]
  };
}
