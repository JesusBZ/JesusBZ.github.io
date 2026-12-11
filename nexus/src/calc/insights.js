import { fmtInt, fmtMoney, fmtPct } from '../core/format.js';
import { t } from '../core/i18n.js';

function clipRange(items) {
  return items.slice(0, 5);
}

export function insightsBi(kpis, comparatives) {
  const items = [];
  const agg = kpis?.agg || {};
  const attain = agg.attainment || 0;
  const gapRev = kpis?.gapRev || 0;
  items.push({
    id: 'bi-attainment',
    severity: attain >= 1 ? 'good' : (attain >= 0.96 ? 'warn' : 'risk'),
    text: t('ins.biAttain', 'Cumplimiento de ingresos en {att} con brecha de {gap} respecto al presupuesto.', {
      att: fmtPct(attain),
      gap: fmtMoney(gapRev, true)
    }),
    source: 'kpis.agg.attainment / kpis.gapRev'
  });

  const revComp = comparatives?.rows?.find((r) => r.id === 'revReal');
  if (revComp && revComp.ltm != null) {
    items.push({
      id: 'bi-comparatives',
      severity: (revComp.ltmYoyPct ?? 0) >= 0 ? 'good' : 'warn',
      text: t('ins.biComp', 'LTM de ingresos alcanza {ltm}{yoy} al corte {ym}.', {
        ltm: fmtMoney(revComp.ltm, true),
        yoy: revComp.ltmYoyPct != null ? ` (${fmtPct(revComp.ltmYoyPct, true)} YoY)` : '',
        ym: comparatives.refYm
      }),
      source: 'comparatives.rows[revReal].ltm / ltmYoyPct'
    });
  } else {
    items.push({
      id: 'bi-ebitda',
      severity: (agg.ebitdaMargin || 0) >= 0.12 ? 'good' : 'info',
      text: t('ins.biEbitda', 'EBITDA operativo de {eb} sobre margen neto de {marg}.', {
        eb: fmtMoney(agg.ebitdaReal || 0, true),
        marg: fmtPct(agg.ebitdaMargin || 0)
      }),
      source: 'kpis.agg.ebitdaReal / ebitdaMargin'
    });
  }

  const hhi = kpis?.hhi || 0;
  const hhiDesc = hhi > 2500
    ? t('ins.biHhiHigh', 'concentración alta')
    : (hhi >= 1500 ? t('ins.biHhiMod', 'concentración moderada') : t('ins.biHhiDiv', 'cartera diversificada'));
  items.push({
    id: 'bi-concentration',
    severity: hhi > 2500 ? 'warn' : 'info',
    text: t('ins.biHhi', 'Índice de concentración HHI en {hhi} pts ({desc}).', {
      hhi: fmtInt(hhi),
      desc: hhiDesc
    }),
    source: 'kpis.hhi'
  });

  const nAnom = kpis?.anomalies || 0;
  items.push({
    id: 'bi-control',
    severity: nAnom > 0 ? 'warn' : 'good',
    text: t('ins.biCtrl', 'Estabilidad mensual bajo control en {pct} ({n} anomalías Z-MAD detectadas sobre residuo estacional).', {
      pct: fmtPct(kpis?.pctInControl ?? 1),
      n: nAnom
    }),
    source: 'kpis.pctInControl / kpis.anomalies'
  });

  return clipRange(items);
}

