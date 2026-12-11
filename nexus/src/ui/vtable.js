const vtControllers = new WeakMap();

export function renderVirtualTable({
  tbody,
  rows,
  colCount,
  renderRowHtml,
  threshold = 200,
  rowHeight = 36,
  overscan = 8
}) {
  if (!tbody) return;
  const wrap = tbody.closest('.nx-table-wrap');

  const existing = vtControllers.get(tbody);
  if (existing) {
    existing.detach();
    vtControllers.delete(tbody);
  }

  if (!rows || rows.length <= threshold || !wrap) {
    tbody.innerHTML = (rows || []).map(renderRowHtml).join('');
    return;
  }

  wrap.classList.add('nx-vt-wrap');
  wrap.scrollTop = 0;

  let lastStart = -1;
  let lastEnd = -1;
  let rafId = 0;

  const paintSlice = () => {
    rafId = 0;
    const total = rows.length;
    const viewH = wrap.clientHeight || 460;
    const scrollTop = wrap.scrollTop || 0;
    const start = Math.max(0, Math.floor(scrollTop / rowHeight) - overscan);
    const visibleCount = Math.ceil(viewH / rowHeight) + overscan * 2;
    const end = Math.min(total, start + visibleCount);

    if (start === lastStart && end === lastEnd) return;
    lastStart = start;
    lastEnd = end;

    const topH = start * rowHeight;
    const botH = Math.max(0, (total - end) * rowHeight);
    let html = '';
    if (topH > 0) {
      html += `<tr class="nx-vt-spacer" aria-hidden="true"><td colspan="${colCount}" style="height:${topH}px"></td></tr>`;
    }
    for (let i = start; i < end; i += 1) {
      html += renderRowHtml(rows[i], i);
    }
    if (botH > 0) {
      html += `<tr class="nx-vt-spacer" aria-hidden="true"><td colspan="${colCount}" style="height:${botH}px"></td></tr>`;
    }
    tbody.innerHTML = html;
  };

  const onScroll = () => {
    if (!rafId) {
      rafId = requestAnimationFrame(paintSlice);
    }
  };

  wrap.addEventListener('scroll', onScroll, { passive: true });
  vtControllers.set(tbody, {
    detach() {
      wrap.removeEventListener('scroll', onScroll);
      if (rafId) cancelAnimationFrame(rafId);
    }
  });

  paintSlice();
}
