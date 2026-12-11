import { groupByColumnar } from '../data/columnar.js';

function calcSlice(rows) {
  if (!rows || rows.length === 0) {
    return { dso: 0, dio: 0, dpo: 0, ccc: 0, avgAr: 0, avgInv: 0, avgAp: 0 };
  }
  let sumAr = 0;
  let sumInv = 0;
  let sumAp = 0;
  let sumRev = 0;
  let sumCogs = 0;
  for (let i = 0; i < rows.length; i += 1) {
    const r = rows[i];
    sumAr += r.arBal || 0;
    sumInv += r.invBal || 0;
    sumAp += r.apBal || 0;
    sumRev += r.revReal || 0;
    sumCogs += r.cogsReal || 0;
  }
  const dso = sumRev > 0 ? (sumAr / sumRev) * 30 : 0;
  const dio = sumCogs > 0 ? (sumInv / sumCogs) * 30 : 0;
  const dpo = sumCogs > 0 ? (sumAp / sumCogs) * 30 : 0;
  const ccc = dso + dio - dpo;
  const n = rows.length;
  return {
    dso,
    dio,
    dpo,
    ccc,
    avgAr: sumAr / n,
    avgInv: sumInv / n,
    avgAp: sumAp / n
  };
}

export function computeWorkingCapital(table, indices) {
  const byMo = groupByColumnar(table, indices, 'ym').sort((a, b) => a.key.localeCompare(b.key));
  const nMonths = byMo.length;
  const full = calcSlice(byMo);

  let prior = null;
  let delta = null;
  if (nMonths >= 24) {
    const cur12 = calcSlice(byMo.slice(nMonths - 12));
    const prev12 = calcSlice(byMo.slice(nMonths - 24, nMonths - 12));
    prior = prev12;
    delta = {
      cur12,
      dso: cur12.dso - prev12.dso,
      dio: cur12.dio - prev12.dio,
      dpo: cur12.dpo - prev12.dpo,
      ccc: cur12.ccc - prev12.ccc
    };
  }

  return {
    dso: full.dso,
    dio: full.dio,
    dpo: full.dpo,
    ccc: full.ccc,
    avgAr: full.avgAr,
    avgInv: full.avgInv,
    avgAp: full.avgAp,
    prior,
    delta,
    nMonths
  };
}
