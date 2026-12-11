import test from 'node:test';
import assert from 'node:assert/strict';

import {
  createRfc4180Parser,
  detectDelimiter,
  parseCsvStreamToArrays,
  parseCsvText,
  splitSingleCsvLine
} from '../../src/import/csv-parse.js';
import { detectDecimalMode, parseLocaleNumber } from '../../src/import/numbers.js';
import { buildMappedColumnar, suggestMapping } from '../../src/import/mapper.js';
import { aggregateColumnar, hydrateColumnar } from '../../src/data/columnar.js';

test('CSV delimiter detection, quoting, CRLF, BOM, and split chunks parse cleanly', async () => {
  assert.equal(detectDelimiter('"A, B";Col2;Col3'), ';');
  assert.equal(detectDelimiter('A,B,C'), ',');
  assert.deepEqual(splitSingleCsvLine('"a,b","x""y",z', ','), ['a,b', 'x"y', 'z']);

  assert.equal(parseCsvText(''), null);
  assert.equal(parseCsvText('OnlyHeader'), null);

  const bomSemicolon = '\uFEFF"Fecha;Periodo";Unidad;Ingresos\r\n2026-01;"Grocery ""Fresh""";$1,250.50\r2026-02;Salud;\r\n';
  const parsed = parseCsvText(bomSemicolon);
  assert.equal(parsed.headers[0], 'Fecha;Periodo');
  assert.equal(parsed.rows.length, 2);
  assert.equal(parsed.rows[0].Unidad, 'Grocery "Fresh"');
  assert.equal(parsed.rows[0].Ingresos, '$1,250.50');
  assert.equal(parsed.rows[1].Ingresos, '');

  const csvSample = 'Fecha,Unidad,Ingresos\r\n2026-01,"Line ""A""\nPart 2",1500\r\n2026-02,Normal,2500';
  const blob = new Blob([csvSample.slice(0, 26), csvSample.slice(26, 35), csvSample.slice(35)], { type: 'text/csv' });
  let progressCalls = 0;
  const streamed = await parseCsvStreamToArrays(blob.stream(), () => {
    progressCalls += 1;
  }, blob.size);
  assert.ok(progressCalls >= 1);
  assert.deepEqual(streamed.headers, ['Fecha', 'Unidad', 'Ingresos']);
  assert.equal(streamed.rowsArray.length, 2);
  assert.equal(streamed.rowsArray[0][1], 'Line "A"\nPart 2');

  const pManual = createRfc4180Parser();
  pManual.feed('A,B');
  assert.deepEqual(pManual.finish(), ['A', 'B']);
});

test('WP8 parseLocaleNumber & detectDecimalMode handle comma/dot locales, currency, parens and unicode minus', () => {
  assert.equal(parseLocaleNumber(42.5), 42.5);
  assert.ok(Number.isNaN(parseLocaleNumber(NaN)));
  assert.ok(Number.isNaN(parseLocaleNumber('')));
  assert.ok(Number.isNaN(parseLocaleNumber('abc')));

  assert.equal(parseLocaleNumber('1.234,56', 'auto'), 1234.56);
  assert.equal(parseLocaleNumber('1,234.56', 'auto'), 1234.56);
  assert.equal(parseLocaleNumber('€ 2.500,75', 'comma'), 2500.75);
  assert.equal(parseLocaleNumber('$1,500.25', 'dot'), 1500.25);
  assert.equal(parseLocaleNumber('($950.50)', 'auto'), -950.5);
  assert.equal(parseLocaleNumber('\u2212320,4', 'comma'), -320.4);
  assert.equal(parseLocaleNumber('18.5%', 'dot'), 18.5);
  assert.equal(detectDecimalMode(['1.234,56', '2.500,00']), 'comma');
  assert.equal(detectDecimalMode(['1,234.56', '2,500.00']), 'dot');
});

