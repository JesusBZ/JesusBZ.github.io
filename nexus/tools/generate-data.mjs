import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { buildDatasetRows } from '../src/data/generator.js';
import { DATASETS_META } from '../src/data/datasets-meta.js';
import { validateDatasetSnapshot, validateJsonSchema } from '../src/data/schema.js';
import { DATA_SCHEMA_VERSION, DATA_UPDATED_AT, DEFAULT_SEED, NEXUS_VERSION } from '../src/core/version.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const NEXUS_DIR = path.resolve(__dirname, '..');
const DATA_DIR = path.join(NEXUS_DIR, 'data');
const VERSION_PATH = path.join(NEXUS_DIR, 'src', 'core', 'version.js');

const DATASETS = [
  { key: 'WALMART_WMT', file: 'walmart_wmt.json' },
  { key: 'RETAIL_CLUB', file: 'retail_club.json' },
  { key: 'RETAIL_OMNI', file: 'retail_omni.json' }
];

const DISCLAIMER = 'Datos paramétricos simulados con semilla determinista; no son cifras reportadas por Walmart Inc.';

function parseArgs(argv) {
  let seed = DEFAULT_SEED;
  let updatedAt = DATA_UPDATED_AT;
  let updateVersion = false;
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--seed' && argv[i + 1]) {
      const parsed = Math.max(1, parseInt(argv[i + 1], 10) >>> 0);
      if (Number.isFinite(parsed) && parsed > 0) seed = parsed;
      i += 1;
    } else if (argv[i] === '--date' && argv[i + 1]) {
      if (/^\d{4}-\d{2}-\d{2}$/.test(argv[i + 1])) updatedAt = argv[i + 1];
      i += 1;
    } else if (argv[i] === '--update-version') {
      updateVersion = true;
    }
  }
  return { seed, updatedAt, updateVersion };
}

function summarizeRows(rows) {
  const s = { revReal: 0, revBudget: 0, cogsReal: 0, opexReal: 0, ebitdaReal: 0, fcfReal: 0 };
  for (const r of rows) {
    s.revReal += r.revReal;
    s.revBudget += r.revBudget;
    s.cogsReal += r.cogsReal;
    s.opexReal += r.opexReal;
    s.ebitdaReal += r.ebitdaReal;
    s.fcfReal += r.fcfReal;
  }
  return {
    revReal: Number(s.revReal.toFixed(4)),
    revBudget: Number(s.revBudget.toFixed(4)),
    cogsReal: Number(s.cogsReal.toFixed(4)),
    opexReal: Number(s.opexReal.toFixed(4)),
    ebitdaReal: Number(s.ebitdaReal.toFixed(4)),
    fcfReal: Number(s.fcfReal.toFixed(4))
  };
}

function formatSnapshotJson(snapshotHeader, rows) {
  const headerStr = JSON.stringify({ ...snapshotHeader, rows: '__ROWS_PLACEHOLDER__' }, null, 2);
  const rowsStr = '[\n' + rows.map((r) => `    ${JSON.stringify(r)}`).join(',\n') + '\n  ]';
  return headerStr.replace('"__ROWS_PLACEHOLDER__"', rowsStr) + '\n';
}

async function run() {
  const { seed, updatedAt, updateVersion } = parseArgs(process.argv.slice(2));
  const datasetSchema = JSON.parse(await fs.readFile(path.join(DATA_DIR, 'dataset.schema.json'), 'utf8'));
  const manifestSchema = JSON.parse(await fs.readFile(path.join(DATA_DIR, 'manifest.schema.json'), 'utf8'));

  const manifestEntries = [];

  for (const ds of DATASETS) {
    const meta = DATASETS_META[ds.key];
    const rows = buildDatasetRows(ds.key, seed);
    const sha256 = crypto.createHash('sha256').update(JSON.stringify(rows), 'utf8').digest('hex');
    const summary = summarizeRows(rows);
    const snapshot = {
      $schema: './dataset.schema.json',
      schemaVersion: DATA_SCHEMA_VERSION,
      datasetKey: ds.key,
      datasetName: meta.name,
      simulated: true,
      disclaimer: DISCLAIMER,
      fiscalCalendar: 'fiscal-feb-jan (WMT closes Jan 31)',
      seed,
      updatedAt,
      rowCount: rows.length,
      sha256,
      summary,
      rows
    };

    const check = validateDatasetSnapshot(snapshot, datasetSchema);
    if (!check.valid) {
      throw new Error(`Generated dataset ${ds.file} failed validation:\n${check.errors.join('\n')}`);
    }

    const outPath = path.join(DATA_DIR, ds.file);
    await fs.writeFile(outPath, formatSnapshotJson(snapshot, rows), 'utf8');
    manifestEntries.push({
      datasetKey: ds.key,
      file: ds.file,
      rowCount: rows.length,
      sha256,
      revReal: summary.revReal,
      ebitdaReal: summary.ebitdaReal
    });
    console.log(`Generated ${ds.file}: ${rows.length} rows, reconciled=${check.reconciledRows}, sha256=${sha256.slice(0, 12)}...`);
  }

  const manifest = {
    $schema: './manifest.schema.json',
    schemaVersion: DATA_SCHEMA_VERSION,
    nexusVersion: NEXUS_VERSION,
    simulated: true,
    seed,
    updatedAt,
    datasets: manifestEntries
  };

  const manifestCheck = validateJsonSchema(manifest, manifestSchema, '$');
  if (!manifestCheck.valid) {
    throw new Error(`Generated manifest.json failed validation:\n${manifestCheck.errors.join('\n')}`);
  }

  await fs.writeFile(path.join(DATA_DIR, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n', 'utf8');
  console.log(`Generated manifest.json (seed=${seed}, updatedAt=${updatedAt})`);

  if (updateVersion) {
    let verSrc = await fs.readFile(VERSION_PATH, 'utf8');
    verSrc = verSrc.replace(/export const DATA_UPDATED_AT = '[^']+';/, `export const DATA_UPDATED_AT = '${updatedAt}';`);
    verSrc = verSrc.replace(/export const DEFAULT_SEED = \d+;/, `export const DEFAULT_SEED = ${seed};`);
    await fs.writeFile(VERSION_PATH, verSrc, 'utf8');
    console.log(`Updated src/core/version.js (DATA_UPDATED_AT=${updatedAt}, DEFAULT_SEED=${seed})`);
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
