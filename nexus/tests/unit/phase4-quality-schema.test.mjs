import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { validateDatasetSnapshot, validateJsonSchema } from '../../src/data/schema.js';
import { computeDataQualityScore, detectOutliers, inferColumnTypes } from '../../src/import/quality.js';
import { buildMappedColumnar, suggestMapping } from '../../src/import/mapper.js';
import { hydrateColumnar } from '../../src/data/columnar.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DATA_DIR = path.resolve(__dirname, '..', '..', 'data');

test('Phase 4 JSON schemas validate generated manifest and 3 parametric dataset snapshots', async () => {
  const manifestSchema = JSON.parse(await fs.readFile(path.join(DATA_DIR, 'manifest.schema.json'), 'utf8'));
  const datasetSchema = JSON.parse(await fs.readFile(path.join(DATA_DIR, 'dataset.schema.json'), 'utf8'));
  const manifest = JSON.parse(await fs.readFile(path.join(DATA_DIR, 'manifest.json'), 'utf8'));

  const mRes = validateJsonSchema(manifest, manifestSchema);
  assert.equal(mRes.valid, true, mRes.errors.join('; '));
  assert.equal(manifest.simulated, true);
  assert.equal(manifest.datasets.length, 3);

  for (const entry of manifest.datasets) {
    const snap = JSON.parse(await fs.readFile(path.join(DATA_DIR, entry.file), 'utf8'));
    const sRes = validateDatasetSnapshot(snap, datasetSchema);
    assert.equal(sRes.valid, true, `${entry.file}: ${sRes.errors.join('; ')}`);
    assert.equal(sRes.reconciledRows, 2592);
    const sha = crypto.createHash('sha256').update(JSON.stringify(snap.rows), 'utf8').digest('hex');
    assert.equal(sha, snap.sha256);
    assert.equal(sha, entry.sha256);
  }
});

test('Phase 4 schema validator rejects malformed types, extra props, bad bounds, non-simulated flags & broken accounting identities', async () => {
  const miniSchema = {
    type: 'object',
    additionalProperties: false,
    required: ['name', 'count', 'tags', 'mode'],
    properties: {
      name: { type: 'string', minLength: 2, maxLength: 10, pattern: '^[a-z]+$' },
      count: { type: 'integer', minimum: 1, maximum: 5 },
      mode: { type: 'string', enum: ['a', 'b'] },
      flag: { const: true },
      tags: { type: 'array', minItems: 1, maxItems: 2, items: { type: 'string' } }
    }
  };
  assert.equal(validateJsonSchema({ name: 'ab', count: 3, mode: 'a', flag: true, tags: ['x'] }, miniSchema).valid, true);
  const bad = validateJsonSchema({ name: '1', count: 9, mode: 'c', flag: false, tags: [], extra: 1 }, miniSchema);
  assert.equal(bad.valid, false);
  assert.ok(bad.errors.length >= 5);

  const datasetSchema = JSON.parse(await fs.readFile(path.join(DATA_DIR, 'dataset.schema.json'), 'utf8'));
  const wmt = JSON.parse(await fs.readFile(path.join(DATA_DIR, 'walmart_wmt.json'), 'utf8'));
  const tampered = structuredClone(wmt);
  tampered.simulated = false;
  tampered.rowCount = 10;
  tampered.rows[0].ebitdaReal += 500;
  tampered.rows[1].fcfReal -= 200;
  tampered.rows[2].fiscalMonth = 99;
  tampered.rows[3].year = 'FY1999';
  const tRes = validateDatasetSnapshot(tampered, datasetSchema);
  assert.equal(tRes.valid, false);
  assert.ok(tRes.errors.some((e) => e.includes('EBITDA identity')));
  assert.ok(tRes.errors.some((e) => e.includes('FCF identity')));
  assert.ok(tRes.errors.some((e) => e.includes('fiscalMonth')));
  assert.ok(tRes.errors.some((e) => e.includes('year')));
});

