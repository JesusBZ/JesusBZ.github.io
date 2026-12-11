const NUM_COLS = [
  'qty', 'qtyBgt', 'price', 'priceBgt', 'discPct', 'discountAmt', 'revGross', 'mktSpend',
  'revReal', 'revBudget', 'cogsReal', 'cogsBudget', 'opexReal', 'opexBudget',
  'ebitdaReal', 'ebitdaBudget', 'taxCapex', 'fcfReal',
  'revGrossBudget', 'discountBudget', 'mktBudget', 'sgaBudget', 'arBal', 'invBal', 'apBal'
];

const CAT_COLS = ['year', 'quarter', 'calYear', 'calQuarter', 'ym', 'monthShort', 'unit', 'region', 'segment'];

function createDictEncoder() {
  const map = new Map();
  const list = [];
  return {
    encode(val) {
      const k = val == null || val === '' ? 'N/A' : String(val);
      let idx = map.get(k);
      if (idx === undefined) {
        idx = list.length;
        map.set(k, idx);
        list.push(k);
      }
      return idx;
    },
    list
  };
}

export function createEmptyColumnar() {
  const codes = {};
  const dicts = {};
  const revMaps = {};
  for (const c of CAT_COLS) {
    codes[c] = new Uint32Array(0);
    dicts[c] = [];
    revMaps[c] = new Map();
  }
  const cols = {};
  for (const c of NUM_COLS) {
    cols[c] = new Float64Array(0);
  }
  return {
    length: 0,
    monthIdx: new Uint8Array(0),
    fiscalMonth: new Uint8Array(0),
    codes,
    dicts,
    revMaps,
    cols
  };
}

export function toColumnar(rows) {
  const n = Array.isArray(rows) ? rows.length : 0;
  if (n === 0) return createEmptyColumnar();

  const encoders = {};
  const codes = {};
  for (const c of CAT_COLS) {
    encoders[c] = createDictEncoder();
    codes[c] = new Uint32Array(n);
  }
  const monthIdx = new Uint8Array(n);
  const fiscalMonth = new Uint8Array(n);
  const cols = {};
  for (const c of NUM_COLS) {
    cols[c] = new Float64Array(n);
  }

  for (let i = 0; i < n; i += 1) {
    const r = rows[i];
    monthIdx[i] = (r.monthIdx || 0) & 0xff;
    fiscalMonth[i] = (r.fiscalMonth || 0) & 0xff;
    codes.year[i] = encoders.year.encode(r.year);
    codes.quarter[i] = encoders.quarter.encode(r.quarter);
    codes.calYear[i] = encoders.calYear.encode(r.calYear || r.year);
    codes.calQuarter[i] = encoders.calQuarter.encode(r.calQuarter || r.quarter);
    codes.ym[i] = encoders.ym.encode(r.ym);
    codes.monthShort[i] = encoders.monthShort.encode(r.monthShort);
    codes.unit[i] = encoders.unit.encode(r.unit);
    codes.region[i] = encoders.region.encode(r.region);
    codes.segment[i] = encoders.segment.encode(r.segment);

    for (let j = 0; j < NUM_COLS.length; j += 1) {
      const k = NUM_COLS[j];
      cols[k][i] = Number(r[k]) || 0;
    }
  }

  const dicts = {};
  const revMaps = {};
  for (const c of CAT_COLS) {
    dicts[c] = encoders[c].list;
    const m = new Map();
    for (let idx = 0; idx < dicts[c].length; idx += 1) {
      m.set(dicts[c][idx], idx);
    }
    revMaps[c] = m;
  }

  return { length: n, monthIdx, fiscalMonth, codes, dicts, revMaps, cols };
}

export function serializeColumnar(table) {
  return {
    length: table.length,
    monthIdx: table.monthIdx,
    fiscalMonth: table.fiscalMonth,
    codes: table.codes,
    dicts: table.dicts,
    cols: table.cols
  };
}

export function hydrateColumnar(payload) {
  if (!payload || !payload.length) return createEmptyColumnar();
  const revMaps = {};
  for (const c of CAT_COLS) {
    const m = new Map();
    const list = payload.dicts[c] || [];
    for (let i = 0; i < list.length; i += 1) {
      m.set(list[i], i);
    }
    revMaps[c] = m;
  }
  return {
    length: payload.length,
    monthIdx: payload.monthIdx,
    fiscalMonth: payload.fiscalMonth || new Uint8Array(payload.length),
    codes: payload.codes,
    dicts: payload.dicts,
    revMaps,
    cols: payload.cols
  };
}