export function insightsPnl(pnlVariance) {
  const items = [];
  const a = pnlVariance?.agg || {};
  const gapEb = (a.ebitdaReal || 0) - (a.ebitdaBudget || 0);
  items.push({
    id: 'pnl-gap',
    severity: gapEb >= 0 ? 'good' : 'risk',
    text: t('ins.pnlGap', 'EBITDA real ({real}) frente al presupuesto ({bgt}) genera una variación neta de {gap}.', {
      real: fmtMoney(a.ebitdaReal || 0, true),
      bgt: fmtMoney(a.ebitdaBudget || 0, true),
      gap: fmtMoney(gapEb, true)
    }),
    source: 'pnlVariance.agg.ebitdaReal / ebitdaBudget'
  });

  const drivers = [
    { name: 'Volumen (ΔQ)', val: pnlVariance?.cmVol || 0, key: 'cmVol' },
    { name: 'Mix de unidades', val: pnlVariance?.cmMix || 0, key: 'cmMix' },
    { name: 'Tarifa neta (ΔP)', val: pnlVariance?.cmPrice || 0, key: 'cmPrice' },
    { name: 'Costo unitario', val: pnlVariance?.cmCost || 0, key: 'cmCost' },
    { name: 'Gastos OPEX', val: pnlVariance?.dOpex || 0, key: 'dOpex' }
  ].sort((x, y) => Math.abs(y.val) - Math.abs(x.val));

  const top = drivers[0];
  items.push({
    id: 'pnl-top-driver',
    severity: top.val >= 0 ? 'good' : 'warn',
    text: t('ins.pnlTop', 'Principal motor del puente de EBITDA: {name} con impacto de {val}.', {
      name: top.name,
      val: fmtMoney(top.val, true)
    }),
    source: `pnlVariance.${top.key}`
  });

  const second = drivers[1];
  items.push({
    id: 'pnl-second-driver',
    severity: second.val >= 0 ? 'info' : 'warn',
    text: t('ins.pnlSecond', 'Segundo componente relevante: {name} aporta {val}; efecto mix total en ingresos = {mix}.', {
      name: second.name,
      val: fmtMoney(second.val, true),
      mix: fmtMoney(pnlVariance?.revMix || 0, true)
    }),
    source: `pnlVariance.${second.key} / pnlVariance.revMix`
  });

  const fcfConv = (a.ebitdaReal || 0) > 0 ? (a.fcfReal || 0) / a.ebitdaReal : 0;
  items.push({
    id: 'pnl-fcf-conv',
    severity: fcfConv >= 0.55 ? 'good' : 'warn',
    text: t('ins.pnlFcf', 'Conversión de EBITDA a Flujo de Caja Libre (FCF) en {conv} ({fcf}).', {
      conv: fmtPct(fcfConv),
      fcf: fmtMoney(a.fcfReal || 0, true)
    }),
    source: 'pnlVariance.agg.fcfReal / ebitdaReal'
  });

  return clipRange(items);
}

export function insightsAnalytics(suite) {
  const items = [];
  if (!suite || suite.insufficient) {
    return [
      {
        id: 'an-insuf-1',
        severity: 'warn',
        text: t('ins.anInsuf1', 'Serie insuficiente ({n} meses): se requieren al menos 4 meses para Holt-Winters.', { n: suite?.count || 0 }),
        source: 'suite.count'
      },
      {
        id: 'an-insuf-2',
        severity: 'info',
        text: t('ins.anInsuf2', 'Amplía el filtro temporal para habilitar backtest de origen móvil (mínimo 27 meses).'),
        source: 'suite.backtest'
      },
      {
        id: 'an-insuf-3',
        severity: 'info',
        text: t('ins.anInsuf3', 'Con menos de 24 meses no se estima estacionalidad mensual ni descomposición STL/clásica.'),
        source: 'suite.decompose'
      }
    ];
  }

  const btModels = suite.backtest?.models || [];
  if (!suite.backtest?.unavailable && btModels.length > 0) {
    const best = btModels[0];
    const snaive = btModels.find((m) => m.id === 'snaive');
    items.push({
      id: 'an-backtest',
      severity: best.mase < 1 ? 'good' : 'warn',
      text: t('ins.anBt', 'Mejor modelo en validación fuera de muestra: {label} con MAPE {mape} y MASE {mase}{cmp}.', {
        label: best.label,
        mape: fmtPct(best.mape),
        mase: best.mase.toFixed(2),
        cmp: snaive ? t('ins.anBtVs', ' (vs Naive estacional {sn})', { sn: fmtPct(snaive.mape) }) : ''
      }),
      source: 'suite.backtest.models[0]'
    });
  } else {
    items.push({
      id: 'an-hw-fit',
      severity: 'info',
      text: t('ins.anFit', 'Ajuste {label} en muestra: MAPE {mape} y R² {r2}%.', {
        label: suite.modelLabel || suite.model,
        mape: fmtPct(suite.mape || 0),
        r2: ((suite.r2 || 0) * 100).toFixed(1)
      }),
      source: 'suite.mape / suite.r2'
    });
  }

  const anomItems = suite.anomalyDetail?.items || [];
  if (anomItems.length > 0) {
    const a0 = anomItems[0];
    items.push({
      id: 'an-outliers',
      severity: 'warn',
      text: t('ins.anOut', 'Detectados {n} meses atípicos; destacado {ym} (Z-MAD={z}{drv}).', {
        n: anomItems.length,
        ym: a0.ym,
        z: a0.zMad.toFixed(2),
        drv: a0.driver ? `, driver: ${a0.driver.text}` : ''
      }),
      source: 'suite.anomalyDetail.items[0]'
    });
  } else {
    items.push({
      id: 'an-no-outliers',
      severity: 'good',
      text: t('ins.anNoOut', 'Sin meses atípicos significativos bajo Z-MAD, IQR ni GESD en los residuos.'),
      source: 'suite.anomalyDetail.items'
    });
  }

  if (suite.ols && !suite.ols.insufficient) {
    const olsW = suite.ols.warnings || [];
    items.push({
      id: 'an-ols',
      severity: olsW.length > 1 ? 'warn' : 'info',
      text: t('ins.anOls', 'Regresión MCO alcanza R² ajustado = {r2}% (DW={dw}, BP p={bp}). {w}', {
        r2: (suite.ols.r2Adj * 100).toFixed(1),
        dw: suite.ols.durbinWatson.toFixed(2),
        bp: suite.ols.breuschPagan.pValue.toFixed(3),
        w: olsW[0] || ''
      }).trim(),
      source: 'suite.ols.r2Adj / durbinWatson / breuschPagan'
    });
  }

  const labels = suite.corrLabels || [];
  const details = suite.corrDetails || [];
  let bestPair = null;
  for (let r = 0; r < details.length; r += 1) {
    for (let c = r + 1; c < details[r].length; c += 1) {
      const d = details[r][c];
      if (!bestPair || Math.abs(d.r) > Math.abs(bestPair.r)) {
        bestPair = { a: labels[r], b: labels[c], r: d.r, stars: d.stars };
      }
    }
  }
  if (bestPair) {
    items.push({
      id: 'an-corr',
      severity: 'info',
      text: t('ins.anCorr', 'Mayor correlación observada: {a} vs {b} con r = {r} ({stars}).', {
        a: bestPair.a,
        b: bestPair.b,
        r: bestPair.r.toFixed(3),
        stars: bestPair.stars || 'ns'
      }),
      source: 'suite.corrDetails'
    });
  }

  return clipRange(items);
}

