import { MONTHS_SHORT } from '../data/datasets-meta.js';
import { serializeColumnar, CAT_COLS, NUM_COLS } from '../data/columnar.js';

export function cleanNum(val, fallback) {
  if (typeof val === 'number') return isFinite(val) ? val : fallback;
  const s = String(val || '').replace(/[$€%\s,]/g, '');
  const n = parseFloat(s);
  return isFinite(n) ? n : fallback;
}

export function suggestMapping(headers) {
  const safe = Array.isArray(headers) ? headers : [];
  const guessCol = (regex, defIdx) => {
    const found = safe.find((h) => regex.test(h));
    return found || safe[Math.min(defIdx, Math.max(0, safe.length - 1))] || '__NONE__';
  };

  return [
    { id: 'mapDate', label: 'Columna Fecha / Mes (YYYY-MM)', guess: guessCol(/fecha|date|mes|month|periodo|ym/i, 0) },
    { id: 'mapUnit', label: 'Dimensión Principal (Unidad / Categoría)', guess: guessCol(/unidad|linea|categoria|producto|unit|line/i, 1) },
    { id: 'mapRegion', label: 'Dimensión Región / Canal', guess: guessCol(/region|pais|zona|canal|country/i, 2) },
    { id: 'mapRev', label: 'Ingresos / Ventas Reales ($)', guess: guessCol(/ingreso|venta|revenue|real|monto|sales/i, 3) },
    { id: 'mapBgt', label: 'Presupuesto / Meta ($ opcional)', guess: guessCol(/presupuesto|ppto|meta|budget|target/i, 4) },
    { id: 'mapCost', label: 'Costo Total / COGS ($ opcional)', guess: guessCol(/costo|cogs|gasto|cost|expense/i, 5) },
    { id: 'mapQty', label: 'Cantidad / Volumen Q (opcional)', guess: guessCol(/cantidad|volumen|qty|unidades|units/i, 6) }
  ];
}

export function buildMappedColumnar(headers, rawRows, mapping, isArrayRows = false) {
  const n = Array.isArray(rawRows) ? rawRows.length : 0;
  const idxOf = (colName) => (colName && colName !== '__NONE__' ? headers.indexOf(colName) : -1);

  const iDate = idxOf(mapping.mapDate);
  const iUnit = idxOf(mapping.mapUnit);
  const iReg = idxOf(mapping.mapRegion);
  const iRev = idxOf(mapping.mapRev);
  const iBgt = idxOf(mapping.mapBgt);
  const iCost = idxOf(mapping.mapCost);
  const iQty = idxOf(mapping.mapQty);

  const enc = {};
  const codes = {};
  for (const c of CAT_COLS) {
    const m = new Map();
    const list = [];
    enc[c] = {
      map: m,
      list,
      encode(v) {
        const k = String(v);
        let id = m.get(k);
        if (id === undefined) {
          id = list.length;
          m.set(k, id);
          list.push(k);
        }
        return id;
      }
    };
    codes[c] = new Uint32Array(n);
  }
  const monthIdx = new Uint8Array(n);
  const cols = {};
  for (const c of NUM_COLS) cols[c] = new Float64Array(n);

  const ymRe = /(\d{4})[-/](\d{1,2})/;

  for (let idx = 0; idx < n; idx += 1) {
    const row = rawRows[idx];
    const read = (colName, colIdx) => {
      if (colName === '__NONE__' || colIdx === -1) return undefined;
      return isArrayRows ? row[colIdx] : row[colName];
    };

    const rawDt = iDate !== -1 ? String(read(mapping.mapDate, iDate) || '').trim() : '';
    const ymMatch = rawDt.match(ymRe);
    const yr = ymMatch ? ymMatch[1] : '2026';
    const mNum = ymMatch ? Math.max(1, Math.min(12, parseInt(ymMatch[2], 10))) : ((idx % 12) + 1);
    const ym = yr + '-' + (mNum < 10 ? '0' + mNum : mNum);
    const qtr = 'Q' + (Math.floor((mNum - 1) / 3) + 1);
    const mShort = MONTHS_SHORT[mNum - 1] + ' ' + yr.slice(2);

    const rawUnit = read(mapping.mapUnit, iUnit);
    const unit = rawUnit ? String(rawUnit).slice(0, 40) : 'Línea Principal';
    const rawReg = read(mapping.mapRegion, iReg);
    const reg = rawReg ? String(rawReg).slice(0, 35) : 'Consolidado';

    const rev = Math.max(0, cleanNum(iRev !== -1 ? read(mapping.mapRev, iRev) : 0, 1000));
    const bgt = iBgt !== -1 ? Math.max(0, cleanNum(read(mapping.mapBgt, iBgt), rev * 0.96)) : rev * 0.96;
    const cost = iCost !== -1 ? Math.max(0, cleanNum(read(mapping.mapCost, iCost), rev * 0.58)) : rev * 0.58;
    const qty = iQty !== -1 ? Math.max(1, cleanNum(read(mapping.mapQty, iQty), Math.round(rev / 50))) : Math.max(1, Math.round(rev / 50));

    const qtyBgt = Math.max(1, Math.round(qty * 0.97));
    const cogs = cost * 0.58;
    const opex = cost * 0.42;
    const ebitda = rev - cogs - opex;
    const ebitdaBgt = bgt * 0.36;
    const taxCapex = Math.max(0, ebitda * 0.24) + rev * 0.04;

    monthIdx[idx] = mNum - 1;
    codes.year[idx] = enc.year.encode(yr);
    codes.quarter[idx] = enc.quarter.encode(qtr);
    codes.ym[idx] = enc.ym.encode(ym);
    codes.monthShort[idx] = enc.monthShort.encode(mShort);
    codes.unit[idx] = enc.unit.encode(unit);
    codes.region[idx] = enc.region.encode(reg);
    codes.segment[idx] = enc.segment.encode('General');

    cols.qty[idx] = qty;
    cols.qtyBgt[idx] = qtyBgt;
    cols.price[idx] = rev / qty;
    cols.priceBgt[idx] = bgt / Math.max(1, qty * 0.97);
    cols.discPct[idx] = 0.05;
    cols.discountAmt[idx] = rev * 0.05;
    cols.revGross[idx] = rev * 1.05;
    cols.mktSpend[idx] = opex * 0.3;
    cols.revReal[idx] = rev;
    cols.revBudget[idx] = bgt;
    cols.cogsReal[idx] = cogs;
    cols.cogsBudget[idx] = bgt * 0.34;
    cols.opexReal[idx] = opex;
    cols.opexBudget[idx] = bgt * 0.30;
    cols.ebitdaReal[idx] = ebitda;
    cols.ebitdaBudget[idx] = ebitdaBgt;
    cols.taxCapex[idx] = taxCapex;
    cols.fcfReal[idx] = ebitda - taxCapex;
  }

  const dicts = {};
  for (const c of CAT_COLS) dicts[c] = enc[c].list;
  return serializeColumnar({ length: n, monthIdx, codes, dicts, cols });
}
