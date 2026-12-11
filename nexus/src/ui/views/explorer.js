import { esc, fmtMoney, fmtNum, fmtPct } from '../../core/format.js';
import { renderVirtualTable } from '../vtable.js';
import { renderInsightsDom } from '../chrome.js';

function renderPivotRowHtml(g) {
  const parClass = g.isTop80 ? 'delta-pos' : 'delta-neu';
  return '<tr>' +
    `<td>${esc(g.key)}</td>` +
    `<td>${g.n.toLocaleString('en-US')}</td>` +
    `<td>${fmtNum(g.qty)}</td>` +
    `<td>${fmtMoney(g.revReal)}</td>` +
    `<td>${fmtMoney(g.revBudget)}</td>` +
    `<td class="${g.attainment >= 1 ? 'delta-pos' : 'delta-neg'}">${fmtPct(g.attainment)}</td>` +
    `<td>${fmtMoney(g.ebitdaReal)}</td>` +
    `<td>${fmtPct(g.ebitdaMargin)}</td>` +
    `<td>${fmtMoney(g.fcfReal)}</td>` +
    `<td>${fmtPct(g.share)}</td>` +
    `<td class="${parClass}">${fmtPct(g.paretoCum)}${g.isTop80 ? ' (Top 80%)' : ''}</td>` +
    '</tr>';
}

export function renderWcAndDupontDom(wc, dupont) {
  const wcEl = document.getElementById('wcPanel');
  if (wcEl && wc) {
    const deltaHtml = wc.delta
      ? `<span class="${wc.delta.ccc <= 0 ? 'delta-pos' : 'delta-neg'}">Δ CCC 12M: ${wc.delta.ccc >= 0 ? '+' : ''}${wc.delta.ccc.toFixed(1)}d</span>`
      : '<span class="delta-neu">Se requieren ≥24M para delta 12M</span>';
    wcEl.innerHTML =
      `<div class="nx-mini-stat"><span>DSO (Cobro)</span><strong id="wcDsoVal">${wc.dso.toFixed(1)} d</strong></div>` +
      `<div class="nx-mini-stat"><span>DIO (Inventario)</span><strong>${wc.dio.toFixed(1)} d</strong></div>` +
      `<div class="nx-mini-stat"><span>DPO (Pago)</span><strong>${wc.dpo.toFixed(1)} d</strong></div>` +
      `<div class="nx-mini-stat"><span>CCC Neto</span><strong id="wcCccVal">${wc.ccc.toFixed(1)} d</strong></div>` +
      `<div class="nx-mini-note">${deltaHtml}</div>`;
  }

  const dpEl = document.getElementById('dupontPanel');
  if (dpEl && dupont) {
    if (dupont.invalid) {
      dpEl.innerHTML = `<div class="delta-neg">${esc(dupont.warning)}</div>`;
    } else {
      dpEl.innerHTML =
        `<div class="nx-mini-stat"><span>Margen Neto</span><strong>${fmtPct(dupont.netMargin)}</strong></div>` +
        `<div class="nx-mini-stat"><span>Rotación Activos</span><strong>${dupont.assetTurnover.toFixed(2)}x</strong></div>` +
        `<div class="nx-mini-stat"><span>Apalancamiento</span><strong>${dupont.equityMultiplier.toFixed(2)}x</strong></div>` +
        `<div class="nx-mini-stat"><span>ROE DuPont</span><strong id="dupontRoeVal">${fmtPct(dupont.roe)}</strong></div>` +
        `<div class="nx-mini-note">Patrimonio est.: ${fmtMoney(dupont.equity, true)} · Utilidad Neta: ${fmtMoney(dupont.ni, true)}</div>`;
    }
  }
}

export function renderImportReportDom(report) {
  const box = document.getElementById('importReport');
  if (!box) return;
  if (!report) {
    box.style.display = 'none';
    box.innerHTML = '';
    return;
  }
  box.style.display = 'block';
  const exclEntries = Object.entries(report.excluded || {});
  const totalExcl = exclEntries.reduce((s, [, v]) => s + v, 0);
  const exclTxt = exclEntries.length
    ? exclEntries.map(([k, v]) => `${esc(k)}: <strong>${v}</strong>`).join(' &middot; ')
    : 'Ninguna';

  box.innerHTML =
    `<div class="nx-import-report-title">Reporte de Calidad de Importación (${esc(report.decimalMode)} decimal · costSplit ${(report.costSplit * 100).toFixed(0)}%)</div>` +
    `<div class="nx-import-kpis">` +
    `<span>Filas leídas: <strong>${report.totalRows}</strong></span>` +
    `<span class="delta-pos">Válidas: <strong>${report.validRows}</strong></span>` +
    `<span class="${totalExcl > 0 ? 'delta-neg' : 'delta-neu'}">Excluidas: <strong id="importExclCount">${totalExcl}</strong> (${exclTxt})</span>` +
    `<span>Duplicados: <strong>${report.duplicates}</strong></span>` +
    `</div>` +
    `<div class="nx-import-derived"><strong>Campos derivados/faltantes:</strong> ${(report.derivedFields || []).map((d) => esc(d)).join(' | ')}</div>`;
}

export async function renderExplorerView(state, client, trackPending, resultsSink) {
  renderImportReportDom(state.importReport);

  const res = await trackPending(() =>
    client.runPivot(state.filters, {
      groupBy: state.pivot.groupBy,
      search: state.pivot.search,
      sortCol: state.pivotSort.col,
      sortAsc: state.pivotSort.asc
    }, state.calendar)
  );
  if (!res || res.cancelled || !res.result) return;

  const { rows, wc, dupont, insights } = res.result;
  renderWcAndDupontDom(wc, dupont);
  renderInsightsDom('explorer', insights || []);

  if (resultsSink) {
    resultsSink.liquidity = wc;
    resultsSink.dupont = dupont;
    resultsSink.importReport = state.importReport;
    if (insights) resultsSink.insights.explorer = insights;
  }

  const tb = document.getElementById('tbPivot');
  if (!tb) return;

  renderVirtualTable({
    tbody: tb,
    rows,
    colCount: 11,
    renderRowHtml: renderPivotRowHtml,
    threshold: 200,
    rowHeight: 36,
    overscan: 8
  });
}
