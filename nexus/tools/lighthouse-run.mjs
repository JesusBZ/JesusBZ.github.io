import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import lighthouse from 'lighthouse';
import * as chromeLauncher from 'chrome-launcher';
import { chromium } from '@playwright/test';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const NEXUS_DIR = path.resolve(__dirname, '..');
const REPORTS_DIR = path.join(NEXUS_DIR, 'reports');

function parseArgs() {
  let label = 'run';
  let url = 'http://127.0.0.1:4173/FinancialDashboard.htm';
  const args = process.argv.slice(2);
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === '--label' && args[i + 1]) {
      label = args[i + 1];
      i += 1;
    } else if (args[i] === '--url' && args[i + 1]) {
      url = args[i + 1];
      i += 1;
    }
  }
  return { label, url };
}

async function run() {
  const { label, url } = parseArgs();
  await fs.mkdir(REPORTS_DIR, { recursive: true });

  const pwExec = chromium.executablePath();
  const chrome = await chromeLauncher.launch({
    chromePath: pwExec,
    chromeFlags: ['--headless=new', '--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu']
  });

  try {
    const runnerResult = await lighthouse(url, {
      port: chrome.port,
      output: ['json', 'html'],
      logLevel: 'error',
      onlyCategories: ['performance', 'accessibility', 'best-practices', 'seo'],
      formFactor: 'mobile',
      screenEmulation: {
        mobile: true,
        width: 412,
        height: 823,
        deviceScaleFactor: 1.75,
        disabled: false
      }
    });

    const [jsonReport, htmlReport] = runnerResult.report;
    const jsonPath = path.join(REPORTS_DIR, `lighthouse-${label}.json`);
    const htmlPath = path.join(REPORTS_DIR, `lighthouse-${label}.html`);
    await fs.writeFile(jsonPath, jsonReport, 'utf8');
    await fs.writeFile(htmlPath, htmlReport, 'utf8');

    const lhr = runnerResult.lhr;
    const score = (id) => Math.round((lhr.categories[id]?.score ?? 0) * 100);
    const metric = (id) => lhr.audits[id]?.displayValue ?? 'N/A';

    const summary = {
      label,
      url,
      lighthouseVersion: lhr.lighthouseVersion,
      scores: {
        performance: score('performance'),
        accessibility: score('accessibility'),
        bestPractices: score('best-practices'),
        seo: score('seo')
      },
      metrics: {
        fcp: metric('first-contentful-paint'),
        lcp: metric('largest-contentful-paint'),
        tbt: metric('total-blocking-time'),
        cls: metric('cumulative-layout-shift'),
        si: metric('speed-index')
      }
    };

    console.log(JSON.stringify(summary, null, 2));
  } finally {
    try {
      await chrome.kill();
    } catch {
      // Ignore Windows temp directory EPERM cleanup noise
    }
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
