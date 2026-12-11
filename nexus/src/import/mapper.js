import { MONTHS_SHORT } from '../data/datasets-meta.js';
import { CAT_COLS, createEmptyColumnar, NUM_COLS, serializeColumnar } from '../data/columnar.js';
import { detectDecimalMode, parseLocaleNumber } from './numbers.js';
import { computeDataQualityScore, detectOutliers, inferColumnTypes } from './quality.js';

export function suggestMapping(headers) {
  const safe = Array.isArray(headers) ? headers : [];
  const guessCol = (regex, defIdx = null) => {
    const found = safe.find((h) => regex.test(h));
    if (found) return found;
    if (defIdx !== null && defIdx >= 0 && defIdx < safe.length) return safe[defIdx];
    return '__NONE__';
  };

  return [
    { id: 'mapDate', label: 'Columna Fecha / Mes (YYYY-MM)', guess: guessCol(/^(ym|fecha|date|mes|month|periodo)$|fecha|date|periodo|mes_|_mes|month_|_month/i, 0) },
    { id: 'mapUnit', label: 'Dimensión Principal (Unidad / Categoría)', guess: guessCol(/unidad|linea|categoria|producto|\bunit\b|line/i, 1) },
    { id: 'mapRegion', label: 'Dimensión Región / Canal', guess: guessCol(/region|pais|zona|canal|country/i, 2) },
    { id: 'mapRev', label: 'Ingresos / Ventas Reales ($)', guess: guessCol(/ingreso|venta|revenue|real|monto|sales|revreal/i, 3) },
    { id: 'mapBgt', label: 'Presupuesto / Meta ($ opcional)', guess: guessCol(/presupuesto|ppto|meta|budget|target|revbudget/i, 4) },
    { id: 'mapCost', label: 'Costo Total / COGS ($ opcional)', guess: guessCol(/costo|cogs|gasto|cost|expense|cogsreal/i, 5) },
    { id: 'mapQty', label: 'Cantidad / Volumen Q (opcional)', guess: guessCol(/cantidad|volumen|qty|unidades|units/i, 6) },
    { id: 'mapOpex', label: 'Gasto Operativo / OPEX ($ opcional)', guess: guessCol(/\bopex\b|opexreal|\bsga\b|gasto_operativo|operating_expense/i, null) },
    { id: 'mapEbitda', label: 'EBITDA Reportado ($ opcional, reconciliación)', guess: guessCol(/\bebitda\b|ebitdareal|resultado_operativo|operating_income/i, null) }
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
  const iOpex = idxOf(mapping?.mapOpex);
  const iEbitda = idxOf(mapping?.mapEbitda);
  const segColName = mapping?.mapSegment && mapping.mapSegment !== '__NONE__'
    ? mapping.mapSegment
    : (safeHeaders.find((h) => /^(segment|segmento|segmento_comercial)$/i.test(String(h || '').trim())) || '__NONE__');
  const iSeg = idxOf(segColName);

  const readCell = (row, colName, colIdx) => {
    if (!row || colName === '__NONE__' || colIdx === -1) return undefined;
    return isArrayRows ? row[colIdx] : row[colName];
  };

  const isCellEmpty = (raw) => raw === undefined || raw === null || (typeof raw === 'string' && raw.trim() === '');

  let decimalMode = opts?.decimal || 'auto';
  if (decimalMode === 'auto') {
    const sampleLimit = Math.min(totalRows, 200);
    const samples = [];
    for (let i = 0; i < sampleLimit; i += 1) {
      if (iRev !== -1) samples.push(readCell(rows[i], mapping.mapRev, iRev));
      if (iBgt !== -1) samples.push(readCell(rows[i], mapping.mapBgt, iBgt));
      if (iCost !== -1) samples.push(readCell(rows[i], mapping.mapCost, iCost));
      if (iOpex !== -1) samples.push(readCell(rows[i], mapping.mapOpex, iOpex));
      if (iEbitda !== -1) samples.push(readCell(rows[i], mapping.mapEbitda, iEbitda));
    }
    decimalMode = detectDecimalMode(samples);
  }

  const rawSplit = Number(opts?.costSplit ?? 0.58);
  const costSplit = Number.isFinite(rawSplit)
    ? Math.max(0.05, Math.min(0.95, rawSplit > 1 ? rawSplit / 100 : rawSplit))
    : 0.58;

  const relTolRaw = Number(opts?.reconcileRelTol ?? 0.005);
  const relTol = Number.isFinite(relTolRaw) && relTolRaw >= 0 ? relTolRaw : 0.005;
  const absTolRaw = Number(opts?.reconcileAbsTol ?? 1.0);
  const absTol = Number.isFinite(absTolRaw) && absTolRaw >= 0 ? absTolRaw : 1.0;

  const excluded = {};
  const nullsByField = { date: 0, rev: 0, budget: 0, cost: 0, qty: 0, opex: 0, ebitda: 0 };
  const emptyCellsByField = { date: 0, rev: 0, budget: 0, cost: 0, qty: 0, opex: 0, ebitda: 0 };
  const typeErrorsByField = { date: 0, rev: 0, budget: 0, cost: 0, qty: 0, opex: 0, ebitda: 0 };
  const derivedSet = new Set();
  const seenKeys = new Set();
  const duplicateSamples = [];
  let duplicates = 0;

  let reconChecked = 0;
  let reconPassed = 0;
  let reconFailed = 0;
  let reconMaxAbsDiff = 0;
  const reconSamples = [];

  const addExcluded = (reason) => {
    excluded[reason] = (excluded[reason] || 0) + 1;
  };

  const validRecords = [];

  for (let idx = 0; idx < totalRows; idx += 1) {
    const row = rows[idx];
    const dtRaw = readCell(row, mapping?.mapDate, iDate);
    const dt = parseYmDate(dtRaw);
    if (!dt) {
      nullsByField.date += 1;
      if (isCellEmpty(dtRaw)) emptyCellsByField.date += 1;
      else typeErrorsByField.date += 1;
      addExcluded('fecha_invalida');
      continue;
    }

    const revRaw = readCell(row, mapping?.mapRev, iRev);
    const rev = iRev === -1 ? NaN : parseLocaleNumber(revRaw, decimalMode);
    if (!Number.isFinite(rev)) {
      nullsByField.rev += 1;
      if (isCellEmpty(revRaw)) emptyCellsByField.rev += 1;
      else typeErrorsByField.rev += 1;
      addExcluded('ingreso_invalido');
      continue;
    }

    const ym = `${dt.yrStr}-${dt.mNum < 10 ? '0' + dt.mNum : dt.mNum}`;
    const rawUnit = readCell(row, mapping?.mapUnit, iUnit);
    const unit = rawUnit ? String(rawUnit).trim().slice(0, 40) || 'Línea Principal' : 'Línea Principal';
    const rawReg = readCell(row, mapping?.mapRegion, iReg);
    const reg = rawReg ? String(rawReg).trim().slice(0, 35) || 'Consolidado' : 'Consolidado';
    const rawSeg = readCell(row, segColName, iSeg);
    const seg = rawSeg ? String(rawSeg).trim().slice(0, 40) || 'General' : 'General';

    const dupKey = iSeg !== -1 ? `${ym}|${unit}|${reg}|${seg}` : `${ym}|${unit}|${reg}`;
    if (seenKeys.has(dupKey)) {
      duplicates += 1;
      if (duplicateSamples.length < 5) duplicateSamples.push(dupKey);
    } else {
      seenKeys.add(dupKey);
    }

    let bgt = 0;
    if (iBgt !== -1) {
      const bgtRaw = readCell(row, mapping.mapBgt, iBgt);
      const bgtParsed = parseLocaleNumber(bgtRaw, decimalMode);
      if (Number.isFinite(bgtParsed)) {
        bgt = bgtParsed;
      } else {
        nullsByField.budget += 1;
        if (isCellEmpty(bgtRaw)) emptyCellsByField.budget += 1;
        else typeErrorsByField.budget += 1;
        derivedSet.add('revBudget = 0 en filas sin presupuesto válido');
      }
    } else {
      derivedSet.add('revBudget = 0 (sin columna presupuesto)');
    }

    let ebitdaParsed = NaN;
    if (iEbitda !== -1) {
      const ebRaw = readCell(row, mapping.mapEbitda, iEbitda);
      ebitdaParsed = parseLocaleNumber(ebRaw, decimalMode);
      if (!Number.isFinite(ebitdaParsed)) {
        nullsByField.ebitda += 1;
        if (isCellEmpty(ebRaw)) emptyCellsByField.ebitda += 1;
        else typeErrorsByField.ebitda += 1;
      }
    }

    let costParsed = NaN;
    if (iCost !== -1) {
      const costRaw = readCell(row, mapping.mapCost, iCost);
      costParsed = parseLocaleNumber(costRaw, decimalMode);
      if (!Number.isFinite(costParsed)) {
        nullsByField.cost += 1;
        if (isCellEmpty(costRaw)) emptyCellsByField.cost += 1;
        else typeErrorsByField.cost += 1;
      }
    }

    let opexParsed = NaN;
    if (iOpex !== -1) {
      const opexRaw = readCell(row, mapping.mapOpex, iOpex);
      opexParsed = parseLocaleNumber(opexRaw, decimalMode);
      if (!Number.isFinite(opexParsed)) {
        nullsByField.opex += 1;
        if (isCellEmpty(opexRaw)) emptyCellsByField.opex += 1;
        else typeErrorsByField.opex += 1;
      }
    }

    let cogs = 0;
    let opex = 0;
    if (iCost !== -1 && iOpex !== -1 && Number.isFinite(costParsed) && Number.isFinite(opexParsed)) {
      cogs = costParsed;
      opex = opexParsed;
    } else if (iCost !== -1 && Number.isFinite(costParsed)) {
      cogs = costParsed * costSplit;
      opex = Number.isFinite(opexParsed) ? opexParsed : costParsed * (1 - costSplit);
      if (iOpex === -1) {
        derivedSet.add(`cogsReal / opexReal (split ${(costSplit * 100).toFixed(0)}% / ${((1 - costSplit) * 100).toFixed(0)}%)`);
      }
    } else if (iCost === -1 && iOpex === -1 && Number.isFinite(ebitdaParsed) && rev >= ebitdaParsed) {
      const impliedCost = rev - ebitdaParsed;
      cogs = impliedCost * costSplit;
      opex = impliedCost * (1 - costSplit);
      derivedSet.add('cogsReal / opexReal (derivados de Ingresos - EBITDA vía costSplit)');
    } else if (iCost === -1 && Number.isFinite(opexParsed)) {
      opex = opexParsed;
      cogs = Number.isFinite(ebitdaParsed) ? Math.max(0, rev - opexParsed - ebitdaParsed) : rev * costSplit;
      derivedSet.add(`cogsReal (${(costSplit * 100).toFixed(0)}% estimado por ausencia de COGS)`);
    } else if (iCost !== -1) {
      cogs = rev * costSplit;
      opex = Number.isFinite(opexParsed) ? opexParsed : 0;
      derivedSet.add(`costos faltantes estimados vía costSplit (${(costSplit * 100).toFixed(0)}%)`);
    } else {
      cogs = rev * costSplit;
      derivedSet.add(`cogsReal (${(costSplit * 100).toFixed(0)}% del ingreso vía costSplit; opexReal = 0)`);
    }

    let qty = 1;
    if (iQty !== -1) {
      const qtyRaw = readCell(row, mapping.mapQty, iQty);
      const qtyParsed = parseLocaleNumber(qtyRaw, decimalMode);
      if (Number.isFinite(qtyParsed) && qtyParsed > 0) {
        qty = qtyParsed;
      } else {
        nullsByField.qty += 1;
        if (isCellEmpty(qtyRaw)) emptyCellsByField.qty += 1;
        else typeErrorsByField.qty += 1;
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
    const opexBgt = 0;
    const ebitdaBgt = bgt - cogsBgt - opexBgt;

    if (iEbitda !== -1 && Number.isFinite(ebitdaParsed)) {
      const diff = Math.abs(ebitdaParsed - ebitda);
      const tol = Math.max(absTol, relTol * Math.max(Math.abs(rev), 1));
      reconChecked += 1;
      if (diff > reconMaxAbsDiff) reconMaxAbsDiff = diff;
      if (diff <= tol) {
        reconPassed += 1;
      } else {
        reconFailed += 1;
        if (reconSamples.length < 5) {
          reconSamples.push({
            ym,
            unit,
            rev,
            totalCost: cogs + opex,
            expectedEbitda: ebitda,
            reportedEbitda: ebitdaParsed,
            diff: Math.round(diff * 100) / 100
          });
        }
      }
    }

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
      seg,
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
  const columnSchema = inferColumnTypes(safeHeaders, rows, isArrayRows, decimalMode);
  const schemaByName = new Map(columnSchema.map((c) => [c.name, c]));
  const schemaWarnings = [];

  if (iDate !== -1) {
    const sc = schemaByName.get(mapping?.mapDate);
    if (sc && sc.inferredType !== 'empty' && sc.inferredType !== 'date_ym') {
      schemaWarnings.push(`Columna fecha "${sc.name}" detectada como ${sc.inferredType} (confianza ${sc.typeConfidence})`);
    }
  }
  for (const [labelKey, colIdx, mapColName] of [
    ['ingresos', iRev, mapping?.mapRev],
    ['presupuesto', iBgt, mapping?.mapBgt],
    ['costo', iCost, mapping?.mapCost],
    ['opex', iOpex, mapping?.mapOpex],
    ['ebitda', iEbitda, mapping?.mapEbitda]
  ]) {
    if (colIdx !== -1) {
      const sc = schemaByName.get(mapColName);
      if (sc && sc.inferredType === 'categorical') {
        schemaWarnings.push(`Columna ${labelKey} "${sc.name}" contiene valores no numéricos predominantes`);
      }
    }
  }

  const validRevs = new Float64Array(n);
  for (let i = 0; i < n; i += 1) validRevs[i] = validRecords[i].rev;
  const outliers = detectOutliers(validRevs);

  const reconciliation = reconChecked > 0
    ? {
        mode: 'explicit',
        checkedRows: reconChecked,
        passedRows: reconPassed,
        failedRows: reconFailed,
        maxAbsDiff: Math.round(reconMaxAbsDiff * 100) / 100,
        toleranceRel: relTol,
        toleranceAbs: absTol,
        passRate: reconPassed / reconChecked,
        samples: reconSamples
      }
    : {
        mode: 'derived',
        checkedRows: n,
        passedRows: n,
        failedRows: 0,
        maxAbsDiff: 0,
        toleranceRel: relTol,
        toleranceAbs: absTol,
        passRate: n > 0 ? 1 : 0,
        samples: []
      };

  const mappedSlots = {
    unit: iUnit !== -1,
    region: iReg !== -1,
    budget: iBgt !== -1,
    cost: iCost !== -1,
    opex: iOpex !== -1,
    ebitda: iEbitda !== -1,
    qty: iQty !== -1
  };

  const quality = computeDataQualityScore({
    totalRows,
    validRows: n,
    duplicates,
    nullsByField,
    typeErrorsByField,
    schemaWarnings,
    mappedSlots,
    outliers,
    reconciliation
  });

  const report = {
    totalRows,
    validRows: n,
    excluded,
    derivedFields: Array.from(derivedSet),
    duplicates,
    duplicateSamples,
    nullsByField,
    emptyCellsByField,
    typeErrorsByField,
    decimalMode,
    costSplit,
    importedAt: opts?.importedAt || new Date().toISOString().slice(0, 10),
    columnSchema,
    schemaWarnings,
    outliers,
    reconciliation,
    quality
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
    codes.segment[idx] = enc.segment.encode(rec.seg);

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
