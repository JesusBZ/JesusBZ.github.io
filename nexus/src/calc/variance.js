import { aggregateColumnar } from '../data/columnar.js';

export function computePnlVariance(table, indices) {
  const a = aggregateColumnar(table, indices);
  const dVol = (a.qty - a.qtyBgt) * a.avgPriceBgt;
  const dPrice = (a.revReal - a.revBudget) - dVol;
  const dCogs = -(a.cogsReal - a.cogsBudget);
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
    { label: 'Efecto\nVolumen (ΔQ)', value: Math.round(dVol), display: dVol, kind: 'relative' },
    { label: 'Efecto\nTarifa (ΔP)', value: Math.round(dPrice), display: dPrice, kind: 'relative' },
    { label: 'Variación\nCOGS', value: Math.round(dCogs), display: dCogs, kind: 'relative' },
    { label: 'Variación\nOPEX', value: Math.round(dOpex), display: dOpex, kind: 'relative' },
    { label: 'EBITDA\nReal', value: Math.round(a.ebitdaReal), display: a.ebitdaReal, kind: 'total' }
  ];

  const taxCapexBgt = Math.max(0, a.ebitdaBudget * 0.24) + a.revBudget * 0.026;
  const rows = [
    { lvl: 1, sub: false, name: '(+) Facturación Bruta Comercial', real: a.revGross, bgt: a.revBudget * 1.065 },
    { lvl: 1, sub: false, name: '(-) Descuentos, Bonificaciones & Rebates', real: -a.discountAmt, bgt: -a.revBudget * 0.065 },
    { lvl: 1, sub: true, name: '(=) NIVEL 1 · INGRESOS OPERATIVOS NETOS', real: a.revReal, bgt: a.revBudget },
    { lvl: 2, sub: false, name: '(-) Costo Directo de Ventas / Servicios (COGS)', real: -a.cogsReal, bgt: -a.cogsBudget },
    { lvl: 2, sub: true, name: '(=) NIVEL 2 · UTILIDAD BRUTA (GROSS PROFIT)', real: a.grossReal, bgt: a.grossBudget },
    { lvl: 3, sub: false, name: '(-) Inversión Comercial, Marketing & Adquisición', real: -a.mktSpend, bgt: -a.opexBudget * 0.30 },
    { lvl: 3, sub: false, name: '(-) Gastos Operativos I+D, Tecnología & Administración (SG&A)', real: -(a.opexReal - a.mktSpend), bgt: -a.opexBudget * 0.70 },
    { lvl: 3, sub: true, name: '(=) NIVEL 3 · EBITDA OPERATIVO', real: a.ebitdaReal, bgt: a.ebitdaBudget },
    { lvl: 4, sub: false, name: '(-) Impuesto Corporativo Estimado & CAPEX de Mantenimiento', real: -a.taxCapex, bgt: -taxCapexBgt },
    { lvl: 4, sub: true, name: '(=) NIVEL 4 · FLUJO DE CAJA LIBRE (FREE CASH FLOW)', real: a.fcfReal, bgt: a.ebitdaBudget - taxCapexBgt }
  ].map((r) => {
    const diff = r.real - r.bgt;
    const diffPct = Math.abs(r.bgt) > 1 ? diff / Math.abs(r.bgt) : 0;
    const vPct = a.revReal > 0 ? r.real / a.revReal : 0;
    return { ...r, diff, diffPct, vPct };
  });

  return { agg: a, dVol, dPrice, dCogs, dOpex, waterfall, bridge, rows };
}
