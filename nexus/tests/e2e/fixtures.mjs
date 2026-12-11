import { test as base, expect } from '@playwright/test';

export const test = base.extend({
  gaRequests: async ({ page }, use) => {
    const reqs = [];
    await page.route(/^https:\/\/([^/]+\.)?(googletagmanager\.com|google-analytics\.com|doubleclick\.net)\//i, async (route) => {
      const url = route.request().url();
      reqs.push(url);
      if (url.includes('/gtag/js')) {
        await route.fulfill({
          status: 200,
          contentType: 'application/javascript; charset=utf-8',
          body: '/* stubbed gtag for local offline e2e */'
        });
      } else {
        await route.fulfill({
          status: 204,
          body: ''
        });
      }
    });
    await use(reqs);
  }
});

export { expect };
