import { csvSafeText } from '../core/format.js';
import { t } from '../core/i18n.js';

export function buildViewExport(viewId, viewResults = {}, state = {}) {
  const vr = viewResults || {};
  if (viewId === 'bi') {
    const unitRows = vr.tableSummary?.rows || [];
    const sheetUnits = [
      [
        t('bi.thUnit', 'Unidad de Negocio'),
        t('bi.thQty', 'Volumen Q'),
        t('bi.thPrice', 'Tarifa $/Q'),
        t('bi.thRevReal', 'Ingresos Real'),
        t('bi.thRevBgt', 'Presupuesto'),
        t('bi.thGap', 'Brecha ($)'),
        t('bi.thAtt', '% Cump.'),
        t('bi.thDQ', 'Efecto Vol (ΔQ)'),
        t('bi.thDP', 'Efecto Precio (ΔP)'),
        t('bi.thEbitda', 'EBITDA ($)'),
        t('bi.thMargin', 'Margen %'),
        t('bi.thFcf', 'Flujo Caja Libre'),
        t('bi.thMix', 'Mix %')
      ],
      ...unitRows.map((u) => [
        u.key, u.qty, +u.avgPrice.toFixed(2), u.revReal, u.revBudget, u.gap,
        +(u.attainment * 100).toFixed(2), u.dQ, u.dP, u.ebitdaReal,
        +(u.ebitdaMargin * 100).toFixed(2), u.fcfReal, +(u.share * 100).toFixed(2)
      ])
    ];

    const byMo = vr.byMo || [];
    const sheetTrend = [
      [
        t('ex.grpYm', 'Período Mensual (YYYY-MM)'),
        t('ch.revReal', 'Ingresos Netos ($)'),
        t('ch.revBgt', 'Presupuesto ($)'),
        t('ch.ebitda', 'EBITDA ($)'),
        t('bi.thFcf', 'Flujo Caja Libre'),
        t('bi.thQty', 'Volumen Q')
      ],
      ...byMo.map((m) => [m.key, m.revReal, m.revBudget, m.ebitdaReal, m.fcfReal, m.qty])
    ];

    const sheets = [
      { name: t('exp.sheet.biUnits', 'BI Unidades'), rows: sheetUnits },
      { name: t('exp.sheet.biTrend', 'Serie Mensual'), rows: sheetTrend }
    ];

    const compRows = vr.comparatives?.rows || [];
    if (compRows.length) {
      sheets.push({
        name: t('exp.sheet.biComp', 'Comparativas'),
        rows: [
          [
            t('bi.compThMetric', 'Indicador'),
            t('bi.compThMonth', 'Mes'),
            'MoM %',
            'YoY %',
            'QTD',
            'YTD',
            'LTM',
            t('bi.compThPptoYtd', 'Ppto YTD'),
            t('bi.compThFcYtd', 'Forecast YTD'),
            t('bi.compThRealPpto', 'Real vs Ppto')
          ],
          ...compRows.map((r) => [
            r.label,
            r.mes ?? '',
            r.momPct != null ? +(r.momPct * 100).toFixed(2) : '',
            r.yoyPct != null ? +(r.yoyPct * 100).toFixed(2) : '',
            r.qtd ?? '',
            r.ytd ?? '',
            r.ltm ?? '',
            r.pptoYtd ?? '',
            r.forecastYtd ?? '',
            r.realVsPptoPct != null ? +(r.realVsPptoPct * 100).toFixed(2) : ''
          ])
        ]
      });
    }
    return sheets;
  }

  if (viewId === 'pnl') {
    const p = vr.pnlData || {};
    const pnlRows = p.rows || [];
    const bridge = p.bridge || [];
    const pvm = p.pvmWaterfall || [];
    return [
      {
        name: t('exp.sheet.pnl4', 'Estado P&G'),
        rows: [
          [
            t('pnl.thItem', 'Concepto / Nivel Contable P&G'),
            t('pnl.thReal', 'Real ($)'),
            t('pnl.thVert', 'Vertical (%)'),
            t('pnl.thBgt', 'Presupuesto ($)'),
            t('pnl.thDiffAbs', 'Var. Abs ($)'),
            t('pnl.thDiffRel', 'Var. Rel (%)')
          ],
          ...pnlRows.map((r) => [
            r.name, r.real, +(r.vPct * 100).toFixed(2), r.bgt, r.diff, +(r.diffPct * 100).toFixed(2)
          ])
        ]
      },
      {
        name: t('exp.sheet.pnlBridge', 'Puente EBITDA & PVM'),
        rows: [
          [t('exp.colType', 'Tipo'), t('pnl.thItem', 'Concepto / Nivel Contable P&G'), t('pnl.thReal', 'Real ($)')],
          ...bridge.map((b) => ['EBITDA Bridge', b.label.replace(/\n/g, ' '), b.display]),
          ...pvm.map((v) => ['Revenue PVM', v.label.replace(/\n/g, ' '), v.display])
        ]
      }
    ];
  }

  if (viewId === 'analytics') {
    const d = vr.data || {};
    const xHist = d.xHist || [];
    const yHist = d.yHist || [];
    const fitted = d.fitted || [];
    const xFut = d.xFut || [];
    const yFutMid = d.yFutMid || [];
    const yFutLo = d.yFutLo || [];
    const yFutUp = d.yFutUp || [];
    const fcRows = xHist.map((xm, i) => [xm, yHist[i] ?? '', fitted[i] ?? '', '', '', '']);
    for (let i = 1; i < xFut.length; i += 1) {
      fcRows.push([xFut[i], '', '', yFutMid[i] ?? '', yFutLo[i] ?? '', yFutUp[i] ?? '']);
    }

    const btModels = d.backtest?.models || [];
    const coefs = d.ols?.coefficients || [];
    return [
      {
        name: t('exp.sheet.anFc', 'Pronóstico HW'),
        rows: [
          [
            t('an.thMonth', 'Mes'),
            t('ch.obs', 'Serie Observada'),
            t('exp.colFitted', 'Ajuste HW'),
            t('exp.colFcMid', 'Pronóstico'),
            t('exp.colFcLo', 'IC Inferior'),
            t('exp.colFcUp', 'IC Superior')
          ],
          ...fcRows
        ]
      },
      {
        name: t('exp.sheet.anBt', 'Backtest & MCO'),
        rows: [
          [t('an.thModel', 'Modelo'), 'MAPE %', 'sMAPE %', 'MASE'],
          ...btModels.map((m) => [m.label, +(m.mape * 100).toFixed(3), +(m.smape * 100).toFixed(3), +m.mase.toFixed(4)]),
          [],
          [t('an.thParam', 'Parámetro'), 'Beta', 'Std. Error', 't', t('an.thPval', 'p-valor')],
          ...coefs.map((c) => [c.name, c.beta, c.se, c.t, c.p])
        ]
      }
    ];
  }

  if (viewId === 'whatif') {
    const mc = vr.mc || {};
    const dcf = vr.dcf || {};
    const tor = vr.tornado || [];
    const dcfRows = dcf.years || [];
    return [
      {
        name: t('exp.sheet.wiDcf', 'Simulación & DCF'),
        rows: [
          [t('wi.thScen', 'Escenario'), 'WACC (%)', 'EBITDA Sim.', 'EV (DCF)', 'VaR 95%', 'CVaR 95%', 'P10', 'P50', 'P90', 'Prob > Ppto (%)'],
          [
            state?.datasetKey || 'WMT',
            state?.whatIf?.wacc ?? 7.5,
            vr.sim?.ebitda ?? '',
            dcf.invalid ? '' : (dcf.ev ?? ''),
            mc.var95 ?? '',
            mc.cvar95 ?? '',
            mc.p10 ?? '',
            mc.p50 ?? '',
            mc.p90 ?? '',
            mc.probBeat != null ? +(mc.probBeat * 100).toFixed(2) : ''
          ],
          [],
          ['Año', t('bi.thRevReal', 'Ingresos Real'), 'EBITDA', 'NOPAT', 'Δ NWC', 'FCF', 'PV (FCF)'],
          ...dcfRows.map((y) => [y.year, y.rev, y.ebitda, y.nopat, y.deltaNwc, y.fcf, y.pv])
        ]
      },
      {
        name: t('exp.sheet.wiTor', 'Tornado Sensibilidad'),
        rows: [
          [t('exp.colLever', 'Palanca'), t('chart.tornado.adverse', 'Escenario Adverso'), t('chart.tornado.favorable', 'Escenario Favorable')],
          ...tor.map((l) => [l.label, l.lo, l.hi])
        ]
      }
    ];
  }

  // explorer (default)
  const pivRows = Array.isArray(vr.rows) ? vr.rows : (vr.rows?.rows || []);
  const wc = vr.wc || {};
  const dp = vr.dupont || {};
  return [
    {
      name: t('exp.sheet.exPivot', 'Tabla Dinámica'),
      rows: [
        [
          t('ex.thDim', 'Dimensión Agrupada'),
          t('ex.thRows', 'Registros'),
          t('bi.thQty', 'Volumen Q'),
          t('bi.thRevReal', 'Ingresos Real'),
          t('bi.thRevBgt', 'Presupuesto'),
          t('bi.thAtt', '% Cump.'),
          t('bi.thEbitda', 'EBITDA ($)'),
          t('bi.thMargin', 'Margen %'),
          t('bi.thFcf', 'Flujo Caja Libre'),
          t('ex.thShare', 'Participación %'),
          t('ex.thPareto', 'Pareto Acum. %')
        ],
        ...pivRows.map((g) => [
          g.key, g.n, g.qty, g.revReal, g.revBudget,
          +(g.attainment * 100).toFixed(2), g.ebitdaReal, +(g.ebitdaMargin * 100).toFixed(2),
          g.fcfReal, +(g.share * 100).toFixed(2), +(g.paretoCum * 100).toFixed(2)
        ])
      ]
    },
    {
      name: t('exp.sheet.exLiq', 'Liquidez & DuPont'),
      rows: [
        ['DSO (d)', 'DIO (d)', 'DPO (d)', 'CCC (d)', t('ex.netMargin', 'Margen Neto'), t('ex.assetTurn', 'Rotación Activos'), t('ex.eqMult', 'Apalancamiento'), t('ex.roe', 'ROE DuPont')],
        [
          wc.dso != null ? +wc.dso.toFixed(2) : '',
          wc.dio != null ? +wc.dio.toFixed(2) : '',
          wc.dpo != null ? +wc.dpo.toFixed(2) : '',
          wc.ccc != null ? +wc.ccc.toFixed(2) : '',
          dp.netMargin != null ? +(dp.netMargin * 100).toFixed(2) : '',
          dp.assetTurnover != null ? +dp.assetTurnover.toFixed(3) : '',
          dp.equityMultiplier != null ? +dp.equityMultiplier.toFixed(3) : '',
          dp.roe != null ? +(dp.roe * 100).toFixed(2) : ''
        ]
      ]
    }
  ];
}

export function viewSheetsToCsv(sheets) {
  const safeSheets = Array.isArray(sheets) ? sheets : [];
  const lines = [];
  for (const sh of safeSheets) {
    lines.push(`# ${String(sh?.name || 'Sheet').replace(/[\r\n]+/g, ' ')}`);
    for (const row of sh?.rows || []) {
      const cells = (Array.isArray(row) ? row : []).map((cell) => {
        if (cell == null) return '';
        if (typeof cell === 'number') return Number.isFinite(cell) ? String(cell) : '';
        return csvSafeText(String(cell));
      });
      lines.push(cells.join(','));
    }
  }
  return `\ufeff${lines.join('\r\n')}\r\n`;
}