test('Phase 4 quality engine infers column types, detects Z-MAD/IQR/negative outliers and computes bounded score tiers', () => {
  const headers = ['Fecha', 'Ingresos', 'Categoria', 'Vacia', 'Mixta'];
  const rows = [
    { Fecha: '2025-02', Ingresos: '$1,200.50', Categoria: 'Norte', Vacia: '', Mixta: '100' },
    { Fecha: '2025-03', Ingresos: '$1,300.00', Categoria: 'Sur', Vacia: null, Mixta: 'N/A' },
    { Fecha: '2025-04', Ingresos: '$1,250.25', Categoria: 'Este', Vacia: '  ', Mixta: 'abc' },
    { Fecha: '2025-05', Ingresos: '$1,280.00', Categoria: 'Oeste', Vacia: '', Mixta: '200' }
  ];
  const types = inferColumnTypes(headers, rows, false, 'dot');
  assert.equal(types.find((c) => c.name === 'Fecha').inferredType, 'date_ym');
  assert.equal(types.find((c) => c.name === 'Ingresos').inferredType, 'numeric');
  assert.equal(types.find((c) => c.name === 'Categoria').inferredType, 'categorical');
  assert.equal(types.find((c) => c.name === 'Vacia').inferredType, 'empty');
  assert.equal(types.find((c) => c.name === 'Mixta').inferredType, 'categorical');

  const emptyOut = detectOutliers([]);
  assert.equal(emptyOut.zMadCount, 0);
  const out = detectOutliers([100, 102, 98, 101, 99, 103, 97, -50, 5000]);
  assert.equal(out.negativeCount, 1);
  assert.ok(out.zMadCount >= 2);
  assert.ok(out.iqrCount >= 2);
  assert.equal(out.topSamples[0].value, 5000);

  assert.equal(computeDataQualityScore({ totalRows: 10, validRows: 0 }).score, 0);
  const opt = computeDataQualityScore({
    totalRows: 100,
    validRows: 100,
    duplicates: 0,
    nullsByField: { budget: 0, cost: 0, opex: 0, ebitda: 0, qty: 0 },
    typeErrorsByField: {},
    schemaWarnings: [],
    mappedSlots: { unit: true, region: true, budget: true, cost: true, opex: true, ebitda: true, qty: true },
    outliers: { zMadCount: 0, negativeCount: 0 },
    reconciliation: { mode: 'explicit', checkedRows: 100, passedRows: 100 }
  });
  assert.equal(opt.score, 100);
  assert.equal(opt.tier, 'good');

  const warn = computeDataQualityScore({
    totalRows: 100,
    validRows: 90,
    duplicates: 10,
    nullsByField: { budget: 20, cost: 0 },
    typeErrorsByField: { date: 5, rev: 5 },
    schemaWarnings: ['warn1'],
    mappedSlots: { unit: true, region: false, budget: true, cost: true, qty: false },
    outliers: { zMadCount: 5, negativeCount: 1 },
    reconciliation: { mode: 'explicit', checkedRows: 90, passedRows: 75 }
  });
  assert.ok(warn.score >= 60 && warn.score < 85, `Expected warn range score, got ${warn.score}`);
  assert.equal(warn.tier, warn.score >= 65 ? 'warn' : 'risk');
});

