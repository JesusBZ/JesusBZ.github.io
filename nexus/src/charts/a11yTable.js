import { t } from '../core/i18n.js';

function unwrapValue(pt) {
  if (pt == null) return '';
  if (typeof pt === 'object' && !Array.isArray(pt)) {
    const val = 'value' in pt ? pt.value : pt;
    return val == null ? '' : val;
  }
  return pt;
}

function getLabelFromPoint(pt) {
  if (!pt || typeof pt !== 'object' || Array.isArray(pt)) return '';
  return String(pt.unitName || pt.period || pt.label || pt.name || '');
}

export function optionToTable(option) {
  const defaultCap = t('chart.table.caption', 'Tabla de datos');
  if (!option || typeof option !== 'object') {
    return { caption: defaultCap, headers: [], rows: [] };
  }

  const titleObj = Array.isArray(option.title) ? option.title[0] : option.title;
  const caption = String(titleObj?.text || option.series?.[0]?.name || defaultCap);

  if (!Array.isArray(option.series) || option.series.length === 0) {
    return { caption, headers: [], rows: [] };
  }

  const firstSeries = option.series[0];
  const firstX = Array.isArray(option.xAxis) ? option.xAxis[0] : option.xAxis;
  const firstY = Array.isArray(option.yAxis) ? option.yAxis[0] : option.yAxis;

  // Pie / Donut
  if (firstSeries?.type === 'pie') {
    const headers = [
      t('chart.table.category', 'Categoría'),
      String(firstSeries.name || t('chart.table.value', 'Valor'))
    ];
    const rows = (firstSeries.data || []).map((d) => [
      String(d?.name ?? ''),
      d?.value == null ? '' : d.value
    ]);
    return { caption, headers, rows };
  }

  // Heatmap
  if (firstSeries?.type === 'heatmap') {
    const xCats = Array.isArray(firstX?.data) ? firstX.data : [];
    const yCats = Array.isArray(firstY?.data) ? firstY.data : [];
    const rowLbl = firstY?.name || t('chart.table.row', 'Fila');
    const colLbl = firstX?.name || t('chart.table.col', 'Columna');
    const headers = [`${rowLbl} \\ ${colLbl}`, ...xCats.map((c) => String(c))];
    const grid = yCats.map(() => new Array(xCats.length).fill(''));
    for (const pt of firstSeries.data || []) {
      const tuple = unwrapValue(pt);
      if (Array.isArray(tuple) && tuple.length >= 3) {
        const [xi, yi, val] = tuple;
        if (grid[yi] && xi >= 0 && xi < xCats.length) {
          grid[yi][xi] = val == null ? '' : val;
        }
      }
    }
    const rows = yCats.map((yName, yi) => [String(yName), ...grid[yi]]);
    return { caption, headers, rows };
  }

  const activeSeries = option.series.filter(
    (s) => !(s && s.silent === true && s.tooltip && s.tooltip.show === false)
  );
  if (activeSeries.length === 0) {
    return { caption, headers: [], rows: [] };
  }

  // Category Y axis (horizontal bars: units, tornado)
  if (firstY?.type === 'category' && Array.isArray(firstY.data)) {
    const cats = firstY.data;
    const headers = [
      String(firstY.name || t('chart.table.category', 'Categoría')),
      ...activeSeries.map((s, idx) => String(s.name || `S${idx + 1}`))
    ];
    const rows = cats.map((cat, i) => [
      String(cat ?? '').replace(/\n/g, ' '),
      ...activeSeries.map((s) => unwrapValue((s.data || [])[i]))
    ]);
    return { caption, headers, rows };
  }

  // Category X axis (vertical bars / lines / multi-grid decomp)
  if (firstX?.type === 'category' && Array.isArray(firstX.data)) {
    const cats = firstX.data;
    const headers = [
      String(firstX.name || t('chart.table.period', 'Período / Categoría')),
      ...activeSeries.map((s, idx) => String(s.name || `S${idx + 1}`))
    ];
    const rows = cats.map((cat, i) => [
      String(cat ?? '').replace(/\n/g, ' '),
      ...activeSeries.map((s) => unwrapValue((s.data || [])[i]))
    ]);
    return { caption, headers, rows };
  }

  // Value-Value / Scatter
  const hasLabel = activeSeries.some((s) => (s.data || []).some((pt) => getLabelFromPoint(pt) !== ''));
  const multi = activeSeries.length > 1;
  const headers = [];
  if (multi) headers.push(t('chart.table.seriesCol', 'Serie'));
  if (hasLabel) headers.push(t('chart.table.labelCol', 'Etiqueta'));
  headers.push(String(firstX?.name || 'X'), String(firstY?.name || 'Y'));

  const rows = [];
  for (let sIdx = 0; sIdx < activeSeries.length; sIdx += 1) {
    const s = activeSeries[sIdx];
    const sName = String(s.name || `S${sIdx + 1}`);
    for (const pt of s.data || []) {
      const coord = unwrapValue(pt);
      const xVal = Array.isArray(coord) ? (coord[0] ?? '') : (coord ?? '');
      const yVal = Array.isArray(coord) ? (coord[1] ?? '') : '';
      const row = [];
      if (multi) row.push(sName);
      if (hasLabel) row.push(getLabelFromPoint(pt));
      row.push(xVal, yVal);
      rows.push(row);
    }
  }
  return { caption, headers, rows };
}
