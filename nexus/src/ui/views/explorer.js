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

  const q = report.quality || {
    score: 0,
    tier: 'warn',
    breakdown: { completeness: 0, schema: 0, consistency: 0, reconciliation: 0 }
  };
  const tierLabels = {
    good: t('dq.tierGood', 'Óptima'),
    warn: t('dq.tierWarn', 'Aceptable'),
    risk: t('dq.tierRisk', 'Crítica')
  };
  const tierTxt = tierLabels[q.tier] || q.tier;

  const titleTxt = t('dq.panelTitle', 'Panel de Calidad de Datos ({mode} decimal · costSplit {split}%)', {
    mode: report.decimalMode,
    split: (report.costSplit * 100).toFixed(0)
  });

  const typeErrorsTotal = Object.values(report.typeErrorsByField || {}).reduce((s, n) => s + (Number(n) || 0), 0);
  const out = report.outliers || { zMadCount: 0, iqrCount: 0, negativeCount: 0 };
  const recon = report.reconciliation || { mode: 'derived', checkedRows: 0, passedRows: 0, failedRows: 0, maxAbsDiff: 0, samples: [] };

  let reconBadgeTxt;
  if (recon.mode === 'explicit') {
    reconBadgeTxt = recon.failedRows === 0
      ? t('dq.reconPass', '{ok}/{tot} OK (máx Δ {diff})', { ok: fmtInt(recon.passedRows), tot: fmtInt(recon.checkedRows), diff: fmtMoney(recon.maxAbsDiff, true) })
      : t('dq.reconFail', '{ok}/{tot} OK · {bad} fuera tol. (máx Δ {diff})', {
          ok: fmtInt(recon.passedRows),
          tot: fmtInt(recon.checkedRows),
          bad: fmtInt(recon.failedRows),
          diff: fmtMoney(recon.maxAbsDiff, true)
        });
  } else {
    reconBadgeTxt = t('dq.reconDerived', 'Derivada por identidad EBITDA (Ingresos − Costos)');
  }

  const subCards = [
    { lbl: t('dq.subComp', 'Completitud'), val: q.breakdown?.completeness ?? 0, max: 35 },
    { lbl: t('dq.subSchema', 'Esquema y Tipos'), val: q.breakdown?.schema ?? 0, max: 20 },
    { lbl: t('dq.subCons', 'Unicidad y Outliers'), val: q.breakdown?.consistency ?? 0, max: 20 },
    { lbl: t('dq.subRecon', 'Reconciliación EBITDA'), val: q.breakdown?.reconciliation ?? 0, max: 25 }
  ];

  const breakdownHtml = '<div class="nx-dq-grid">' + subCards.map((c) => {
    const pct = Math.max(0, Math.min(100, (c.val / c.max) * 100));
    return `<div class="nx-dq-card">` +
      `<div class="nx-dq-card-top"><span>${esc(c.lbl)}</span><strong>${c.val.toFixed(1)} / ${c.max}</strong></div>` +
      `<div class="nx-dq-bar" aria-hidden="true"><span style="width:${pct.toFixed(1)}%"></span></div>` +
      '</div>';
  }).join('') + '</div>';

  const typeNames = {
    date_ym: t('dq.typeDate', 'fecha'),
    numeric: t('dq.typeNum', 'numérico'),
    categorical: t('dq.typeCat', 'texto'),
    empty: t('dq.typeEmpty', 'vacía')
  };
  const schemaChips = Array.isArray(report.columnSchema) && report.columnSchema.length
    ? `<div class="nx-dq-schema"><strong>${esc(t('dq.schemaLbl', 'Esquema detectado:'))}</strong> ` +
      report.columnSchema.slice(0, 12).map((cs) => (
        `<span class="nx-dq-chip" title="${esc(cs.name)} (${cs.typeConfidence})">${esc(cs.name)}: <em>${esc(typeNames[cs.inferredType] || cs.inferredType)}</em></span>`
      )).join(' ') +
      (report.columnSchema.length > 12 ? `<span class="nx-dq-chip">+${report.columnSchema.length - 12}</span>` : '') +
      '</div>'
    : '';

  const warningsHtml = Array.isArray(report.schemaWarnings) && report.schemaWarnings.length
    ? `<div class="nx-dq-warn delta-neg">${report.schemaWarnings.map((w) => esc(w)).join(' · ')}</div>`
    : '';

  const reconSamplesHtml = recon.mode === 'explicit' && Array.isArray(recon.samples) && recon.samples.length
    ? `<div class="nx-dq-warn delta-neg"><strong>${esc(t('dq.reconDiffTitle', 'Muestras fuera de tolerancia (Ingresos − Costos ≠ EBITDA):'))}</strong> ` +
      recon.samples.map((s) => `${esc(s.ym)}/${esc(s.unit)} (Δ ${fmtMoney(s.diff, true)})`).join(' · ') +
      '</div>'
    : '';

  box.innerHTML =
    `<div class="nx-dq-header">` +
    `<div class="nx-import-report-title">${esc(titleTxt)}</div>` +
    `<span id="importQualityScore" class="nx-dq-badge sev-${esc(q.tier)}">${esc(t('dq.scoreBadge', 'Calidad {s}/100 · {tier}', { s: q.score, tier: tierTxt }))}</span>` +
    `</div>` +
    breakdownHtml +
    `<div class="nx-import-kpis">` +
    `<span>${esc(t('ex.impRead', 'Filas leídas:'))} <strong>${fmtInt(report.totalRows)}</strong></span>` +
    `<span class="delta-pos">${esc(t('ex.impValid', 'Válidas:'))} <strong>${fmtInt(report.validRows)}</strong></span>` +
    `<span class="${totalExcl > 0 ? 'delta-neg' : 'delta-neu'}">${esc(t('ex.impExcl', 'Excluidas:'))} <strong id="importExclCount">${fmtInt(totalExcl)}</strong> (${exclTxt})</span>` +
    `<span class="${report.duplicates > 0 ? 'delta-neg' : 'delta-neu'}">${esc(t('ex.impDup', 'Duplicados:'))} <strong id="importDupCount">${fmtInt(report.duplicates)}</strong></span>` +
    `<span class="${typeErrorsTotal > 0 ? 'delta-neg' : 'delta-neu'}">${esc(t('dq.typeErrs', 'Errores de tipo:'))} <strong id="importTypeErrCount">${fmtInt(typeErrorsTotal)}</strong></span>` +
    `<span class="${(out.zMadCount || 0) > 0 ? 'delta-neg' : 'delta-neu'}">${esc(t('dq.outliersLbl', 'Atípicos (Z-MAD / IQR):'))} <strong id="importOutlierCount">${fmtInt(out.zMadCount || 0)}</strong> / ${fmtInt(out.iqrCount || 0)}</span>` +
    `<span class="${recon.failedRows > 0 ? 'delta-neg' : 'delta-pos'}">${esc(t('dq.reconLbl', 'Reconciliación:'))} <strong id="importReconStatus">${esc(reconBadgeTxt)}</strong></span>` +
    `</div>` +
    schemaChips +
    warningsHtml +
    reconSamplesHtml +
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
