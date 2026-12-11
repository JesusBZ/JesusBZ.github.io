import { optionToTable } from '../charts/a11yTable.js';
import { fmtNum } from '../core/format.js';
import { t } from '../core/i18n.js';

function formatCellValue(val) {
  if (val === '' || val == null) return '—';
  if (typeof val === 'number') {
    if (!Number.isFinite(val)) return '—';
    if (Math.abs(val) < 20 && !Number.isInteger(val)) return val.toFixed(3);
    return fmtNum(val);
  }
  return String(val);
}

function renderA11yTableDom(tbl) {
  const table = document.createElement('table');
  table.className = 'nx-table nx-table-dense';

  if (tbl.caption) {
    const cap = document.createElement('caption');
    cap.textContent = tbl.caption;
    table.appendChild(cap);
  }

  if (tbl.headers && tbl.headers.length > 0) {
    const thead = document.createElement('thead');
    const tr = document.createElement('tr');
    for (const h of tbl.headers) {
      const th = document.createElement('th');
      th.scope = 'col';
      th.textContent = String(h);
      tr.appendChild(th);
    }
    thead.appendChild(tr);
    table.appendChild(thead);
  }

  const tbody = document.createElement('tbody');
  if (!tbl.rows || tbl.rows.length === 0) {
    const tr = document.createElement('tr');
    const td = document.createElement('td');
    td.colSpan = Math.max(1, tbl.headers?.length || 1);
    td.textContent = t('empty.chart', 'Sin datos para los filtros activos');
    tr.appendChild(td);
    tbody.appendChild(tr);
  } else {
    for (const row of tbl.rows) {
      const tr = document.createElement('tr');
      for (const cell of row) {
        const td = document.createElement('td');
        td.textContent = formatCellValue(cell);
        tr.appendChild(td);
      }
      tbody.appendChild(tr);
    }
  }
  table.appendChild(tbody);
  return table;
}

export function initChartTools(root, registry, { onToast } = {}) {
  if (!root || !registry) return;
  const plots = root.querySelectorAll('.nx-plot, .nx-plot-tall');

  for (const el of plots) {
    const id = el.id;
    if (!id || el.dataset.toolsInit === '1') continue;
    el.dataset.toolsInit = '1';

    const panel = el.closest('.nx-panel');
    const headingEl = panel ? panel.querySelector('.nx-panel-title, h2, h3') : null;
    const label = (headingEl?.textContent || id).trim();

    el.setAttribute('role', 'img');
    el.setAttribute('aria-label', label);

    const toolsBar = document.createElement('div');
    toolsBar.className = 'nx-chart-tools';

    const btnTable = document.createElement('button');
    btnTable.type = 'button';
    btnTable.className = 'nx-pill';
    btnTable.dataset.chartTableBtn = id;
    btnTable.dataset.i18n = 'btn.tableToggle';
    btnTable.setAttribute('aria-expanded', 'false');
    btnTable.setAttribute('aria-controls', `${id}-table`);
    btnTable.textContent = t('btn.tableToggle', 'Tabla');

    const btnPng = document.createElement('button');
    btnPng.type = 'button';
    btnPng.className = 'nx-pill';
    btnPng.dataset.chartPngBtn = id;
    btnPng.dataset.i18n = 'btn.pngDownload';
    btnPng.textContent = t('btn.pngDownload', 'PNG');

    toolsBar.appendChild(btnTable);
    toolsBar.appendChild(btnPng);

    const tableWrap = document.createElement('div');
    tableWrap.id = `${id}-table`;
    tableWrap.className = 'nx-chart-table';
    tableWrap.tabIndex = 0;
    tableWrap.setAttribute('role', 'region');
    tableWrap.setAttribute('aria-label', label);

    el.parentNode.insertBefore(toolsBar, el);
    el.after(tableWrap);

    btnTable.addEventListener('click', () => {
      const nextOpen = !tableWrap.classList.contains('show');
      btnTable.setAttribute('aria-expanded', String(nextOpen));
      if (nextOpen) {
        const opt = registry.getOption(id);
        const tbl = optionToTable(opt);
        tableWrap.replaceChildren(renderA11yTableDom(tbl));
        tableWrap.classList.add('show');
      } else {
        tableWrap.classList.remove('show');
      }
    });

    btnPng.addEventListener('click', async () => {
      btnPng.disabled = true;
      try {
        await registry.flush([id]);
        const inst = registry.getInstance(id);
        const opt = registry.getOption(id);
        if (inst) {
          const bg = opt?.backgroundColor || '#0B1B33';
          const dataUrl = inst.getDataURL({ type: 'png', pixelRatio: 2, backgroundColor: bg });
          const a = document.createElement('a');
          a.href = dataUrl;
          a.download = `${id}.png`;
          document.body.appendChild(a);
          a.click();
          a.remove();
          onToast?.(t('toast.pngExported', 'Gráfico PNG exportado'), 'success');
        }
      } finally {
        btnPng.disabled = false;
      }
    });
  }
}