const allIndicesCache = new WeakMap();
let scratchFilterBuf = new Int32Array(0);

export function getAllIndices(table) {
  if (!table || !table.length) return new Int32Array(0);
  let cached = allIndicesCache.get(table);
  if (cached) return cached;
  const n = table.length;
  cached = new Int32Array(n);
  for (let i = 0; i < n; i += 1) cached[i] = i;
  allIndicesCache.set(table, cached);
  return cached;
}

export function filterIndices(table, filters = {}, ignoreKey = null, opts = { calendar: 'fiscal' }) {
  const n = table ? table.length : 0;
  if (n === 0) return new Int32Array(0);

  const isCal = (opts?.calendar || 'fiscal') === 'calendar';
  const yCol = isCal ? 'calYear' : 'year';
  const qCol = isCal ? 'calQuarter' : 'quarter';

  const checkKey = (filterKey, colName = filterKey) => {
    if (ignoreKey === filterKey) return -1;
    const val = filters[filterKey];
    if (!val || val === 'ALL') return -1;
    const code = table.revMaps[colName]?.get(val);
    return code === undefined ? -2 : code;
  };

  const yCode = checkKey('year', yCol);
  const qCode = checkKey('quarter', qCol);
  const rCode = checkKey('region');
  const sCode = checkKey('segment');
  const uCode = checkKey('unit');

  if (yCode === -2 || qCode === -2 || rCode === -2 || sCode === -2 || uCode === -2) {
    return new Int32Array(0);
  }
  if (yCode === -1 && qCode === -1 && rCode === -1 && sCode === -1 && uCode === -1) {
    return getAllIndices(table);
  }

  if (scratchFilterBuf.length < n) {
    scratchFilterBuf = new Int32Array(n);
  }
  const out = scratchFilterBuf;
  let count = 0;
  const yc = table.codes[yCol];
  const qc = table.codes[qCol];
  const rc = table.codes.region;
  const sc = table.codes.segment;
  const uc = table.codes.unit;

  for (let i = 0; i < n; i += 1) {
    if (yCode !== -1 && yc[i] !== yCode) continue;
    if (qCode !== -1 && qc[i] !== qCode) continue;
    if (rCode !== -1 && rc[i] !== rCode) continue;
    if (sCode !== -1 && sc[i] !== sCode) continue;
    if (uCode !== -1 && uc[i] !== uCode) continue;
    out[count++] = i;
  }

  return out.slice(0, count);
}

function finalizeAgg(s) {
  s.grossReal = s.revReal - s.cogsReal;
  s.grossBudget = s.revBudget - s.cogsBudget;
  s.grossMargin = s.revReal > 0 ? s.grossReal / s.revReal : 0;
  s.ebitdaMargin = s.revReal > 0 ? s.ebitdaReal / s.revReal : 0;
  s.fcfMargin = s.revReal > 0 ? s.fcfReal / s.revReal : 0;
  s.attainment = s.revBudget > 0 ? s.revReal / s.revBudget : 0;
  s.avgPrice = s.qty > 0 ? s.revReal / s.qty : 0;
  s.avgPriceBgt = s.qtyBgt > 0 ? s.revBudget / s.qtyBgt : 0;
  return s;
}

export function createEmptyAgg() {
  return finalizeAgg({
    qty: 0, qtyBgt: 0, revGross: 0, discountAmt: 0, mktSpend: 0,
    revReal: 0, revBudget: 0, cogsReal: 0, cogsBudget: 0,
    opexReal: 0, opexBudget: 0, ebitdaReal: 0, ebitdaBudget: 0,
    taxCapex: 0, fcfReal: 0,
    revGrossBudget: 0, discountBudget: 0, mktBudget: 0, sgaBudget: 0,
    arBal: 0, invBal: 0, apBal: 0,
    n: 0
  });
}

