import { budgetFcf } from './periods.js';

function relDiff(cur, prior) {
  if (cur === null || prior === null || !(Math.abs(prior) > 1e-9)) return null;
  return (cur - prior) / Math.abs(prior);
}

function sumField(rows, field) {
  let s = 0;
  for (let i = 0; i < rows.length; i += 1) s += rows[i][field] || 0;
  return s;
}

function sumBudgetFcf(rows) {
  let s = 0;
  for (let i = 0; i < rows.length; i += 1) s += budgetFcf(rows[i]);
  return s;
}

function resolveStatus(val, greenFrac, amberFrac) {
  if (val === null || !Number.isFinite(val)) return 'warn';
  if (val >= greenFrac) return 'good';
  if (val >= amberFrac) return 'warn';
  return 'bad';
}

function statusKey(status) {
  if (status === 'good') return 'kpi.statusGood';
  if (status === 'bad') return 'kpi.statusBad';
  return 'kpi.statusWarn';
}

export function computeKpiCards({
  byMonth = [],
  byMonthNoTime = [],
  agg = {},
  zSeries = [],
  zThresh = 3.0,
  thresholds = { green: 0, amber: -3 }
} = {}) {
  const gFrac = (Number(thresholds?.green ?? 0)) / 100;
  const aFrac = (Number(thresholds?.amber ?? -3)) / 100;

  const n = byMonth.length;
  let priorSlice = null;
  if (n > 0 && byMonthNoTime.length >= n * 2) {
    const m0 = byMonth[0].key;
    const pos = byMonthNoTime.findIndex((m) => m.key === m0);
    if (pos >= n) {
      priorSlice = byMonthNoTime.slice(pos - n, pos);
    }
  }

  const curRev = sumField(byMonth, 'revReal');
  const curRevBgt = sumField(byMonth, 'revBudget');
  const curEb = sumField(byMonth, 'ebitdaReal');
  const curFcf = sumField(byMonth, 'fcfReal');
  const curQty = sumField(byMonth, 'qty');

  const priorRev = priorSlice ? sumField(priorSlice, 'revReal') : null;
  const priorRevBgt = priorSlice ? sumField(priorSlice, 'revBudget') : null;
  const priorEb = priorSlice ? sumField(priorSlice, 'ebitdaReal') : null;
  const priorFcf = priorSlice ? sumField(priorSlice, 'fcfReal') : null;
  const priorQty = priorSlice ? sumField(priorSlice, 'qty') : null;

  const curAtt = curRevBgt > 0 ? curRev / curRevBgt : null;
  const priorAtt = priorRevBgt && priorRevBgt > 0 ? priorRev / priorRevBgt : null;

  let outliers = 0;
  for (let i = 0; i < zSeries.length; i += 1) {
    if (Math.abs(zSeries[i]) > zThresh) outliers += 1;
  }
  const pctInControl = n > 0 ? (n - outliers) / n : 1;

  const totalBgtFcf = sumBudgetFcf(byMonth);

  const buildCard = (id, value, spark, deltaPrev, deltaBudget, customStatus = null) => {
    const status = customStatus || resolveStatus(deltaBudget !== null ? deltaBudget : deltaPrev, gFrac, aFrac);
    return {
      id,
      value,
      spark,
      deltaPrev,
      deltaBudget,
      status,
      statusLabelKey: statusKey(status)
    };
  };

  return {
    rev: buildCard(
      'rev',
      agg.revReal || 0,
      byMonth.map((m) => m.revReal || 0),
      relDiff(curRev, priorRev),
      agg.revBudget > 0 ? relDiff(agg.revReal || 0, agg.revBudget) : null
    ),
    ebitda: buildCard(
      'ebitda',
      agg.ebitdaReal || 0,
      byMonth.map((m) => m.ebitdaReal || 0),
      relDiff(curEb, priorEb),
      Math.abs(agg.ebitdaBudget || 0) > 1e-9 ? relDiff(agg.ebitdaReal || 0, agg.ebitdaBudget) : null
    ),
    fcf: buildCard(
      'fcf',
      agg.fcfReal || 0,
      byMonth.map((m) => m.fcfReal || 0),
      relDiff(curFcf, priorFcf),
      Math.abs(totalBgtFcf) > 1e-9 ? relDiff(agg.fcfReal || 0, totalBgtFcf) : null
    ),
    att: buildCard(
      'att',
      agg.attainment || 0,
      byMonth.map((m) => (m.revBudget > 0 ? m.revReal / m.revBudget : 0)),
      relDiff(curAtt, priorAtt),
      agg.revBudget > 0 ? (agg.attainment || 0) - 1 : null
    ),
    qty: buildCard(
      'qty',
      agg.qty || 0,
      byMonth.map((m) => m.qty || 0),
      relDiff(curQty, priorQty),
      agg.qtyBgt > 0 ? relDiff(agg.qty || 0, agg.qtyBgt) : null
    ),
    health: buildCard(
      'health',
      pctInControl,
      n > 0 ? byMonth.map((_, i) => (Math.abs(zSeries[i] || 0) > zThresh ? 0 : 1)) : [],
      null,
      null,
      pctInControl >= 0.95 ? 'good' : (pctInControl >= 0.90 ? 'warn' : 'bad')
    )
  };
}