export function insightsWhatIf(sim, mc, sensitivity, dcf) {
  const items = [];
  if (mc) {
    items.push({
      id: 'wi-mc-prob',
      severity: mc.probBeat >= 0.55 ? 'good' : (mc.probBeat >= 0.40 ? 'warn' : 'risk'),
      text: t('ins.wiProb', 'Probabilidad simulada de superar el presupuesto EBITDA: {p} ({n} iteraciones, P50={p50}).', {
        p: fmtPct(mc.probBeat),
        n: fmtInt(mc.nSim),
        p50: fmtMoney(mc.p50, true)
      }),
      source: 'mc.probBeat / mc.p50'
    });
    const convTxt = mc.converged
      ? t('ins.wiConvOk', 'Convergido (semiancho IC ±{hw}%).', { hw: mc.relHalfWidthPct.toFixed(2) })
      : t('ins.wiConvNo', 'No convergido aún (<0.5%: actual ±{hw}%) — aumenta iteraciones.', { hw: mc.relHalfWidthPct.toFixed(2) });
    items.push({
      id: 'wi-mc-risk',
      severity: 'warn',
      text: t('ins.wiRisk', 'VaR 95% de déficit respecto a media: {var} (CVaR 95%: {cvar}). {conv}', {
        var: fmtMoney(mc.var95, true),
        cvar: fmtMoney(mc.cvar95, true),
        conv: convTxt
      }),
      source: 'mc.var95 / mc.cvar95 / mc.relHalfWidthPct'
    });
  }

  const be = sensitivity?.breakeven;
  if (be) {
    items.push({
      id: 'wi-dol',
      severity: be.safetyMarginPct >= 0.20 ? 'good' : 'warn',
      text: t('ins.wiDol', 'Punto de equilibrio en ingresos = {be} (margen de seguridad {ms}) con apalancamiento operativo DOL = {dol}.', {
        be: fmtMoney(be.breakevenRev, true),
        ms: fmtPct(be.safetyMarginPct),
        dol: Number.isFinite(be.dol) ? `${be.dol.toFixed(2)}x` : 'N/A'
      }),
      source: 'sensitivity.breakeven'
    });
  }

  if (dcf) {
    if (dcf.invalid) {
      items.push({
        id: 'wi-dcf-invalid',
        severity: 'risk',
        text: t('ins.wiDcfBad', 'Valoración DCF inválida: {w}. Reduce el crecimiento perpetuo o sube el WACC.', { w: dcf.warning }),
        source: 'dcf.warning'
      });
    } else {
      items.push({
        id: 'wi-dcf',
        severity: dcf.tvShare > 0.80 ? 'warn' : 'info',
        text: t('ins.wiDcf', 'Valor Empresa (EV) DCF = {ev}, con {share} concentrado en Valor Terminal (WACC {wacc}).', {
          ev: fmtMoney(dcf.ev, true),
          share: fmtPct(dcf.tvShare),
          wacc: fmtPct(dcf.wacc)
        }),
        source: 'dcf.ev / dcf.tvShare'
      });
    }
  } else if (sim) {
    items.push({
      id: 'wi-sim',
      severity: 'info',
      text: t('ins.wiSim', 'EBITDA del escenario configurado: {eb} (margen {marg}).', {
        eb: fmtMoney(sim.ebitda, true),
        marg: fmtPct(sim.margin)
      }),
      source: 'sim.ebitda / sim.margin'
    });
  }

  return clipRange(items);
}

