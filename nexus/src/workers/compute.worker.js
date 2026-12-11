import {
  aggregateColumnar,
  createEmptyColumnar,
  filterIndices,
  groupByColumnar,
  hydrateColumnar
} from '../data/columnar.js';
import { computeAnalyticsSuite } from '../calc/forecast-legacy.js';
import { computeTornadoLevers, evalScenario, runMonteCarloLegacy } from '../calc/scenario.js';
import { computePivot } from '../calc/pivot.js';
import { parseCsvStreamToArrays } from '../import/csv-parse.js';
import { buildMappedColumnar, suggestMapping } from '../import/mapper.js';

let workerTable = createEmptyColumnar();
let cachedImport = null;

function handleRequest(msg) {
  const { reqId, type, payload } = msg;

  if (type === 'SET_DATASET') {
    workerTable = hydrateColumnar(payload?.columnar);
    return { ok: true, length: workerTable.length };
  }

  if (type === 'RUN_FORECAST') {
    const indices = filterIndices(workerTable, payload?.filters || {});
    const result = computeAnalyticsSuite(workerTable, indices, payload?.lab || {});
    return { ok: true, result };
  }

  if (type === 'RUN_MONTECARLO') {
    const indices = filterIndices(workerTable, payload?.filters || {});
    const base = aggregateColumnar(workerTable, indices);
    const nMonths = Math.max(1, groupByColumnar(workerTable, indices, 'ym').length);
    const w = payload?.whatIf || {};
    const sim = evalScenario(base, w.dQ / 100, w.dP / 100, w.elast, w.dCogs / 100, w.dOpex / 100, w.wacc, nMonths);
    const tornado = computeTornadoLevers(base, w, nMonths, sim.ebitda);
    const mc = runMonteCarloLegacy(base, w, nMonths, {
      iterations: payload?.iterations || 2000,
      mcSeed: payload?.mcSeed,
      progressStep: 500,
      onProgress(done, total) {
        self.postMessage({ reqId, kind: 'PROGRESS', done, total });
      }
    });
    return { ok: true, result: { base, nMonths, sim, tornado, mc } };
  }

  if (type === 'RUN_PIVOT') {
    const indices = filterIndices(workerTable, payload?.filters || {});
    const result = computePivot(workerTable, indices, payload?.pivotOpts || {});
    return { ok: true, result };
  }

  if (type === 'APPLY_MAPPING') {
    if (!cachedImport) {
      throw new Error('No hay archivo importado en memoria para mapear.');
    }
    const colPayload = buildMappedColumnar(
      cachedImport.headers,
      cachedImport.rows,
      payload?.mapping || {},
      cachedImport.isArrayRows
    );
    workerTable = hydrateColumnar(colPayload);
    return { ok: true, result: { columnar: colPayload, length: workerTable.length } };
  }

  throw new Error(`Tipo de comando desconocido en worker: ${type}`);
}

async function handleAsyncRequest(msg) {
  const { reqId, type, payload } = msg;
  if (type === 'PARSE_FILE') {
    const file = payload?.file;
    if (!file) throw new Error('Archivo vacío');
    const isJson = /\.json$/i.test(file.name);
    if (isJson) {
      const txt = await file.text();
      const arr = JSON.parse(txt);
      if (!Array.isArray(arr) || arr.length === 0 || typeof arr[0] !== 'object') {
        throw new Error('El JSON debe ser un arreglo de objetos con encabezados.');
      }
      const headers = Object.keys(arr[0]);
      cachedImport = { headers, rows: arr, isArrayRows: false, fileName: file.name };
      return {
        ok: true,
        result: {
          headers,
          rowCount: arr.length,
          fileName: file.name,
          suggested: suggestMapping(headers)
        }
      };
    }

    const parsed = await parseCsvStreamToArrays(
      file.stream(),
      (ratio, rowsCount) => {
        self.postMessage({ reqId, kind: 'PROGRESS', ratio, rowsCount });
      },
      file.size || 0
    );

    if (!parsed || !parsed.rowsArray.length) {
      throw new Error('No se detectaron filas válidas en el archivo CSV');
    }

    cachedImport = {
      headers: parsed.headers,
      rows: parsed.rowsArray,
      isArrayRows: true,
      fileName: file.name
    };

    return {
      ok: true,
      result: {
        headers: parsed.headers,
        rowCount: parsed.rowsArray.length,
        fileName: file.name,
        suggested: suggestMapping(parsed.headers)
      }
    };
  }

  return handleRequest(msg);
}

self.addEventListener('message', (ev) => {
  const msg = ev.data;
  if (!msg || typeof msg.reqId === 'undefined') return;
  Promise.resolve()
    .then(() => handleAsyncRequest(msg))
    .then((res) => {
      self.postMessage({ reqId: msg.reqId, kind: 'RESULT', ...res });
    })
    .catch((err) => {
      self.postMessage({ reqId: msg.reqId, kind: 'ERROR', error: err?.message || String(err) });
    });
});
