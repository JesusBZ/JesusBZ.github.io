import { spawnSync } from 'node:child_process';
import fs from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const NEXUS_DIR = path.resolve(__dirname, '..');
const ROOT_DIR = path.resolve(NEXUS_DIR, '..');

async function walkFiles(dir, exts) {
  const out = [];
  const entries = await fs.readdir(dir, { withFileTypes: true });
  for (const e of entries) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) {
      if (e.name === 'node_modules' || e.name === '.tmp') continue;
      out.push(...await walkFiles(full, exts));
    } else if (exts.some((ext) => e.name.endsWith(ext))) {
      out.push(full);
    }
  }
  return out;
}

const DISALLOWED_PATTERNS = [
  { name: 'dbgStatement', rx: new RegExp('\\bdebug' + 'ger\\b') },
  { name: 'eval', rx: new RegExp('\\beval\\s*' + '\\(') },
  { name: 'newFunction', rx: new RegExp('\\bnew\\s+Function\\s*' + '\\(') },
  { name: 'docWrite', rx: new RegExp('document\\.write\\s*' + '\\(') },
  { name: 'mergeLeft', rx: new RegExp('^' + '<'.repeat(7) + ' ', 'm') },
  { name: 'mergeRight', rx: new RegExp('^' + '>'.repeat(7) + ' ', 'm') },
  { name: 'secretGoogle', rx: new RegExp('AIza' + '[0-9A-Za-z\\-_]{16,}') },
  { name: 'secretSk', rx: new RegExp('\\bsk-' + '[0-9A-Za-z\\-_]{20,}') },
  { name: 'secretGh', rx: new RegExp('\\bghp_' + '[0-9A-Za-z]{20,}') },
  { name: 'privateKey', rx: new RegExp('PRIVATE ' + 'KEY') }
];

async function run() {
  const errors = [];
  const srcFiles = await walkFiles(path.join(NEXUS_DIR, 'src'), ['.js']);
  const testFiles = await walkFiles(path.join(NEXUS_DIR, 'tests'), ['.js', '.mjs']);
  const toolFiles = await walkFiles(path.join(NEXUS_DIR, 'tools'), ['.mjs']);
  const allJs = [...srcFiles, ...testFiles, ...toolFiles];

  for (const file of allJs) {
    const rel = path.relative(ROOT_DIR, file);
    const chk = spawnSync(process.execPath, ['--check', file], { encoding: 'utf8' });
    if (chk.status !== 0) {
      errors.push(`Syntax error in ${rel}: ${(chk.stderr || chk.stdout || '').trim()}`);
      continue;
    }

    const txt = await fs.readFile(file, 'utf8');
    for (const pat of DISALLOWED_PATTERNS) {
      if (pat.rx.test(txt)) {
        errors.push(`Disallowed pattern (${pat.name}) in ${rel}`);
      }
    }

    if (file.startsWith(path.join(NEXUS_DIR, 'src'))) {
      const importRx = /(?:import|export)\s+(?:[^'"]*?\s+from\s+)?['"](\.[^'"]+)['"]/g;
      let m;
      while ((m = importRx.exec(txt)) !== null) {
        const spec = m[1];
        if (!spec.endsWith('.js') && !spec.endsWith('.mjs')) {
          errors.push(`Relative import missing .js extension in ${rel}: "${spec}"`);
          continue;
        }
        const resolved = path.resolve(path.dirname(file), spec);
        if (!existsSync(resolved)) {
          errors.push(`Broken relative import in ${rel}: "${spec}" -> ${resolved}`);
        }
      }
    }
  }

  // HTML integrity checks
  const htmlPath = path.join(ROOT_DIR, 'FinancialDashboard.htm');
  const html = await fs.readFile(htmlPath, 'utf8');
  for (const [desc, rx] of [
    ['canonical link', /<link\s+rel=["']canonical["']/i],
    ['Open Graph meta', /<meta\s+property=["']og:title["']/i],
    ['CSP meta', /<meta\s+http-equiv=["']Content-Security-Policy["']/i],
    ['transparency tag #dataTransparencyTag', /id=["']dataTransparencyTag["']/],
    ['footer #nxFooter', /id=["']nxFooter["']/]
  ]) {
    if (!rx.test(html)) {
      errors.push(`FinancialDashboard.htm missing ${desc}`);
    }
  }
  if (/\son(?:click|error|load)\s*=/i.test(html)) {
    errors.push('FinancialDashboard.htm contains disallowed inline event handler attribute');
  }

  // GitHub Actions workflows checks
  const pkg = JSON.parse(await fs.readFile(path.join(NEXUS_DIR, 'package.json'), 'utf8'));
  const pkgScripts = new Set(Object.keys(pkg.scripts || {}));
  for (const wfName of ['nexus-ci.yml', 'nexus-data-refresh.yml']) {
    const wfPath = path.join(ROOT_DIR, '.github', 'workflows', wfName);
    if (!existsSync(wfPath)) {
      errors.push(`Missing workflow ${wfName}`);
      continue;
    }
    const yml = await fs.readFile(wfPath, 'utf8');
    if (yml.includes('\t')) {
      errors.push(`Workflow ${wfName} contains tab indentation`);
    }
    for (const key of ['name:', 'on:', 'permissions:', 'jobs:']) {
      if (!new RegExp(`^${key}`, 'm').test(yml)) {
        errors.push(`Workflow ${wfName} missing top-level key "${key}"`);
      }
    }
    const runRx = /\bnpm run ([a-zA-Z0-9:_-]+)/g;
    let rm;
    while ((rm = runRx.exec(yml)) !== null) {
      if (!pkgScripts.has(rm[1])) {
        errors.push(`Workflow ${wfName} references unknown npm script "${rm[1]}"`);
      }
    }
  }

  if (errors.length > 0) {
    console.error(`Lint failed (${errors.length} issue(s)):\n- ` + errors.join('\n- '));
    process.exit(1);
  }

  console.log(`Lint OK: ${allJs.length} JS/MJS files, FinancialDashboard.htm, and 2 CI workflows verified.`);
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
