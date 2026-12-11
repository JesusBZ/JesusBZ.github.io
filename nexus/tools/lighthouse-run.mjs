import fs from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import lighthouse from 'lighthouse';
import * as chromeLauncher from 'chrome-launcher';
import { chromium } from '@playwright/test';
import { createServer } from './serve.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const NEXUS_DIR = path.resolve(__dirname, '..');
const REPORTS_DIR = path.join(NEXUS_DIR, 'reports');
const BUDGETS_PATH = path.join(NEXUS_DIR, 'budgets.json');

function parseArgs() {
  let label = 'run';
  let url = 'http://127.0.0.1:4173/FinancialDashboard.htm';
  let serve = false;
  let assertBudgets = false;
  const args = process.argv.slice(2);
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === '--label' && args[i + 1]) {
      label = args[i + 1];
      i += 1;
    } else if (args[i] === '--url' && args[i + 1]) {
      url = args[i + 1];
      i += 1;
    } else if (args[i] === '--serve') {
      serve = true;
    } else if (args[i] === '--assert') {
      assertBudgets = true;
    }
  }
  return { label, url, serve, assertBudgets };
}

function isUrlReachable(targetUrl) {
  return new Promise((resolve) => {
    const req = http.get(targetUrl, { timeout: 1500 }, (res) => {
      res.resume();
      resolve(true);
    });
    req.on('error', () => resolve(false));
    req.on('timeout', () => {
      req.destroy();
      resolve(false);
    });
  });
}

async function run() {
  const { label, url, serve, assertBudgets } = parseArgs();
  await fs.mkdir(REPORTS_DIR, { recursive: true });

  let localServer = null;
  if (serve) {
    const reachable = await isUrlReachable(url);
    if (!reachable) {
      const parsedUrl = new URL(url);
      const port = Number(parsedUrl.port || 4173);
      localServer = createServer();
      await new Promise((resolve) => localServer.listen(port, parsedUrl.hostname || '127.0.0.1', resolve));
      console.log(`Started temporary static server on ${parsedUrl.origin}`);
    }
  }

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
        si: metric('speed-index'),
        tbtMs: Math.round(lhr.audits['total-blocking-time']?.numericValue ?? 0),
        clsVal: Number((lhr.audits['cumulative-layout-shift']?.numericValue ?? 0).toFixed(4)),
        transferKb: Math.round((lhr.audits['total-byte-weight']?.numericValue ?? 0) / 1024)
      }
    };

    console.log(JSON.stringify(summary, null, 2));

    if (assertBudgets) {
      const budgets = JSON.parse(await fs.readFile(BUDGETS_PATH, 'utf8'));
      const failures = [];
      for (const [k, minVal] of Object.entries(budgets.scores || {})) {
        if ((summary.scores[k] ?? 0) < minVal) {
          failures.push(`Score ${k}: ${summary.scores[k]} < ${minVal}`);
        }
      }
      if (typeof budgets.maxCls === 'number' && summary.metrics.clsVal > budgets.maxCls) {
        failures.push(`CLS: ${summary.metrics.clsVal} > ${budgets.maxCls}`);
      }
      if (typeof budgets.maxTbtMs === 'number' && summary.metrics.tbtMs > budgets.maxTbtMs) {
        failures.push(`TBT: ${summary.metrics.tbtMs}ms > ${budgets.maxTbtMs}ms`);
      }
      if (typeof budgets.maxTransferKb === 'number' && summary.metrics.transferKb > budgets.maxTransferKb) {
        failures.push(`Transfer size: ${summary.metrics.transferKb}KB > ${budgets.maxTransferKb}KB`);
      }
      if (failures.length > 0) {
        console.error('Lighthouse budget check FAILED:\n- ' + failures.join('\n- '));
        process.exitCode = 1;
      } else {
        console.log('Lighthouse budget assertions PASSED.');
      }
    }
  } finally {
    try {
      await chrome.kill();
    } catch {
      // Ignore Windows temp directory EPERM cleanup noise
    }
    if (localServer) {
      await new Promise((resolve) => localServer.close(resolve));
    }
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
