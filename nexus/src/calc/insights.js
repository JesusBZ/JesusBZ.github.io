import { fmtMoney, fmtPct } from '../core/format.js';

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
    text: `Cumplimiento de ingresos en ${fmtPct(attain)} con brecha de ${fmtMoney(gapRev, true)} respecto al presupuesto.`,
    source: 'kpis.agg.attainment / kpis.gapRev'
  });

  const revComp = comparatives?.rows?.find((r) => r.id === 'revReal');
  if (revComp && revComp.ltm != null) {
    items.push({
      id: 'bi-comparatives',
      severity: (revComp.ltmYoyPct ?? 0) >= 0 ? 'good' : 'warn',
      text: `LTM de ingresos alcanza ${fmtMoney(revComp.ltm, true)}${revComp.ltmYoyPct != null ? ` (${fmtPct(revComp.ltmYoyPct, true)} YoY)` : ''} al corte ${comparatives.refYm}.`,
      source: 'comparatives.rows[revReal].ltm / ltmYoyPct'
    });
  } else {
    items.push({
      id: 'bi-ebitda',
      severity: (agg.ebitdaMargin || 0) >= 0.12 ? 'good' : 'info',
      text: `EBITDA operativo de ${fmtMoney(agg.ebitdaReal || 0, true)} sobre margen neto de ${fmtPct(agg.ebitdaMargin || 0)}.`,
      source: 'kpis.agg.ebitdaReal / ebitdaMargin'
    });
  }

  const hhi = kpis?.hhi || 0;
  items.push({
    id: 'bi-concentration',
    severity: hhi > 2500 ? 'warn' : 'info',
    text: `Índice de concentración HHI en ${hhi.toLocaleString('en-US')} pts (${hhi > 2500 ? 'concentración alta' : (hhi >= 1500 ? 'concentración moderada' : 'cartera diversificada')}).`,
    source: 'kpis.hhi'
  });

  const nAnom = kpis?.anomalies || 0;
  items.push({
    id: 'bi-control',
    severity: nAnom > 0 ? 'warn' : 'good',
    text: `Estabilidad mensual bajo control en ${fmtPct(kpis?.pctInControl ?? 1)} (${nAnom} anomalías Z-MAD detectadas sobre residuo estacional).`,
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
    text: `EBITDA real (${fmtMoney(a.ebitdaReal || 0, true)}) frente al presupuesto (${fmtMoney(a.ebitdaBudget || 0, true)}) genera una variación neta de ${fmtMoney(gapEb, true)}.`,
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
    text: `Principal motor del puente de EBITDA: ${top.name} con impacto de ${fmtMoney(top.val, true)}.`,
    source: `pnlVariance.${top.key}`
  });

  const second = drivers[1];
  items.push({
    id: 'pnl-second-driver',
    severity: second.val >= 0 ? 'info' : 'warn',
    text: `Segundo componente relevante: ${second.name} aporta ${fmtMoney(second.val, true)}; efecto mix total en ingresos = ${fmtMoney(pnlVariance?.revMix || 0, true)}.`,
    source: `pnlVariance.${second.key} / pnlVariance.revMix`
  });

  const fcfConv = (a.ebitdaReal || 0) > 0 ? (a.fcfReal || 0) / a.ebitdaReal : 0;
  items.push({
    id: 'pnl-fcf-conv',
    severity: fcfConv >= 0.55 ? 'good' : 'warn',
    text: `Conversión de EBITDA a Flujo de Caja Libre (FCF) en ${fmtPct(fcfConv)} (${fmtMoney(a.fcfReal || 0, true)}).`,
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
        text: `Serie insuficiente (${suite?.count || 0} meses): se requieren al menos 4 meses para Holt-Winters.`,
        source: 'suite.count'
      },
      {
        id: 'an-insuf-2',
        severity: 'info',
        text: 'Amplía el filtro temporal para habilitar backtest de origen móvil (mínimo 27 meses).',
        source: 'suite.backtest'
      },
      {
        id: 'an-insuf-3',
        severity: 'info',
        text: 'Con menos de 24 meses no se estima estacionalidad mensual ni descomposición STL/clásica.',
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
      text: `Mejor modelo en validación fuera de muestra: ${best.label} con MAPE ${fmtPct(best.mape)} y MASE ${best.mase.toFixed(2)}${snaive ? ` (vs Naive estacional ${fmtPct(snaive.mape)})` : ''}.`,
      source: 'suite.backtest.models[0]'
    });
  } else {
    items.push({
      id: 'an-hw-fit',
      severity: 'info',
      text: `Ajuste ${suite.modelLabel || suite.model} en muestra: MAPE ${fmtPct(suite.mape || 0)} y R² ${((suite.r2 || 0) * 100).toFixed(1)}%.`,
      source: 'suite.mape / suite.r2'
    });
  }

  const anomItems = suite.anomalyDetail?.items || [];
  if (anomItems.length > 0) {
    const a0 = anomItems[0];
    items.push({
      id: 'an-outliers',
      severity: 'warn',
      text: `Detectados ${anomItems.length} meses atípicos; destacado ${a0.ym} (Z-MAD=${a0.zMad.toFixed(2)}${a0.driver ? `, driver: ${a0.driver.text}` : ''}).`,
      source: 'suite.anomalyDetail.items[0]'
    });
  } else {
    items.push({
      id: 'an-no-outliers',
      severity: 'good',
      text: 'Sin meses atípicos significativos bajo Z-MAD, IQR ni GESD en los residuos.',
      source: 'suite.anomalyDetail.items'
    });
  }

  if (suite.ols && !suite.ols.insufficient) {
    const olsW = suite.ols.warnings || [];
    items.push({
      id: 'an-ols',
      severity: olsW.length > 1 ? 'warn' : 'info',
      text: `Regresión MCO alcanza R² ajustado = ${(suite.ols.r2Adj * 100).toFixed(1)}% (DW=${suite.ols.durbinWatson.toFixed(2)}, BP p=${suite.ols.breuschPagan.pValue.toFixed(3)}). ${olsW[0] || ''}`.trim(),
      source: 'suite.ols.r2Adj / durbinWatson / breuschPagan'
    });
  }

  // Strongest off-diagonal correlation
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
      text: `Mayor correlación observada: ${bestPair.a} vs ${bestPair.b} con r = ${bestPair.r.toFixed(3)} (${bestPair.stars || 'ns'}).`,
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
      text: `Probabilidad simulada de superar el presupuesto EBITDA: ${fmtPct(mc.probBeat)} (${mc.nSim.toLocaleString('en-US')} iteraciones, P50=${fmtMoney(mc.p50, true)}).`,
      source: 'mc.probBeat / mc.p50'
    });
    items.push({
      id: 'wi-mc-risk',
      severity: 'warn',
      text: `VaR 95% de déficit respecto a media: ${fmtMoney(mc.var95, true)} (CVaR 95%: ${fmtMoney(mc.cvar95, true)}). ${mc.converged ? `Convergido (semiancho IC ±${mc.relHalfWidthPct.toFixed(2)}%).` : `No convergido aún (<0.5%: actual ±${mc.relHalfWidthPct.toFixed(2)}%) — aumenta iteraciones.`}`,
      source: 'mc.var95 / mc.cvar95 / mc.relHalfWidthPct'
    });
  }

  const be = sensitivity?.breakeven;
  if (be) {
    items.push({
      id: 'wi-dol',
      severity: be.safetyMarginPct >= 0.20 ? 'good' : 'warn',
      text: `Punto de equilibrio en ingresos = ${fmtMoney(be.breakevenRev, true)} (margen de seguridad ${fmtPct(be.safetyMarginPct)}) con apalancamiento operativo DOL = ${Number.isFinite(be.dol) ? be.dol.toFixed(2) + 'x' : 'N/A'}.`,
      source: 'sensitivity.breakeven'
    });
  }

  if (dcf) {
    if (dcf.invalid) {
      items.push({
        id: 'wi-dcf-invalid',
        severity: 'risk',
        text: `Valoración DCF inválida: ${dcf.warning}. Reduce el crecimiento perpetuo o sube el WACC.`,
        source: 'dcf.warning'
      });
    } else {
      items.push({
        id: 'wi-dcf',
        severity: dcf.tvShare > 0.80 ? 'warn' : 'info',
        text: `Valor Empresa (EV) DCF = ${fmtMoney(dcf.ev, true)}, con ${fmtPct(dcf.tvShare)} concentrado en Valor Terminal (WACC ${fmtPct(dcf.wacc)}).`,
        source: 'dcf.ev / dcf.tvShare'
      });
    }
  } else if (sim) {
    items.push({
      id: 'wi-sim',
      severity: 'info',
      text: `EBITDA del escenario configurado: ${fmtMoney(sim.ebitda, true)} (margen ${fmtPct(sim.margin)}).`,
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
      ? `Ley Pareto 80/20: ${top80Count} de ${rows.length} categorías explican ~80% del ingreso; líder "${leader.key}" con ${fmtMoney(leader.revReal, true)} (${fmtPct(leader.share)}).`
      : 'Sin categorías activas bajo los filtros actuales.',
    source: 'pivot.rows'
  });

  if (wc && wc.nMonths > 0) {
    items.push({
      id: 'ex-ccc',
      severity: wc.ccc <= 45 ? 'good' : 'warn',
      text: `Ciclo de Conversión de Caja (CCC): ${wc.ccc.toFixed(1)} días (DSO ${wc.dso.toFixed(1)} + DIO ${wc.dio.toFixed(1)} − DPO ${wc.dpo.toFixed(1)}).${wc.delta ? ` Variación vs 12M previos: ${wc.delta.ccc >= 0 ? '+' : ''}${wc.delta.ccc.toFixed(1)} días.` : ''}`,
      source: 'wc.ccc / wc.dso / wc.dio / wc.dpo'
    });
  } else {
    items.push({
      id: 'ex-ccc-empty',
      severity: 'info',
      text: 'Sin datos suficientes de capital de trabajo para estimar el Ciclo de Conversión de Caja.',
      source: 'wc'
    });
  }

  if (dupont && !dupont.invalid) {
    items.push({
      id: 'ex-dupont',
      severity: dupont.roe >= 0.12 ? 'good' : 'info',
      text: `ROE DuPont = ${fmtPct(dupont.roe)} (Margen neto ${fmtPct(dupont.netMargin)} × Rotación ${dupont.assetTurnover.toFixed(2)}x × Apalancamiento ${dupont.equityMultiplier.toFixed(2)}x).`,
      source: 'dupont.roe / netMargin / assetTurnover / equityMultiplier'
    });
  } else {
    items.push({
      id: 'ex-dupont-na',
      severity: 'warn',
      text: dupont?.warning || 'Descomposición DuPont no disponible sin métricas de ingresos o balance válidas.',
      source: 'dupont.warning'
    });
  }

  return clipRange(items);
}
