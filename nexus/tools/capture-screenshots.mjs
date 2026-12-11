import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';
import { createServer } from './serve.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const NEXUS_DIR = path.resolve(__dirname, '..');
const OUT_DIR = path.join(NEXUS_DIR, 'docs', 'screenshots');
const WMT_JSON_PATH = path.join(NEXUS_DIR, 'data', 'walmart_wmt.json');
const DEFAULT_BASE_URL = process.env.NEXUS_BASE_URL || 'http://127.0.0.1:4173';

async function resolveBaseUrl() {
  try {
    const res = await fetch(`${DEFAULT_BASE_URL}/FinancialDashboard.htm`, { method: 'HEAD' });
    if (res.ok) {
      return { baseUrl: DEFAULT_BASE_URL, server: null };
    }
  } catch {
    // Fallback to ephemeral static server when port 4173 is not running
  }

  const server = createServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  const baseUrl = `http://127.0.0.1:${addr.port}`;
  return { baseUrl, server };
}

async function waitForDashboardReady(page) {
  await page.waitForSelector('[role="tab"]');
  await page.waitForSelector('.nx-kpi-card');
  await page.waitForFunction(() => Boolean(window.__NEXUS__ && typeof window.__NEXUS__.whenIdle === 'function'));
  await page.evaluate(async () => {
    if (document.fonts && document.fonts.ready) {
      await document.fonts.ready;
    }
    if (window.__NEXUS__ && window.__NEXUS__.whenIdle) {
      await window.__NEXUS__.whenIdle();
    }
    if (window.__NEXUS__ && window.__NEXUS__.registry) {
      await window.__NEXUS__.registry.flush();
      window.__NEXUS__.registry.resizeVisible();
    }
  });
  await page.waitForTimeout(400);
}

async function setTheme(page, targetTheme) {
  for (let i = 0; i < 4; i += 1) {
    const current = await page.evaluate(() => document.documentElement.dataset.theme || 'dark');
    if (current === targetTheme) return;
    await page.locator('#btnToggleTheme').click();
    await page.waitForTimeout(100);
  }
  const finalTheme = await page.evaluate(() => document.documentElement.dataset.theme || 'dark');
  if (finalTheme !== targetTheme) {
    throw new Error(`Could not switch theme to ${targetTheme} (got ${finalTheme})`);
  }
}

async function captureTarget(context, baseUrl, spec) {
  const page = await context.newPage();
  const consoleErrors = [];
  const pageErrors = [];
  page.on('console', (msg) => {
    if (msg.type() === 'error') consoleErrors.push(msg.text());
  });
  page.on('pageerror', (err) => pageErrors.push(err.message));

  try {
    await page.setViewportSize({ width: spec.width, height: spec.height });
    const url = `${baseUrl}/FinancialDashboard.htm${spec.hash || ''}`;
    await page.goto(url, { waitUntil: 'networkidle' });
    await waitForDashboardReady(page);
    if (spec.theme) {
      await setTheme(page, spec.theme);
      await waitForDashboardReady(page);
    }
    if (typeof spec.setup === 'function') {
      await spec.setup(page);
      await waitForDashboardReady(page);
    }

    const outPath = path.join(OUT_DIR, spec.file);
    await page.screenshot({ path: outPath, fullPage: false });
    const stat = await fs.stat(outPath);
    if (stat.size <= 15000) {
      throw new Error(`Screenshot ${spec.file} unexpectedly small (${stat.size} bytes)`);
    }
    if (consoleErrors.length > 0 || pageErrors.length > 0) {
      throw new Error(
        `Console/page errors while capturing ${spec.file}: ${[...consoleErrors, ...pageErrors].join(' | ')}`
      );
    }
    return { file: spec.file, bytes: stat.size };
  } finally {
    await page.close();
  }
}

