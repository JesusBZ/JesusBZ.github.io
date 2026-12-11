import fs from 'node:fs/promises';
import { test, expect } from './fixtures.mjs';
import { DATA_UPDATED_AT } from '../../src/core/version.js';

const CHART_IDS = [
  { tab: 'view-bi', id: 'cBiTrend' },
  { tab: 'view-bi', id: 'cBiUnits' },
  { tab: 'view-bi', id: 'cBiRegions' },
  { tab: 'view-bi', id: 'cBiBubble' },
  { tab: 'view-pnl', id: 'cPnlWaterfall' },
  { tab: 'view-pnl', id: 'cPnlBridge' },
  { tab: 'view-pnl', id: 'cPnlPvm' },
  { tab: 'view-analytics', id: 'cLabForecast' },
  { tab: 'view-analytics', id: 'cLabDecomp' },
  { tab: 'view-analytics', id: 'cLabCorr' },
  { tab: 'view-analytics', id: 'cLabReg' },
  { tab: 'view-analytics', id: 'cLabResid' },
  { tab: 'view-analytics', id: 'cLabQq' },
  { tab: 'view-whatif', id: 'cSimTornado' },
  { tab: 'view-whatif', id: 'cSimMonteCarlo' },
  { tab: 'view-whatif', id: 'cSimCdf' },
  { tab: 'view-whatif', id: 'cSimConv' },
  { tab: 'view-whatif', id: 'cSimSpider' },
  { tab: 'view-whatif', id: 'cSimHeat' }
];

test('smoke test: 19 ECharts canvases, zero console errors, transparency/footer, deferred GA4, seed URL reproducibility, downloads & iframe', async ({ page, gaRequests }) => {
  const consoleErrors = [];
  const pageErrors = [];
  const externalRequests = [];

  page.on('console', (msg) => {
    if (msg.type() === 'error') consoleErrors.push(msg.text());
  });
  page.on('pageerror', (err) => pageErrors.push(err.message));
  page.on('request', (req) => {
    const u = req.url();
    if (!u.startsWith('http://127.0.0.1:4173') && !u.startsWith('data:') && !u.startsWith('blob:')) {
      externalRequests.push(u);
    }
  });

  await page.goto('/FinancialDashboard.htm', { waitUntil: 'networkidle' });
  await page.evaluate(() => window.__NEXUS__.whenIdle());

  // Before first interaction, GA4 must NOT have fired yet
  expect(gaRequests.length).toBe(0);

  // Transparency label & footer visible
  const tagText = await page.locator('#dataTransparencyTag').innerText();
  expect(tagText).toContain('Datos paramétricos simulados; no son cifras reportadas por Walmart');
  const footerText = await page.locator('#nxFooter').innerText();
  expect(footerText).toContain('wmt-param-v2');
  expect(footerText).toContain(DATA_UPDATED_AT);
  expect(footerText).toContain('20261121');

  const defaultRev = await page.locator('#kpiRevVal').innerText();
  const defaultExactRev = await page.locator('#tfBiUnits td').nth(3).innerText();

  // Visit every tab and check all 19 lazy canvases have width > 0
  const seenTabs = new Set();
  for (const item of CHART_IDS) {
    if (!seenTabs.has(item.tab)) {
      seenTabs.add(item.tab);
      await page.click(`button.nx-tab[data-view="${item.tab}"]`);
      await page.waitForSelector(`#${item.tab}.active`);
      await page.evaluate(() => window.__NEXUS__.whenIdle());
    }
    await page.locator(`#${item.id}`).scrollIntoViewIfNeeded();
    await page.evaluate((id) => window.__NEXUS__.registry.flush([id]), item.id);
    await expect.poll(async () => page.evaluate((id) => {
      const c = document.querySelector(`#${id} canvas`);
      if (!c) return null;
      const r = c.getBoundingClientRect();
      return r.width > 0 && r.height > 0 ? { w: r.width, h: r.height } : null;
    }, item.id), { message: `Canvas ready for ${item.id}` }).not.toBeNull();
  }

  // After user clicked tabs, deferred GA4 loaded via stub
  expect(gaRequests.length).toBeGreaterThanOrEqual(1);
  // Zero unstubbed external requests (gaRequests are only GTM/GA4 which are intercepted by fixture)
  for (const ext of externalRequests) {
    expect(ext).toMatch(/googletagmanager\.com|google-analytics\.com/i);
  }

  // Test CSV export and template download filenames + contents
  const [dlExport] = await Promise.all([
    page.waitForEvent('download'),
    page.click('#btnExportCsv')
  ]);
  expect(dlExport.suggestedFilename()).toBe('nexus_analytics_export_walmart_wmt.csv');
  const expContent = await fs.readFile(await dlExport.path(), 'utf8');
  expect(expContent).toContain('Periodo,Anio,Trimestre');

  await page.click('button.nx-tab[data-view="view-explorer"]');
  await page.waitForSelector('#view-explorer.active');
  await page.evaluate(() => window.__NEXUS__.whenIdle());

  const [dlTpl] = await Promise.all([
    page.waitForEvent('download'),
    page.click('#btnDownloadTemplate')
  ]);
  expect(dlTpl.suggestedFilename()).toBe('plantilla_retail_walmart_nexus.csv');
  const tplContent = await fs.readFile(await dlTpl.path(), 'utf8');
  expect(tplContent).toContain('Fecha,Unidad,Region');

  // Seed URL reproducibility (?seed=123)
  await page.goto('/FinancialDashboard.htm?seed=123', { waitUntil: 'networkidle' });
  await page.evaluate(() => window.__NEXUS__.whenIdle());
  expect(await page.locator('#inpSeed').inputValue()).toBe('123');
  const seededExactRev1 = await page.locator('#tfBiUnits td').nth(3).innerText();
  expect(seededExactRev1).not.toBe(defaultExactRev);

  await page.goto('/FinancialDashboard.htm?seed=123', { waitUntil: 'networkidle' });
  await page.evaluate(() => window.__NEXUS__.whenIdle());
  const seededExactRev2 = await page.locator('#tfBiUnits td').nth(3).innerText();
  expect(seededExactRev2).toBe(seededExactRev1);

  // Applying default seed removes ?seed= query param
  await page.fill('#inpSeed', '20261121');
  await page.click('#btnApplySeed');
  await page.evaluate(() => window.__NEXUS__.whenIdle());
  expect(page.url()).not.toContain('seed=');
  expect(await page.locator('#kpiRevVal').innerText()).toBe(defaultRev);
  expect(await page.locator('#tfBiUnits td').nth(3).innerText()).toBe(defaultExactRev);

  // Embedding inside an iframe hides #btnBackToPost
  await page.setContent('<iframe id="emb" src="http://127.0.0.1:4173/FinancialDashboard.htm" style="width:1200px;height:800px"></iframe>');
  const frame = page.frameLocator('#emb');
  await expect(frame.locator('#kpiRevVal')).not.toHaveText('—');
  await expect(frame.locator('#btnBackToPost')).toBeHidden();

  expect(consoleErrors).toEqual([]);
  expect(pageErrors).toEqual([]);
});
