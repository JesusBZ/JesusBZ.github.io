import { aggregateColumnar, groupByColumnar } from '../data/columnar.js';

export function computeUnitPvmAndBridge(unitGroups) {
  let sumQa = 0;
  let sumQb = 0;
  for (let i = 0; i < unitGroups.length; i += 1) {
    sumQa += unitGroups[i].qty;
    sumQb += unitGroups[i].qtyBgt;
  }

  let revVol = 0;
  let revMix = 0;
  let revPrice = 0;
  let cmVol = 0;
  let cmMix = 0;
  let cmPrice = 0;
  let cmCost = 0;

  const byUnitMap = new Map();
  const unitDetails = [];

  for (let i = 0; i < unitGroups.length; i += 1) {
    const u = unitGroups[i];
    const pb = u.qtyBgt > 0 ? u.revBudget / u.qtyBgt : 0;
    const pa = u.qty > 0 ? u.revReal / u.qty : 0;
    const mixA = sumQa > 0 ? u.qty / sumQa : 0;
    const mixB = sumQb > 0 ? u.qtyBgt / sumQb : 0;

    const uVol = (sumQa - sumQb) * mixB * pb;
    const uMix = sumQa * (mixA - mixB) * pb;
    const uPrice = (pa - pb) * u.qty;

    const cmb = u.qtyBgt > 0 ? (u.revBudget - u.cogsBudget) / u.qtyBgt : 0;
    const ca = u.qty > 0 ? u.cogsReal / u.qty : 0;
    const cb = u.qtyBgt > 0 ? u.cogsBudget / u.qtyBgt : 0;

    const uCmVol = (sumQa - sumQb) * mixB * cmb;
    const uCmMix = sumQa * (mixA - mixB) * cmb;
    const uCmCost = -(ca - cb) * u.qty;

    revVol += uVol;
    revMix += uMix;
    revPrice += uPrice;
    cmVol += uCmVol;
    cmMix += uCmMix;
    cmPrice += uPrice;
    cmCost += uCmCost;

    const detail = {
      key: u.key,
      vol: uVol,
      mix: uMix,
      price: uPrice,
      cmVol: uCmVol,
      cmMix: uCmMix,
      cmCost: uCmCost
    };
    byUnitMap.set(u.key, detail);
    unitDetails.push(detail);
  }

  return {
    sumQa,
    sumQb,
    revVol,
    revMix,
    revPrice,
    cmVol,
    cmMix,
    cmPrice,
    cmCost,
    unitDetails,
    byUnitMap
  };
}

