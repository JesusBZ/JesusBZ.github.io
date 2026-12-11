import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const NEXUS_DIR = path.resolve(__dirname, '..');
const ROOT_DIR = path.resolve(NEXUS_DIR, '..');

async function verifyLocalFile(relPath, errors, label) {
  const clean = relPath.split('#')[0].split('?')[0].replace(/^\/+/, '');
  const target = clean === '' ? path.join(ROOT_DIR, 'index.html') : path.resolve(ROOT_DIR, clean);
  if (!target.startsWith(ROOT_DIR)) {
    errors.push(`${label}: path escapes repository root (${relPath})`);
    return;
  }
  try {
    const st = await fs.stat(target);
    if (!st.isFile() || st.size <= 0) {
      errors.push(`${label}: target is empty or not a file (${relPath})`);
    }
  } catch {
    errors.push(`${label}: target file does not exist (${relPath} -> ${clean})`);
  }
}

async function run() {
  const errors = [];
  let checkedUrls = 0;
  let checkedIds = 0;
  let checkedCssAssets = 0;

  const htmlPath = path.join(ROOT_DIR, 'FinancialDashboard.htm');
  const html = await fs.readFile(htmlPath, 'utf8');

  // Collect all HTML element IDs
  const htmlIds = new Set();
  const idRx = /\bid=["']([^"']+)["']/g;
  let im;
  while ((im = idRx.exec(html)) !== null) {
    htmlIds.add(im[1]);
  }

  // 1. Check local href/src attributes
  const attrRx = /\b(?:href|src)=["']([^"']+)["']/gi;
  let am;
  while ((am = attrRx.exec(html)) !== null) {
    const val = am[1].trim();
    if (!val || val.startsWith('data:') || val.startsWith('mailto:') || val.startsWith('tel:')) continue;
    if (val.startsWith('#')) {
      const targetId = val.slice(1);
      checkedIds += 1;
      if (targetId && !htmlIds.has(targetId)) {
        errors.push(`Broken anchor href="${val}" in FinancialDashboard.htm`);
      }
      continue;
    }
    if (/^https?:\/\//i.test(val)) {
      if (val.startsWith('https://jesusbz.github.io/')) {
        checkedUrls += 1;
        await verifyLocalFile(val.slice('https://jesusbz.github.io/'.length), errors, `HTML absolute link (${val})`);
      }
      continue;
    }
    checkedUrls += 1;
    await verifyLocalFile(val, errors, `HTML local asset (${val})`);
  }

  // 2. Check all https://jesusbz.github.io/... URLs across meta tags & JSON-LD
  const absRx = /https:\/\/jesusbz\.github\.io\/([^\s"'<>]*)/gi;
  let abm;
  while ((abm = absRx.exec(html)) !== null) {
    checkedUrls += 1;
    await verifyLocalFile(abm[1], errors, `Meta/JSON-LD URL (${abm[0]})`);
  }

  // 3. Check aria-controls and aria-labelledby references
  const ariaRx = /\b(?:aria-controls|aria-labelledby)=["']([^"']+)["']/gi;
  let arm;
  while ((arm = ariaRx.exec(html)) !== null) {
    for (const idRef of arm[1].trim().split(/\s+/)) {
      if (!idRef) continue;
      checkedIds += 1;
      if (!htmlIds.has(idRef)) {
        errors.push(`Missing referenced element id="${idRef}" for ${arm[0]} in FinancialDashboard.htm`);
      }
    }
  }

  // 4. Check Dashboard.html sibling page exists
  await verifyLocalFile('Dashboard.html', errors, 'Sibling article page');

  // 5. Check CSS url(...) references
  for (const cssRel of ['css/nexus-fonts.css', 'css/nexus-analytics-suite.css']) {
    const cssPath = path.join(ROOT_DIR, cssRel);
    const cssTxt = await fs.readFile(cssPath, 'utf8');
    const urlRx = /url\(\s*['"]?([^)'"\s]+)['"]?\s*\)/gi;
    let um;
    while ((um = urlRx.exec(cssTxt)) !== null) {
      const ref = um[1].trim();
      if (!ref || ref.startsWith('data:') || /^https?:\/\//i.test(ref)) continue;
      checkedCssAssets += 1;
      const target = path.resolve(path.dirname(cssPath), ref.split('#')[0].split('?')[0]);
      try {
        const st = await fs.stat(target);
        if (!st.isFile() || st.size <= 0) {
          errors.push(`Empty/invalid CSS asset referenced in ${cssRel}: ${ref}`);
        }
      } catch {
        errors.push(`Missing CSS asset referenced in ${cssRel}: ${ref}`);
      }
    }
  }

  // 6. Verify ECharts SRI SHA-384 integrity
  const loaderTxt = await fs.readFile(path.join(NEXUS_DIR, 'src', 'charts', 'loader.js'), 'utf8');
  const srcMatch = loaderTxt.match(/ECHARTS_SRC\s*=\s*['"]([^'"]+)['"]/);
  const sriMatch = loaderTxt.match(/ECHARTS_SRI\s*=\s*['"]([^'"]+)['"]/);
  if (!srcMatch || !sriMatch) {
    errors.push('Could not extract ECHARTS_SRC / ECHARTS_SRI from nexus/src/charts/loader.js');
  } else {
    const echartsBytes = await fs.readFile(path.join(ROOT_DIR, srcMatch[1]));
    const actualSri = 'sha384-' + crypto.createHash('sha384').update(echartsBytes).digest('base64');
    if (actualSri !== sriMatch[1]) {
      errors.push(`ECharts SRI mismatch: expected ${sriMatch[1]}, got ${actualSri}`);
    }
  }

  if (errors.length > 0) {
    console.error(`Link/SRI check failed (${errors.length} issue(s)):\n- ` + errors.join('\n- '));
    process.exit(1);
  }

  console.log(`Link & SRI check OK: ${checkedUrls} HTML/meta URLs, ${checkedIds} DOM/ARIA IDs, ${checkedCssAssets} CSS assets, and ECharts SHA-384 SRI verified.`);
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
