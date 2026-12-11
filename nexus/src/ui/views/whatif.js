import { esc, fmtInt, fmtMoney, fmtPct } from '../../core/format.js';
import { t } from '../../core/i18n.js';
import { aggregateColumnar, groupByColumnar } from '../../data/columnar.js';
import { evalScenario } from '../../calc/scenario.js';
import { getPalette } from '../../charts/palette.js';
import { buildTornadoOption } from '../../charts/options/tornado.js';
import { buildMcHistOption } from '../../charts/options/mcHist.js';
import { buildMcCdfOption } from '../../charts/options/mcCdf.js';
import { buildMcConvOption } from '../../charts/options/mcConv.js';
import { buildSpiderOption } from '../../charts/options/spider.js';
import { buildHeatOption } from '../../charts/options/heat.js';
import { renderInsightsDom, setKpi } from '../chrome.js';
import { loadSavedScenarios } from '../scenarios.js';

export function renderSavedScenariosDom() {
  const tb = document.getElementById('tbScenarios');
  if (!tb) return;
  const list = loadSavedScenarios();
  if (!list.length) {
    tb.innerHTML = `<tr><td colspan="6" style="color:var(--text-muted);text-align:center;">${esc(t('wi.scenEmpty', 'Guarda escenarios para compararlos lado a lado (máx. 8).'))}</td></tr>`;
    return;
  }
  const delLabel = t('btn.delete', 'Eliminar');
  tb.innerHTML = list.map((s) => (
    '<tr>' +
    `<td>${esc(s.name)}</td>` +
    `<td>${fmtMoney(s.summary?.ebitda || 0, true)}</td>` +
    `<td>${fmtMoney(s.summary?.ev || 0, true)}</td>` +
    `<td>${fmtPct(s.summary?.probBeat || 0)}</td>` +
    `<td>${fmtMoney(s.summary?.var95 || 0, true)}</td>` +
    `<td><button type="button" class="nx-btn nx-btn-sm" data-del-scenario="${esc(s.id)}">${esc(delLabel)}</button></td>` +
    '</tr>'
  )).join('');
}

function renderDcfDom(dcf, sensitivity) {
  const beEl = document.getElementById('beSummary');
  if (beEl && sensitivity?.breakeven) {
    const be = sensitivity.breakeven;
    const dolTxt = Number.isFinite(be.dol) ? `${be.dol.toFixed(2)}x` : 'N/A';
    beEl.innerHTML =
      `<span>${esc(t('wi.beRev', 'Equilibrio Ingresos:'))} <strong>${fmtMoney(be.breakevenRev, true)}</strong></span>` +
      `<span>${esc(t('wi.beSafety', 'Margen Seguridad:'))} <strong>${fmtPct(be.safetyMarginPct)}</strong></span>` +
      `<span>${esc(t('wi.beDol', 'Apalancamiento Operativo (DOL):'))} <strong>${dolTxt}</strong></span>`;
  }

  const dcfEl = document.getElementById('dcfSummary');
  const tbDcf = document.getElementById('tbDcf');
  if (!dcf) return;
  if (dcf.invalid) {
    if (dcfEl) dcfEl.innerHTML = `<span class="delta-neg">${esc(dcf.warning)}</span>`;
    if (tbDcf) tbDcf.innerHTML = '';
    return;
  }
  if (dcfEl) {
    dcfEl.innerHTML =
      `<span>${esc(t('wi.dcfPvFlows', 'VP Flujos 5A:'))} <strong>${fmtMoney(dcf.sumPvFcf, true)}</strong></span>` +
      `<span>${esc(t('wi.dcfPvTv', 'VP Valor Terminal:'))} <strong>${fmtMoney(dcf.pvTv, true)} (${fmtPct(dcf.tvShare)})</strong></span>` +
      `<span>${esc(t('wi.dcfEv', 'Valor Empresa (EV):'))} <strong>${fmtMoney(dcf.ev, true)}</strong></span>`;
  }
  if (tbDcf) {
    tbDcf.innerHTML = (dcf.years || []).map((y) => (
      '<tr>' +
      `<td>${esc(t('wi.dcfYear', 'Año {y}', { y: y.year }))}</td>` +
      `<td>${fmtMoney(y.rev, true)}</td>` +
      `<td>${fmtMoney(y.ebitda, true)}</td>` +
      `<td>${fmtMoney(y.nopat, true)}</td>` +
      `<td>${fmtMoney(y.deltaNwc, true)}</td>` +
      `<td>${fmtMoney(y.fcf, true)}</td>` +
      `<td>${fmtMoney(y.pv, true)}</td>` +
      '</tr>'
    )).join('');
  }
}

export function renderWhatIfDeterministicSync(table, indices, state) {
  const base = aggregateColumnar(table, indices);
  const nMonths = Math.max(1, groupByColumnar(table, indices, 'ym').length);
  const w = state.whatIf;
  const sim = evalScenario(base, w.dQ / 100, w.dP / 100, w.elast, w.dCogs / 100, w.dOpex / 100, w.wacc, nMonths);
  const dEb = sim.ebitda - base.ebitdaReal;

  setKpi(
    'simKpiRev',
    fmtMoney(sim.rev, true),
    `<span class="${sim.rev >= base.revReal ? 'delta-pos' : 'delta-neg'}">${esc(t('wi.baseAnnual', 'Base: {val} ({n}M)', { val: fmtMoney(base.revReal, true), n: nMonths }))}</span>`
  );
  setKpi(
    'simKpiEbitda',
    fmtMoney(sim.ebitda, true),
    `<span class="${dEb >= 0 ? 'delta-pos' : 'delta-neg'}">${dEb >= 0 ? '+' : ''}${fmtMoney(dEb, true)} (${fmtPct(sim.margin)})</span>`
  );
  setKpi(
    'simKpiNpv',
    fmtMoney(sim.npv5y, true),
    `<span class="delta-neu">WACC ${w.wacc.toFixed(1)}% &middot; ${esc(t('wi.annualBadge', 'Base Anual ({n}M)', { n: nMonths }))}</span>`
  );
}

