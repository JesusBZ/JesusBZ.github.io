import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { buildDatasetRows } from '../../src/data/generator.js';
import { createEmptyColumnar, filterIndices, toColumnar } from '../../src/data/columnar.js';
import { computePnlVariance } from '../../src/calc/variance.js';
import { computeGlobalKpis, computeUnitTableSummary } from '../../src/calc/kpis.js';
import { computeComparatives } from '../../src/calc/periods.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const varFix = JSON.parse(
  fs.readFileSync(path.join(__dirname, '..', 'fixtures', 'variance.json'), 'utf8')
);

function relClose(a, b, tol = 1e-6) {
  const denom = Math.max(1, Math.abs(b));
  return Math.abs(a - b) / denom <= tol;
}

const wmtCol = toColumnar(buildDatasetRows('WALMART_WMT', 20261121));

test('WP3 PVM 3-factor and contribution-margin EBITDA bridge match Python fixtures and exact identities', () => {
  const pnl = computePnlVariance(wmtCol, null);
  assert.ok(relClose(pnl.revVol, varFix.revVol, 1e-6));
  assert.ok(relClose(pnl.revMix, varFix.revMix, 1e-6));
  assert.ok(relClose(pnl.revPrice, varFix.revPrice, 1e-6));
  assert.ok(relClose(pnl.cmVol, varFix.cmVol, 1e-6));
  assert.ok(relClose(pnl.cmMix, varFix.cmMix, 1e-6));
  assert.ok(relClose(pnl.cmPrice, varFix.cmPrice, 1e-6));
  assert.ok(relClose(pnl.cmCost, varFix.cmCost, 1e-6));
  assert.ok(relClose(pnl.dOpex, varFix.dOpex, 1e-6));

  // Identity 1: Rev PVM = RevReal - RevBudget
  assert.ok(relClose(pnl.revVol + pnl.revMix + pnl.revPrice, pnl.agg.revReal - pnl.agg.revBudget, 1e-9));
  // Identity 2: EBITDA Bridge = EBITDA_real - EBITDA_budget
  assert.ok(relClose(
    pnl.agg.ebitdaBudget + pnl.cmVol + pnl.cmMix + pnl.cmPrice + pnl.cmCost + pnl.dOpex,
    pnl.agg.ebitdaReal,
    1e-9
  ));

  // Unit table includes Mix effect
  const kpis = computeGlobalKpis(wmtCol, null, 3.0);
  const summary = computeUnitTableSummary(pnl.unitGroups, pnl.agg, 'revReal', false);
  for (const row of summary.rows) {
    const exp = varFix.pvmByUnit[row.key];
    assert.ok(relClose(row.dQ, exp.vol, 1e-6));
    assert.ok(relClose(row.dMix, exp.mix, 1e-6));
    assert.ok(relClose(row.dP, exp.price, 1e-6));
    assert.ok(relClose(row.dQ + row.dMix + row.dP, row.gap, 1e-9));
  }
  assert.ok(Math.abs(kpis.agg.revGrossBudget - pnl.rows[0].bgt) < 1e-6);
  assert.ok(Math.abs(-kpis.agg.mktBudget - pnl.rows[5].bgt) < 1e-6);
});

test('WP3 comparatives compute MoM, YoY, QTD, YTD, LTM, Ppto and Forecast YTD accurately', () => {
  assert.deepEqual(computeComparatives(createEmptyColumnar(), null, {}, 'fiscal').rows, []);

  const mockForecast = (yTrain, h) => new Array(h).fill(yTrain[yTrain.length - 1]);
  const compDefault = computeComparatives(wmtCol, null, { year: 'ALL', quarter: 'ALL' }, 'fiscal', mockForecast);
  assert.equal(compDefault.refYm, '2026-01');
  const revRow = compDefault.rows.find((r) => r.id === 'revReal');
  const exp = varFix.comparativesFiscalDefaultRev;
  assert.ok(relClose(revRow.mes, exp.mes, 1e-9));
  assert.ok(relClose(revRow.momPct, exp.momPct, 1e-9));
  assert.ok(relClose(revRow.yoyPct, exp.yoyPct, 1e-9));
  assert.ok(relClose(revRow.qtd, exp.qtd, 1e-9));
  assert.ok(relClose(revRow.qtdYoyPct, exp.qtdYoyPct, 1e-9));
  assert.ok(relClose(revRow.ytd, exp.ytd, 1e-9));
  assert.ok(relClose(revRow.ytdYoyPct, exp.ytdYoyPct, 1e-9));
  assert.ok(relClose(revRow.ltm, exp.ltm, 1e-9));
  assert.ok(relClose(revRow.ltmYoyPct, exp.ltmYoyPct, 1e-9));
  assert.ok(revRow.forecastYtd > 0);
  assert.notEqual(revRow.realVsForecastPct, null);

  // FY2024 lacks prior year -> YTD a/a, LTM a/a, QTD a/a & Forecast YTD must be null ('n/d')
  const compFy24 = computeComparatives(wmtCol, null, { year: 'FY2024', quarter: 'ALL' }, 'fiscal', mockForecast);
  assert.equal(compFy24.refYm, '2024-01');
  const revFy24 = compFy24.rows.find((r) => r.id === 'revReal');
  assert.equal(revFy24.ytdYoyPct, null);
  assert.equal(revFy24.ltmYoyPct, null);
  assert.equal(revFy24.forecastYtd, null);

  // Calendar mode check: selecting year 2025 stops at 2025-12, YTD=12 months
  const compCal = computeComparatives(wmtCol, null, { year: '2025', quarter: 'ALL' }, 'calendar', null);
  assert.equal(compCal.refYm, '2025-12');
  const qtyCal = compCal.rows.find((r) => r.id === 'qty');
  assert.ok(qtyCal.ytd > 0 && qtyCal.pptoYtd > 0);
});
