import { esc, fmtMoney, fmtNum, fmtPct } from '../../core/format.js';
import { renderVirtualTable } from '../vtable.js';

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

export async function renderExplorerView(state, client, trackPending) {
  const res = await trackPending(() =>
    client.runPivot(state.filters, {
      groupBy: state.pivot.groupBy,
      search: state.pivot.search,
      sortCol: state.pivotSort.col,
      sortAsc: state.pivotSort.asc
    })
  );
  if (!res || res.cancelled || !res.result) return;

  const tb = document.getElementById('tbPivot');
  if (!tb) return;

  renderVirtualTable({
    tbody: tb,
    rows: res.result.rows,
    colCount: 11,
    renderRowHtml: renderPivotRowHtml,
    threshold: 200,
    rowHeight: 36,
    overscan: 8
  });
}
