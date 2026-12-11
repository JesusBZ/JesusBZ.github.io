import { fmtMoney, fmtPct } from '../../core/format.js';
import { aggregateColumnar, groupByColumnar } from '../../data/columnar.js';
import { evalScenario } from '../../calc/scenario.js';
import { getPalette } from '../../charts/palette.js';
import { buildTornadoOption } from '../../charts/options/tornado.js';
import { buildMcHistOption } from '../../charts/options/mcHist.js';
import { setKpi } from '../chrome.js';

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

export async function renderWhatIfAsync(state, client, ensureECharts, registry, trackPending, metricsHook) {
  const progEl = document.getElementById('mcProgress');
  const statusEl = document.getElementById('mcStatus');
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
    client.runMonteCarlo(state.filters, state.whatIf, state.mcSeed, iterLabel, (msg) => {
      if (metricsHook) metricsHook.mcProgressEvents += 1;
      if (progEl && msg.total > 0) {
        progEl.value = Math.min(100, Math.round((msg.done / msg.total) * 100));
      }
      if (statusEl) {
        statusEl.textContent = `${msg.done.toLocaleString('en-US')} / ${msg.total.toLocaleString('en-US')} iteraciones · semilla ${state.mcSeed}`;
      }
    })
  );

  if (!res || res.cancelled || !res.result) return;

  const { base, tornado, mc } = res.result;
  if (metricsHook) metricsHook.lastMcMs = mc.elapsedMs;
  if (progEl) progEl.value = 100;
  if (statusEl) {
    statusEl.textContent = `${mc.nSim.toLocaleString('en-US')} iteraciones · semilla ${mc.mcSeed} · ${mc.elapsedMs.toFixed(1)} ms`;
  }

  setKpi('simKpiVar', fmtMoney(mc.p05, true), `<span class="delta-neg">CVaR 95%: ${fmtMoney(mc.cvar95, true)}</span>`);
  setKpi(
    'simKpiProb',
    fmtPct(mc.probBeat),
    `<span class="${mc.probBeat >= 0.5 ? 'delta-pos' : 'delta-neg'}">vs Ppto (${fmtMoney(base.ebitdaBudget, true)})</span>`
  );

  const echartsLib = await trackPending(() => ensureECharts());
  if (!echartsLib) return;

  const pal = getPalette(state.theme);
  registry.setOption('cSimTornado', echartsLib, buildTornadoOption(tornado, pal));
  registry.setOption('cSimMonteCarlo', echartsLib, buildMcHistOption(mc, pal));
}
