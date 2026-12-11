import { esc, fmtMoney, fmtPct } from '../../core/format.js';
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
    tb.innerHTML = '<tr><td colspan="6" style="color:var(--text-muted);text-align:center;">Guarda escenarios para compararlos lado a lado (máx. 8).</td></tr>';
    return;
  }
  tb.innerHTML = list.map((s) => (
    '<tr>' +
    `<td>${esc(s.name)}</td>` +
    `<td>${fmtMoney(s.summary?.ebitda || 0, true)}</td>` +
    `<td>${fmtMoney(s.summary?.ev || 0, true)}</td>` +
    `<td>${fmtPct(s.summary?.probBeat || 0)}</td>` +
    `<td>${fmtMoney(s.summary?.var95 || 0, true)}</td>` +
    `<td><button type="button" class="nx-btn nx-btn-sm" data-del-scenario="${esc(s.id)}">Eliminar</button></td>` +
    '</tr>'
  )).join('');
}

function renderDcfDom(dcf, sensitivity) {
  const beEl = document.getElementById('beSummary');
  if (beEl && sensitivity?.breakeven) {
    const be = sensitivity.breakeven;
    beEl.innerHTML =
      `<span>Equilibrio Ingresos: <strong>${fmtMoney(be.breakevenRev, true)}</strong></span>` +
      `<span>Margen Seguridad: <strong>${fmtPct(be.safetyMarginPct)}</strong></span>` +
      `<span>Apalancamiento Operativo (DOL): <strong>${Number.isFinite(be.dol) ? be.dol.toFixed(2) + 'x' : 'N/A'}</strong></span>`;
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
      `<span>VP Flujos 5A: <strong>${fmtMoney(dcf.sumPvFcf, true)}</strong></span>` +
      `<span>VP Valor Terminal: <strong>${fmtMoney(dcf.pvTv, true)} (${fmtPct(dcf.tvShare)})</strong></span>` +
      `<span>Valor Empresa (EV): <strong>${fmtMoney(dcf.ev, true)}</strong></span>`;
  }
  if (tbDcf) {
    tbDcf.innerHTML = (dcf.years || []).map((y) => (
      '<tr>' +
      `<td>Año ${y.year}</td>` +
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
    `<span class="${sim.rev >= base.revReal ? 'delta-pos' : 'delta-neg'}">Base: ${fmtMoney(base.revReal, true)}</span>`
  );
  setKpi(
    'simKpiEbitda',
    fmtMoney(sim.ebitda, true),
    `<span class="${dEb >= 0 ? 'delta-pos' : 'delta-neg'}">${dEb >= 0 ? '+' : ''}${fmtMoney(dEb, true)} (${fmtPct(sim.margin)})</span>`
  );
  setKpi(
    'simKpiNpv',
    fmtMoney(sim.npv5y, true),
    `<span class="delta-neu">WACC ${w.wacc.toFixed(1)}% &middot; Base Anual (${nMonths}M)</span>`
  );
}

export async function renderWhatIfAsync(state, client, ensureECharts, registry, trackPending, metricsHook, resultsSink) {
  const progEl = document.getElementById('mcProgress');
  const statusEl = document.getElementById('mcStatus');
  const convEl = document.getElementById('mcConvStatus');
  const badgeEl = document.getElementById('mcBadge');
  const iterLabel = Number(state.mcIterations || 2000);

  if (badgeEl) badgeEl.textContent = `${iterLabel.toLocaleString('en-US')} Iteraciones`;
  if (metricsHook) metricsHook.mcProgressEvents = 0;
  if (progEl) {
    progEl.value = 0;
    progEl.style.display = 'block';
  }
  if (statusEl) {
    statusEl.textContent = `Ejecutando ${iterLabel.toLocaleString('en-US')} iteraciones · semilla ${state.mcSeed}...`;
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
          statusEl.textContent = `${msg.done.toLocaleString('en-US')} / ${msg.total.toLocaleString('en-US')} iteraciones · semilla ${state.mcSeed}`;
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
    statusEl.textContent = `${mc.nSim.toLocaleString('en-US')} iteraciones · ${mc.sampling.toUpperCase()} · ${mc.dist} · ${mc.corr} · ${mc.elapsedMs.toFixed(1)} ms`;
  }
  if (convEl) {
    convEl.textContent = mc.converged
      ? `Convergido (±${mc.relHalfWidthPct.toFixed(2)}% < 0.5%)`
      : `No convergido (<0,5%) — aumente iteraciones (±${mc.relHalfWidthPct.toFixed(2)}%)`;
    convEl.className = mc.converged ? 'delta-pos' : 'delta-neg';
  }

  setKpi('simKpiVar', fmtMoney(mc.var95, true), `<span class="delta-neg">P5: ${fmtMoney(mc.p05, true)} · CVaR: ${fmtMoney(mc.cvar95, true)}</span>`);
  setKpi(
    'simKpiProb',
    fmtPct(mc.probBeat),
    `<span class="${mc.probBeat >= 0.5 ? 'delta-pos' : 'delta-neg'}">vs Ppto (${fmtMoney(base.ebitdaBudget, true)})</span>`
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
  }

  const echartsLib = await trackPending(() => ensureECharts());
  if (!echartsLib) return;

  const pal = getPalette(state.theme);
  registry.setOption('cSimTornado', echartsLib, buildTornadoOption(tornado, pal));
  registry.setOption('cSimMonteCarlo', echartsLib, buildMcHistOption(mc, pal));
  registry.setOption('cSimCdf', echartsLib, buildMcCdfOption(mc, base.ebitdaBudget, pal));
  registry.setOption('cSimConv', echartsLib, buildMcConvOption(mc, pal));
  registry.setOption('cSimSpider', echartsLib, buildSpiderOption(sensitivity?.spider, pal));
  registry.setOption('cSimHeat', echartsLib, buildHeatOption(sensitivity?.heatmap, pal));
}
