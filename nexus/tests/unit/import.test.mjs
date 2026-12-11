import test from 'node:test';
import assert from 'node:assert/strict';

import {
  createRfc4180Parser,
  detectDelimiter,
  parseCsvStreamToArrays,
  parseCsvText,
  splitSingleCsvLine
} from '../../src/import/csv-parse.js';
import { buildMappedColumnar, cleanNum, suggestMapping } from '../../src/import/mapper.js';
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

  // Test split chunks cutting right across a CRLF and doubled quote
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

test('cleanNum, suggestMapping and buildMappedColumnar support array & object rows plus __NONE__', () => {
  assert.equal(cleanNum(42.5, 0), 42.5);
  assert.equal(cleanNum(NaN, 7), 7);
  assert.equal(cleanNum('$1,234.50', 0), 1234.5);
  assert.equal(cleanNum('bad', 99), 99);

  const headers = ['Fecha', 'Unidad', 'Region', 'Ingresos_Reales', 'Presupuesto', 'Costo_Total', 'Volumen_Q'];
  const suggested = suggestMapping(headers);
  assert.equal(suggested.find((s) => s.id === 'mapRev').guess, 'Ingresos_Reales');
  assert.equal(suggestMapping([])[0].guess, '__NONE__');

  const objRows = [
    { Fecha: '2026-03', Unidad: 'Grocery', Region: 'Norte', Ingresos_Reales: '$10,000', Presupuesto: '$9,000', Costo_Total: '$5,800', Volumen_Q: '200' },
    { Fecha: 'invalid', Unidad: '', Region: '', Ingresos_Reales: '2000', Presupuesto: '', Costo_Total: '', Volumen_Q: '' }
  ];
  const mapObj = Object.fromEntries(suggested.map((s) => [s.id, s.guess]));
  const colFromObj = hydrateColumnar(buildMappedColumnar(headers, objRows, mapObj, false));
  assert.equal(colFromObj.length, 2);
  const aggObj = aggregateColumnar(colFromObj);
  assert.equal(aggObj.revReal, 12000);

  const arrRows = [
    ['2026-03', 'Grocery', 'Norte', '$10,000', '$9,000', '$5,800', '200'],
    ['invalid', '', '', '2000', '', '', '']
  ];
  const colFromArr = hydrateColumnar(buildMappedColumnar(headers, arrRows, mapObj, true));
  const aggArr = aggregateColumnar(colFromArr);
  assert.equal(aggArr.revReal, aggObj.revReal);
  assert.equal(aggArr.ebitdaReal, aggObj.ebitdaReal);

  const colNone = hydrateColumnar(
    buildMappedColumnar(headers, arrRows, {
      mapDate: '__NONE__',
      mapUnit: '__NONE__',
      mapRegion: '__NONE__',
      mapRev: '__NONE__',
      mapBgt: '__NONE__',
      mapCost: '__NONE__',
      mapQty: '__NONE__'
    }, true)
  );
  const aggNone = aggregateColumnar(colNone);
  assert.equal(aggNone.revReal, 0);
  assert.equal(aggNone.qty, 2);
});
