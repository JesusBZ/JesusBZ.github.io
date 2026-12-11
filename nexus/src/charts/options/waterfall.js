import { esc, fmtMoney } from '../../core/format.js';
import { t } from '../../core/i18n.js';

function buildWaterfallSeriesData(items, pal, totalColor) {
  let cum = 0;
  const bases = [];
  const bars = [];

  for (const it of items) {
    const v = it.value;
    let base = 0;
    const h = Math.abs(v);
    let color = totalColor;
    let prefix = '';

    if (it.kind === 'absolute') {
      base = Math.min(0, v);
      cum = v;
      color = totalColor === pal.sky ? pal.sky : pal.goldBright;
    } else if (it.kind === 'total') {
      base = Math.min(0, v);
      cum = v;
      color = totalColor;
    } else {
      color = it.display >= 0 ? pal.emerald : pal.rose;
      if (it.display >= 0 && items.length <= 6) prefix = '+';
      if (v >= 0) {
        base = cum;
        cum += v;
      } else {
        cum += v;
        base = cum;
      }
    }

    bases.push(base);
    bars.push({
      value: h,
      rawDisplay: it.display,
      textLabel: prefix + fmtMoney(it.display, true),
      itemStyle: { color, borderRadius: [3, 3, 0, 0] }
    });
  }

  return { bases, bars };
}

export function makeWaterfallOption(items, pal, totalColor, maxYHint = null) {
  const { bases, bars } = buildWaterfallSeriesData(items, pal, totalColor);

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
        const bar = params.find((p) => p.seriesIndex === 1);
        if (!bar) return '';
        const lbl = bar.name.replace(/\n/g, ' ');
        return `<strong>${esc(lbl)}</strong><br/>${t('chart.wf.amountLabel', 'Monto')}: ${fmtMoney(bar.data.rawDisplay)}`;
      }
    },
    grid: { top: 40, right: 16, bottom: 52, left: 66 },
    xAxis: {
      type: 'category',
      data: items.map((i) => i.label),
      axisLine: { lineStyle: { color: pal.grid } },
      axisLabel: { color: pal.sub, fontSize: 10, interval: 'auto', hideOverlap: true, fontFamily: pal.fontSans }
    },
    yAxis: {
      type: 'value',
      splitNumber: 4,
      max: maxYHint || undefined,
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
        name: 'Base',
        type: 'bar',
        stack: 'wf',
        stackStrategy: 'all',
        silent: true,
        tooltip: { show: false },
        itemStyle: { color: 'transparent', borderColor: 'transparent' },
        emphasis: { disabled: true },
        data: bases
      },
      {
        name: t('chart.wf.amountSeries', 'Importe'),
        type: 'bar',
        stack: 'wf',
        stackStrategy: 'all',
        barMaxWidth: 42,
        labelLayout: { hideOverlap: true },
        label: {
          show: true,
          position: 'top',
          color: pal.text,
          fontSize: 10,
          fontFamily: pal.fontMono,
          formatter: (p) => p.data.textLabel
        },
        data: bars
      }
    ]
  };
}

export function buildPnlWaterfallOption(waterfallItems, revGross, pal) {
  return makeWaterfallOption(waterfallItems, pal, pal.sky, Math.round(revGross * 1.18));
}

export function buildEbitdaBridgeOption(bridgeItems, bridgeMax, pal) {
  return makeWaterfallOption(bridgeItems, pal, pal.goldBright, Math.round(Math.max(10, bridgeMax)));
}
