import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { suggestMapping } from '../../src/import/mapper.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const NEXUS_DIR = path.resolve(__dirname, '..', '..');
const DOCS_DIR = path.join(NEXUS_DIR, 'docs');
const SHOTS_DIR = path.join(DOCS_DIR, 'screenshots');

const EXPECTED_SHOTS = [
  '01-resumen-bi-dark.png',
  '02-estado-pnl-puente-dark.png',
  '03-pronostico-holt-winters-mco-dark.png',
  '04-sensibilidad-monte-carlo-dark.png',
  '05-explorador-calidad-datos-dark.png',
  '06-modo-claro-movil.png'
];

test('Phase 5 documentation files & screenshots exist, are non-empty, and contain valid PNG headers', async () => {
  const docPaths = [
    path.join(NEXUS_DIR, 'README.md'),
    path.join(NEXUS_DIR, 'CONTRIBUTING.md'),
    path.join(NEXUS_DIR, 'CHANGELOG.md'),
    path.join(DOCS_DIR, 'METHODOLOGY.md'),
    path.join(DOCS_DIR, 'DATA_DICTIONARY.md')
  ];

  for (const p of docPaths) {
    const stat = await fs.stat(p);
    assert.equal(stat.isFile(), true, `Expected doc file: ${p}`);
    assert.ok(stat.size > 1000, `Documentation file unexpectedly small: ${p} (${stat.size} B)`);
  }

  const readmeTxt = await fs.readFile(path.join(NEXUS_DIR, 'README.md'), 'utf8');
  for (const shot of EXPECTED_SHOTS) {
    const shotPath = path.join(SHOTS_DIR, shot);
    const bytes = await fs.readFile(shotPath);
    assert.ok(bytes.length > 15000, `Screenshot too small: ${shot} (${bytes.length} B)`);
    assert.equal(bytes[0], 0x89, `Invalid PNG magic byte 0 in ${shot}`);
    assert.equal(bytes.subarray(1, 4).toString('ascii'), 'PNG', `Invalid PNG header in ${shot}`);
    assert.ok(readmeTxt.includes(shot), `README.md missing reference to screenshot ${shot}`);
  }
});

test('Phase 5 DATA_DICTIONARY documents all 36 wmt-param-v2 schema fields & all 9 CSV mapper slots', async () => {
  const datasetSchema = JSON.parse(await fs.readFile(path.join(NEXUS_DIR, 'data', 'dataset.schema.json'), 'utf8'));
  const requiredCols = datasetSchema.properties.rows.items.required;
  assert.equal(requiredCols.length, 36);

  const dictTxt = await fs.readFile(path.join(DOCS_DIR, 'DATA_DICTIONARY.md'), 'utf8');
  for (const col of requiredCols) {
    assert.ok(dictTxt.includes(`\`${col}\``), `DATA_DICTIONARY.md missing schema field \`${col}\``);
  }

  const slots = suggestMapping(['ym', 'unit', 'region', 'revReal']);
  assert.equal(slots.length, 9);
  for (const slot of slots) {
    assert.ok(dictTxt.includes(`\`${slot.id}\``), `DATA_DICTIONARY.md missing mapper slot \`${slot.id}\``);
  }
});

test('Phase 5 METHODOLOGY & CONTRIBUTING cover required models, formulas & all package.json scripts', async () => {
  const pkg = JSON.parse(await fs.readFile(path.join(NEXUS_DIR, 'package.json'), 'utf8'));
  const contribTxt = await fs.readFile(path.join(NEXUS_DIR, 'CONTRIBUTING.md'), 'utf8');
  const methodTxt = await fs.readFile(path.join(DOCS_DIR, 'METHODOLOGY.md'), 'utf8');

  for (const scriptName of Object.keys(pkg.scripts || {})) {
    const token = scriptName === 'test' ? 'npm test' : `npm run ${scriptName}`;
    assert.ok(contribTxt.includes(token), `CONTRIBUTING.md missing command \`${token}\``);
  }

  for (const requiredTerm of [
    'Dashboard.html',
    'Mulberry32',
    'Box-Muller',
    'Nelder-Mead',
    'Durbin-Watson',
    'Breusch-Pagan',
    'Jarque-Bera',
    'Cholesky',
    'DuPont',
    'costSplit'
  ]) {
    const present = methodTxt.includes(requiredTerm)
      || (await fs.readFile(path.join(DOCS_DIR, 'DATA_DICTIONARY.md'), 'utf8')).includes(requiredTerm);
    assert.equal(present, true, `Documentation missing required methodological term: ${requiredTerm}`);
  }
});
