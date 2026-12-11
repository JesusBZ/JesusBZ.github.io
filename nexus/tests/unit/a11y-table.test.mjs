import test from 'node:test';
import assert from 'node:assert/strict';

import { optionToTable } from '../../src/charts/a11yTable.js';
import { getPalette } from '../../src/charts/palette.js';
import { buildTrendOption } from '../../src/charts/options/trend.js';
import { buildUnitsOption } from '../../src/charts/options/units.js';
import { buildRegionsOption } from '../../src/charts/options/regions.js';
import { buildCorrOption } from '../../src/charts/options/corr.js';
import { buildHeatOption } from '../../src/charts/options/heat.js';
import { buildDecompOption } from '../../src/charts/options/decomp.js';
import { buildRegOption } from '../../src/charts/options/reg.js';
import { buildPnlWaterfallOption } from '../../src/charts/options/waterfall.js';
import { buildQqOption } from '../../src/charts/options/qq.js';
import { buildForecastOption } from '../../src/charts/options/forecast.js';

const pal = getPalette('dark', 'brand');

test('WP5 optionToTable converts all chart types accurately and skips helper series', () => {
  // 1. Trend (category X + multiple series + fiscal markLines & Z-MAD markPoints)
  const byMo = [
    { key: '2024-02', revReal: 1200, revBudget: 1100, ebitdaReal: 200 },
    { key: '2024-03', revReal: 1350, revBudget: 1250, ebitdaReal: 240 },
    { key: '2025-02', revReal: 1500, revBudget: 1400, ebitdaReal: 280 }
  ];
  const trendOpt = buildTrendOption(byMo, pal, { calendar: 'fiscal', zSeries: [0.2, 3.1, -0.4], zThresh: 2.1 });
  assert.ok(Array.isArray(trendOpt.dataZoom) && trendOpt.dataZoom.length === 2);
  assert.ok(trendOpt.toolbox?.feature?.brush);
  assert.equal(trendOpt.series[2].markLine.data[0].name, 'FY2025');
  assert.equal(trendOpt.series[2].markLine.data[1].name, 'FY2026');
  assert.equal(trendOpt.series[2].markPoint.data.length, 1);
  const trendTbl = optionToTable(trendOpt);
  assert.equal(trendTbl.headers.length, 4);
  assert.equal(trendTbl.rows.length, 3);
  assert.equal(trendTbl.rows[0][0], '2024-02');
  assert.equal(trendTbl.rows[0][1], 200);

  // 2. Units (category Y)
  const byUnit = [
    { key: 'Grocery & Perecederos', revReal: 5000, revBudget: 4800, ebitdaMargin: 0.14 },
    { key: 'Electrónica y Hogar', revReal: 3200, revBudget: 3500, ebitdaMargin: 0.11 }
  ];
  const unitsTbl = optionToTable(buildUnitsOption(byUnit, 'ALL', pal));
  assert.equal(unitsTbl.headers.length, 3);
  assert.equal(unitsTbl.rows.length, 2);
  assert.equal(unitsTbl.rows[1][2], 5000);

  // 3. Regions (pie)
  const byReg = [
    { key: 'Norte', revReal: 4000 },
    { key: 'Centro', revReal: 3500 },
    { key: 'Sur', revReal: 2500 }
  ];
  const regTbl = optionToTable(buildRegionsOption(byReg, 'ALL', pal));
  assert.equal(regTbl.headers.length, 2);
  assert.equal(regTbl.rows.length, 3);
  assert.equal(regTbl.rows[0][0], 'Norte');
  assert.equal(regTbl.rows[0][1], 4000);

  // 4. Corr (heatmap)
  const corrLabels = ['Ingresos', 'EBITDA', 'FCF'];
  const corrMatrix = [
    [1, 0.85, 0.72],
    [0.85, 1, 0.91],
    [0.72, 0.91, 1]
  ];
  const corrTbl = optionToTable(buildCorrOption(corrLabels, corrMatrix, pal));
  assert.equal(corrTbl.headers.length, 4);
  assert.equal(corrTbl.rows.length, 3);
  assert.equal(corrTbl.rows[0][2], 0.85);

  // 5. Heat (heatmap)
  const heatOpt = buildHeatOption({
    dpGrid: [-10, 0, 10],
    dqGrid: [-5, 5],
    matrix: [[100, 120, 140], [110, 135, 160]],
    minEbitda: 100,
    maxEbitda: 160
  }, pal);
  const heatTbl = optionToTable(heatOpt);
  assert.equal(heatTbl.headers.length, 4);
  assert.equal(heatTbl.rows.length, 2);
  assert.equal(heatTbl.rows[1][3], 160);

  // 6. Decomp (multi-grid xAxis array + dataZoom + legend)
  const decompOpt = buildDecompOption(
    ['2024-02', '2024-03', '2024-04'],
    { trend: [100, 105, 110], seasonal: [2, -1, -1], resid: [1.5, null, -0.5] },
    pal
  );
  assert.ok(decompOpt.legend);
  assert.ok(Array.isArray(decompOpt.dataZoom));
  const decompTbl = optionToTable(decompOpt);
  assert.equal(decompTbl.headers.length, 4);
  assert.equal(decompTbl.rows.length, 3);
  assert.equal(decompTbl.rows[1][3], '');

  // 7. Reg (value-value scatter + line)
  const regOpt = buildRegOption(
    [{ x: 100, y: 15, label: '2024-02' }, { x: 200, y: 31, label: '2024-03' }],
    { insufficient: false, params: [-1, 0.16], r2Adj: 0.98 },
    pal,
    'simple'
  );
  const olsTbl = optionToTable(regOpt);
  assert.equal(olsTbl.headers.length, 4);
  assert.equal(olsTbl.rows.length, 4);
  assert.equal(olsTbl.rows[0][1], '2024-02');

  // 8. Waterfall (skips silent Base series)
  const wfOpt = buildPnlWaterfallOption([
    { label: 'Bruto', value: 1000, display: 1000, kind: 'absolute' },
    { label: 'Descto', value: -100, display: -100, kind: 'delta' },
    { label: 'Neto', value: 900, display: 900, kind: 'total' }
  ], 1000, pal);
  const wfTbl = optionToTable(wfOpt);
  assert.equal(wfTbl.headers.length, 2);
  assert.equal(wfTbl.rows.length, 3);

  // 9. Forecast skips silent 'IC Base'
  const fcOpt = buildForecastOption({
    xHist: ['2024-02', '2024-03'],
    yHist: [100, 110],
    fitted: [98, 111],
    xFut: ['2024-03', '2024-04'],
    yFutMid: [110, 120],
    yFutUp: [115, 130],
    yFutLo: [105, 110],
    anomalies: [],
    horizon: 1,
    ci: 0.9,
    modelLabel: 'HW'
  }, pal);
  const fcTbl = optionToTable(fcOpt);
  assert.equal(fcTbl.headers.includes('IC Base'), false);
  assert.equal(fcTbl.rows.length, 3);

  // 10. Empty / title-only QQ & null option
  const emptyQq = optionToTable(buildQqOption(null, pal));
  assert.equal(emptyQq.headers.length, 0);
  assert.equal(emptyQq.rows.length, 0);
  assert.deepEqual(optionToTable(null).rows, []);
});
