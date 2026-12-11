import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test, expect } from './fixtures.mjs';
import {
  readAnalyticsView,
  readExplorerView,
  readGlobalKpis,
  readPnlView,
  readWhatIfBullPreset,
  readWhatIfDefault
} from './readers.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const legacySnap = JSON.parse(
  fs.readFileSync(path.join(__dirname, '..', 'fixtures', 'legacy-ui-snapshot.json'), 'utf8')
);

async function resetFilters(page) {
  await page.evaluate(() => {
    for (const id of ['selYear', 'selQuarter', 'selRegion', 'selSegment']) {
      const el = document.getElementById(id);
      if (el && el.value !== 'ALL') {
        el.value = 'ALL';
        el.dispatchEvent(new Event('change', { bubbles: true }));
      }
    }
    const allPill = document.querySelector('#unitPills button[data-unit="ALL"], #unitPills button:first-child');
    if (allPill && !allPill.classList.contains('active')) {
      allPill.click();
    }
  });
  await page.evaluate(() => window.__NEXUS__.whenIdle());
}

test('exact numerical and DOM parity against legacy-ui-snapshot across all 5 scenarios and all 5 views', async ({ page, gaRequests }) => {
  const consoleErrors = [];
  const pageErrors = [];
  page.on('console', (msg) => {
    if (msg.type() === 'error') consoleErrors.push(msg.text());
  });
  page.on('pageerror', (err) => pageErrors.push(err.message));

  await page.goto('/FinancialDashboard.htm', { waitUntil: 'networkidle' });
  await page.evaluate(() => window.__NEXUS__.whenIdle());

  // 1. Default scenario
  const sDefault = await readGlobalKpis(page);
  expect(sDefault).toEqual(legacySnap.scenarios.default);

  // 2. Year 2025
  await page.selectOption('#selYear', '2025');
  await page.evaluate(() => window.__NEXUS__.whenIdle());
  const sYear = await readGlobalKpis(page);
  expect(sYear).toEqual(legacySnap.scenarios.year_2025);
  await resetFilters(page);

  // 3. Quarter Q4
  await page.selectOption('#selQuarter', 'Q4');
  await page.evaluate(() => window.__NEXUS__.whenIdle());
  const sQ4 = await readGlobalKpis(page);
  expect(sQ4).toEqual(legacySnap.scenarios.quarter_Q4);
  await resetFilters(page);

  // 4. Unit Grocery & Perecederos
  await page.click('#unitPills button[data-unit="Grocery & Perecederos"]');
  await page.evaluate(() => window.__NEXUS__.whenIdle());
  const sUnit = await readGlobalKpis(page);
  expect(sUnit).toEqual(legacySnap.scenarios.unit_grocery);
  await resetFilters(page);

  // 5. Region Walmart U.S. (Norteamérica)
  await page.selectOption('#selRegion', 'Walmart U.S. (Norteamérica)');
  await page.evaluate(() => window.__NEXUS__.whenIdle());
  const sReg = await readGlobalKpis(page);
  expect(sReg).toEqual(legacySnap.scenarios.region_us);
  await resetFilters(page);

  // View 2: P&G
  await page.click('button.nx-tab[data-view="view-pnl"]');
  await page.waitForSelector('#view-pnl.active');
  await page.evaluate(() => window.__NEXUS__.whenIdle());
  expect(await readPnlView(page)).toEqual(legacySnap.views.pnl);

  // View 3: Analytics
  await page.click('button.nx-tab[data-view="view-analytics"]');
  await page.waitForSelector('#view-analytics.active');
  await page.evaluate(() => window.__NEXUS__.whenIdle());
  expect(await readAnalyticsView(page)).toEqual(legacySnap.views.analytics);

  // View 4: What-If Default (includes VaR $97.05M, CVaR $47.26M, Prob 41.4%)
  await page.click('button.nx-tab[data-view="view-whatif"]');
  await page.waitForSelector('#view-whatif.active');
  await page.evaluate(() => window.__NEXUS__.whenIdle());
  expect(await readWhatIfDefault(page)).toEqual(legacySnap.views.whatifDefault);

  // View 4: Expansión Comercial Preset
  await page.click('#preBull');
  await page.evaluate(() => window.__NEXUS__.whenIdle());
  expect(await readWhatIfBullPreset(page)).toEqual(legacySnap.views.whatifBullPreset);

  // View 5: Explorer
  await page.click('button.nx-tab[data-view="view-explorer"]');
  await page.waitForSelector('#view-explorer.active');
  await page.evaluate(() => window.__NEXUS__.whenIdle());
  expect(await readExplorerView(page)).toEqual(legacySnap.views.explorer);

  expect(gaRequests.length).toBeGreaterThanOrEqual(0);
  expect(consoleErrors).toEqual([]);
  expect(pageErrors).toEqual([]);
});