export async function renderWhatIfAsync(state, client, registry, trackPending, metricsHook, resultsSink) {
  const progEl = document.getElementById('mcProgress');
  const statusEl = document.getElementById('mcStatus');
  const convEl = document.getElementById('mcConvStatus');
  const badgeEl = document.getElementById('mcBadge');
  const iterLabel = Number(state.mcIterations || 2000);

  if (badgeEl) badgeEl.textContent = t('wi.mcIterBadge', '{n} Iteraciones', { n: fmtInt(iterLabel) });
  if (metricsHook) metricsHook.mcProgressEvents = 0;
  if (progEl) {
    progEl.value = 0;
    progEl.style.display = 'block';
  }
  if (statusEl) {
    statusEl.textContent = t('wi.mcRunning', 'Ejecutando {n} iteraciones · semilla {seed}...', {
      n: fmtInt(iterLabel),
      seed: state.mcSeed
    });
  }

  const res = await trackPending(() =>
    client.runMonteCarlo(
      state.filters,
      state.whatIf,
      state.mcSeed,
      iterLabel,
      (msg) => {
        if (metricsHook) metricsHook.mcProgressEvents += 1;
        if (progEl && msg.total > 0) {
          progEl.value = Math.min(100, Math.round((msg.done / msg.total) * 100));
        }
        if (statusEl) {
          statusEl.textContent = t('wi.mcProg', '{done} / {total} iteraciones · semilla {seed}', {
            done: fmtInt(msg.done),
            total: fmtInt(msg.total),
            seed: state.mcSeed
          });
        }
      },
      {
        calendar: state.calendar,
        dist: state.mcDist,
        sampling: state.mcSampling,
        corr: state.mcCorr,
        dcf: state.dcf
      }
    )
  );

  if (!res || res.cancelled || !res.result) return;

  const { base, sim, tornado, mc, sensitivity, wc, dcf, insights } = res.result;
  if (metricsHook) metricsHook.lastMcMs = mc.elapsedMs;
  if (progEl) progEl.value = 100;
  if (statusEl) {
    statusEl.textContent = t('wi.mcDone', '{n} iteraciones · {smp} · {dist} · {corr} · {ms} ms', {
      n: fmtInt(mc.nSim),
      smp: mc.sampling.toUpperCase(),
      dist: mc.dist,
      corr: mc.corr,
      ms: mc.elapsedMs.toFixed(1)
    });
  }
  if (convEl) {
    const hw = mc.relHalfWidthPct.toFixed(2);
    convEl.textContent = mc.converged
      ? t('wi.convOk', 'Convergido (±{hw}% < 0.5%)', { hw })
      : t('wi.convNo', 'No convergido (<0.5%) — aumente iteraciones (±{hw}%)', { hw });
    convEl.className = mc.converged ? 'delta-pos' : 'delta-neg';
  }

  setKpi(
    'simKpiVar',
    fmtMoney(mc.var95, true),
    `<span class="delta-neg">P5: ${fmtMoney(mc.p05, true)} · CVaR: ${fmtMoney(mc.cvar95, true)}</span>`
  );
  setKpi(
    'simKpiProb',
    fmtPct(mc.probBeat),
    `<span class="${mc.probBeat >= 0.5 ? 'delta-pos' : 'delta-neg'}">${esc(t('kpi.vsPpto', 'vs Ppto: {val}', { val: fmtMoney(base.ebitdaBudget, true) }))}</span>`
  );

  renderDcfDom(dcf, sensitivity);
  renderSavedScenariosDom();
  renderInsightsDom('whatif', insights || []);

  if (resultsSink) {
    resultsSink.mc = mc;
    resultsSink.sensitivity = sensitivity;
    resultsSink.dcf = dcf;
    resultsSink.liquidity = wc;
    resultsSink.lastSimSummary = {
      ebitda: sim.ebitda,
      ev: dcf?.invalid ? 0 : (dcf?.ev || 0),
      probBeat: mc.probBeat,
      var95: mc.var95
    };
    if (insights) resultsSink.insights.whatif = insights;
    if (!resultsSink.views) resultsSink.views = {};
    resultsSink.views.whatif = {
      base,
      sim,
      tornado,
      mc,
      sensitivity,
      dcf,
      savedScenarios: loadSavedScenarios()
    };
  }

  const pal = getPalette(state.resolvedTheme || state.theme, state.palette);
  registry.setOption('cSimTornado', buildTornadoOption(tornado, pal));
  registry.setOption('cSimMonteCarlo', buildMcHistOption(mc, pal));
  registry.setOption('cSimCdf', buildMcCdfOption(mc, base.ebitdaBudget, pal));
  registry.setOption('cSimConv', buildMcConvOption(mc, pal));
  registry.setOption('cSimSpider', buildSpiderOption(sensitivity?.spider, pal));
  registry.setOption('cSimHeat', buildHeatOption(sensitivity?.heatmap, pal));
}
