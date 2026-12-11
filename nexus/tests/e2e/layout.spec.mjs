import { test, expect } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';

const VIEWPORTS = [
  { name: '1440x900', width: 1440, height: 900 },
  { name: '1280x800', width: 1280, height: 800 },
  { name: '1024x768', width: 1024, height: 768 },
  { name: '768x1024', width: 768, height: 1024 },
  { name: '390x844', width: 390, height: 844 }
];

const THEMES = ['dark', 'light'];
const SCREENSHOT_DIR = resolve(process.cwd(), '.tmp', 'layout');
const HEADER_CAPTURE_WIDTHS = new Set([1440, 1024, 390]);

mkdirSync(SCREENSHOT_DIR, { recursive: true });

async function setTheme(page, targetTheme) {
  for (let i = 0; i < 4; i += 1) {
    const current = await page.evaluate(() => document.documentElement.dataset.theme || 'dark');
    if (current === targetTheme) return;
    await page.locator('#btnToggleTheme').click();
    await page.waitForTimeout(80);
  }
  const finalTheme = await page.evaluate(() => document.documentElement.dataset.theme || 'dark');
  expect(finalTheme).toBe(targetTheme);
}

async function waitDashboardReady(page) {
  await page.waitForSelector('[role="tab"]');
  await page.waitForSelector('.nx-kpi-card');
  await page.evaluate(async () => {
    if (document.fonts?.ready) await document.fonts.ready;
    if (window.__NEXUS__?.whenIdle) await window.__NEXUS__.whenIdle();
    if (window.__NEXUS__?.registry?.flush) await window.__NEXUS__.registry.flush();
    if (window.__NEXUS__?.registry?.resizeVisible) window.__NEXUS__.registry.resizeVisible();
  });
  await page.waitForTimeout(320);
}

