import { fmtMoney, fmtNum } from '../../core/format.js';
import { getPalette } from '../../charts/palette.js';
import { buildForecastOption } from '../../charts/options/forecast.js';
import { buildCorrOption } from '../../charts/options/corr.js';
import { buildRegOption } from '../../charts/options/reg.js';

export async function renderAnalyticsView(state, client, ensureECharts, registry, trackPending) {
  const res = await trackPending(() => client.runForecast(state.filters, state.lab));
  if (!res || res.cancelled || !res.result || res.result.insufficient) return;

  const data = res.result;
  const labStatsEl = document.getElementById('labModelStats');
  if (labStatsEl) {
    labStatsEl.textContent =
      `MAPE: ${(data.mape * 100).toFixed(2)}%  ·  R² Ajuste: ${(data.r2 * 100).toFixed(1)}%  ·  RMSE: ${fmtNum(data.rmse)}  ·  Anomalías |Z|>${data.zThresh}: ${data.anomalies.length}`;
  }

  const regSub = document.getElementById('labOlsFormula');
  if (regSub) {
    const { intercept, slope, rOls } = data.ols;
    regSub.textContent =
      `EBITDA = ${fmtMoney(intercept, true)} + ${slope.toFixed(3)} × Ingresos  |  R² = ${(rOls * rOls * 100).toFixed(1)}%`;
  }

  const echartsLib = await trackPending(() => ensureECharts());
  if (!echartsLib) return;

  const pal = getPalette(state.theme);
  registry.setOption('cLabForecast', echartsLib, buildForecastOption(data, pal));
  registry.setOption('cLabCorr', echartsLib, buildCorrOption(data.corrLabels, data.corrMatrix, pal));
  registry.setOption('cLabReg', echartsLib, buildRegOption(data.regPoints, data.ols, pal));
}
