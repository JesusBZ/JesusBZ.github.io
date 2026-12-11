import { t } from '../core/i18n.js';

export function computeDcf(baseAgg, nMonths, params = {}) {
  const waccPct = params.wacc ?? 7.5;
  const taxPct = params.tax ?? 24;
  const capexPctIn = params.capex ?? 2.6;
  const daPctIn = params.da ?? 2.2;
  const g5Pct = params.g5 ?? 4;
  const gTermPct = params.gTerm ?? 2;
  const nwcDays = Number(params.nwcDays) || 0;

  const wacc = Number(waccPct) / 100;
  const taxRate = Number(taxPct) / 100;
  const capexPct = Number(capexPctIn) / 100;
  const daPct = Number(daPctIn) / 100;
  const g5 = Number(g5Pct) / 100;
  const gTerm = Number(gTermPct) / 100;

  if (!(wacc > 0) || gTerm >= wacc) {
    return {
      invalid: true,
      warning: t('val.gTermWarn', 'g∞ debe ser menor que WACC'),
      years: [],
      sumPvFcf: 0,
      tv: 0,
      pvTv: 0,
      ev: 0,
      tvShare: 0
    };
  }

  const months = Math.max(1, Number(nMonths) || 12);
  const revBase = Number(baseAgg?.revReal) || 0;
  const ebitdaBase = Number(baseAgg?.ebitdaReal) || 0;
  const annualRev = revBase * (12 / months);
  const margin = revBase > 0 ? ebitdaBase / revBase : 0;

  const years = [];
  let revPrev = annualRev;
  let sumPvFcf = 0;

  for (let t = 1; t <= 5; t += 1) {
    const rev = annualRev * Math.pow(1 + g5, t);
    const ebitda = rev * margin;
    const da = daPct * rev;
    const ebit = ebitda - da;
    const nopat = ebit > 0 ? ebit * (1 - taxRate) : ebit;
    const deltaNwc = (nwcDays / 365) * (rev - revPrev);
    const fcf = nopat + da - capexPct * rev - deltaNwc;
    const pv = fcf / Math.pow(1 + wacc, t);

    years.push({ year: t, rev, ebitda, da, ebit, nopat, deltaNwc, fcf, pv });
    sumPvFcf += pv;
    revPrev = rev;
  }

  const fcf5 = years[4].fcf;
  const tv = (fcf5 * (1 + gTerm)) / (wacc - gTerm);
  const pvTv = tv / Math.pow(1 + wacc, 5);
  const ev = sumPvFcf + pvTv;
  const tvShare = ev !== 0 ? pvTv / ev : 0;

  return {
    invalid: false,
    annualRev,
    margin,
    wacc,
    g5,
    gTerm,
    nwcDays,
    years,
    sumPvFcf,
    tv,
    pvTv,
    ev,
    tvShare
  };
}
