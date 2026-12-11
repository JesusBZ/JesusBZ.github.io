import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test, expect } from './fixtures.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const AXE_PATH = path.resolve(__dirname, '..', '..', 'node_modules', 'axe-core', 'axe.min.js');

const TABS = ['view-bi', 'view-pnl', 'view-analytics', 'view-whatif', 'view-explorer'];

test('accessibility audit: zero serious or critical axe-core violations across all 5 tabs in dark & light themes', async ({ page }) => {
  await page.goto('/FinancialDashboard.htm', { waitUntil: 'networkidle' });
  await page.evaluate(() => window.__NEXUS__.whenIdle());
  await page.addScriptTag({ path: AXE_PATH });

  for (const theme of ['dark', 'light']) {
    if (theme === 'light') {
      await page.click('#btnToggleTheme');
      await page.evaluate(() => window.__NEXUS__.whenIdle());
    }
    expect(await page.locator('html').getAttribute('data-theme')).toBe(theme);

    for (const tabId of TABS) {
      await page.click(`button.nx-tab[data-view="${tabId}"]`);
      await page.waitForSelector(`#${tabId}.active`);
      await page.evaluate(() => window.__NEXUS__.registry.flush());
      await page.evaluate(() => window.__NEXUS__.whenIdle());

      const violations = await page.evaluate(async () => {
        const res = await window.axe.run(document, { resultTypes: ['violations'] });
        return res.violations
          .filter((v) => v.impact === 'serious' || v.impact === 'critical')
          .map((v) => ({
            id: v.id,
            impact: v.impact,
            help: v.help,
            nodes: v.nodes.slice(0, 3).map((n) => n.html)
          }));
      });

      expect(violations, `Axe serious/critical violations on ${tabId} (${theme})`).toEqual([]);
    }
  }
});
