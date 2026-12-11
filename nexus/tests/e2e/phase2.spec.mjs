import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test, expect } from './fixtures.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const UI_EXPECTED_PATH = path.resolve(__dirname, '..', 'fixtures', 'ui-expected.json');
const BAD_CSV_PATH = path.resolve(__dirname, '..', '..', '.tmp', 'phase2_sample_bad.csv');

test('phase 2 E2E: results keys, Python ui-expected parity, calendar toggle, 3-5 insights per view, scenario save, CSV report', async ({ page }) => {
  const uiExpected = JSON.parse(await fs.readFile(UI_EXPECTED_PATH, 'utf8'));

  await page.goto('/FinancialDashboard.htm', { waitUntil: 'networkidle' });
  await page.evaluate(() => window.__NEXUS__.whenIdle());

  // 1. Verify KPI display matches ui-expected.json & BI insights >= 3
  expect(await page.locator('#kpiRevVal').innerText()).toBe(uiExpected.kpiRevVal);
  expect(await page.locator('#kpiEbitdaVal').innerText()).toBe(uiExpected.kpiEbitdaVal);
  expect(await page.locator('.nx-insights[data-view="bi"] .nx-insight-item').count()).toBeGreaterThanOrEqual(3);
  expect(await page.locator('#tbComparatives tr').count()).toBeGreaterThanOrEqual(4);

  // 2. Visit all remaining 4 tabs and verify insights + results keys
  for (const [tabId, insKey] of [
    ['view-pnl', 'pnl'],
    ['view-analytics', 'analytics'],
    ['view-whatif', 'whatif'],
    ['view-explorer', 'explorer']
  ]) {
    await page.click(`button.nx-tab[data-view="${tabId}"]`);
    await page.waitForSelector(`#${tabId}.active`);
    await page.evaluate(() => window.__NEXUS__.whenIdle());
    expect(await page.locator(`.nx-insights[data-view="${insKey}"] .nx-insight-item`).count()).toBeGreaterThanOrEqual(3);
  }

  // Verify WC / DCF EV display parity on Explorer & WhatIf
  expect(await page.locator('#wcDsoVal').innerText()).toBe(uiExpected.wcDsoText);
  expect(await page.locator('#wcCccVal').innerText()).toBe(uiExpected.wcCccText);
  await page.click('button.nx-tab[data-view="view-whatif"]');
  await page.waitForSelector('#view-whatif.active');
  await page.evaluate(() => window.__NEXUS__.whenIdle());
  expect(await page.locator('#dcfSummary').innerText()).toContain(uiExpected.dcfEvCompact);

  const resKeys = await page.evaluate(() => {
    const r = window.__NEXUS__.results;
    return {
      hasAllKeys: ['kpis', 'bridge', 'pvm', 'comparatives', 'forecast', 'backtest', 'anomalies', 'ols', 'mc', 'sensitivity', 'dcf', 'liquidity', 'dupont', 'insights', 'importReport'].every((k) => k in r),
      nonNullCount: ['kpis', 'bridge', 'pvm', 'comparatives', 'forecast', 'backtest', 'anomalies', 'ols', 'mc', 'sensitivity', 'dcf', 'liquidity', 'dupont'].filter((k) => r[k] !== null).length
    };
  });
  expect(resKeys.hasAllKeys).toBe(true);
  expect(resKeys.nonNullCount).toBe(13);

  // 3. Save 2 scenarios and assert #tbScenarios has 2 rows
  await page.fill('#inpScenarioName', 'Base Conservador');
  await page.click('#btnSaveScenario');
  await page.fill('#inpScenarioName', 'Alza Precios');
  await page.click('#btnSaveScenario');
  expect(await page.locator('#tbScenarios tr').count()).toBe(2);

  // 4. Calendar toggle changes #selYear options to 2023-2026
  await page.selectOption('#selCalendar', 'calendar');
  await page.evaluate(() => window.__NEXUS__.whenIdle());
  const calYears = await page.evaluate(() =>
    Array.from(document.querySelectorAll('#selYear option')).map((o) => o.value).filter((v) => v !== 'ALL')
  );
  expect(calYears).toEqual(['2023', '2024', '2025', '2026']);
  await page.selectOption('#selCalendar', 'fiscal');
  await page.evaluate(() => window.__NEXUS__.whenIdle());

  // 5. Import small CSV with 1 invalid date row and verify #importReport shows 1 excluded row
  await fs.mkdir(path.dirname(BAD_CSV_PATH), { recursive: true });
  await fs.writeFile(BAD_CSV_PATH, 'Fecha,Unidad,Region,Ingresos_Reales\n2026-02,Grocery,Norte,15000\n2026-03,Salud,Sur,22000\nfecha_mal,Salud,Sur,9999\n', 'utf8');

  await page.click('button.nx-tab[data-view="view-explorer"]');
  await page.waitForSelector('#view-explorer.active');
  await page.evaluate(() => window.__NEXUS__.whenIdle());

  await page.locator('#csvFileInput').setInputFiles(BAD_CSV_PATH);
  await page.waitForSelector('#btnApplyCsvMap', { state: 'visible' });
  await page.click('#btnApplyCsvMap');
  await page.evaluate(() => window.__NEXUS__.whenIdle());

  await page.click('button.nx-tab[data-view="view-explorer"]');
  await page.waitForSelector('#view-explorer.active');
  await page.evaluate(() => window.__NEXUS__.whenIdle());

  expect(await page.locator('#importExclCount').innerText()).toBe('1');
});
