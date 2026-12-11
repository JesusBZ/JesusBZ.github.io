import { MONTHS_SHORT } from '../data/datasets-meta.js';
import { CAT_COLS, createEmptyColumnar, NUM_COLS, serializeColumnar } from '../data/columnar.js';
import { detectDecimalMode, parseLocaleNumber } from './numbers.js';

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

function parseYmDate(rawDt) {
  const s = String(rawDt || '').trim();
  if (!s) return null;
  const m = s.match(/^(\d{4})[-/](\d{1,2})(?:[-/]\d{1,2})?/);
  if (!m) return null;
  const yrNum = parseInt(m[1], 10);
  const mNum = parseInt(m[2], 10);
  if (yrNum < 1900 || yrNum > 2100 || mNum < 1 || mNum > 12) return null;
  return { yrNum, mNum, yrStr: String(yrNum) };
}

export function buildMappedColumnar(headers, rawRows, mapping, isArrayRows = false, opts = {}) {
  const safeHeaders = Array.isArray(headers) ? headers : [];
  const rows = Array.isArray(rawRows) ? rawRows : [];
  const totalRows = rows.length;
  const idxOf = (colName) => (colName && colName !== '__NONE__' ? safeHeaders.indexOf(colName) : -1);

  const iDate = idxOf(mapping?.mapDate);
  const iUnit = idxOf(mapping?.mapUnit);
  const iReg = idxOf(mapping?.mapRegion);
  const iRev = idxOf(mapping?.mapRev);
  const iBgt = idxOf(mapping?.mapBgt);
  const iCost = idxOf(mapping?.mapCost);
  const iQty = idxOf(mapping?.mapQty);

  const readCell = (row, colName, colIdx) => {
    if (!row || colName === '__NONE__' || colIdx === -1) return undefined;
    return isArrayRows ? row[colIdx] : row[colName];
  };

  let decimalMode = opts?.decimal || 'auto';
  if (decimalMode === 'auto') {
    const sampleLimit = Math.min(totalRows, 200);
    const samples = [];
    for (let i = 0; i < sampleLimit; i += 1) {
      if (iRev !== -1) samples.push(readCell(rows[i], mapping.mapRev, iRev));
      if (iBgt !== -1) samples.push(readCell(rows[i], mapping.mapBgt, iBgt));
      if (iCost !== -1) samples.push(readCell(rows[i], mapping.mapCost, iCost));
    }
    decimalMode = detectDecimalMode(samples);
  }

  const rawSplit = Number(opts?.costSplit ?? 0.58);
  const costSplit = Number.isFinite(rawSplit)
    ? Math.max(0.05, Math.min(0.95, rawSplit > 1 ? rawSplit / 100 : rawSplit))
    : 0.58;

  const excluded = {};
  const nullsByField = { date: 0, rev: 0, budget: 0, cost: 0, qty: 0 };
  const derivedSet = new Set();
  const seenKeys = new Set();
  let duplicates = 0;

  const addExcluded = (reason) => {
    excluded[reason] = (excluded[reason] || 0) + 1;
  };

  const validRecords = [];

  for (let idx = 0; idx < totalRows; idx += 1) {
    const row = rows[idx];
    const dt = parseYmDate(readCell(row, mapping?.mapDate, iDate));
    if (!dt) {
      nullsByField.date += 1;
      addExcluded('fecha_invalida');
      continue;
    }

    const revRaw = readCell(row, mapping?.mapRev, iRev);
    const rev = iRev === -1 ? NaN : parseLocaleNumber(revRaw, decimalMode);
    if (!Number.isFinite(rev)) {
      nullsByField.rev += 1;
      addExcluded('ingreso_invalido');
      continue;
    }

    const ym = `${dt.yrStr}-${dt.mNum < 10 ? '0' + dt.mNum : dt.mNum}`;
    const rawUnit = readCell(row, mapping?.mapUnit, iUnit);
    const unit = rawUnit ? String(rawUnit).trim().slice(0, 40) || 'Línea Principal' : 'Línea Principal';
    const rawReg = readCell(row, mapping?.mapRegion, iReg);
    const reg = rawReg ? String(rawReg).trim().slice(0, 35) || 'Consolidado' : 'Consolidado';

    const dupKey = `${ym}|${unit}|${reg}`;
    if (seenKeys.has(dupKey)) {
      duplicates += 1;
    } else {
      seenKeys.add(dupKey);
    }

    let bgt = 0;
    if (iBgt !== -1) {
      const bgtParsed = parseLocaleNumber(readCell(row, mapping.mapBgt, iBgt), decimalMode);
      if (Number.isFinite(bgtParsed)) {
        bgt = bgtParsed;
      } else {
        nullsByField.budget += 1;
        derivedSet.add('revBudget = 0 en filas sin presupuesto válido');
      }
    } else {
      derivedSet.add('revBudget = 0 (sin columna presupuesto)');
    }

    let cogs = 0;
    let opex = 0;
    if (iCost !== -1) {
      const costParsed = parseLocaleNumber(readCell(row, mapping.mapCost, iCost), decimalMode);
      if (Number.isFinite(costParsed)) {
        cogs = costParsed * costSplit;
        opex = costParsed * (1 - costSplit);
        derivedSet.add(`cogsReal / opexReal (split ${(costSplit * 100).toFixed(0)}% / ${((1 - costSplit) * 100).toFixed(0)}%)`);
      } else {
        nullsByField.cost += 1;
        cogs = rev * costSplit;
        derivedSet.add(`costos faltantes estimados vía costSplit (${(costSplit * 100).toFixed(0)}%)`);
      }
    } else {
      cogs = rev * costSplit;
      derivedSet.add(`cogsReal (${(costSplit * 100).toFixed(0)}% del ingreso vía costSplit; opexReal = 0)`);
    }

    let qty = 1;
    if (iQty !== -1) {
      const qtyParsed = parseLocaleNumber(readCell(row, mapping.mapQty, iQty), decimalMode);
      if (Number.isFinite(qtyParsed) && qtyParsed > 0) {
        qty = qtyParsed;
      } else {
        nullsByField.qty += 1;
        derivedSet.add('qty = 1 en filas sin volumen válido');
      }
    } else {
      derivedSet.add('qty = 1 (sin columna volumen)');
    }

    const fMonth = ((dt.mNum + 10) % 12) + 1;
    const fyNum = dt.yrNum + (dt.mNum >= 2 ? 1 : 0);
    const fqNum = Math.floor((fMonth - 1) / 3) + 1;
    const calQNum = Math.floor((dt.mNum - 1) / 3) + 1;
    const ebitda = rev - cogs - opex;
    const cogsBgt = bgt > 0 ? bgt * costSplit : 0;
    const opexBgt = bgt > 0 && iCost !== -1 ? 0 : 0;
    const ebitdaBgt = bgt - cogsBgt - opexBgt;

    validRecords.push({
      mNum: dt.mNum,
      yrStr: dt.yrStr,
      ym,
      mShort: `${MONTHS_SHORT[dt.mNum - 1]} ${dt.yrStr.slice(2)}`,
      fiscalMonth: fMonth,
      fyStr: `FY${fyNum}`,
      fqStr: `Q${fqNum}`,
      calQStr: `Q${calQNum}`,
      unit,
      reg,
      rev,
      bgt,
      qty,
      cogs,
      opex,
      ebitda,
      cogsBgt,
      opexBgt,
      ebitdaBgt
    });
  }

  derivedSet.add('year / quarter / fiscalMonth (derivados calendario fiscal Feb–Ene)');
  derivedSet.add('arBal / invBal / apBal = 0 (sin columnas de balance)');

  const n = validRecords.length;
  const report = {
    totalRows,
    validRows: n,
    excluded,
    derivedFields: Array.from(derivedSet),
    duplicates,
    nullsByField,
    decimalMode,
    costSplit
  };

  if (n === 0) {
    return { columnar: createEmptyColumnar(), report };
  }

  const enc = {};
  const codes = {};
  for (const c of CAT_COLS) {
    const m = new Map();
    const list = [];
    enc[c] = {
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
  const fiscalMonth = new Uint8Array(n);
  const cols = {};
  for (const c of NUM_COLS) cols[c] = new Float64Array(n);

  for (let idx = 0; idx < n; idx += 1) {
    const rec = validRecords[idx];
    monthIdx[idx] = rec.mNum - 1;
    fiscalMonth[idx] = rec.fiscalMonth;
    codes.year[idx] = enc.year.encode(rec.fyStr);
    codes.quarter[idx] = enc.quarter.encode(rec.fqStr);
    codes.calYear[idx] = enc.calYear.encode(rec.yrStr);
    codes.calQuarter[idx] = enc.calQuarter.encode(rec.calQStr);
    codes.ym[idx] = enc.ym.encode(rec.ym);
    codes.monthShort[idx] = enc.monthShort.encode(rec.mShort);
    codes.unit[idx] = enc.unit.encode(rec.unit);
    codes.region[idx] = enc.region.encode(rec.reg);
    codes.segment[idx] = enc.segment.encode('General');

    cols.qty[idx] = rec.qty;
    cols.qtyBgt[idx] = rec.qty;
    cols.price[idx] = rec.qty > 0 ? rec.rev / rec.qty : 0;
    cols.priceBgt[idx] = rec.qty > 0 ? rec.bgt / rec.qty : 0;
    cols.discPct[idx] = 0;
    cols.discountAmt[idx] = 0;
    cols.revGross[idx] = rec.rev;
    cols.mktSpend[idx] = 0;
    cols.revReal[idx] = rec.rev;
    cols.revBudget[idx] = rec.bgt;
    cols.cogsReal[idx] = rec.cogs;
    cols.cogsBudget[idx] = rec.cogsBgt;
    cols.opexReal[idx] = rec.opex;
    cols.opexBudget[idx] = rec.opexBgt;
    cols.ebitdaReal[idx] = rec.ebitda;
    cols.ebitdaBudget[idx] = rec.ebitdaBgt;
    cols.taxCapex[idx] = 0;
    cols.fcfReal[idx] = rec.ebitda;
    cols.revGrossBudget[idx] = rec.bgt;
    cols.discountBudget[idx] = 0;
    cols.mktBudget[idx] = 0;
    cols.sgaBudget[idx] = 0;
    cols.arBal[idx] = 0;
    cols.invBal[idx] = 0;
    cols.apBal[idx] = 0;
  }

  const dicts = {};
  for (const c of CAT_COLS) dicts[c] = enc[c].list;
  const columnar = serializeColumnar({ length: n, monthIdx, fiscalMonth, codes, dicts, cols });
  return { columnar, report };
}
