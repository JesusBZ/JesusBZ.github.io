import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test, expect } from './fixtures.mjs';
import { DATA_SCHEMA_VERSION, DATA_UPDATED_AT, DEFAULT_SEED } from '../../src/core/version.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const TMP_CSV_PATH = path.resolve(__dirname, '..', '..', '.tmp', 'phase4_quality_sample.csv');
const WMT_JSON_PATH = path.resolve(__dirname, '..', '..', 'data', 'walmart_wmt.json');

test('phase 4 E2E: static JSON snapshots endpoint, footer metadata, CSV data quality panel + EBITDA reconciliation, and JSON snapshot upload', async ({ page }) => {
  const consoleErrors = [];
  const pageErrors = [];
  page.on('console', (msg) => {
    if (msg.type() === 'error') consoleErrors.push(msg.text());
  });
  page.on('pageerror', (err) => pageErrors.push(err.message));

  // 1. Static JSON endpoints published in nexus/data/*.json
  const manRes = await page.request.get('/nexus/data/manifest.json');
  expect(manRes.status()).toBe(200);
  const manifest = await manRes.json();
  expect(manifest.simulated).toBe(true);
  expect(manifest.datasets.length).toBe(3);

  const wmtRes = await page.request.get('/nexus/data/walmart_wmt.json');
  expect(wmtRes.status()).toBe(200);
  const wmtSnap = await wmtRes.json();
  expect(wmtSnap.simulated).toBe(true);
  expect(wmtSnap.rowCount).toBe(2592);

  // 2. Footer shows schema version, updatedAt date & seed and updates on seed change
  await page.goto('/FinancialDashboard.htm', { waitUntil: 'networkidle' });
  await page.evaluate(() => window.__NEXUS__.whenIdle());

  const footerTxt = await page.locator('#nxFooter').innerText();
  expect(footerTxt).toContain(DATA_SCHEMA_VERSION);
  expect(footerTxt).toContain(DATA_UPDATED_AT);
  expect(footerTxt).toContain(String(DEFAULT_SEED));

  await page.fill('#inpSeed', '777');
  await page.click('#btnApplySeed');
  await page.evaluate(() => window.__NEXUS__.whenIdle());
  expect(await page.locator('#footerSeedVal').innerText()).toBe('777');

  // 3. Controlled CSV import testing exclusions, duplicates, Z-MAD outlier & EBITDA reconciliation mismatch
  await fs.mkdir(path.dirname(TMP_CSV_PATH), { recursive: true });
  const csvRows = [
    'Fecha,Unidad,Region,Ingresos_Reales,Presupuesto,Costo_Total,OPEX,EBITDA,Volumen_Q',
    '2025-02,Grocery,Norte,10000,9800,6000,2000,2000,100',
    '2025-03,Grocery,Norte,10500,10200,6300,2100,2100,105',
    '2025-04,Grocery,Norte,11000,10800,6600,2200,2200,110',
    '2025-05,Grocery,Norte,11200,11000,6720,2240,2240,112',
    '2025-06,Grocery,Norte,10800,10500,6480,2160,2160,108',
    '2025-07,Grocery,Norte,11500,11200,6900,2300,2300,115',
    '2025-08,Grocery,Norte,11400,11100,6840,2280,2280,114',
    '2025-09,Grocery,Norte,10900,10700,6540,2180,2180,109',
    // Duplicate (2025-09|Grocery|Norte) with valid EBITDA reconciliation
    '2025-09,Grocery,Norte,10200,10000,6120,2040,2040,102',
    // Extreme Z-MAD / IQR outlier (500000) with matching EBITDA
    '2025-10,Grocery,Norte,500000,12000,300000,100000,100000,5000',
    // Reconciliation mismatch: 12000 - (5000 + 2000) = 5000 != 999
    '2025-11,Salud,Sur,12000,11500,5000,2000,999,120',
    // 2 invalid rows -> excluded
    'fecha_invalida,Salud,Sur,10000,9500,6000,2000,2000,100',
    '2025-12,Salud,Sur,no_es_numero,9500,6000,2000,2000,100'
  ];
  await fs.writeFile(TMP_CSV_PATH, csvRows.join('\n') + '\n', 'utf8');

  await page.click('button.nx-tab[data-view="view-explorer"]');
  await page.waitForSelector('#view-explorer.active');
  await page.evaluate(() => window.__NEXUS__.whenIdle());

  await page.locator('#csvFileInput').setInputFiles(TMP_CSV_PATH);
  await page.waitForSelector('#btnApplyCsvMap', { state: 'visible' });
  expect(await page.locator('#mapOpex').inputValue()).toBe('OPEX');
  expect(await page.locator('#mapEbitda').inputValue()).toBe('EBITDA');

  await page.click('#btnApplyCsvMap');
  await page.evaluate(() => window.__NEXUS__.whenIdle());

  await page.click('button.nx-tab[data-view="view-explorer"]');
  await page.waitForSelector('#view-explorer.active');
  await page.evaluate(() => window.__NEXUS__.whenIdle());

  await expect(page.locator('#importReport')).toBeVisible();
  const scoreTxt = await page.locator('#importQualityScore').innerText();
  expect(scoreTxt).toMatch(/Calidad \d+\/100/);
  expect(await page.locator('#importExclCount').innerText()).toBe('2');
  expect(await page.locator('#importDupCount').innerText()).toBe('1');
  expect(await page.locator('#importOutlierCount').innerText()).toBe('1');
  expect(await page.locator('#importReconStatus').innerText()).toContain('1 fuera tol.');
  expect(await page.locator('#nxFooter').innerText()).toContain('custom-import-v1');

  // Toggle to English & back on Explorer to verify full localization of quality panel
  await page.click('#btnLang');
  await page.evaluate(() => window.__NEXUS__.whenIdle());
  expect(await page.locator('#importQualityScore').innerText()).toMatch(/Quality \d+\/100/);
  expect(await page.locator('#importReconStatus').innerText()).toContain('1 out of tol.');
  await page.click('#btnLang');
  await page.evaluate(() => window.__NEXUS__.whenIdle());

  // 4. Import structured JSON snapshot ({ rows: [...] }) directly from nexus/data/walmart_wmt.json
  await page.locator('#csvFileInput').setInputFiles(WMT_JSON_PATH);
  await expect(page.locator('#mapDate')).toHaveValue('ym');
  await expect(page.locator('#mapCost')).toHaveValue('cogsReal');
  await expect(page.locator('#mapOpex')).toHaveValue('opexReal');
  await expect(page.locator('#mapEbitda')).toHaveValue('ebitdaReal');

  await page.click('#btnApplyCsvMap');
  await page.evaluate(() => window.__NEXUS__.whenIdle());
  await page.click('button.nx-tab[data-view="view-explorer"]');
  await page.waitForSelector('#view-explorer.active');
  await page.evaluate(() => window.__NEXUS__.whenIdle());

  const jsonScoreText = await page.locator('#importQualityScore').innerText();
  const scoreMatch = jsonScoreText.match(/(\d+)\/100/);
  expect(scoreMatch).not.toBeNull();
  expect(Number(scoreMatch[1])).toBeGreaterThanOrEqual(90);
  expect(await page.locator('#importDupCount').innerText()).toBe('0');
  expect(await page.locator('#importReconStatus').innerText()).toContain('2,592/2,592 OK');

  expect(consoleErrors).toEqual([]);
  expect(pageErrors).toEqual([]);
});
