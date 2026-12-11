import { esc, fmtInt, fmtMoney, fmtNum, fmtPct } from '../../core/format.js';
import { t } from '../../core/i18n.js';
import { renderVirtualTable } from '../vtable.js';
import { renderInsightsDom } from '../chrome.js';

const GRP_KEY_MAP = {
  unit: 'ex.grpUnit',
  region: 'ex.grpRegion',
  segment: 'ex.grpSegment',
  year: 'ex.grpYear',
  quarter: 'ex.grpQuarter',
  ym: 'ex.grpYm'
};

function renderPivotRowHtml(g) {
  const parClass = g.isTop80 ? 'delta-pos' : 'delta-neu';
  return `<tr class="nx-row-click" data-pivot-key="${esc(g.key)}">` +
    `<td>${esc(g.key)}</td>` +
    `<td>${fmtInt(g.n)}</td>` +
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

export function renderPivotCrumbs(crumbs = [], groupBy = 'unit', onCrumbNavigate = null) {
  const el = document.getElementById('pivotCrumbs');
  if (!el) return;
  const grpLbl = t(GRP_KEY_MAP[groupBy] || 'ex.grpUnit', groupBy);
  const rootLbl = t('ex.crumbRoot', 'Todos ({group})', { group: grpLbl });

  const parts = [
    `<button type="button" class="nx-crumb${crumbs.length === 0 ? ' active' : ''}" data-crumb-idx="-1">${esc(rootLbl)}</button>`
  ];
  for (let i = 0; i < crumbs.length; i += 1) {
    const c = crumbs[i];
    const isLast = i === crumbs.length - 1;
    parts.push('<span class="nx-crumb-sep" aria-hidden="true">/</span>');
    parts.push(
      `<button type="button" class="nx-crumb${isLast ? ' active' : ''}" data-crumb-idx="${i}">${esc(c.value)}</button>`
    );
  }
  el.innerHTML = parts.join('');
  el.onclick = (e) => {
    const btn = e.target.closest('[data-crumb-idx]');
    if (!btn || !onCrumbNavigate) return;
    onCrumbNavigate(parseInt(btn.dataset.crumbIdx, 10));
  };
}

export function renderWcAndDupontDom(wc, dupont) {
  const wcEl = document.getElementById('wcPanel');
  if (wcEl && wc) {
    const deltaHtml = wc.delta
      ? `<span class="${wc.delta.ccc <= 0 ? 'delta-pos' : 'delta-neg'}">${esc(t('ex.cccDelta', 'Δ CCC 12M: {d}d', { d: `${wc.delta.ccc >= 0 ? '+' : ''}${wc.delta.ccc.toFixed(1)}` }))}</span>`
      : `<span class="delta-neu">${esc(t('ex.cccNeed24', 'Se requieren ≥24M para delta 12M'))}</span>`;
    wcEl.innerHTML =
      `<div class="nx-mini-stat"><span>${esc(t('ex.dso', 'DSO (Cobro)'))}</span><strong id="wcDsoVal">${wc.dso.toFixed(1)} d</strong></div>` +
      `<div class="nx-mini-stat"><span>${esc(t('ex.dio', 'DIO (Inventario)'))}</span><strong>${wc.dio.toFixed(1)} d</strong></div>` +
      `<div class="nx-mini-stat"><span>${esc(t('ex.dpo', 'DPO (Pago)'))}</span><strong>${wc.dpo.toFixed(1)} d</strong></div>` +
      `<div class="nx-mini-stat"><span>${esc(t('ex.ccc', 'CCC Neto'))}</span><strong id="wcCccVal">${wc.ccc.toFixed(1)} d</strong></div>` +
      `<div class="nx-mini-note">${deltaHtml}</div>`;
  }

  const dpEl = document.getElementById('dupontPanel');
  if (dpEl && dupont) {
    if (dupont.invalid) {
      dpEl.innerHTML = `<div class="delta-neg">${esc(dupont.warning)}</div>`;
    } else {
      dpEl.innerHTML =
        `<div class="nx-mini-stat"><span>${esc(t('ex.netMargin', 'Margen Neto'))}</span><strong>${fmtPct(dupont.netMargin)}</strong></div>` +
        `<div class="nx-mini-stat"><span>${esc(t('ex.assetTurn', 'Rotación Activos'))}</span><strong>${dupont.assetTurnover.toFixed(2)}x</strong></div>` +
        `<div class="nx-mini-stat"><span>${esc(t('ex.eqMult', 'Apalancamiento'))}</span><strong>${dupont.equityMultiplier.toFixed(2)}x</strong></div>` +
        `<div class="nx-mini-stat"><span>${esc(t('ex.roe', 'ROE DuPont'))}</span><strong id="dupontRoeVal">${fmtPct(dupont.roe)}</strong></div>` +
        `<div class="nx-mini-note">${esc(t('ex.dpFoot', 'Patrimonio est.: {eq} · Utilidad Neta: {ni}', { eq: fmtMoney(dupont.equity, true), ni: fmtMoney(dupont.ni, true) }))}</div>`;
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
  const reasonMap = {
    fecha_invalida: t('imp.reasonDate', 'fecha inválida'),
    ingreso_invalido: t('imp.reasonRev', 'ingreso inválido')
  };
  const exclEntries = Object.entries(report.excluded || {});
  const totalExcl = exclEntries.reduce((s, [, v]) => s + v, 0);
  const exclTxt = exclEntries.length
    ? exclEntries.map(([k, v]) => `${esc(reasonMap[k] || k)}: <strong>${v}</strong>`).join(' &middot; ')
    : esc(t('ex.impNone', 'Ninguna'));

  const titleTxt = t('ex.impReportTitle', 'Reporte de Calidad de Importación ({mode} decimal · costSplit {split}%)', {
    mode: report.decimalMode,
    split: (report.costSplit * 100).toFixed(0)
  });

  box.innerHTML =
    `<div class="nx-import-report-title">${esc(titleTxt)}</div>` +
    `<div class="nx-import-kpis">` +
    `<span>${esc(t('ex.impRead', 'Filas leídas:'))} <strong>${fmtInt(report.totalRows)}</strong></span>` +
    `<span class="delta-pos">${esc(t('ex.impValid', 'Válidas:'))} <strong>${fmtInt(report.validRows)}</strong></span>` +
    `<span class="${totalExcl > 0 ? 'delta-neg' : 'delta-neu'}">${esc(t('ex.impExcl', 'Excluidas:'))} <strong id="importExclCount">${fmtInt(totalExcl)}</strong> (${exclTxt})</span>` +
    `<span>${esc(t('ex.impDup', 'Duplicados:'))} <strong>${fmtInt(report.duplicates)}</strong></span>` +
    `</div>` +
    `<div class="nx-import-derived"><strong>${esc(t('ex.impDerived', 'Campos derivados/faltantes:'))}</strong> ${(report.derivedFields || []).map((d) => esc(d)).join(' | ')}</div>`;
}

export async function renderExplorerView(state, client, trackPending, resultsSink, { onPivotRowSelect, onCrumbNavigate } = {}) {
  renderImportReportDom(state.importReport);
  renderPivotCrumbs(state.pivotCrumbs || [], state.pivot.groupBy, onCrumbNavigate);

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
    if (!resultsSink.views) resultsSink.views = {};
    resultsSink.views.explorer = {
      rows,
      groupBy: state.pivot.groupBy,
      wc,
      dupont,
      importReport: state.importReport
    };
  }

  const tb = document.getElementById('tbPivot');
  if (!tb) return;

  tb.onclick = (e) => {
    const tr = e.target.closest('tr[data-pivot-key]');
    if (tr && typeof onPivotRowSelect === 'function') {
      onPivotRowSelect(tr.dataset.pivotKey);
    }
  };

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
