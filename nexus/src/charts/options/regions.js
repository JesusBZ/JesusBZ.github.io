import { esc, fmtMoney } from '../../core/format.js';
import { t } from '../../core/i18n.js';

export function buildRegionsOption(byReg, selectedRegion, pal) {
  const sorted = byReg.slice().sort((a, b) => b.revReal - a.revReal);
  const totalRegRev = sorted.reduce((acc, r) => acc + r.revReal, 0);

  return {
    aria: { enabled: true },
    backgroundColor: pal.plot,
    animationDuration: 250,
    animationDurationUpdate: 180,
    tooltip: {
      trigger: 'item',
      confine: true,
      backgroundColor: pal.card,
      borderColor: pal.gold,
      textStyle: { color: pal.text, fontFamily: pal.fontSans, fontSize: 12 },
      formatter(p) {
        return `<strong>${esc(p.name)}</strong><br/>${t('chart.regions.revLabel', 'Ingresos')}: ${fmtMoney(p.value)} (${p.percent}%)`;
      }
    },
    legend: {
      orient: 'vertical',
      left: '56%',
      top: 'middle',
      textStyle: { color: pal.text, fontFamily: pal.fontSans, fontSize: 11 }
    },
    title: {
      text: fmtMoney(totalRegRev, true),
      subtext: t('chart.regions.revLabel', 'Ingresos'),
      left: '27.5%',
      top: '42%',
      textAlign: 'center',
      textStyle: { color: pal.text, fontSize: 15, fontWeight: 700, fontFamily: pal.fontMono },
      subtextStyle: { color: pal.muted, fontSize: 11, fontFamily: pal.fontSans }
    },
    series: [
      {
        name: t('chart.regions.series', 'Distribución Regional'),
        type: 'pie',
        radius: ['56%', '84%'],
        center: ['28%', '50%'],
        avoidLabelOverlap: true,
        selectedMode: false,
        itemStyle: {
          borderColor: pal.paper,
          borderWidth: 2
        },
        label: {
          show: true,
          position: 'inside',
          color: '#ffffff',
          fontSize: 11,
          fontFamily: pal.fontMono,
          formatter: '{d}%'
        },
        data: sorted.map((r, i) => ({
          name: r.key,
          value: Math.round(r.revReal),
          itemStyle: {
            color: pal.donut[i % pal.donut.length],
            opacity: selectedRegion === 'ALL' || selectedRegion === r.key ? 1 : 0.42
          }
        }))
      }
    ]
  };
}
