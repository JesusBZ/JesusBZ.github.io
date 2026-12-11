import { parseLocaleNumber } from './numbers.js';

const DATE_RX = /^(\d{4})[-/](\d{1,2})(?:[-/]\d{1,2})?$/;

function clamp(lo, hi, v) {
  return Math.max(lo, Math.min(hi, v));
}

function round1(v) {
  return Math.round(v * 10) / 10;
}

function isValidDateString(raw) {
  const s = String(raw ?? '').trim();
  if (!s) return false;
  const m = s.match(DATE_RX);
  if (!m) return false;
  const yr = parseInt(m[1], 10);
  const mo = parseInt(m[2], 10);
  return yr >= 1900 && yr <= 2100 && mo >= 1 && mo <= 12;
}

function quantileFromSorted(sorted, p) {
  const n = sorted.length;
  if (n === 0) return 0;
  if (n === 1) return sorted[0];
  const pos = clamp(0, 1, p) * (n - 1);
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  const frac = pos - lo;
  return sorted[lo] * (1 - frac) + sorted[hi] * frac;
}

export function inferColumnTypes(headers, rows, isArrayRows = false, decimalMode = 'auto', sampleLimit = 400) {
  const safeHeaders = Array.isArray(headers) ? headers : [];
  const safeRows = Array.isArray(rows) ? rows : [];
  const sampleSize = Math.min(safeRows.length, Math.max(1, sampleLimit));
  const out = [];

  for (let colIdx = 0; colIdx < safeHeaders.length; colIdx += 1) {
    const name = String(safeHeaders[colIdx]);
    let nonEmpty = 0;
    let dateHits = 0;
    let numHits = 0;
    let textHits = 0;

    for (let r = 0; r < sampleSize && r < safeRows.length; r += 1) {
      const row = safeRows[r];
      if (!row) continue;
      const raw = isArrayRows ? row[colIdx] : row[name];
      if (raw === undefined || raw === null) continue;
      const trimmed = typeof raw === 'string' ? raw.trim() : String(raw).trim();
      if (!trimmed) continue;

      nonEmpty += 1;
      if (typeof raw !== 'number' && isValidDateString(trimmed)) {
        dateHits += 1;
      } else if ((typeof raw === 'number' && Number.isFinite(raw)) || Number.isFinite(parseLocaleNumber(raw, decimalMode))) {
        numHits += 1;
      } else {
        textHits += 1;
      }
    }

    let inferredType = 'empty';
    let typeConfidence = 0;
    if (nonEmpty > 0) {
      if (dateHits / nonEmpty >= 0.75) {
        inferredType = 'date_ym';
        typeConfidence = dateHits / nonEmpty;
      } else if (numHits / nonEmpty >= 0.75) {
        inferredType = 'numeric';
        typeConfidence = numHits / nonEmpty;
      } else {
        inferredType = 'categorical';
        typeConfidence = textHits / nonEmpty;
      }
    }

    out.push({
      name,
      inferredType,
      nonEmpty,
      sampleSize: Math.min(safeRows.length, sampleLimit),
      typeConfidence: Math.round(typeConfidence * 1000) / 1000
    });
  }

  return out;
}

export function detectOutliers(values) {
  const nRaw = values?.length || 0;
  if (nRaw === 0) {
    return {
      median: 0,
      q1: 0,
      q3: 0,
      iqr: 0,
      mad: 0,
      zMadCount: 0,
      iqrCount: 0,
      negativeCount: 0,
      topSamples: []
    };
  }

  const validBuf = new Float64Array(nRaw);
  let m = 0;
  for (let i = 0; i < nRaw; i += 1) {
    const v = Number(values[i]);
    if (Number.isFinite(v)) {
      validBuf[m] = v;
      m += 1;
    }
  }

  if (m === 0) {
    return {
      median: 0,
      q1: 0,
      q3: 0,
      iqr: 0,
      mad: 0,
      zMadCount: 0,
      iqrCount: 0,
      negativeCount: 0,
      topSamples: []
    };
  }

  const sorted = validBuf.subarray(0, m).slice().sort();
  const median = quantileFromSorted(sorted, 0.5);
  const q1 = quantileFromSorted(sorted, 0.25);
  const q3 = quantileFromSorted(sorted, 0.75);
  const iqr = q3 - q1;

  const devs = new Float64Array(m);
  for (let i = 0; i < m; i += 1) {
    devs[i] = Math.abs(sorted[i] - median);
  }
  devs.sort();
  const mad = quantileFromSorted(devs, 0.5);

  const loIqr = q1 - 1.5 * iqr;
  const hiIqr = q3 + 1.5 * iqr;
  const zConst = 0.6744897501960817;

  let zMadCount = 0;
  let iqrCount = 0;
  let negativeCount = 0;
  const candidates = [];

  for (let i = 0; i < nRaw; i += 1) {
    const v = Number(values[i]);
    if (!Number.isFinite(v)) continue;
    if (v < 0) negativeCount += 1;
    if (iqr > 0 && (v < loIqr || v > hiIqr)) iqrCount += 1;
    if (mad > 0) {
      const zMad = (zConst * Math.abs(v - median)) / mad;
      if (zMad > 3.5) {
        zMadCount += 1;
        candidates.push({ idx: i, value: v, zMad: Math.round(zMad * 100) / 100 });
      }
    }
  }

  candidates.sort((a, b) => b.zMad - a.zMad);

  return {
    median,
    q1,
    q3,
    iqr,
    mad,
    zMadCount,
    iqrCount,
    negativeCount,
    topSamples: candidates.slice(0, 5)
  };
}

