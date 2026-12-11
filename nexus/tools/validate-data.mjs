import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { validateDatasetSnapshot, validateJsonSchema } from '../src/data/schema.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DATA_DIR = path.resolve(__dirname, '..', 'data');

async function run() {
  const manifestSchema = JSON.parse(await fs.readFile(path.join(DATA_DIR, 'manifest.schema.json'), 'utf8'));
  const datasetSchema = JSON.parse(await fs.readFile(path.join(DATA_DIR, 'dataset.schema.json'), 'utf8'));
  const manifest = JSON.parse(await fs.readFile(path.join(DATA_DIR, 'manifest.json'), 'utf8'));

  const manifestCheck = validateJsonSchema(manifest, manifestSchema, '$');
  if (!manifestCheck.valid) {
    console.error('manifest.json schema validation failed:\n' + manifestCheck.errors.join('\n'));
    process.exit(1);
  }

  for (const entry of manifest.datasets) {
    const filePath = path.join(DATA_DIR, entry.file);
    const snapshot = JSON.parse(await fs.readFile(filePath, 'utf8'));

    const check = validateDatasetSnapshot(snapshot, datasetSchema);
    if (!check.valid) {
      console.error(`${entry.file} validation failed:\n` + check.errors.join('\n'));
      process.exit(1);
    }

    const digest = crypto.createHash('sha256').update(JSON.stringify(snapshot.rows), 'utf8').digest('hex');
    if (digest !== snapshot.sha256 || digest !== entry.sha256) {
      console.error(`${entry.file} sha256 mismatch: computed=${digest}, snapshot=${snapshot.sha256}, manifest=${entry.sha256}`);
      process.exit(1);
    }

    if (snapshot.rowCount !== entry.rowCount || snapshot.datasetKey !== entry.datasetKey) {
      console.error(`${entry.file} manifest entry metadata mismatch`);
      process.exit(1);
    }

    if (Math.abs(snapshot.summary.revReal - entry.revReal) > 1e-2 || Math.abs(snapshot.summary.ebitdaReal - entry.ebitdaReal) > 1e-2) {
      console.error(`${entry.file} manifest summary totals mismatch`);
      process.exit(1);
    }

    console.log(`Validated ${entry.file}: schema=OK, sha256=OK, rows=${check.reconciledRows}/${snapshot.rowCount}`);
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
