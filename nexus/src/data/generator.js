import { createRng, randNorm } from '../core/rng.js';
import { DEFAULT_SEED } from '../core/version.js';
import { DATASETS_META, DEFAULT_REGIONS, DEFAULT_SEGMENTS, MONTHS_SHORT } from './datasets-meta.js';

export function buildDatasetRows(datasetKey = 'WALMART_WMT', seed = DEFAULT_SEED) {
  const meta = DATASETS_META[datasetKey] || DATASETS_META.WALMART_WMT;
  const activeRegions = meta.regions || DEFAULT_REGIONS;
  const activeSegments = meta.segments || DEFAULT_SEGMENTS;
  const rng = createRng(seed);
  const rows = [];
  const years = [2024, 2025, 2026];

  const shockIdxPos = 14 + Math.floor(rng() * 10);
  const shockIdxNeg = 24 + Math.floor(rng() * 10);

  for (let yi = 0; yi < years.length; yi += 1) {
    const yr = years[yi];
    for (let m = 0; m < 12; m += 1) {
      const t = yi * 12 + m;
      const qtr = 'Q' + (Math.floor(m / 3) + 1);
      const ym = yr + '-' + (m + 1 < 10 ? '0' + (m + 1) : (m + 1));

      for (let ui = 0; ui < meta.units.length; ui += 1) {
        const u = meta.units[ui];
        const trend = Math.pow(1 + u.growth, t);
        const seas = u.seas[m];

        for (let ri = 0; ri < activeRegions.length; ri += 1) {
          const reg = activeRegions[ri];
          for (let si = 0; si < activeSegments.length; si += 1) {
            const seg = activeSegments[si];
            const share = reg.weight * seg.weight;

            const bgtNoise = 1 + 0.02 * randNorm(rng);
            const qBgt = Math.max(1, Math.round(u.baseQ * share * trend * seas * bgtNoise));
            const pBgt = u.price * Math.pow(1.002, t) * (1 + (si === 0 ? 0.06 : si === 2 ? -0.07 : 0));
            const revBgt = qBgt * pBgt;

            let execShock = 1 + 0.05 * randNorm(rng);
            if (t === shockIdxPos && ui === 0) execShock *= 1.24;
            if (t === shockIdxNeg && ui === 1) execShock *= 0.80;

            const discPct = Math.max(0.01, Math.min(0.14, 0.042 + 0.018 * randNorm(rng) - (execShock - 1) * 0.10));
            const qReal = Math.max(1, Math.round(qBgt * execShock));
            const pGross = pBgt * (1 + 0.02 * randNorm(rng));
            const pNet = pGross * (1 - discPct);

            const revGross = qReal * pGross;
            const discountAmt = revGross - (qReal * pNet);
            const revReal = qReal * pNet;

            const cogsRateBgt = Math.max(0.12, u.cogsPct - seg.marginBonus * 0.5);
            const cogsRateReal = Math.max(0.12, cogsRateBgt * (1 + 0.018 * randNorm(rng)));
            const cogsBgt = revBgt * cogsRateBgt;
            const cogsReal = revReal * cogsRateReal;

            const mktSpend = revReal * (0.024 + 0.006 * Math.abs(randNorm(rng)));
            const opexBgt = revBgt * u.opexPct;
            const opexReal = revBgt * u.opexPct * 0.55 + revReal * u.opexPct * 0.45 * (1 + 0.025 * randNorm(rng));

            const ebitdaBgt = revBgt - cogsBgt - opexBgt;
            const ebitdaReal = revReal - cogsReal - opexReal;

            const taxCapex = Math.max(0, ebitdaReal * 0.24) + revReal * 0.026;
            const fcfReal = ebitdaReal - taxCapex;

            rows.push({
              year: String(yr),
              quarter: qtr,
              monthIdx: m,
              ym,
              monthShort: MONTHS_SHORT[m] + ' ' + String(yr).slice(2),
              unit: u.name,
              region: reg.name,
              segment: seg.name,
              qty: qReal,
              qtyBgt: qBgt,
              price: pNet,
              priceBgt: pBgt,
              discPct,
              discountAmt,
              revGross,
              mktSpend,
              revReal,
              revBudget: revBgt,
              cogsReal,
              cogsBudget: cogsBgt,
              opexReal,
              opexBudget: opexBgt,
              ebitdaReal,
              ebitdaBudget: ebitdaBgt,
              taxCapex,
              fcfReal
            });
          }
        }
      }
    }
  }
  return rows;
}