test('WP8 transparent importer excludes invalid rows, tracks report, derives fiscal calendar and respects costSplit', () => {
  const headers = ['Fecha', 'Unidad', 'Region', 'Ingresos_Reales', 'Presupuesto', 'Costo_Total', 'Volumen_Q'];
  const suggested = suggestMapping(headers);
  assert.equal(suggested.find((s) => s.id === 'mapRev').guess, 'Ingresos_Reales');
  assert.equal(suggestMapping([])[0].guess, '__NONE__');
  const mapObj = Object.fromEntries(suggested.map((s) => [s.id, s.guess]));

  const objRows = [
    { Fecha: '2026-01', Unidad: 'Grocery', Region: 'Norte', Ingresos_Reales: '$10,000', Presupuesto: '$9,000', Costo_Total: '$6,000', Volumen_Q: '200' },
    { Fecha: '2026-02', Unidad: 'Grocery', Region: 'Norte', Ingresos_Reales: '$12,000', Presupuesto: '$11,000', Costo_Total: '$7,000', Volumen_Q: '240' },
    { Fecha: '2026-02', Unidad: 'Grocery', Region: 'Norte', Ingresos_Reales: '$1,000', Presupuesto: '', Costo_Total: '', Volumen_Q: '' }, // duplicate ym+unit+region
    { Fecha: 'invalid', Unidad: '', Region: '', Ingresos_Reales: '2000', Presupuesto: '', Costo_Total: '', Volumen_Q: '' },
    { Fecha: '2026-03', Unidad: 'Salud', Region: 'Sur', Ingresos_Reales: 'N/A', Presupuesto: '', Costo_Total: '', Volumen_Q: '' }
  ];

  const { columnar, report } = buildMappedColumnar(headers, objRows, mapObj, false, { costSplit: 0.60 });
  assert.equal(report.totalRows, 5);
  assert.equal(report.validRows, 3);
  assert.equal(report.excluded.fecha_invalida, 1);
  assert.equal(report.excluded.ingreso_invalido, 1);
  assert.equal(report.duplicates, 1);
  assert.equal(report.decimalMode, 'dot');
  assert.ok(report.derivedFields.some((s) => s.includes('costSplit')));
  assert.ok(report.derivedFields.some((s) => s.includes('arBal / invBal / apBal = 0')));

  const table = hydrateColumnar(columnar);
  assert.equal(table.length, 3);
  // Check WMT fiscal derivation: 2026-01 => FY2026 fiscalMonth 12, 2026-02 => FY2027 fiscalMonth 1
  assert.equal(table.dicts.year[table.codes.year[0]], 'FY2026');
  assert.equal(table.fiscalMonth[0], 12);
  assert.equal(table.dicts.year[table.codes.year[1]], 'FY2027');
  assert.equal(table.fiscalMonth[1], 1);

  const agg = aggregateColumnar(table);
  assert.equal(agg.revReal, 23000);
  assert.equal(agg.arBal, 0);

  // European comma CSV without optional columns & zero valid rows edge case
  const arrRows = [
    ['2026-05', 'Salud', 'Sur', '€ 1.500,50', '', '', '']
  ];
  const minMap = { mapDate: 'Fecha', mapUnit: 'Unidad', mapRegion: 'Region', mapRev: 'Ingresos_Reales', mapBgt: '__NONE__', mapCost: '__NONE__', mapQty: '__NONE__' };
  const euOut = buildMappedColumnar(headers, arrRows, minMap, true, { decimal: 'comma', costSplit: 0.58 });
  assert.equal(euOut.report.validRows, 1);
  const euTable = hydrateColumnar(euOut.columnar);
  assert.equal(aggregateColumnar(euTable).revReal, 1500.5);

  const emptyOut = buildMappedColumnar(headers, [['bad', '', '', 'bad']], minMap, true);
  assert.equal(emptyOut.report.validRows, 0);
  assert.equal(emptyOut.columnar.length, 0);
});