for (const vp of VIEWPORTS) {
  for (const theme of THEMES) {
    test(`layout audit ${vp.name} (${theme}) across all tabs`, async ({ page }) => {
      const consoleErrors = [];
      page.on('console', (msg) => {
        if (msg.type() === 'error') consoleErrors.push(msg.text());
      });
      page.on('pageerror', (err) => consoleErrors.push(err.message));

      await page.setViewportSize({ width: vp.width, height: vp.height });
      await page.goto('/FinancialDashboard.htm');
      await waitDashboardReady(page);
      await setTheme(page, theme);
      await waitDashboardReady(page);

      const tabs = page.locator('[role="tab"]');
      const tabCount = await tabs.count();
      expect(tabCount).toBe(5);

      const offenders = [];

      for (let tIdx = 0; tIdx < tabCount; tIdx += 1) {
        const tabBtn = tabs.nth(tIdx);
        const tabId = (await tabBtn.getAttribute('data-tab'))
          || (await tabBtn.getAttribute('aria-controls'))
          || `tab${tIdx + 1}`;

        await tabBtn.click();
        await waitDashboardReady(page);

        const audit = await page.evaluate((vw) => {
          const issues = [];
          const innerW = window.innerWidth;
          const docOverflow = document.documentElement.scrollWidth - innerW;
          if (docOverflow > 0.5) {
            issues.push(`horizontal_overflow: scrollWidth=${document.documentElement.scrollWidth} innerWidth=${innerW}`);
          }

          const isVis = (el) => {
            if (!el) return false;
            const cs = getComputedStyle(el);
            if (cs.display === 'none' || cs.visibility === 'hidden' || Number(cs.opacity) === 0) return false;
            if (cs.clip === 'rect(0px, 0px, 0px, 0px)' || cs.clipPath === 'inset(50%)') return false;
            const r = el.getBoundingClientRect();
            return r.width > 1 && r.height > 1;
          };

          const describe = (el) => {
            const id = el.id ? `#${el.id}` : '';
            const cls = typeof el.className === 'string' && el.className.trim()
              ? `.${el.className.trim().split(/\s+/).slice(0, 2).join('.')}`
              : '';
            return `${el.tagName.toLowerCase()}${id}${cls}`;
          };

          // 1. Verify [hidden] elements (including .nx-tab-badge[hidden]) stay non-rendered
          document.querySelectorAll('[hidden]').forEach((el) => {
            const cs = getComputedStyle(el);
            const r = el.getBoundingClientRect();
            if (cs.display !== 'none' || r.width > 0.5 || r.height > 0.5) {
              issues.push(`hidden_visible: ${describe(el)} display=${cs.display} ${r.width.toFixed(1)}x${r.height.toFixed(1)}`);
            }
          });

          // 2. Pairwise overlap helper
          const checkPairwise = (elements, groupName, minOverlap = 1.0) => {
            const vis = elements.filter(isVis);
            for (let i = 0; i < vis.length; i += 1) {
              const a = vis[i].getBoundingClientRect();
              for (let j = i + 1; j < vis.length; j += 1) {
                const b = vis[j].getBoundingClientRect();
                const ox = Math.min(a.right, b.right) - Math.max(a.left, b.left);
                const oy = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
                if (ox > minOverlap && oy > minOverlap) {
                  issues.push(
                    `overlap[${groupName}]: ${describe(vis[i])} vs ${describe(vis[j])} (${ox.toFixed(1)}x${oy.toFixed(1)}px)`
                  );
                }
              }
            }
          };

          // Header checks: topbar row vs tabs, actions children, tabs children
          const topbarRow = document.querySelector('.nx-topbar-row');
          const tabsRow = document.querySelector('.nx-tabs');
          if (topbarRow && tabsRow && isVis(topbarRow) && isVis(tabsRow)) {
            const tr = topbarRow.getBoundingClientRect();
            const tb = tabsRow.getBoundingClientRect();
            if (tr.bottom - tb.top > 1.0) {
              issues.push(`overlap[header_rows]: .nx-topbar-row bottom=${tr.bottom.toFixed(1)} > .nx-tabs top=${tb.top.toFixed(1)}`);
            }
          }

          const brandEl = document.querySelector('.nx-brand');
          const actionsEl = document.querySelector('.nx-actions');
          if (brandEl && actionsEl) {
            checkPairwise([brandEl, actionsEl], 'brand_vs_actions', 1.0);
          }

          checkPairwise(Array.from(document.querySelectorAll('.nx-actions .nx-btn')), 'header_btns', 1.5);
          checkPairwise(Array.from(document.querySelectorAll('.nx-actions > *')), 'header_groups', 1.0);
          checkPairwise(Array.from(document.querySelectorAll('.nx-tabs .nx-tab')), 'tabs', 1.0);
          checkPairwise(Array.from(document.querySelectorAll('.nx-slicer-controls .nx-field')), 'slicers', 1.0);
          checkPairwise(Array.from(document.querySelectorAll('.nx-seed-row > *')), 'seed_row', 1.0);
          checkPairwise(Array.from(document.querySelectorAll('.nx-saved-views-row > *')), 'saved_views', 1.0);
          checkPairwise(Array.from(document.querySelectorAll('.nx-unit-pills .nx-pill')), 'unit_pills', 1.0);

          const activePanel = document.querySelector('[role="tabpanel"]:not([hidden])');
          if (activePanel) {
            checkPairwise(Array.from(activePanel.querySelectorAll('.nx-kpi-card')), 'kpi_cards', 1.0);
            checkPairwise(Array.from(activePanel.querySelectorAll('.nx-panel')), 'panels', 1.0);
            activePanel.querySelectorAll('.nx-chart-tools, .nx-view-actions').forEach((bar, bIdx) => {
              checkPairwise(Array.from(bar.children), `panel_tools_${bIdx}`, 1.5);
            });
          }

          // 3. Viewport containment checks (excluding inside horizontal scrollers)
          const containSelectors = [
            'header.nx-topbar',
            '.nx-topbar-row',
            '.nx-actions',
            '.nx-actions .nx-btn',
            '.nx-tabs',
            '.nx-slicer-bar',
            '.nx-slicer-controls .nx-field',
            '#btnApplySeed',
            '.nx-select',
            '.nx-saved-views-row > *'
          ];
          if (vw > 768) {
            containSelectors.push('.nx-tabs .nx-tab');
          }
          containSelectors.forEach((sel) => {
            document.querySelectorAll(sel).forEach((el) => {
              if (!isVis(el)) return;
              const r = el.getBoundingClientRect();
              if (r.left < -0.5 || r.right > innerW + 0.5) {
                issues.push(
                  `out_of_bounds[${sel}]: ${describe(el)} left=${r.left.toFixed(1)} right=${r.right.toFixed(1)} innerW=${innerW}`
                );
              }
            });
          });

          // 4. Clipped text check on interactive chrome (scrollWidth <= clientWidth + 1)
          const clipSelectors = ['.nx-btn', '.nx-tab', '.nx-pill', '.nx-tab-badge:not([hidden])'];
          clipSelectors.forEach((sel) => {
            document.querySelectorAll(sel).forEach((el) => {
              if (!isVis(el)) return;
              // Skip scrollWidth check if element's visible label is visually clip-hidden on compact widths
              const hiddenLbl = el.querySelector('.nx-btn-label');
              if (hiddenLbl && getComputedStyle(hiddenLbl).position === 'absolute') return;
              if (el.scrollWidth > el.clientWidth + 1) {
                issues.push(`clipped_text[${sel}]: ${describe(el)} scrollW=${el.scrollWidth} clientW=${el.clientWidth}`);
              }
            });
          });

          // 5. Select text fitting (desktop measureText <= clientWidth - 34; mobile has title tooltip) + no blank selects
          document.querySelectorAll('select.nx-select').forEach((sel) => {
            if (!isVis(sel) || sel.options.length === 0) return;
            const firstOptTxt = (sel.options[0]?.textContent || '').trim();
            const selOptTxt = (sel.selectedOptions?.[0]?.textContent || sel.options?.[sel.selectedIndex]?.textContent || '').trim();
            if (sel.selectedIndex < 0 || (!selOptTxt && firstOptTxt !== '')) {
              issues.push(`select_blank: ${describe(sel)}`);
            }
          });
          const measureCanvas = document.createElement('canvas');
          const mctx = measureCanvas.getContext('2d');
          document.querySelectorAll('.nx-slicer-controls select.nx-select').forEach((sel) => {
            if (!isVis(sel)) return;
            const opt = sel.selectedOptions?.[0] || sel.options?.[sel.selectedIndex];
            const txt = (opt?.textContent || '').trim();
            if (!txt) return;
            if (vw > 768 && mctx) {
              const cs = getComputedStyle(sel);
              mctx.font = `${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`;
              const tw = mctx.measureText(txt).width;
              const avail = sel.clientWidth - 34;
              if (tw > avail) {
                issues.push(`select_clipped_desktop: ${describe(sel)} "${txt}" textW=${tw.toFixed(1)} > avail=${avail.toFixed(1)}`);
              }
            } else if (vw <= 768) {
              if (!sel.title || sel.title.trim().length === 0) {
                issues.push(`select_missing_title_mobile: ${describe(sel)}`);
              }
            }
          });

          return issues;
        }, vp.width);

        if (audit.length > 0) {
          offenders.push({ tabId, issues: audit });
        }

        // Capture full-page screenshots for visual inspection on key configurations
        if ((vp.name === '1280x800' && theme === 'dark') || (vp.name === '390x844' && theme === 'light')) {
          await page.screenshot({
            path: resolve(SCREENSHOT_DIR, `${vp.name}-${theme}-${tabId}.png`),
            fullPage: true
          });
        }
        if (tIdx === 0 && HEADER_CAPTURE_WIDTHS.has(vp.width) && ((vp.width === 1440 && theme === 'dark') || (vp.width === 1024 && theme === 'dark') || (vp.width === 390 && theme === 'light'))) {
          const headerBox = await page.locator('header.nx-topbar').boundingBox();
          if (headerBox) {
            await page.screenshot({
              path: resolve(SCREENSHOT_DIR, `${vp.name}-${theme}-header.png`),
              clip: {
                x: 0,
                y: Math.max(0, headerBox.y),
                width: Math.min(vp.width, headerBox.width),
                height: Math.ceil(headerBox.height)
              }
            });
          }
        }
      }

      expect(consoleErrors, `Console errors at ${vp.name} (${theme})`).toEqual([]);
      expect(offenders, `Layout offenders at ${vp.name} (${theme})`).toEqual([]);
    });
  }
}