export function computePnlVariance(table, indices) {
  const a = aggregateColumnar(table, indices);
  const unitGroups = groupByColumnar(table, indices, 'unit');
  const pvm = computeUnitPvmAndBridge(unitGroups);
  const dOpex = -(a.opexReal - a.opexBudget);

  const waterfall = [
    { label: 'Ingresos\nBrutos', value: Math.round(a.revGross), display: a.revGross, kind: 'absolute' },
    { label: 'Descuentos\nCom.', value: -Math.round(a.discountAmt), display: -a.discountAmt, kind: 'relative' },
    { label: 'Ingresos\nNetos', value: Math.round(a.revReal), display: a.revReal, kind: 'total' },
    { label: 'Costo\nCOGS', value: -Math.round(a.cogsReal), display: -a.cogsReal, kind: 'relative' },
    { label: 'Utilidad\nBruta', value: Math.round(a.grossReal), display: a.grossReal, kind: 'total' },
    { label: 'Gastos\nOPEX', value: -Math.round(a.opexReal), display: -a.opexReal, kind: 'relative' },
    { label: 'EBITDA', value: Math.round(a.ebitdaReal), display: a.ebitdaReal, kind: 'total' },
    { label: 'Impuestos\n& CAPEX', value: -Math.round(a.taxCapex), display: -a.taxCapex, kind: 'relative' },
    { label: 'Flujo Caja\nLibre', value: Math.round(a.fcfReal), display: a.fcfReal, kind: 'total' }
  ];

  const bridge = [
    { label: 'EBITDA\nPresupuesto', value: Math.round(a.ebitdaBudget), display: a.ebitdaBudget, kind: 'absolute' },
    { label: 'Efecto\nVolumen (ΔQ)', value: Math.round(pvm.cmVol), display: pvm.cmVol, kind: 'relative' },
    { label: 'Efecto\nMix', value: Math.round(pvm.cmMix), display: pvm.cmMix, kind: 'relative' },
    { label: 'Efecto\nTarifa (ΔP)', value: Math.round(pvm.cmPrice), display: pvm.cmPrice, kind: 'relative' },
    { label: 'Costo\nUnitario', value: Math.round(pvm.cmCost), display: pvm.cmCost, kind: 'relative' },
    { label: 'Gastos\nOPEX', value: Math.round(dOpex), display: dOpex, kind: 'relative' },
    { label: 'EBITDA\nReal', value: Math.round(a.ebitdaReal), display: a.ebitdaReal, kind: 'total' }
  ];

  const pvmWaterfall = [
    { label: 'Ingresos\nPresupuesto', value: Math.round(a.revBudget), display: a.revBudget, kind: 'absolute' },
    { label: 'Efecto\nVolumen (ΔQ)', value: Math.round(pvm.revVol), display: pvm.revVol, kind: 'relative' },
    { label: 'Efecto\nMix', value: Math.round(pvm.revMix), display: pvm.revMix, kind: 'relative' },
    { label: 'Efecto\nTarifa (ΔP)', value: Math.round(pvm.revPrice), display: pvm.revPrice, kind: 'relative' },
    { label: 'Ingresos\nReales', value: Math.round(a.revReal), display: a.revReal, kind: 'total' }
  ];

  const taxCapexBgt = Math.max(0, a.ebitdaBudget * 0.24) + a.revBudget * 0.026;
  const rows = [
    { lvl: 1, sub: false, name: '(+) Facturación Bruta Comercial', real: a.revGross, bgt: a.revGrossBudget },
    { lvl: 1, sub: false, name: '(-) Descuentos, Bonificaciones & Rebates', real: -a.discountAmt, bgt: -a.discountBudget },
    { lvl: 1, sub: true, name: '(=) NIVEL 1 · INGRESOS OPERATIVOS NETOS', real: a.revReal, bgt: a.revBudget },
    { lvl: 2, sub: false, name: '(-) Costo Directo de Ventas / Servicios (COGS)', real: -a.cogsReal, bgt: -a.cogsBudget },
    { lvl: 2, sub: true, name: '(=) NIVEL 2 · UTILIDAD BRUTA (GROSS PROFIT)', real: a.grossReal, bgt: a.grossBudget },
    { lvl: 3, sub: false, name: '(-) Inversión Comercial, Marketing & Adquisición', real: -a.mktSpend, bgt: -a.mktBudget },
    { lvl: 3, sub: false, name: '(-) Gastos Operativos I+D, Tecnología & Administración (SG&A)', real: -(a.opexReal - a.mktSpend), bgt: -a.sgaBudget },
    { lvl: 3, sub: true, name: '(=) NIVEL 3 · EBITDA OPERATIVO', real: a.ebitdaReal, bgt: a.ebitdaBudget },
    { lvl: 4, sub: false, name: '(-) Impuesto Corporativo Estimado & CAPEX de Mantenimiento', real: -a.taxCapex, bgt: -taxCapexBgt },
    { lvl: 4, sub: true, name: '(=) NIVEL 4 · FLUJO DE CAJA LIBRE (FREE CASH FLOW)', real: a.fcfReal, bgt: a.ebitdaBudget - taxCapexBgt }
  ].map((r) => {
    const diff = r.real - r.bgt;
    const diffPct = Math.abs(r.bgt) > 1 ? diff / Math.abs(r.bgt) : 0;
    const vPct = a.revReal > 0 ? r.real / a.revReal : 0;
    return { ...r, diff, diffPct, vPct };
  });

  return {
    agg: a,
    unitGroups,
    pvm,
    revVol: pvm.revVol,
    revMix: pvm.revMix,
    revPrice: pvm.revPrice,
    cmVol: pvm.cmVol,
    cmMix: pvm.cmMix,
    cmPrice: pvm.cmPrice,
    cmCost: pvm.cmCost,
    dVol: pvm.cmVol,
    dMix: pvm.cmMix,
    dPrice: pvm.cmPrice,
    dCost: pvm.cmCost,
    dOpex,
    waterfall,
    bridge,
    pvmWaterfall,
    rows
  };
}
