import { esc, fmtMoney, fmtPct } from '../../core/format.js';
import { t } from '../../core/i18n.js';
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
    const msg = t('an.btUnavailable', 'Backtest móvil no disponible para < 27 meses');
    tb.innerHTML = `<tr><td colspan="4" style="color:var(--text-muted);">${esc(msg)}</td></tr>`;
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
    tb.innerHTML = `<tr><td colspan="6" style="color:var(--text-muted);">${esc(t('an.noAnomalies', 'Sin anomalías detectadas bajo Z-MAD, IQR ni GESD'))}</td></tr>`;
    return;
  }
  const yesTxt = t('an.yes', 'Sí');
  const noTxt = t('an.no', 'No');
  tb.innerHTML = items.map((it) => (
    '<tr>' +
    `<td>${esc(it.ym)}</td>` +
    `<td>${fmtMoney(it.resid, true)}</td>` +
    `<td class="${it.isZMad ? 'delta-neg' : 'delta-neu'}">${it.zMad.toFixed(2)}</td>` +
    `<td>${esc(it.isIqr ? yesTxt : noTxt)}</td>` +
    `<td>${esc(it.isEsd ? yesTxt : noTxt)}</td>` +
    `<td>${esc(it.driver?.text || '—')}</td>` +
    '</tr>'
  )).join('');
}

function renderOlsDiagnostics(olsRes, regModel) {
  const formulaEl = document.getElementById('labOlsFormula');
  const warnEl = document.getElementById('labOlsWarnings');
  const tbCoefs = document.getElementById('tbOlsCoefs');

  if (!olsRes || olsRes.insufficient) {
    if (formulaEl) formulaEl.textContent = olsRes?.warnings?.[0] || t('an.olsUnavailable', 'Muestra insuficiente o colineal para regresión MCO.');
    if (warnEl) warnEl.innerHTML = '';
    if (tbCoefs) tbCoefs.innerHTML = '';
    return;
  }

  if (formulaEl) {
    const p = olsRes.params;
    const revWord = t('chart.regions.revLabel', 'Ingresos');
    const eqTxt = regModel === 'multi'
      ? `EBITDA = ${fmtMoney(p[0], true)} + ${p[1].toFixed(2)}·Q + ${fmtMoney(p[2], true)}·P + ${p[3].toFixed(3)}·Mkt`
      : `EBITDA = ${fmtMoney(p[0], true)} + ${p[1].toFixed(3)} × ${revWord}`;
    formulaEl.textContent = t('an.olsMeta', '{eq}  |  R² aj.: {r2}%  ·  DW: {dw}  ·  BP p: {bp}', {
      eq: eqTxt,
      r2: (olsRes.r2Adj * 100).toFixed(1),
      dw: olsRes.durbinWatson.toFixed(2),
      bp: olsRes.breuschPagan.pValue.toFixed(3)
    });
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

export async function renderAnalyticsView(state, client, registry, trackPending, resultsSink, { onForecastClick } = {}) {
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
    if (!resultsSink.views) resultsSink.views = {};
    resultsSink.views.analytics = {
      data,
      forecastRes: data.forecastRes || null,
      backtest: data.backtest || null,
      anomalyDetail: data.anomalyDetail || null,
      ols: data.ols || null
    };
  }
  renderInsightsDom('analytics', data.insights || []);

  if (data.insufficient) {
    const labStatsEl = document.getElementById('labModelStats');
    if (labStatsEl) {
      labStatsEl.textContent = t('an.insufficient', 'Serie insuficiente ({n} meses): mínimo 4 meses requeridos.', {
        n: data.count || 0
      });
    }
    return;
  }

  const labStatsEl = document.getElementById('labModelStats');
  if (labStatsEl) {
    labStatsEl.textContent = t('an.fcStats', '{label} (α={a}, β={b}, γ={g}) · AIC: {aic} · MAPE: {mape}% · sMAPE: {smape}% · Anomalías |Z|>{z}: {n}', {
      label: data.modelLabel || data.model,
      a: data.alpha.toFixed(2),
      b: data.beta.toFixed(2),
      g: (data.gamma || 0).toFixed(2),
      aic: data.aic.toFixed(1),
      mape: (data.mape * 100).toFixed(2),
      smape: (data.smape * 100).toFixed(2),
      z: data.zThresh,
      n: data.anomalies.length
    });
  }

  renderOlsDiagnostics(data.ols, state.regModel);
  renderBacktestTable(data.backtest);
  renderAnomaliesTable(data.anomalyDetail);

  const pal = getPalette(state.resolvedTheme || state.theme, state.palette);
  registry.setOption(
    'cLabForecast',
    buildForecastOption(data, pal),
    onForecastClick ? (params) => {
      const idx = params?.dataIndex;
      const ym = (typeof idx === 'number' && idx < data.xHist.length ? data.xHist[idx] : null)
        || (data.xHist.includes(params?.name) ? params.name : null);
      if (ym) onForecastClick(ym);
    } : null
  );
  registry.setOption('cLabDecomp', buildDecompOption(data.xHist, data.decompose, pal));
  registry.setOption('cLabCorr', buildCorrOption(data.corrLabels, data.corrMatrix, pal, data.corrDetails));
  registry.setOption('cLabReg', buildRegOption(data.regPoints, data.ols, pal, state.regModel));
  registry.setOption('cLabResid', buildResidOption(data.ols, data.xHist, pal));
  registry.setOption('cLabQq', buildQqOption(data.ols, pal));
}
