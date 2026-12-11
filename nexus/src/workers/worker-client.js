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

export function createWorkerClient() {
  let worker = null;
  let useWorker = typeof Worker !== 'undefined';
  let seq = 0;
  const pending = new Map();
  const latestByChannel = new Map();

  let inlineTable = createEmptyColumnar();
  let inlineImport = null;

  function ensureWorker() {
    if (!useWorker) return null;
    if (worker) return worker;
    try {
      worker = new Worker(new URL('./compute.worker.js', import.meta.url), { type: 'module' });
      worker.addEventListener('message', (ev) => {
        const msg = ev.data;
        if (!msg || typeof msg.reqId === 'undefined') return;
        const entry = pending.get(msg.reqId);
        if (!entry) return;

        if (msg.kind === 'PROGRESS') {
          if (entry.channel && latestByChannel.get(entry.channel) !== msg.reqId) return;
          if (entry.onProgress) entry.onProgress(msg);
          return;
        }

        pending.delete(msg.reqId);
        if (entry.channel && latestByChannel.get(entry.channel) !== msg.reqId) {
          entry.resolve({ cancelled: true });
          return;
        }

        if (msg.kind === 'ERROR') {
          entry.reject(new Error(msg.error || 'Error en Web Worker'));
        } else {
          entry.resolve({ cancelled: false, result: msg.result });
        }
      });

      worker.addEventListener('error', (err) => {
        useWorker = false;
        worker = null;
        for (const entry of pending.values()) {
          entry.reject(new Error(err?.message || 'Worker runtime error'));
        }
        pending.clear();
      });
      return worker;
    } catch {
      useWorker = false;
      worker = null;
      return null;
    }
  }

  function callWorker(type, payload, channel = null, onProgress = null) {
    const w = ensureWorker();
    const reqId = ++seq;
    if (channel) latestByChannel.set(channel, reqId);

    if (!w) {
      return runInlineFallback(reqId, type, payload, channel, onProgress);
    }

    return new Promise((resolve, reject) => {
      pending.set(reqId, { resolve, reject, channel, onProgress });
      try {
        w.postMessage({ reqId, type, payload });
      } catch (err) {
        pending.delete(reqId);
        reject(err);
      }
    });
  }

  async function runInlineFallback(reqId, type, payload, channel, onProgress) {
    const isStale = () => channel && latestByChannel.get(channel) !== reqId;
    await Promise.resolve();
    if (isStale()) return { cancelled: true };

    if (type === 'SET_DATASET') {
      inlineTable = hydrateColumnar(payload?.columnar);
      return { cancelled: false, result: { length: inlineTable.length } };
    }
    if (type === 'RUN_FORECAST') {
      const indices = filterIndices(inlineTable, payload?.filters || {});
      return { cancelled: false, result: computeAnalyticsSuite(inlineTable, indices, payload?.lab || {}) };
    }
    if (type === 'RUN_MONTECARLO') {
      const indices = filterIndices(inlineTable, payload?.filters || {});
      const base = aggregateColumnar(inlineTable, indices);
      const nMonths = Math.max(1, groupByColumnar(inlineTable, indices, 'ym').length);
      const w = payload?.whatIf || {};
      const sim = evalScenario(base, w.dQ / 100, w.dP / 100, w.elast, w.dCogs / 100, w.dOpex / 100, w.wacc, nMonths);
      const tornado = computeTornadoLevers(base, w, nMonths, sim.ebitda);
      const mc = runMonteCarloLegacy(base, w, nMonths, {
        iterations: payload?.iterations || 2000,
        mcSeed: payload?.mcSeed,
        progressStep: 500,
        onProgress(done, total) {
          if (!isStale() && onProgress) onProgress({ done, total });
        }
      });
      return isStale() ? { cancelled: true } : { cancelled: false, result: { base, nMonths, sim, tornado, mc } };
    }
    if (type === 'RUN_PIVOT') {
      const indices = filterIndices(inlineTable, payload?.filters || {});
      return { cancelled: false, result: computePivot(inlineTable, indices, payload?.pivotOpts || {}) };
    }
    if (type === 'PARSE_FILE') {
      const file = payload?.file;
      if (/\.json$/i.test(file.name)) {
        const arr = JSON.parse(await file.text());
        const headers = Object.keys(arr[0]);
        inlineImport = { headers, rows: arr, isArrayRows: false, fileName: file.name };
        return { cancelled: false, result: { headers, rowCount: arr.length, fileName: file.name, suggested: suggestMapping(headers) } };
      }
      const parsed = await parseCsvStreamToArrays(
        file.stream(),
        (ratio, rowsCount) => onProgress && onProgress({ ratio, rowsCount }),
        file.size || 0
      );
      inlineImport = { headers: parsed.headers, rows: parsed.rowsArray, isArrayRows: true, fileName: file.name };
      return {
        cancelled: false,
        result: { headers: parsed.headers, rowCount: parsed.rowsArray.length, fileName: file.name, suggested: suggestMapping(parsed.headers) }
      };
    }
    if (type === 'APPLY_MAPPING') {
      const colPayload = buildMappedColumnar(inlineImport.headers, inlineImport.rows, payload?.mapping || {}, inlineImport.isArrayRows);
      inlineTable = hydrateColumnar(colPayload);
      return { cancelled: false, result: { columnar: colPayload, length: inlineTable.length } };
    }
    throw new Error(`Fallback desconocido: ${type}`);
  }

  return {
    setDataset(columnarPayload) {
      return callWorker('SET_DATASET', { columnar: columnarPayload }, 'dataset');
    },
    runForecast(filters, lab) {
      return callWorker('RUN_FORECAST', { filters, lab }, 'forecast');
    },
    runMonteCarlo(filters, whatIf, mcSeed, iterations, onProgress) {
      return callWorker('RUN_MONTECARLO', { filters, whatIf, mcSeed, iterations }, 'mc', onProgress);
    },
    runPivot(filters, pivotOpts) {
      return callWorker('RUN_PIVOT', { filters, pivotOpts }, 'pivot');
    },
    parseFile(file, onProgress) {
      return callWorker('PARSE_FILE', { file }, 'import', onProgress);
    },
    applyMapping(mapping) {
      return callWorker('APPLY_MAPPING', { mapping }, 'import');
    },
    dispose() {
      if (worker) {
        worker.terminate();
        worker = null;
      }
      pending.clear();
    }
  };
}