export function computeDataQualityScore({
  totalRows = 0,
  validRows = 0,
  duplicates = 0,
  nullsByField = {},
  typeErrorsByField = {},
  schemaWarnings = [],
  mappedSlots = {},
  outliers = {},
  reconciliation = {}
} = {}) {
  if (validRows <= 0 || totalRows <= 0) {
    return {
      score: 0,
      tier: 'risk',
      breakdown: { completeness: 0, schema: 0, consistency: 0, reconciliation: 0 }
    };
  }

  // 1. Completitud (máx 35 pts)
  const validRate = clamp(0, 1, validRows / Math.max(1, totalRows));
  const optSlots = ['budget', 'cost', 'opex', 'ebitda', 'qty'].filter((k) => Boolean(mappedSlots[k]));
  let optNullRate = 0;
  if (optSlots.length > 0) {
    let sumRate = 0;
    for (const slot of optSlots) {
      sumRate += Math.min(1, (nullsByField[slot] || 0) / Math.max(1, validRows));
    }
    optNullRate = sumRate / optSlots.length;
  }
  const completeness = clamp(0, 35, 35 * validRate * (1 - 0.25 * optNullRate));

  // 2. Esquema y tipos (máx 20 pts)
  const slotBools = [
    Boolean(mappedSlots.unit),
    Boolean(mappedSlots.region),
    Boolean(mappedSlots.budget),
    Boolean(mappedSlots.cost || mappedSlots.ebitda),
    Boolean(mappedSlots.qty)
  ];
  const optMappedCount = slotBools.filter(Boolean).length;
  const totalTypeErrors = Object.values(typeErrorsByField || {}).reduce((s, n) => s + (Number(n) || 0), 0);
  const typePenalty = 20 * Math.min(1, totalTypeErrors / Math.max(1, totalRows));
  const warnPenalty = 3 * (Array.isArray(schemaWarnings) ? schemaWarnings.length : 0);
  const schema = clamp(0, 20, 12 + Math.min(8, 1.6 * optMappedCount) - typePenalty - warnPenalty);

  // 3. Unicidad y atípicos (máx 20 pts)
  const dupPenalty = 12 * Math.min(1, ((duplicates || 0) / validRows) * 2);
  const anomTotal = (outliers?.zMadCount || 0) + (outliers?.negativeCount || 0);
  const outPenalty = 8 * Math.min(1, (anomTotal / validRows) * 2.5);
  const consistency = clamp(0, 20, 20 - dupPenalty - outPenalty);

  // 4. Reconciliación contable (máx 25 pts)
  let reconciliationPts = 15;
  if (reconciliation?.mode === 'explicit' && reconciliation.checkedRows > 0) {
    reconciliationPts = 25 * clamp(0, 1, (reconciliation.passedRows || 0) / reconciliation.checkedRows);
  } else if (mappedSlots.cost) {
    reconciliationPts = 20;
  }
  reconciliationPts = clamp(0, 25, reconciliationPts);

  const score = Math.round(clamp(0, 100, completeness + schema + consistency + reconciliationPts));
  const tier = score >= 85 ? 'good' : (score >= 65 ? 'warn' : 'risk');

  return {
    score,
    tier,
    breakdown: {
      completeness: round1(completeness),
      schema: round1(schema),
      consistency: round1(consistency),
      reconciliation: round1(reconciliationPts)
    }
  };
}