export function aggregateColumnar(table, indices = null) {
  if (!table || table.length === 0) return createEmptyAgg();
  const len = indices ? indices.length : table.length;
  if (len === 0) return createEmptyAgg();

  let qty = 0, qtyBgt = 0, revGross = 0, discountAmt = 0, mktSpend = 0;
  let revReal = 0, revBudget = 0, cogsReal = 0, cogsBudget = 0;
  let opexReal = 0, opexBudget = 0, ebitdaReal = 0, ebitdaBudget = 0;
  let taxCapex = 0, fcfReal = 0;
  let revGrossBudget = 0, discountBudget = 0, mktBudget = 0, sgaBudget = 0;
  let arBal = 0, invBal = 0, apBal = 0;

  const c = table.cols;
  if (indices) {
    for (let k = 0; k < len; k += 1) {
      const i = indices[k];
      qty += c.qty[i];
      qtyBgt += c.qtyBgt[i];
      revGross += c.revGross[i];
      discountAmt += c.discountAmt[i];
      mktSpend += c.mktSpend[i];
      revReal += c.revReal[i];
      revBudget += c.revBudget[i];
      cogsReal += c.cogsReal[i];
      cogsBudget += c.cogsBudget[i];
      opexReal += c.opexReal[i];
      opexBudget += c.opexBudget[i];
      ebitdaReal += c.ebitdaReal[i];
      ebitdaBudget += c.ebitdaBudget[i];
      taxCapex += c.taxCapex[i];
      fcfReal += c.fcfReal[i];
      revGrossBudget += c.revGrossBudget[i];
      discountBudget += c.discountBudget[i];
      mktBudget += c.mktBudget[i];
      sgaBudget += c.sgaBudget[i];
      arBal += c.arBal[i];
      invBal += c.invBal[i];
      apBal += c.apBal[i];
    }
  } else {
    for (let i = 0; i < len; i += 1) {
      qty += c.qty[i];
      qtyBgt += c.qtyBgt[i];
      revGross += c.revGross[i];
      discountAmt += c.discountAmt[i];
      mktSpend += c.mktSpend[i];
      revReal += c.revReal[i];
      revBudget += c.revBudget[i];
      cogsReal += c.cogsReal[i];
      cogsBudget += c.cogsBudget[i];
      opexReal += c.opexReal[i];
      opexBudget += c.opexBudget[i];
      ebitdaReal += c.ebitdaReal[i];
      ebitdaBudget += c.ebitdaBudget[i];
      taxCapex += c.taxCapex[i];
      fcfReal += c.fcfReal[i];
      revGrossBudget += c.revGrossBudget[i];
      discountBudget += c.discountBudget[i];
      mktBudget += c.mktBudget[i];
      sgaBudget += c.sgaBudget[i];
      arBal += c.arBal[i];
      invBal += c.invBal[i];
      apBal += c.apBal[i];
    }
  }

  return finalizeAgg({
    qty, qtyBgt, revGross, discountAmt, mktSpend,
    revReal, revBudget, cogsReal, cogsBudget,
    opexReal, opexBudget, ebitdaReal, ebitdaBudget,
    taxCapex, fcfReal,
    revGrossBudget, discountBudget, mktBudget, sgaBudget,
    arBal, invBal, apBal,
    n: len
  });
}

export function groupByColumnar(table, indices, groupKey) {
  if (!table || table.length === 0) return [];
  const dict = table.dicts[groupKey];
  const codeArr = table.codes[groupKey];
  if (!dict || !codeArr) return [];

  const nGroups = dict.length;
  const groups = new Array(nGroups);
  const order = [];
  const c = table.cols;
  const len = indices ? indices.length : table.length;

  for (let k = 0; k < len; k += 1) {
    const i = indices ? indices[k] : k;
    const code = codeArr[i];
    let g = groups[code];
    if (!g) {
      g = {
        key: dict[code] || 'N/A',
        qty: 0, qtyBgt: 0, revGross: 0, discountAmt: 0, mktSpend: 0,
        revReal: 0, revBudget: 0, cogsReal: 0, cogsBudget: 0,
        opexReal: 0, opexBudget: 0, ebitdaReal: 0, ebitdaBudget: 0,
        taxCapex: 0, fcfReal: 0,
        revGrossBudget: 0, discountBudget: 0, mktBudget: 0, sgaBudget: 0,
        arBal: 0, invBal: 0, apBal: 0,
        n: 0
      };
      groups[code] = g;
      order.push(g);
    }
    g.qty += c.qty[i];
    g.qtyBgt += c.qtyBgt[i];
    g.revGross += c.revGross[i];
    g.discountAmt += c.discountAmt[i];
    g.mktSpend += c.mktSpend[i];
    g.revReal += c.revReal[i];
    g.revBudget += c.revBudget[i];
    g.cogsReal += c.cogsReal[i];
    g.cogsBudget += c.cogsBudget[i];
    g.opexReal += c.opexReal[i];
    g.opexBudget += c.opexBudget[i];
    g.ebitdaReal += c.ebitdaReal[i];
    g.ebitdaBudget += c.ebitdaBudget[i];
    g.taxCapex += c.taxCapex[i];
    g.fcfReal += c.fcfReal[i];
    g.revGrossBudget += c.revGrossBudget[i];
    g.discountBudget += c.discountBudget[i];
    g.mktBudget += c.mktBudget[i];
    g.sgaBudget += c.sgaBudget[i];
    g.arBal += c.arBal[i];
    g.invBal += c.invBal[i];
    g.apBal += c.apBal[i];
    g.n += 1;
  }

  for (let gIdx = 0; gIdx < order.length; gIdx += 1) {
    finalizeAgg(order[gIdx]);
  }
  return order;
}

