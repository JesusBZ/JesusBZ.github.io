import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const NEXUS_DIR = path.resolve(__dirname, '..');
const FIXTURES_DIR = path.join(NEXUS_DIR, 'tests', 'fixtures');
const URL = 'http://127.0.0.1:4173/FinancialDashboard.htm';

async function readGlobalKpis(page) {
  return page.evaluate(() => {
    const ids = [
      'kpiRevVal', 'kpiRevValSub',
      'kpiEbitdaVal', 'kpiEbitdaValSub',
      'kpiFcfVal', 'kpiFcfValSub',
      'kpiAttVal', 'kpiAttValSub',
      'kpiQtyVal', 'kpiQtyValSub',
      'kpiHealthVal', 'kpiHealthValSub'
    ];
    const out = {};
    for (const id of ids) {
      const el = document.getElementById(id);
      out[id] = el ? el.textContent.replace(/\s+/g, ' ').trim() : null;
    }
    const chips = Array.from(document.querySelectorAll('#activeFilterStrip .nx-chip, #activeFilterStrip button, #activeFilterStrip span'))
      .map((el) => el.textContent.replace(/\s+/g, ' ').trim())
      .filter(Boolean);
    const biRows = Array.from(document.querySelectorAll('#tbBiUnits tr')).map((tr) => ({
      unit: tr.getAttribute('data-unit') || '',
      cells: Array.from(tr.querySelectorAll('td')).map((td) => td.textContent.replace(/\s+/g, ' ').trim())
    }));
    const biFoot = Array.from(document.querySelectorAll('#tfBiUnits tr td, #tfBiUnits tr th'))
      .map((td) => td.textContent.replace(/\s+/g, ' ').trim());
    return { kpis: out, chips, biRows, biFoot };
  });
}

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
  await page.waitForTimeout(100);
}

