import test from 'node:test';
import assert from 'node:assert/strict';

import { buildDatasetRows } from '../../src/data/generator.js';
import { aggregateColumnar, filterIndices, toColumnar } from '../../src/data/columnar.js';
import { computeGlobalKpis } from '../../src/calc/kpis.js';
import { computeComparatives } from '../../src/calc/periods.js';
import { computePnlVariance } from '../../src/calc/variance.js';
import { computeAnalyticsSuite } from '../../src/calc/forecast/suite.js';
import { fitBestHoltWinters } from '../../src/calc/forecast/optimize.js';
import { evalScenario } from '../../src/calc/scenario.js';
import { runMonteCarlo } from '../../src/calc/montecarlo/run.js';
import { computeBreakevenAndDol, computeSpider, computeTwoWayHeatmap } from '../../src/calc/sensitivity.js';
import { computeWorkingCapital } from '../../src/calc/liquidity.js';
import { computeDcf } from '../../src/calc/valuation.js';
import { computeDupont } from '../../src/calc/dupont.js';
import { computePivot } from '../../src/calc/pivot.js';
import {
  insightsAnalytics,
  insightsBi,
  insightsExplorer,
  insightsPnl,
  insightsWhatIf
} from '../../src/calc/insights.js';

const wmtCol = toColumnar(buildDatasetRows('WALMART_WMT', 20261121));

test('WP9 all 5 deterministic insight generators return 3-5 traceable items consistently', () => {
  const kpis = computeGlobalKpis(wmtCol, null, 3.0);
  const comp = computeComparatives(wmtCol, null, {}, 'fiscal', (y, h) => fitBestHoltWinters(y, { model: 'auto', horizon: h }).forecast);
  const pnl = computePnlVariance(wmtCol, null);
  const suite = computeAnalyticsSuite(wmtCol, null, { metric: 'revReal', horizon: 12, model: 'auto', regModel: 'multi' });

  const w = { dQ: 0, dP: 0, elast: -0.65, dCogs: 0, dOpex: 0, wacc: 7.5 };
  const sim = evalScenario(kpis.agg, 0, 0, -0.65, 0, 0, 7.5, 36);
  const mc = runMonteCarlo(kpis.agg, w, 36, { iterations: 2000, mcSeed: 987654 });
  const sens = { spider: computeSpider(kpis.agg, w, 36), heatmap: computeTwoWayHeatmap(kpis.agg, w, 36), breakeven: computeBreakevenAndDol(kpis.agg, w, 36) };
  const wc = computeWorkingCapital(wmtCol, null);
  const dcf = computeDcf(kpis.agg, wc.nMonths, { nwcDays: wc.ccc });
  const dupont = computeDupont(kpis.agg, wc.nMonths, wc);
  const pivot = computePivot(wmtCol, null, { groupBy: 'unit' });

  const lists = [
    insightsBi(kpis, comp),
    insightsPnl(pnl),
    insightsAnalytics(suite),
    insightsWhatIf(sim, mc, sens, dcf),
    insightsExplorer(pivot, wc, dupont)
  ];

  for (const list of lists) {
    assert.ok(list.length >= 3 && list.length <= 5, `expected 3-5 items, got ${list.length}`);
    for (const item of list) {
      assert.ok(item.id && item.severity && item.text && item.source);
    }
  }

  // Determinism check
  assert.deepEqual(insightsBi(kpis, comp), lists[0]);
  assert.deepEqual(insightsWhatIf(sim, mc, sens, dcf), lists[3]);

  // Honest non-convergence wording check when N=2000 (<0.5% threshold)
  const wiItems = insightsWhatIf(sim, mc, sens, dcf);
  assert.ok(wiItems.some((i) => i.text.includes('No convergido') || i.text.includes('Convergido')));

  // Fallback / edge branches
  const idxQ1 = filterIndices(wmtCol, { year: 'FY2025', quarter: 'Q1' });
  const insSuite = computeAnalyticsSuite(wmtCol, idxQ1, {});
  assert.equal(insightsAnalytics(insSuite).length, 3);
  const badDcf = computeDcf(kpis.agg, 36, { wacc: 5, gTerm: 6 });
  assert.ok(insightsWhatIf(sim, mc, sens, badDcf).some((i) => i.id === 'wi-dcf-invalid'));
  assert.ok(insightsExplorer({ rows: [] }, { nMonths: 0 }, { invalid: true, warning: 'NoROE' }).length >= 3);
  assert.ok(insightsBi({ agg: aggregateColumnar(wmtCol, idxQ1) }, null).length >= 3);
});
