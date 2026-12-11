import { filterIndices, groupByColumnar } from '../data/columnar.js';

function shiftYm(ymStr, deltaMonths) {
  const [yStr, mStr] = ymStr.split('-');
  const y = parseInt(yStr, 10);
  const m = parseInt(mStr, 10);
  const total = y * 12 + (m - 1) + deltaMonths;
  const ny = Math.floor(total / 12);
  const nm = ((total % 12) + 12) % 12 + 1;
  return `${ny}-${nm < 10 ? '0' + nm : nm}`;
}

function getWindowYms(refYm, calendar) {
  const [yStr, mStr] = refYm.split('-');
  const y = parseInt(yStr, 10);
  const m = parseInt(mStr, 10);

  let posInYear;
  let posInQuarter;
  if (calendar === 'calendar') {
    posInYear = m; // 1..12
    posInQuarter = ((m - 1) % 3) + 1; // 1..3
  } else {
    // Fiscal WMT: Feb=1 .. Jan=12
    posInYear = ((m + 10) % 12) + 1;
    posInQuarter = ((posInYear - 1) % 3) + 1;
  }

  const rangeYms = (endYm, count) => {
    const out = [];
    for (let i = count - 1; i >= 0; i -= 1) {
      out.push(shiftYm(endYm, -i));
    }
    return out;
  };

  const refPrevYr = shiftYm(refYm, -12);
  return {
    posInYear,
    posInQuarter,
    curMonth: [refYm],
    prevMonth: [shiftYm(refYm, -1)],
    yoyMonth: [refPrevYr],
    qtd: rangeYms(refYm, posInQuarter),
    qtdPrior: rangeYms(refPrevYr, posInQuarter),
    ytd: rangeYms(refYm, posInYear),
    ytdPrior: rangeYms(refPrevYr, posInYear),
    ltm: rangeYms(refYm, 12),
    ltmPrior: rangeYms(refPrevYr, 12)
  };
}

export function budgetFcf(m) {
  return m.ebitdaBudget - (Math.max(0, m.ebitdaBudget * 0.24) + m.revBudget * 0.026);
}

function sumWindowMetric(ymList, ymMap, metricId, isBudget = false) {
  let total = 0;
  for (let i = 0; i < ymList.length; i += 1) {
    const row = ymMap.get(ymList[i]);
    if (!row) return null;
    if (isBudget) {
      if (metricId === 'revReal') total += row.revBudget;
      else if (metricId === 'ebitdaReal') total += row.ebitdaBudget;
      else if (metricId === 'fcfReal') total += budgetFcf(row);
      else if (metricId === 'qty') total += row.qtyBgt;
    } else {
      total += row[metricId];
    }
  }
  return total;
}

function pctDelta(cur, prior) {
  if (cur === null || prior === null || !(Math.abs(prior) > 1e-9)) return null;
  if (prior <= 0) return null;
  return (cur - prior) / prior;
}

export function computeComparatives(table, indicesNoTime, filters = {}, calendar = 'fiscal', forecastFn = null) {
  const byMoAll = groupByColumnar(table, indicesNoTime, 'ym').sort((a, b) => a.key.localeCompare(b.key));
  if (byMoAll.length === 0) return { refYm: null, rows: [] };

  const ymMap = new Map(byMoAll.map((m) => [m.key, m]));
  const activeIndices = filterIndices(table, filters, null, { calendar });
  const activeMo = groupByColumnar(table, activeIndices, 'ym').sort((a, b) => a.key.localeCompare(b.key));
  const refYm = activeMo.length > 0 ? activeMo[activeMo.length - 1].key : byMoAll[byMoAll.length - 1].key;

  const w = getWindowYms(refYm, calendar);
  const ytdStartYm = w.ytd[0];
  const preYtdSeries = byMoAll.filter((m) => m.key < ytdStartYm);

  const metrics = [
    { id: 'revReal', label: 'Ingresos Netos ($)', isQty: false },
    { id: 'ebitdaReal', label: 'EBITDA Operativo ($)', isQty: false },
    { id: 'fcfReal', label: 'Flujo de Caja Libre ($)', isQty: false },
    { id: 'qty', label: 'Volumen (Q)', isQty: true }
  ];

  const rows = metrics.map((m) => {
    const curMes = sumWindowMetric(w.curMonth, ymMap, m.id, false);
    const prevMes = sumWindowMetric(w.prevMonth, ymMap, m.id, false);
    const yoyMes = sumWindowMetric(w.yoyMonth, ymMap, m.id, false);
    const qtd = sumWindowMetric(w.qtd, ymMap, m.id, false);
    const qtdPrior = sumWindowMetric(w.qtdPrior, ymMap, m.id, false);
    const ytd = sumWindowMetric(w.ytd, ymMap, m.id, false);
    const ytdPrior = sumWindowMetric(w.ytdPrior, ymMap, m.id, false);
    const ltm = sumWindowMetric(w.ltm, ymMap, m.id, false);
    const ltmPrior = sumWindowMetric(w.ltmPrior, ymMap, m.id, false);
    const pptoYtd = sumWindowMetric(w.ytd, ymMap, m.id, true);

    let forecastYtd = null;
    if ((m.id === 'revReal' || m.id === 'ebitdaReal') && typeof forecastFn === 'function' && preYtdSeries.length >= 24) {
      const yTrain = preYtdSeries.map((pt) => pt[m.id]);
      const preds = forecastFn(yTrain, w.ytd.length);
      if (Array.isArray(preds) && preds.length === w.ytd.length) {
        let fSum = 0;
        for (let i = 0; i < preds.length; i += 1) fSum += preds[i];
        forecastYtd = fSum;
      }
    }

    return {
      id: m.id,
      label: m.label,
      isQty: m.isQty,
      mes: curMes,
      momPct: pctDelta(curMes, prevMes),
      yoyPct: pctDelta(curMes, yoyMes),
      qtd,
      qtdYoyPct: pctDelta(qtd, qtdPrior),
      ytd,
      ytdYoyPct: pctDelta(ytd, ytdPrior),
      ltm,
      ltmYoyPct: pctDelta(ltm, ltmPrior),
      pptoYtd,
      forecastYtd,
      realVsPptoPct: pctDelta(ytd, pptoYtd),
      realVsForecastPct: pctDelta(ytd, forecastYtd)
    };
  });

  return { refYm, calendar, rows };
}
