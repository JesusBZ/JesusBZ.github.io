import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test, expect } from './fixtures.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const BIG_CSV = path.resolve(__dirname, '..', '..', '.tmp', 'big_100k.csv');

test('performance budget: 100k CSV filter p95 < 100ms, MC 2000 < 1s, MC 10000 non-blocking with progress', async ({ page }) => {
  await page.goto('/FinancialDashboard.htm', { waitUntil: 'networkidle' });
  await page.evaluate(() => window.__NEXUS__.whenIdle());

  // 1. Go to Explorer & import 100,000-row CSV via streaming Web Worker
  await page.click('button.nx-tab[data-view="view-explorer"]');
  await page.waitForSelector('#view-explorer.active');
  await page.evaluate(() => window.__NEXUS__.whenIdle());

  await page.locator('#csvFileInput').setInputFiles(BIG_CSV);
  await page.waitForSelector('#btnApplyCsvMap', { state: 'visible', timeout: 30_000 });
  await page.click('#btnApplyCsvMap');
  await page.evaluate(() => window.__NEXUS__.whenIdle());

  // Apply mapping automatically switches back to view-bi; verify 100,000 records loaded
  const stripText = await page.locator('#activeFilterStrip').innerText();
  expect(stripText).toContain('100,000');

  // 2. Measure 20 alternating region filters on 100k dataset (after 2 discarded warm-up flips)
  const regionOptions = await page.evaluate(() =>
    Array.from(document.querySelectorAll('#selRegion option'))
      .map((o) => o.value)
      .filter((v) => v !== 'ALL')
  );
  expect(regionOptions.length).toBeGreaterThanOrEqual(2);

  for (let w = 0; w < 2; w += 1) {
    await page.selectOption('#selRegion', regionOptions[w % regionOptions.length]);
    await page.evaluate(() => window.__NEXUS__.whenIdle());
  }

  const filterSamples = [];
  for (let i = 0; i < 20; i += 1) {
    const val = regionOptions[i % regionOptions.length];
    await page.selectOption('#selRegion', val);
    await page.evaluate(() => window.__NEXUS__.whenIdle());
    const sample = await page.evaluate(() => ({
      ms: window.__NEXUS__.metrics.lastFilterMs,
      breakdown: window.__NEXUS__.metrics.lastFilterBreakdown
    }));
    filterSamples.push(sample);
  }
  const sorted = filterSamples.slice().sort((a, b) => a.ms - b.ms);
  const p50 = sorted[9].ms;
  const p95 = sorted[Math.floor(0.95 * (sorted.length - 1))].ms;
  const maxSample = sorted[sorted.length - 1];
  console.log('100k filter latencies (ms, after 2 warm-ups): p50=', p50.toFixed(2), 'p95=', p95.toFixed(2), 'max=', maxSample.ms.toFixed(2));
  console.log('100k max breakdown (ms):', maxSample.breakdown);
  expect(p95).toBeLessThan(100);

  // 3. Switch to What-If (on 100k dataset or reset) and measure MC 2,000 & 10,000
  await page.click('button.nx-tab[data-view="view-whatif"]');
  await page.waitForSelector('#view-whatif.active');
  await page.evaluate(() => window.__NEXUS__.whenIdle());

  const mc2kMs = await page.evaluate(() => window.__NEXUS__.metrics.lastMcMs);
  console.log('MC 2,000 worker time (ms):', mc2kMs.toFixed(2));
  expect(mc2kMs).toBeLessThan(1000);

  // Install PerformanceObserver for longtask ONLY right before switching to 10,000 iterations
  await page.evaluate(() => {
    window.__longTasks = [];
    if (typeof PerformanceObserver !== 'undefined') {
      window.__ltObs = new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) {
          window.__longTasks.push({ name: entry.name, duration: entry.duration });
        }
      });
      try {
        window.__ltObs.observe({ type: 'longtask', buffered: false });
      } catch {
        // ignore if unsupported
      }
    }
  });

  await page.selectOption('#selMcIter', '10000');
  await page.evaluate(() => window.__NEXUS__.whenIdle());

  const perf10k = await page.evaluate(() => {
    if (window.__ltObs) window.__ltObs.disconnect();
    return {
      progressEvents: window.__NEXUS__.metrics.mcProgressEvents,
      lastMcMs: window.__NEXUS__.metrics.lastMcMs,
      longTasks: window.__longTasks || [],
      varText: document.getElementById('simKpiVar')?.textContent.trim(),
      statusText: document.getElementById('mcStatus')?.textContent.trim()
    };
  });

  console.log('MC 10,000 telemetry:', perf10k);
  expect(perf10k.progressEvents).toBeGreaterThanOrEqual(5);
  expect(perf10k.longTasks.filter((t) => t.duration > 50)).toEqual([]);
  expect(perf10k.statusText).toContain('10,000');
  expect(perf10k.varText).toMatch(/^\$|-?\$/);
});
