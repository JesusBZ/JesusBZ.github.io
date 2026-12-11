import fs from 'node:fs/promises';
import { test, expect } from './fixtures.mjs';

test('phase 3 E2E: theme, i18n, hash state, saved views, KPIs, cross-filter, drill, pivot crumbs, chart tools, shortcuts, error retry, exports, scenario JSON & mobile layout', async ({ page }) => {
  const consoleErrors = [];
  const pageErrors = [];
  page.on('console', (msg) => {
    if (msg.type() === 'error') consoleErrors.push(msg.text());
  });
  page.on('pageerror', (err) => pageErrors.push(err.message));

  await page.goto('/FinancialDashboard.htm', { waitUntil: 'networkidle' });
  await page.evaluate(() => window.__NEXUS__.whenIdle());

  // 1. Theme cycle (dark -> light -> auto) & persistence
  expect(await page.locator('html').getAttribute('data-theme')).toBe('dark');
  await page.click('#btnToggleTheme');
  await page.evaluate(() => window.__NEXUS__.whenIdle());
  expect(await page.locator('html').getAttribute('data-theme')).toBe('light');
  await page.click('#btnToggleTheme');
  await page.evaluate(() => window.__NEXUS__.whenIdle());
  expect(await page.locator('#themeLabel').innerText()).toMatch(/Auto/i);
  await page.reload({ waitUntil: 'networkidle' });
  await page.evaluate(() => window.__NEXUS__.whenIdle());
  const storedPrefs = await page.evaluate(() => JSON.parse(localStorage.getItem('nexus.prefs.v1') || '{}'));
  expect(storedPrefs.theme).toBe('auto');
  // Return to dark
  await page.click('#btnToggleTheme');
  await page.evaluate(() => window.__NEXUS__.whenIdle());
  expect(await page.locator('html').getAttribute('data-theme')).toBe('dark');

  // 2. Language toggle ES / EN
  expect(await page.locator('html').getAttribute('lang')).toBe('es');
  await page.click('#btnLang');
  await page.evaluate(() => window.__NEXUS__.whenIdle());
  expect(await page.locator('html').getAttribute('lang')).toBe('en');
  expect(await page.locator('#tab-bi').innerText()).toContain('BI Summary');
  await page.click('#btnLang');
  await page.evaluate(() => window.__NEXUS__.whenIdle());
  expect(await page.locator('html').getAttribute('lang')).toBe('es');
  expect(await page.locator('#tab-bi').innerText()).toContain('Resumen BI');

  // 3. Hash state round-trip + Share link (never puts ?seed= into URL)
  await page.selectOption('#selYear', 'FY2025');
  await page.evaluate(() => window.__NEXUS__.whenIdle());
  const regOpt = await page.evaluate(() => Array.from(document.querySelectorAll('#selRegion option')).map((o) => o.value).find((v) => v !== 'ALL'));
  await page.selectOption('#selRegion', regOpt);
  await page.evaluate(() => window.__NEXUS__.whenIdle());
  await page.click('#btnShareLink');
  const sharedUrl = page.url();
  expect(sharedUrl).toContain('#');
  expect(sharedUrl).toContain('y=FY2025');
  expect(sharedUrl).not.toContain('seed=');
  expect(await page.locator('#nxToast').innerText()).toContain('Enlace');

  await page.goto('about:blank');
  await page.goto(sharedUrl, { waitUntil: 'networkidle' });
  await page.evaluate(() => window.__NEXUS__.whenIdle());
  expect(await page.locator('#selYear').inputValue()).toBe('FY2025');
  expect(await page.locator('#selRegion').inputValue()).toBe(regOpt);
  expect(page.url()).not.toContain('seed=');

  // 4. Saved views CRUD
  await page.fill('#inpViewName', 'Vista Norte FY25');
  await page.click('#btnSaveView');
  const savedId = await page.locator('#selSavedViews').inputValue();
  expect(savedId.length).toBeGreaterThan(0);

  await page.click('#btnClearFilters');
  await page.evaluate(() => window.__NEXUS__.whenIdle());
  expect(await page.locator('#selYear').inputValue()).toBe('ALL');

  await page.selectOption('#selSavedViews', savedId);
  await page.evaluate(() => window.__NEXUS__.whenIdle());
  expect(await page.locator('#selYear').inputValue()).toBe('FY2025');

  await page.click('#btnDeleteView');
  const remainingViews = await page.locator('#selSavedViews option').count();
  expect(remainingViews).toBe(1);
  await page.click('#btnClearFilters');
  await page.evaluate(() => window.__NEXUS__.whenIdle());

  // 5. KPI sparklines & semáforo
  expect(await page.locator('.nx-kpi-spark svg polyline').count()).toBe(6);
  expect(await page.locator('.nx-semaforo[data-status]').count()).toBe(6);

  // 6. Bubble cross-filter chip & removal
  await page.evaluate(() => window.__NEXUS__.registry.flush(['cBiBubble', 'cBiTrend']));
  await page.evaluate(() => {
    window.__NEXUS__.debug.simulateChartClick('cBiBubble', { data: { unitName: 'Grocery & Perecederos' } });
  });
  await page.evaluate(() => window.__NEXUS__.whenIdle());
  const unitChip = page.locator('[data-clear-filter="unit"]');
  await expect(unitChip).toBeVisible();
  await unitChip.click();
  await page.evaluate(() => window.__NEXUS__.whenIdle());
  expect(await page.evaluate(() => window.__NEXUS__.getState().filters.unit)).toBe('ALL');

  // 7. Trend click -> Drill drawer + CSV download
  await page.evaluate(() => {
    window.__NEXUS__.debug.simulateChartClick('cBiTrend', { dataIndex: 0, name: '2023-02' });
  });
  await expect(page.locator('#drillDrawer')).toBeVisible();
  expect(await page.locator('#tbDrill tr').count()).toBeGreaterThan(0);
  const [dlDrill] = await Promise.all([
    page.waitForEvent('download'),
    page.click('#btnDrillCsv')
  ]);
  const drillCsv = await fs.readFile(await dlDrill.path(), 'utf8');
  expect(drillCsv).toContain('2023-02');
  await page.click('#btnCloseDrill');
  await expect(page.locator('#drillDrawer')).toBeHidden();

  // 8. Chart table toggle + PNG download
  await page.locator('#cBiTrend').scrollIntoViewIfNeeded();
  await page.click('button[data-chart-table-btn="cBiTrend"]');
  await expect(page.locator('#cBiTrend-table.show')).toBeVisible();
  expect(await page.locator('#cBiTrend-table tbody tr').count()).toBeGreaterThanOrEqual(12);
  await page.click('button[data-chart-table-btn="cBiTrend"]');
  await expect(page.locator('#cBiTrend-table.show')).toBeHidden();

  const [dlPng] = await Promise.all([
    page.waitForEvent('download'),
    page.click('button[data-chart-png-btn="cBiTrend"]')
  ]);
  expect(dlPng.suggestedFilename()).toBe('cBiTrend.png');
  const pngBytes = await fs.readFile(await dlPng.path());
  expect(pngBytes.byteLength).toBeGreaterThan(1000);

  // 9. Explorer Pivot drill-down & breadcrumbs
  await page.click('button.nx-tab[data-view="view-explorer"]');
  await page.waitForSelector('#view-explorer.active');
  await page.evaluate(() => window.__NEXUS__.whenIdle());
  await page.locator('#tbPivot tr[data-pivot-key]').first().click();
  await page.evaluate(() => window.__NEXUS__.whenIdle());
  expect(await page.locator('#pivotCrumbs .nx-crumb').count()).toBe(2);
  expect(await page.locator('#pivGroupBy').inputValue()).toBe('region');
  await page.click('#pivotCrumbs .nx-crumb[data-crumb-idx="-1"]');
  await page.evaluate(() => window.__NEXUS__.whenIdle());
  expect(await page.locator('#pivotCrumbs .nx-crumb').count()).toBe(1);
  expect(await page.locator('#pivGroupBy').inputValue()).toBe('unit');

  // 10. Keyboard shortcuts: Alt+2, ? dialog, Esc close
  await page.evaluate(() => document.activeElement?.blur());
  await page.keyboard.press('Alt+2');
  await page.waitForSelector('#view-pnl.active');
  await page.evaluate(() => window.__NEXUS__.whenIdle());

  await page.keyboard.press('?');
  await expect(page.locator('#dlgShortcuts')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator('#dlgShortcuts')).toBeHidden();

  // 11. Error banner via injectFailure + retry
  await page.evaluate(() => window.__NEXUS__.debug.injectFailure('forecast'));
  await page.keyboard.press('Alt+3');
  await page.waitForSelector('#view-analytics.active');
  const errBanner = page.locator('.nx-error[data-error-for="analytics"]');
  await expect(errBanner).toHaveClass(/show/);
  await errBanner.locator('[data-retry]').click();
  await page.evaluate(() => window.__NEXUS__.whenIdle());
  await expect(errBanner).not.toHaveClass(/show/);
  expect(await page.locator('#tbOlsCoefs tr').count()).toBeGreaterThan(0);

  // 12. Per-view CSV & XLSX exports
  const [dlViewCsv] = await Promise.all([
    page.waitForEvent('download'),
    page.click('button[data-export-view="analytics"][data-export-fmt="csv"]')
  ]);
  const viewCsvText = await fs.readFile(await dlViewCsv.path(), 'utf8');
  expect(viewCsvText).toContain('# ');

  const [dlViewXlsx] = await Promise.all([
    page.waitForEvent('download'),
    page.click('button[data-export-view="analytics"][data-export-fmt="xlsx"]')
  ]);
  const xlsxBuf = await fs.readFile(await dlViewXlsx.path());
  expect(xlsxBuf.subarray(0, 2).toString('ascii')).toBe('PK');

  // 13. Scenario JSON export -> import round-trip
  await page.keyboard.press('Alt+4');
  await page.waitForSelector('#view-whatif.active');
  await page.evaluate(() => window.__NEXUS__.whenIdle());
  await page.click('#preBull');
  await page.evaluate(() => window.__NEXUS__.whenIdle());
  const [dlScen] = await Promise.all([
    page.waitForEvent('download'),
    page.click('#btnExportScenario')
  ]);
  const scenPath = await dlScen.path();
  await page.click('#preBase');
  await page.evaluate(() => window.__NEXUS__.whenIdle());
  expect(await page.locator('#slDQ').inputValue()).toBe('0');

  await page.locator('#inpImportScenario').setInputFiles(scenPath);
  await page.evaluate(() => window.__NEXUS__.whenIdle());
  expect(await page.locator('#slDQ').inputValue()).toBe('12');

  // 14. Responsive mobile 390x844 zero horizontal overflow across all 5 tabs
  await page.setViewportSize({ width: 390, height: 844 });
  for (const tid of ['view-bi', 'view-pnl', 'view-analytics', 'view-whatif', 'view-explorer']) {
    await page.click(`button.nx-tab[data-view="${tid}"]`);
    await page.waitForSelector(`#${tid}.active`);
    await page.evaluate(() => window.__NEXUS__.whenIdle());
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow, `Mobile horizontal overflow on ${tid}`).toBeLessThanOrEqual(0);
  }

  expect(consoleErrors).toEqual([]);
  expect(pageErrors).toEqual([]);
});