async function run() {
  await fs.mkdir(FIXTURES_DIR, { recursive: true });
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await context.newPage();

  const consoleErrors = [];
  const pageErrors = [];
  page.on('console', (msg) => {
    if (msg.type() === 'error') consoleErrors.push(msg.text());
  });
  page.on('pageerror', (err) => pageErrors.push(err.message));

  await page.route(/^https:\/\/([^/]+\.)?(googletagmanager\.com|google-analytics\.com|doubleclick\.net|fonts\.googleapis\.com|fonts\.gstatic\.com)\//i, async (route) => {
    const u = route.request().url();
    if (u.includes('/gtag/js')) {
      await route.fulfill({ status: 200, contentType: 'application/javascript', body: '' });
    } else if (u.includes('fonts.googleapis.com')) {
      await route.fulfill({ status: 200, contentType: 'text/css', body: '' });
    } else {
      await route.fulfill({ status: 204, body: '' });
    }
  });

  await page.goto(URL, { waitUntil: 'networkidle' });
  await page.waitForFunction(() => {
    const el = document.getElementById('kpiRevVal');
    return el && el.textContent.trim() !== '—' && el.textContent.trim().length > 0;
  });

  const snapshot = {
    capturedAt: new Date().toISOString(),
    url: URL,
    scenarios: {},
    views: {},
    consoleErrors,
    pageErrors
  };

  // Scenario 1: default
  snapshot.scenarios.default = await readGlobalKpis(page);

  // Scenario 2: year = 2025
  await page.selectOption('#selYear', '2025');
  await page.waitForTimeout(80);
  snapshot.scenarios.year_2025 = await readGlobalKpis(page);
  await resetFilters(page);

  // Scenario 3: quarter = Q4
  await page.selectOption('#selQuarter', 'Q4');
  await page.waitForTimeout(80);
  snapshot.scenarios.quarter_Q4 = await readGlobalKpis(page);
  await resetFilters(page);

  // Scenario 4: unit = 'Grocery & Perecederos'
  await page.evaluate(() => {
    const btn = Array.from(document.querySelectorAll('#unitPills button')).find(
      (b) => (b.getAttribute('data-unit') || b.textContent.trim()).includes('Grocery')
    );
    if (!btn) throw new Error('Unit pill Grocery not found');
    btn.click();
  });
  await page.waitForTimeout(80);
  snapshot.scenarios.unit_grocery = await readGlobalKpis(page);
  await resetFilters(page);

  // Scenario 5: region = 'Walmart U.S. (Norteamérica)'
  await page.selectOption('#selRegion', 'Walmart U.S. (Norteamérica)');
  await page.waitForTimeout(80);
  snapshot.scenarios.region_us = await readGlobalKpis(page);
  await resetFilters(page);

  // View 2: P&G
  await page.click('button.nx-tab[data-view="view-pnl"]');
  await page.waitForSelector('#view-pnl.active');
  await page.waitForTimeout(100);
  snapshot.views.pnl = await page.evaluate(() => ({
    rows: Array.from(document.querySelectorAll('#tbPnl4Levels tr')).map((tr) => ({
      cls: tr.className,
      cells: Array.from(tr.querySelectorAll('td')).map((td) => td.textContent.replace(/\s+/g, ' ').trim())
    }))
  }));

  // View 3: Analytics
  await page.click('button.nx-tab[data-view="view-analytics"]');
  await page.waitForSelector('#view-analytics.active');
  await page.waitForTimeout(100);
  snapshot.views.analytics = await page.evaluate(() => ({
    labModelStats: document.getElementById('labModelStats')?.textContent.replace(/\s+/g, ' ').trim(),
    labOlsFormula: document.getElementById('labOlsFormula')?.textContent.replace(/\s+/g, ' ').trim()
  }));

  // View 4: What-If & Monte Carlo (default sliders)
  await page.click('button.nx-tab[data-view="view-whatif"]');
  await page.waitForSelector('#view-whatif.active');
  await page.waitForTimeout(120);
  snapshot.views.whatifDefault = await page.evaluate(() => {
    const ids = [
      'simKpiRev', 'simKpiRevSub',
      'simKpiEbitda', 'simKpiEbitdaSub',
      'simKpiNpv', 'simKpiNpvSub',
      'simKpiVar', 'simKpiVarSub',
      'simKpiProb', 'simKpiProbSub',
      'lblDQ', 'lblDP', 'lblElast', 'lblDCogs', 'lblDOpex', 'lblWacc'
    ];
    const out = {};
    for (const id of ids) {
      out[id] = document.getElementById(id)?.textContent.replace(/\s+/g, ' ').trim() ?? null;
    }
    return out;
  });

  // View 4 with preset "Expansión Comercial"
  await page.click('#preBull');
  await page.waitForTimeout(120);
  snapshot.views.whatifBullPreset = await page.evaluate(() => {
    const ids = ['simKpiRev', 'simKpiRevSub', 'simKpiEbitda', 'simKpiEbitdaSub', 'simKpiNpv', 'lblDQ', 'lblDP', 'lblElast', 'lblDCogs', 'lblDOpex', 'lblWacc'];
    const out = {};
    for (const id of ids) {
      out[id] = document.getElementById(id)?.textContent.replace(/\s+/g, ' ').trim() ?? null;
    }
    return out;
  });

  // View 5: Explorer / Pivot
  await page.click('button.nx-tab[data-view="view-explorer"]');
  await page.waitForSelector('#view-explorer.active');
  await page.waitForTimeout(100);
  snapshot.views.explorer = await page.evaluate(() => ({
    pivotGroupBy: document.getElementById('pivGroupBy')?.value,
    rows: Array.from(document.querySelectorAll('#tbPivot tr')).map((tr) =>
      Array.from(tr.querySelectorAll('td')).map((td) => td.textContent.replace(/\s+/g, ' ').trim())
    )
  }));

  await browser.close();

  const outPath = path.join(FIXTURES_DIR, 'legacy-ui-snapshot.json');
  await fs.writeFile(outPath, JSON.stringify(snapshot, null, 2), 'utf8');
  console.log('Legacy UI snapshot saved to:', outPath);
  console.log('Console errors:', consoleErrors.length, 'Page errors:', pageErrors.length);
  for (const [k, sc] of Object.entries(snapshot.scenarios)) {
    console.log(`Scenario ${k}: kpiRevVal=${sc.kpis.kpiRevVal}, rows=${sc.biRows.length}`);
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
