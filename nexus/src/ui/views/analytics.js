import { esc, fmtMoney, fmtNum, fmtPct } from '../../core/format.js';
import { getPalette } from '../../charts/palette.js';
import { buildForecastOption } from '../../charts/options/forecast.js';
import { buildCorrOption } from '../../charts/options/corr.js';
import { buildRegOption } from '../../charts/options/reg.js';
import { buildDecompOption } from '../../charts/options/decomp.js';
import { buildResidOption } from '../../charts/options/resid.js';
import { buildQqOption } from '../../charts/options/qq.js';
import { renderInsightsDom } from '../chrome.js';

function renderBacktestTable(backtest) {
  const tb = document.getElementById('tbBacktest');
  if (!tb) return;
  if (!backtest || backtest.unavailable || !backtest.models?.length) {
    tb.innerHTML = `<tr><td colspan="4" style="color:var(--text-muted);">${esc(backtest?.reason || 'Backtest móvil no disponible para < 27 meses')}</td></tr>`;
    return;
  }
  tb.innerHTML = backtest.models.map((m, idx) => (
    `<tr class="${idx === 0 ? 'pnl-subtotal' : ''}">` +
    `<td>${esc(m.label)}${idx === 0 ? ' ★' : ''}</td>` +
    `<td>${fmtPct(m.mape)}</td>` +
    `<td>${fmtPct(m.smape)}</td>` +
    `<td>${m.mase.toFixed(3)}</td>` +
    '</tr>'
  )).join('');
}

function renderAnomaliesTable(anomalyDetail) {
  const tb = document.getElementById('tbAnomalies');
  if (!tb) return;
  const items = anomalyDetail?.items || [];
  if (!items.length) {
    tb.innerHTML = '<tr><td colspan="6" style="color:var(--text-muted);">Sin anomalías detectadas bajo Z-MAD, IQR ni GESD</td></tr>';
    return;
  }
  tb.innerHTML = items.map((it) => (
    '<tr>' +
    `<td>${esc(it.ym)}</td>` +
    `<td>${fmtMoney(it.resid, true)}</td>` +
    `<td class="${it.isZMad ? 'delta-neg' : 'delta-neu'}">${it.zMad.toFixed(2)}</td>` +
    `<td>${it.isIqr ? 'Sí' : 'No'}</td>` +
    `<td>${it.isEsd ? 'Sí' : 'No'}</td>` +
    `<td>${esc(it.driver?.text || '—')}</td>` +
    '</tr>'
  )).join('');
}

function renderOlsDiagnostics(olsRes, regModel) {
  const formulaEl = document.getElementById('labOlsFormula');
  const warnEl = document.getElementById('labOlsWarnings');
  const tbCoefs = document.getElementById('tbOlsCoefs');

  if (!olsRes || olsRes.insufficient) {
    if (formulaEl) formulaEl.textContent = olsRes?.warnings?.[0] || 'Muestra insuficiente o colineal para regresión MCO.';
    if (warnEl) warnEl.innerHTML = '';
    if (tbCoefs) tbCoefs.innerHTML = '';
    return;
  }

  if (formulaEl) {
    const p = olsRes.params;
    const eqTxt = regModel === 'multi'
      ? `EBITDA = ${fmtMoney(p[0], true)} + ${p[1].toFixed(2)}·Q + ${fmtMoney(p[2], true)}·P + ${p[3].toFixed(3)}·Mkt`
      : `EBITDA = ${fmtMoney(p[0], true)} + ${p[1].toFixed(3)} × Ingresos`;
    formulaEl.textContent =
      `${eqTxt}  |  R² aj.: ${(olsRes.r2Adj * 100).toFixed(1)}%  ·  DW: ${olsRes.durbinWatson.toFixed(2)}  ·  BP p: ${olsRes.breuschPagan.pValue.toFixed(3)}`;
  }

  if (warnEl) {
    warnEl.innerHTML = (olsRes.warnings || []).map((w) => `<li>${esc(w)}</li>`).join('');
  }

  if (tbCoefs) {
    tbCoefs.innerHTML = olsRes.coefficients.map((c) => (
      '<tr>' +
      `<td>${esc(c.name)}</td>` +
      `<td>${Math.abs(c.beta) >= 1000 ? fmtMoney(c.beta, true) : c.beta.toFixed(4)}</td>` +
      `<td>${Math.abs(c.se) >= 1000 ? fmtMoney(c.se, true) : c.se.toFixed(4)}</td>` +
      `<td>${c.t.toFixed(2)}</td>` +
      `<td>${c.p.toFixed(4)}</td>` +
      '</tr>'
    )).join('');
  }
}

export async function renderAnalyticsView(state, client, ensureECharts, registry, trackPending, resultsSink) {
  const labOpts = {
    ...state.lab,
    model: state.forecastModel || 'auto',
    bootSeed: state.bootSeed,
    regModel: state.regModel || 'simple',
    isParametric: state.datasetKey !== 'CUSTOM'
  };
  const res = await trackPending(() => client.runForecast(state.filters, labOpts, state.calendar));
  if (!res || res.cancelled || !res.result) return;

  const data = res.result;
  if (resultsSink) {
    resultsSink.forecast = data.forecastRes || null;
    resultsSink.backtest = data.backtest || null;
    resultsSink.anomalies = data.anomalyDetail || null;
    resultsSink.ols = data.ols || null;
    if (data.insights) resultsSink.insights.analytics = data.insights;
  }
  renderInsightsDom('analytics', data.insights || []);

  if (data.insufficient) {
    const labStatsEl = document.getElementById('labModelStats');
    if (labStatsEl) labStatsEl.textContent = `Serie insuficiente (${data.count || 0} meses): mínimo 4 meses requeridos.`;
    return;
  }

  const labStatsEl = document.getElementById('labModelStats');
  if (labStatsEl) {
    labStatsEl.textContent =
      `${data.modelLabel || data.model} (α=${data.alpha.toFixed(2)}, β=${data.beta.toFixed(2)}, γ=${(data.gamma || 0).toFixed(2)})  ·  AIC: ${data.aic.toFixed(1)}  ·  MAPE: ${(data.mape * 100).toFixed(2)}%  ·  sMAPE: ${(data.smape * 100).toFixed(2)}%  ·  Anomalías |Z|>${data.zThresh}: ${data.anomalies.length}`;
  }

  renderOlsDiagnostics(data.ols, state.regModel);
  renderBacktestTable(data.backtest);
  renderAnomaliesTable(data.anomalyDetail);

  const echartsLib = await trackPending(() => ensureECharts());
  if (!echartsLib) return;

  const pal = getPalette(state.theme);
  registry.setOption('cLabForecast', echartsLib, buildForecastOption(data, pal));
  registry.setOption('cLabDecomp', echartsLib, buildDecompOption(data.xHist, data.decompose, pal));
  registry.setOption('cLabCorr', echartsLib, buildCorrOption(data.corrLabels, data.corrMatrix, pal, data.corrDetails));
  registry.setOption('cLabReg', echartsLib, buildRegOption(data.regPoints, data.ols, pal, state.regModel));
  registry.setOption('cLabResid', echartsLib, buildResidOption(data.ols, data.xHist, pal));
  registry.setOption('cLabQq', echartsLib, buildQqOption(data.ols, pal));
}
