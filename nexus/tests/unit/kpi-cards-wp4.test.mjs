import test from 'node:test';
import assert from 'node:assert/strict';

import { buildDatasetRows } from '../../src/data/generator.js';
import { aggregateColumnar, filterIndices, groupByColumnar, toColumnar } from '../../src/data/columnar.js';
import { computeKpiCards } from '../../src/calc/kpiCards.js';
import { buildSparklineSvg } from '../../src/ui/sparkline.js';

const wmtCol = toColumnar(buildDatasetRows('WALMART_WMT', 20261121));

test('WP4 computeKpiCards computes FY2026 deltaPrev matching groupBy, null for FY2024, thresholds and empty guards', () => {
  const byAll = groupByColumnar(wmtCol, null, 'ym').sort((a, b) => a.key.localeCompare(b.key));
  const fullAgg = aggregateColumnar(wmtCol, null);

  // Full 36M: no prior 36M window -> deltaPrev is null
  const fullCards = computeKpiCards({
    byMonth: byAll,
    byMonthNoTime: byAll,
    agg: fullAgg,
    zSeries: byAll.map(() => 0),
    zThresh: 3.0,
    thresholds: { green: 0, amber: -3 }
  });
  assert.equal(fullCards.rev.deltaPrev, null);
  assert.equal(fullCards.rev.spark.length, 36);
  assert.equal(fullCards.health.status, 'good');

  // FY2026 vs FY2025 prior 12M
  const idx26 = filterIndices(wmtCol, { year: 'FY2026' }, null, { calendar: 'fiscal' });
  const agg26 = aggregateColumnar(wmtCol, idx26);
  const mo26 = groupByColumnar(wmtCol, idx26, 'ym').sort((a, b) => a.key.localeCompare(b.key));

  const idx25 = filterIndices(wmtCol, { year: 'FY2025' }, null, { calendar: 'fiscal' });
  const agg25 = aggregateColumnar(wmtCol, idx25);
  const expectedDeltaPrevRev = (agg26.revReal - agg25.revReal) / Math.abs(agg25.revReal);

  const cards26 = computeKpiCards({
    byMonth: mo26,
    byMonthNoTime: byAll,
    agg: agg26,
    zSeries: mo26.map(() => 0),
    zThresh: 3.0,
    thresholds: { green: 0, amber: -3 }
  });
  assert.ok(Math.abs(cards26.rev.deltaPrev - expectedDeltaPrevRev) <= 1e-12);
  assert.ok(Math.abs(cards26.att.deltaPrev - ((agg26.attainment - agg25.attainment) / Math.abs(agg25.attainment))) <= 1e-12);

  // FY2024 (first fiscal year): no prior 12M -> null
  const idx24 = filterIndices(wmtCol, { year: 'FY2024' }, null, { calendar: 'fiscal' });
  const mo24 = groupByColumnar(wmtCol, idx24, 'ym').sort((a, b) => a.key.localeCompare(b.key));
  const cards24 = computeKpiCards({
    byMonth: mo24,
    byMonthNoTime: byAll,
    agg: aggregateColumnar(wmtCol, idx24),
    zSeries: mo24.map(() => 0),
    zThresh: 3.0
  });
  assert.equal(cards24.rev.deltaPrev, null);

  // Threshold boundaries & health cutoffs
  const warnBadCards = computeKpiCards({
    byMonth: mo24,
    byMonthNoTime: byAll,
    agg: { revReal: 98, revBudget: 100, ebitdaReal: 95, ebitdaBudget: 100, fcfReal: 100, qty: 100, qtyBgt: 100, attainment: 0.98 },
    zSeries: mo24.map((_, i) => (i === 0 ? 4.0 : 0)), // 11/12 = 0.9167 -> warn
    zThresh: 3.0,
    thresholds: { green: 0, amber: -3 }
  });
  assert.equal(warnBadCards.rev.status, 'warn'); // -2% >= -3%
  assert.equal(warnBadCards.ebitda.status, 'bad'); // -5% < -3%
  assert.equal(warnBadCards.health.status, 'warn'); // 0.9167 in [0.90, 0.95)

  // Empty input must not throw
  const emptyCards = computeKpiCards({ byMonth: [], byMonthNoTime: [], agg: {}, zSeries: [] });
  assert.equal(emptyCards.rev.spark.length, 0);
  assert.equal(emptyCards.rev.status, 'warn');

  // Sparkline helper handles 0, 1 and N points
  assert.ok(buildSparklineSvg([]).includes('role="img"'));
  assert.ok(buildSparklineSvg([42], { label: 'One' }).includes('<circle'));
  assert.ok(buildSparklineSvg([10, 20, 15], { label: 'Series' }).includes('<polyline'));
});
