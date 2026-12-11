import test from 'node:test';
import assert from 'node:assert/strict';
import { crc32 as nodeCrc32 } from 'node:zlib';

import { buildXlsx, sanitizeSheetName } from '../../src/export/xlsx.js';
import { buildViewExport, viewSheetsToCsv } from '../../src/export/viewData.js';
import { buildScenarioJson, parseScenarioJson, SCENARIO_JSON_SCHEMA } from '../../src/core/scenarioJson.js';
import { createInitialState } from '../../src/core/store.js';
import { buildDatasetRows } from '../../src/data/generator.js';
import { toColumnar, aggregateColumnar, groupByColumnar } from '../../src/data/columnar.js';
import { computeUnitTableSummary } from '../../src/calc/kpis.js';
import { computePnlVariance } from '../../src/calc/variance.js';
import { computePivot } from '../../src/calc/pivot.js';
import { evalScenario } from '../../src/calc/scenario.js';

function parseZipDirectory(u8) {
  const view = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  // Locate EOCD signature at end
  const eocdOff = u8.byteLength - 22;
  assert.equal(view.getUint32(eocdOff, true), 0x06054b50, 'Valid EOCD signature');
  const count = view.getUint16(eocdOff + 10, true);
  const cdOff = view.getUint32(eocdOff + 16, true);

  const entries = [];
  let pos = cdOff;
  for (let i = 0; i < count; i += 1) {
    assert.equal(view.getUint32(pos, true), 0x02014b50, `CD header ${i}`);
    const compMethod = view.getUint16(pos + 10, true);
    const modTime = view.getUint16(pos + 12, true);
    const modDate = view.getUint16(pos + 14, true);
    const crc = view.getUint32(pos + 16, true);
    const compSize = view.getUint32(pos + 20, true);
    const nameLen = view.getUint16(pos + 28, true);
    const localOff = view.getUint32(pos + 42, true);
    const name = new TextDecoder().decode(u8.slice(pos + 46, pos + 46 + nameLen));

    assert.equal(view.getUint32(localOff, true), 0x04034b50, `Local header for ${name}`);
    const localNameLen = view.getUint16(localOff + 26, true);
    const localExtraLen = view.getUint16(localOff + 28, true);
    const dataStart = localOff + 30 + localNameLen + localExtraLen;
    const payload = u8.slice(dataStart, dataStart + compSize);

    assert.equal(compMethod, 0, 'STORE compression');
    assert.equal(modTime, 0, 'Deterministic DOS time');
    assert.equal(modDate, 0x0021, 'Deterministic DOS date 1980-01-01');
    assert.equal(crc, nodeCrc32(payload), `CRC32 matches zlib.crc32 for ${name}`);

    entries.push({ name, text: new TextDecoder().decode(payload) });
    pos += 46 + nameLen;
  }
  return entries;
}

test('WP7 buildXlsx produces deterministic STORE ZIP OOXML passing CRC32 & XML sanitization', () => {
  const sheets = [
    { name: 'BI: Unidades *?/\\[] DemasiadoLargoNombre', rows: [['Unidad', 'Ingresos', 'OK', 'Empty'], ['  Grocery & Co <1>  ', 12345.67, true, null]] },
    { name: 'BI: Unidades *?/\\[] DemasiadoLargoNombre', rows: [['Col'], ['=SUM(A1)']] },
    { name: '', rows: [] }
  ];
  const binA = buildXlsx(sheets);
  const binB = buildXlsx(sheets);
  assert.deepEqual(binA, binB, 'Byte-identical determinism');
  assert.equal(String.fromCharCode(binA[0], binA[1]), 'PK');

  const entries = parseZipDirectory(binA);
  const names = entries.map((e) => e.name);
  assert.ok(names.includes('[Content_Types].xml'));
  assert.ok(names.includes('_rels/.rels'));
  assert.ok(names.includes('xl/workbook.xml'));
  assert.ok(names.includes('xl/_rels/workbook.xml.rels'));
  assert.ok(names.includes('xl/styles.xml'));
  assert.ok(names.includes('xl/worksheets/sheet1.xml'));
  assert.ok(names.includes('xl/worksheets/sheet2.xml'));
  assert.ok(names.includes('xl/worksheets/sheet3.xml'));

  const s1 = entries.find((e) => e.name === 'xl/worksheets/sheet1.xml').text;
  assert.ok(s1.includes('Grocery &amp; Co &lt;1&gt;'));
  assert.ok(s1.includes('xml:space="preserve"'));
  assert.ok(s1.includes('<c r="B2"><v>12345.67</v></c>'));
  assert.ok(s1.includes('<c r="C2" t="b"><v>1</v></c>'));

  const wb = entries.find((e) => e.name === 'xl/workbook.xml').text;
  const cleanName = sanitizeSheetName('BI: Unidades *?/\\[] DemasiadoLargoNombre', new Set(), 1);
  assert.ok(!cleanName.includes('[') && !cleanName.includes('*') && !cleanName.includes('?') && cleanName.length <= 31);
  assert.ok(wb.includes(`name="${cleanName}"`));
  assert.equal(sanitizeSheetName('   ', new Set(), 9), 'Sheet9');
  assert.ok(buildXlsx([]).byteLength > 100);
});