export function insightsExplorer(pivot, wc, dupont) {
  const items = [];
  const rows = pivot?.rows || [];
  const top80Count = rows.filter((r) => r.isTop80).length;
  const leader = rows.slice().sort((a, b) => b.revReal - a.revReal)[0];
  items.push({
    id: 'ex-pareto',
    severity: 'info',
    text: leader
      ? t('ins.exPareto', 'Ley Pareto 80/20: {top} de {tot} categorías explican ~80% del ingreso; líder "{leader}" con {rev} ({share}).', {
        top: top80Count,
        tot: rows.length,
        leader: leader.key,
        rev: fmtMoney(leader.revReal, true),
        share: fmtPct(leader.share)
      })
      : t('ins.exParetoEmpty', 'Sin categorías activas bajo los filtros actuales.'),
    source: 'pivot.rows'
  });

  if (wc && wc.nMonths > 0) {
    const delta = wc.delta
      ? t('ins.exCccDelta', ' Variación vs 12M previos: {d} días.', { d: `${wc.delta.ccc >= 0 ? '+' : ''}${wc.delta.ccc.toFixed(1)}` })
      : '';
    items.push({
      id: 'ex-ccc',
      severity: wc.ccc <= 45 ? 'good' : 'warn',
      text: t('ins.exCcc', 'Ciclo de Conversión de Caja (CCC): {ccc} días (DSO {dso} + DIO {dio} − DPO {dpo}).{delta}', {
        ccc: wc.ccc.toFixed(1),
        dso: wc.dso.toFixed(1),
        dio: wc.dio.toFixed(1),
        dpo: wc.dpo.toFixed(1),
        delta
      }),
      source: 'wc.ccc / wc.dso / wc.dio / wc.dpo'
    });
  } else {
    items.push({
      id: 'ex-ccc-empty',
      severity: 'info',
      text: t('ins.exCccEmpty', 'Sin datos suficientes de capital de trabajo para estimar el Ciclo de Conversión de Caja.'),
      source: 'wc'
    });
  }

  if (dupont && !dupont.invalid) {
    items.push({
      id: 'ex-dupont',
      severity: dupont.roe >= 0.12 ? 'good' : 'info',
      text: t('ins.exDupont', 'ROE DuPont = {roe} (Margen neto {nm} × Rotación {at}x × Apalancamiento {em}x).', {
        roe: fmtPct(dupont.roe),
        nm: fmtPct(dupont.netMargin),
        at: dupont.assetTurnover.toFixed(2),
        em: dupont.equityMultiplier.toFixed(2)
      }),
      source: 'dupont.roe / netMargin / assetTurnover / equityMultiplier'
    });
  } else {
    items.push({
      id: 'ex-dupont-na',
      severity: 'warn',
      text: dupont?.warning || t('ins.exDupontNa', 'Descomposición DuPont no disponible sin métricas de ingresos o balance válidas.'),
      source: 'dupont.warning'
    });
  }

  return clipRange(items);
}