test('Phase 4 mapper reconciles COGS + OPEX vs EBITDA, derives implied cost from EBITDA, flags schema mismatches & keeps segment grain', () => {
  // 1. Explicit COGS + OPEX + EBITDA reconciliation (1 passing, 1 failing out of tolerance)
  const headers = ['Fecha', 'Unidad', 'Region', 'Ingresos', 'Presupuesto', 'COGS', 'OPEX', 'EBITDA', 'Volumen'];
  const rows = [
    ['2025-02', 'Grocery', 'US', '10000', '9500', '6000', '2000', '2000', '100'],
    ['2025-03', 'Grocery', 'US', '10000', '9500', '6000', '2000', '1200', '100']
  ];
  const sug = Object.fromEntries(suggestMapping(headers).map((m) => [m.id, m.guess]));
  assert.equal(sug.mapOpex, 'OPEX');
  assert.equal(sug.mapEbitda, 'EBITDA');

  const res = buildMappedColumnar(headers, rows, sug, true, { reconcileRelTol: 0.005, reconcileAbsTol: 1 });
  assert.equal(res.report.reconciliation.mode, 'explicit');
  assert.equal(res.report.reconciliation.checkedRows, 2);
  assert.equal(res.report.reconciliation.passedRows, 1);
  assert.equal(res.report.reconciliation.failedRows, 1);
  assert.equal(res.report.reconciliation.maxAbsDiff, 800);
  assert.equal(res.report.reconciliation.samples.length, 1);
  const tbl = hydrateColumnar(res.columnar);
  assert.equal(tbl.cols.cogsReal[0], 6000);
  assert.equal(tbl.cols.opexReal[0], 2000);

  // 2. Snapshot JSON headers select ym (not monthIdx) and derive implied costs when COGS/OPEX omitted
  const snapHeaders = ['monthIdx', 'ym', 'unit', 'region', 'revReal', 'revBudget', 'cogsReal', 'opexReal', 'ebitdaReal', 'qty'];
  const snapSug = Object.fromEntries(suggestMapping(snapHeaders).map((m) => [m.id, m.guess]));
  assert.equal(snapSug.mapDate, 'ym');
  assert.equal(snapSug.mapRev, 'revReal');
  assert.equal(snapSug.mapCost, 'cogsReal');
  assert.equal(snapSug.mapOpex, 'opexReal');
  assert.equal(snapSug.mapEbitda, 'ebitdaReal');

  const impliedOut = buildMappedColumnar(
    ['Fecha', 'Ingresos', 'EBITDA'],
    [['2026-01', '1000', '250']],
    { mapDate: 'Fecha', mapUnit: '__NONE__', mapRegion: '__NONE__', mapRev: 'Ingresos', mapBgt: '__NONE__', mapCost: '__NONE__', mapQty: '__NONE__', mapOpex: '__NONE__', mapEbitda: 'EBITDA' },
    true,
    { costSplit: 0.6 }
  );
  const impTbl = hydrateColumnar(impliedOut.columnar);
  assert.equal(impTbl.cols.cogsReal[0], 450);
  assert.equal(impTbl.cols.opexReal[0], 300);
  assert.equal(impliedOut.report.reconciliation.passedRows, 1);

  // 3. Schema warning detection when numeric column is mapped to fecha
  const warnOut = buildMappedColumnar(
    ['NumFecha', 'TextoRev'],
    [['12345', 'not_num'], ['2026-01', '100']],
    { mapDate: 'NumFecha', mapRev: 'TextoRev' },
    true
  );
  assert.ok(warnOut.report.schemaWarnings.length >= 1);
  assert.equal(warnOut.report.typeErrorsByField.date, 1);

  // 4. Optional segment column preservation avoids false duplicates across segment rows
  const segHeaders = ['ym', 'unit', 'region', 'Segmento', 'revReal', 'cogsReal', 'opexReal', 'ebitdaReal'];
  const segRows = [
    ['2026-01', 'Grocery', 'US', 'Supercenters', '1000', '600', '200', '200'],
    ['2026-01', 'Grocery', 'US', 'Omnicanal', '1200', '700', '250', '250']
  ];
  const segSug = Object.fromEntries(suggestMapping(segHeaders).map((m) => [m.id, m.guess]));
  const segOut = buildMappedColumnar(segHeaders, segRows, segSug, true);
  assert.equal(segOut.report.duplicates, 0);
  const segTbl = hydrateColumnar(segOut.columnar);
  assert.deepEqual(segTbl.dicts.segment, ['Supercenters', 'Omnicanal']);
});