test('WP7 buildViewExport and viewSheetsToCsv cover all 5 views with BOM & formula guard', () => {
  const rows = buildDatasetRows('WALMART_WMT', 20261121);
  const col = toColumnar(rows);
  const byMo = groupByColumnar(col, null, 'ym').sort((a, b) => a.key.localeCompare(b.key));
  const unitStats = groupByColumnar(col, null, 'unit');
  const totalAgg = aggregateColumnar(col);
  const tableSummary = computeUnitTableSummary(unitStats, totalAgg, 'revReal', false);
  const pnlData = computePnlVariance(col, null);
  const piv = computePivot(col, null, 'unit', '', 'revReal', false);
  const sim = evalScenario(totalAgg, 0.05, 0.02, -0.65, 0, 0, 7.5, 36);
  const st = createInitialState();

  const viewResults = {
    bi: { byMo, tableSummary, comparatives: { rows: [{ label: 'Ingresos', mes: 100, momPct: 0.02, yoyPct: 0.05, qtd: 300, ytd: 900, ltm: 1200, pptoYtd: 880, forecastYtd: 910, realVsPptoPct: 0.022 }] } },
    pnl: { pnlData },
    analytics: {
      data: {
        xHist: ['2025-01'],
        yHist: [100],
        fitted: [98],
        xFut: ['2025-01', '2025-02'],
        yFutMid: [98, 105],
        yFutLo: [95, 100],
        yFutUp: [101, 110],
        backtest: { models: [{ label: 'HW', mape: 0.02, smape: 0.021, mase: 0.45 }] },
        ols: { coefficients: [{ name: 'Intercept', beta: 10, se: 2, t: 5, p: 0.001 }] }
      }
    },
    whatif: {
      sim,
      dcf: { years: [{ year: 1, rev: 100, ebitda: 15, nopat: 11, deltaNwc: 1, fcf: 10, pv: 9 }], ev: 500 },
      mc: { var95: 10, cvar95: 12, p10: 8, p50: 15, p90: 22, probBeat: 0.65 },
      tornado: [{ label: 'Precio', lo: -10, hi: 12 }]
    },
    explorer: {
      rows: piv.rows,
      wc: { dso: 10, dio: 30, dpo: 40, ccc: 0 },
      dupont: { netMargin: 0.08, assetTurnover: 2.1, equityMultiplier: 2.4, roe: 0.40 }
    }
  };

  for (const vid of ['bi', 'pnl', 'analytics', 'whatif', 'explorer']) {
    const sheets = buildViewExport(vid, viewResults[vid], st);
    assert.ok(sheets.length >= 2, `${vid} produces >= 2 sheets`);
    const xlsx = buildXlsx(sheets);
    assert.equal(String.fromCharCode(xlsx[0], xlsx[1]), 'PK');
    const csv = viewSheetsToCsv(sheets);
    assert.ok(csv.startsWith('\ufeff# '));
  }

  const dangerousCsv = viewSheetsToCsv([{ name: 'Test', rows: [['=cmd()', 'ok', null, 42]] }]);
  assert.ok(dangerousCsv.includes('"\'=cmd()"'));
});

test('WP7 scenarioJson round-trip, bounds clamping and validation errors', () => {
  const st = createInitialState({ seed: 999, mcIterations: 10000, mcDist: 'lognorm', mcSampling: 'lhs', mcCorr: 'stress' });
  st.whatIf.dQ = 15;
  st.dcf.gTerm = 2.5;
  const payload = buildScenarioJson(st);
  assert.equal(payload.schema, SCENARIO_JSON_SCHEMA);

  const parsed = parseScenarioJson(JSON.stringify(payload));
  assert.equal(parsed.seed, 999);
  assert.equal(parsed.mcIterations, 10000);
  assert.equal(parsed.mcDist, 'lognorm');
  assert.equal(parsed.whatIf.dQ, 15);
  assert.equal(parsed.dcf.gTerm, 2.5);

  // Clamping out-of-range values
  const clamped = parseScenarioJson(JSON.stringify({
    schema: SCENARIO_JSON_SCHEMA,
    whatIf: { dQ: 999, wacc: -5 },
    dcf: { gTerm: 99 }
  }));
  assert.equal(clamped.whatIf.dQ, 40);
  assert.equal(clamped.whatIf.wacc, 3);
  assert.equal(clamped.dcf.gTerm, 10);

  // Reject bad JSON and bad schema
  assert.throws(() => parseScenarioJson('{broken json'));
  assert.throws(() => parseScenarioJson(JSON.stringify({ schema: 'wrong.v0' })));
});