async function scrollToActiveView(page, viewId) {
  await page.evaluate((id) => {
    const view = document.getElementById(id);
    if (!view) return;
    const header = document.querySelector('.nx-topbar');
    const offset = header ? header.getBoundingClientRect().height + 12 : 120;
    const y = Math.max(0, window.scrollY + view.getBoundingClientRect().top - offset);
    window.scrollTo({ top: y, behavior: 'instant' });
  }, viewId);
  await page.evaluate(async () => {
    if (window.__NEXUS__ && window.__NEXUS__.registry) {
      await window.__NEXUS__.registry.flush();
      window.__NEXUS__.registry.resizeVisible();
    }
  });
  await page.waitForTimeout(400);
}

const CAPTURES = [
  {
    file: '01-resumen-bi-dark.png',
    width: 1280,
    height: 860,
    theme: 'dark',
    hash: '#tab=view-bi&th=dark'
  },
  {
    file: '02-estado-pnl-puente-dark.png',
    width: 1280,
    height: 860,
    theme: 'dark',
    hash: '#tab=view-pnl&th=dark',
    setup: async (page) => {
      await page.click('button.nx-tab[data-view="view-pnl"]');
      await page.waitForSelector('#view-pnl.active');
      await scrollToActiveView(page, 'view-pnl');
    }
  },
  {
    file: '03-pronostico-holt-winters-mco-dark.png',
    width: 1280,
    height: 860,
    theme: 'dark',
    hash: '#tab=view-analytics&th=dark',
    setup: async (page) => {
      await page.click('button.nx-tab[data-view="view-analytics"]');
      await page.waitForSelector('#view-analytics.active');
      await scrollToActiveView(page, 'view-analytics');
    }
  },
  {
    file: '04-sensibilidad-monte-carlo-dark.png',
    width: 1280,
    height: 860,
    theme: 'dark',
    hash: '#tab=view-whatif&th=dark',
    setup: async (page) => {
      await page.click('button.nx-tab[data-view="view-whatif"]');
      await page.waitForSelector('#view-whatif.active');
      await scrollToActiveView(page, 'view-whatif');
    }
  },
  {
    file: '05-explorador-calidad-datos-dark.png',
    width: 1280,
    height: 900,
    theme: 'dark',
    hash: '#tab=view-explorer&th=dark',
    setup: async (page) => {
      await page.click('button.nx-tab[data-view="view-explorer"]');
      await page.waitForSelector('#view-explorer.active');
      await page.locator('#csvFileInput').setInputFiles(WMT_JSON_PATH);
      await page.waitForSelector('#btnApplyCsvMap', { state: 'visible' });
      await page.waitForFunction(() => {
        const el = document.getElementById('mapDate');
        return Boolean(el && el.value === 'ym');
      });
      await page.click('#btnApplyCsvMap');
      await page.evaluate(() => window.__NEXUS__.whenIdle());
      await page.click('button.nx-tab[data-view="view-explorer"]');
      await page.waitForSelector('#view-explorer.active');
      await page.waitForSelector('#importReport:not([hidden])');
    }
  },
  {
    file: '06-modo-claro-movil.png',
    width: 390,
    height: 844,
    theme: 'light',
    hash: '#tab=view-bi&th=light'
  }
];

async function run() {
  await fs.mkdir(OUT_DIR, { recursive: true });
  const { baseUrl, server } = await resolveBaseUrl();
  const browser = await chromium.launch({ headless: true });

  try {
    const context = await browser.newContext({ deviceScaleFactor: 1 });
    const results = [];
    for (const spec of CAPTURES) {
      results.push(await captureTarget(context, baseUrl, spec));
    }
    await context.close();
    console.log(`Captured ${results.length} documentation screenshots in ${path.relative(NEXUS_DIR, OUT_DIR)} (server: ${baseUrl}):`);
    for (const r of results) {
      console.log(`- ${r.file} (${(r.bytes / 1024).toFixed(1)} KB)`);
    }
  } finally {
    await browser.close();
    if (server) {
      await new Promise((resolve) => server.close(resolve));
    }
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