export function getDistinctValues(table, key) {
  if (!table || !table.dicts[key]) return [];
  return table.dicts[key].slice();
}

export function extractRow(table, i) {
  const c = table.cols;
  return {
    year: table.dicts.year[table.codes.year[i]],
    quarter: table.dicts.quarter[table.codes.quarter[i]],
    calYear: table.dicts.calYear[table.codes.calYear[i]],
    calQuarter: table.dicts.calQuarter[table.codes.calQuarter[i]],
    monthIdx: table.monthIdx[i],
    fiscalMonth: table.fiscalMonth[i],
    ym: table.dicts.ym[table.codes.ym[i]],
    monthShort: table.dicts.monthShort[table.codes.monthShort[i]],
    unit: table.dicts.unit[table.codes.unit[i]],
    region: table.dicts.region[table.codes.region[i]],
    segment: table.dicts.segment[table.codes.segment[i]],
    qty: c.qty[i],
    qtyBgt: c.qtyBgt[i],
    price: c.price[i],
    priceBgt: c.priceBgt[i],
    discPct: c.discPct[i],
    discountAmt: c.discountAmt[i],
    revGross: c.revGross[i],
    mktSpend: c.mktSpend[i],
    revReal: c.revReal[i],
    revBudget: c.revBudget[i],
    cogsReal: c.cogsReal[i],
    cogsBudget: c.cogsBudget[i],
    opexReal: c.opexReal[i],
    opexBudget: c.opexBudget[i],
    ebitdaReal: c.ebitdaReal[i],
    ebitdaBudget: c.ebitdaBudget[i],
    taxCapex: c.taxCapex[i],
    fcfReal: c.fcfReal[i],
    revGrossBudget: c.revGrossBudget[i],
    discountBudget: c.discountBudget[i],
    mktBudget: c.mktBudget[i],
    sgaBudget: c.sgaBudget[i],
    arBal: c.arBal[i],
    invBal: c.invBal[i],
    apBal: c.apBal[i]
  };
}

export function subsetIndicesByValues(table, indices, col, values) {
  if (!table || !table.length || !table.codes?.[col] || !table.dicts?.[col]) {
    return new Uint32Array(0);
  }
  const wanted = values instanceof Set
    ? values
    : new Set(Array.isArray(values) ? values : (values == null ? [] : [values]));
  if (wanted.size === 0) return new Uint32Array(0);

  const dict = table.dicts[col];
  const allowedCodes = new Set();
  for (let d = 0; d < dict.length; d += 1) {
    if (wanted.has(dict[d])) allowedCodes.add(d);
  }
  if (allowedCodes.size === 0) return new Uint32Array(0);

  const codes = table.codes[col];
  const srcLen = indices ? indices.length : table.length;
  const out = new Uint32Array(srcLen);
  let count = 0;
  if (indices) {
    for (let k = 0; k < indices.length; k += 1) {
      const idx = indices[k];
      if (allowedCodes.has(codes[idx])) {
        out[count] = idx;
        count += 1;
      }
    }
  } else {
    for (let idx = 0; idx < table.length; idx += 1) {
      if (allowedCodes.has(codes[idx])) {
        out[count] = idx;
        count += 1;
      }
    }
  }
  return out.slice(0, count);
}

export { NUM_COLS, CAT_COLS };
