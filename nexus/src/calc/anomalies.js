import { median } from './stats/basic.js';
import { quantile } from './stats/quantile.js';
import { tInv } from './stats/distributions.js';

export function zmad(vals) {
  if (!vals || vals.length === 0) return [];
  const med = median(vals);
  const absDevs = vals.map((v) => Math.abs(v - med));
  const mad = median(absDevs);
  const scale = 1.4826 * mad;
  if (scale === 0) return vals.map(() => 0);
  return vals.map((v) => (v - med) / scale);
}

export function computeZMadSeries(vals) {
  return zmad(vals);
}

export function iqrFlags(vals) {
  if (!vals || vals.length < 4) return (vals || []).map(() => false);
  const q1 = quantile(vals, 0.25);
  const q3 = quantile(vals, 0.75);
  const iqr = q3 - q1;
  const lo = q1 - 1.5 * iqr;
  const hi = q3 + 1.5 * iqr;
  return vals.map((v) => v < lo || v > hi);
}

export function gesd(vals, alpha = 0.05, maxRInput = null) {
  const n = Array.isArray(vals) ? vals.length : 0;
  const maxR = Math.min(n - 2, Math.max(1, maxRInput == null ? Math.floor(0.1 * n) : maxRInput));
  const outlierFlags = new Array(n).fill(false);

  if (n < 3 || maxR < 1) {
    return { outlierFlags, outliers: [], rStats: [], lambdas: [] };
  }

  const working = vals.map((v, idx) => ({ v, idx }));
  const steps = [];

  for (let i = 1; i <= maxR; i += 1) {
    const m = working.length; // equals n - i + 1
    let sum = 0;
    for (let k = 0; k < m; k += 1) sum += working[k].v;
    const mean = sum / m;
    let ss = 0;
    for (let k = 0; k < m; k += 1) {
      const d = working[k].v - mean;
      ss += d * d;
    }
    const sd = Math.sqrt(ss / Math.max(1, m - 1));
    if (!(sd > 0)) break;

    let bestPos = 0;
    let maxRatio = -1;
    for (let k = 0; k < m; k += 1) {
      const ratio = Math.abs(working[k].v - mean) / sd;
      if (ratio > maxRatio) {
        maxRatio = ratio;
        bestPos = k;
      }
    }

    const df = n - i - 1;
    if (df < 1) break;
    const p = 1 - alpha / (2 * (n - i + 1));
    const tCrit = tInv(p, df);
    const lambda = ((n - i) * tCrit) / Math.sqrt((df + tCrit * tCrit) * (n - i + 1));

    const removed = working.splice(bestPos, 1)[0];
    steps.push({ index: removed.idx, value: removed.v, R: maxRatio, lambda });
  }

  let numOutliers = 0;
  for (let k = 0; k < steps.length; k += 1) {
    if (steps[k].R > steps[k].lambda) {
      numOutliers = k + 1;
    }
  }

  const outliers = steps.slice(0, numOutliers);
  for (const out of outliers) {
    outlierFlags[out.index] = true;
  }

  return {
    outlierFlags,
    outliers,
    rStats: steps.map((s) => s.R),
    lambdas: steps.map((s) => s.lambda)
  };
}

export function explainDriver(table, indices, ym) {
  if (!table || !table.length || !ym) return null;
  const ymCode = table.revMaps.ym?.get(ym);
  if (ymCode === undefined) return null;

  const ymCodes = table.codes.ym;
  const unitCodes = table.codes.unit;
  const regCodes = table.codes.region;
  const revReal = table.cols.revReal;
  const revBudget = table.cols.revBudget;

  const unitGaps = new Map();
  const regGaps = new Map();
  let totalGap = 0;
  const len = indices ? indices.length : table.length;

  for (let k = 0; k < len; k += 1) {
    const i = indices ? indices[k] : k;
    if (ymCodes[i] !== ymCode) continue;
    const gap = revReal[i] - revBudget[i];
    totalGap += gap;
    const u = table.dicts.unit[unitCodes[i]] || 'N/A';
    const r = table.dicts.region[regCodes[i]] || 'N/A';
    unitGaps.set(u, (unitGaps.get(u) || 0) + gap);
    regGaps.set(r, (regGaps.get(r) || 0) + gap);
  }

  const pickMax = (map) => {
    let bestKey = 'N/A';
    let bestGap = 0;
    for (const [k, g] of map.entries()) {
      if (Math.abs(g) > Math.abs(bestGap)) {
        bestGap = g;
        bestKey = k;
      }
    }
    return { key: bestKey, gap: bestGap };
  };

  const topUnit = pickMax(unitGaps);
  const topRegion = pickMax(regGaps);
  const absDenom = Math.max(1e-6, Math.abs(totalGap));
  const unitSharePct = (Math.abs(topUnit.gap) / absDenom) * 100;
  const regionSharePct = (Math.abs(topRegion.gap) / absDenom) * 100;

  return {
    ym,
    totalGap,
    topUnit: topUnit.key,
    topUnitGap: topUnit.gap,
    topUnitSharePct: unitSharePct,
    topRegion: topRegion.key,
    topRegionGap: topRegion.gap,
    topRegionSharePct: regionSharePct,
    text: `${topUnit.key} (${unitSharePct.toFixed(0)}%) · ${topRegion.key} (${regionSharePct.toFixed(0)}%)`
  };
}

export function detectSeriesAnomalies({ xHist, residuals, table, indices, zThresh = 3.0 }) {
  const zScores = zmad(residuals);
  const iqr = iqrFlags(residuals);
  const esd = gesd(residuals, 0.05);

  const items = [];
  for (let i = 0; i < zScores.length; i += 1) {
    const isZ = Math.abs(zScores[i]) > zThresh;
    const isIqr = iqr[i];
    const isEsd = esd.outlierFlags[i];
    if (isZ || isIqr || isEsd) {
      const driver = explainDriver(table, indices, xHist[i]);
      items.push({
        index: i,
        ym: xHist[i],
        resid: residuals[i],
        zMad: zScores[i],
        isZMad: isZ,
        isIqr,
        isEsd,
        driver
      });
    }
  }

  return {
    zScores,
    iqrFlags: iqr,
    gesd: esd,
    items,
    zMadCount: zScores.filter((z) => Math.abs(z) > zThresh).length
  };
}
