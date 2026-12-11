import { getLang, setLang } from '../core/i18n.js';
import {
  aggregateColumnar,
  createEmptyColumnar,
  filterIndices,
  groupByColumnar,
  hydrateColumnar
} from '../data/columnar.js';
import { fitBestHoltWinters } from '../calc/forecast/optimize.js';
import { computeAnalyticsSuite } from '../calc/forecast/suite.js';
import { computeComparatives } from '../calc/periods.js';
import { computeTornadoLevers, evalScenario } from '../calc/scenario.js';
import { runMonteCarlo } from '../calc/montecarlo/run.js';
import { computeBreakevenAndDol, computeSpider, computeTwoWayHeatmap } from '../calc/sensitivity.js';
import { computeWorkingCapital } from '../calc/liquidity.js';
import { computeDcf } from '../calc/valuation.js';
import { computeDupont } from '../calc/dupont.js';
import { computePivot } from '../calc/pivot.js';
import { insightsAnalytics, insightsExplorer, insightsWhatIf } from '../calc/insights.js';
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
  const injectedFailures = new Set();

  function injectFailure(channel) {
    if (channel) injectedFailures.add(channel);
  }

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
    if (channel && injectedFailures.has(channel)) {
      injectedFailures.delete(channel);
      return Promise.reject(new Error(`Fallo simulado en canal "${channel}"`));
    }
    const enrichedPayload = { ...payload, lang: payload?.lang || getLang() };
    const w = ensureWorker();
    const reqId = ++seq;
    if (channel) latestByChannel.set(channel, reqId);

    if (!w) {
      return runInlineFallback(reqId, type, enrichedPayload, channel, onProgress);
    }

    return new Promise((resolve, reject) => {
      pending.set(reqId, { resolve, reject, channel, onProgress });
      try {
        w.postMessage({ reqId, type, payload: enrichedPayload });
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

    setLang(payload?.lang || 'es');
    const calendar = payload?.calendar || 'fiscal';
    const filters = payload?.filters || {};

    if (type === 'SET_DATASET') {
      inlineTable = hydrateColumnar(payload?.columnar);
      return { cancelled: false, result: { length: inlineTable.length } };
    }
    if (type === 'RUN_COMPARATIVES') {
      const noTime = { ...filters, year: 'ALL', quarter: 'ALL' };
      const indicesNoTime = filterIndices(inlineTable, noTime, null, { calendar });
      const forecastModel = payload?.forecastModel || 'auto';
      const forecastFn = (y, h) => fitBestHoltWinters(y, { model: forecastModel, horizon: h }).forecast;
      return { cancelled: false, result: computeComparatives(inlineTable, indicesNoTime, filters, calendar, forecastFn) };
    }
    if (type === 'RUN_FORECAST') {
      const indices = filterIndices(inlineTable, filters, null, { calendar });
      const suite = computeAnalyticsSuite(inlineTable, indices, payload?.lab || {});
      return { cancelled: false, result: { ...suite, insights: insightsAnalytics(suite) } };
    }
    if (type === 'RUN_MONTECARLO') {
      const indices = filterIndices(inlineTable, filters, null, { calendar });
      const base = aggregateColumnar(inlineTable, indices);
      const wc = computeWorkingCapital(inlineTable, indices);
      const nMonths = Math.max(1, wc.nMonths || groupByColumnar(inlineTable, indices, 'ym').length);
      const w = payload?.whatIf || {};
      const sim = evalScenario(base, w.dQ / 100, w.dP / 100, w.elast, w.dCogs / 100, w.dOpex / 100, w.wacc, nMonths);
      const tornado = computeTornadoLevers(base, w, nMonths, sim.ebitda);
      const mc = runMonteCarlo(base, w, nMonths, {
        iterations: payload?.iterations || 2000,
        mcSeed: payload?.mcSeed,
        dist: payload?.dist || 'truncnorm',
        sampling: payload?.sampling || 'mc',
        corr: payload?.corr || 'base',
        progressStep: 500,
        onProgress(done, total) {
          if (!isStale() && onProgress) onProgress({ done, total });
        }
      });
      const sensitivity = {
        spider: computeSpider(base, w, nMonths),
        heatmap: computeTwoWayHeatmap(base, w, nMonths),
        breakeven: computeBreakevenAndDol(base, w, nMonths)
      };
      const dcf = computeDcf(base, nMonths, {
        ...(payload?.dcf || {}),
        wacc: w.wacc ?? 7.5,
        nwcDays: wc.ccc
      });
      const insights = insightsWhatIf(sim, mc, sensitivity, dcf);
      return isStale() ? { cancelled: true } : { cancelled: false, result: { base, nMonths, sim, tornado, mc, sensitivity, wc, dcf, insights } };
    }
    if (type === 'RUN_VALUATION') {
      const indices = filterIndices(inlineTable, filters, null, { calendar });
      const base = aggregateColumnar(inlineTable, indices);
      const wc = computeWorkingCapital(inlineTable, indices);
      const nMonths = Math.max(1, wc.nMonths);
      const dcf = computeDcf(base, nMonths, {
        ...(payload?.dcf || {}),
        wacc: payload?.wacc ?? payload?.whatIf?.wacc ?? 7.5,
        nwcDays: wc.ccc
      });
      const dupont = computeDupont(base, nMonths, wc);
      return { cancelled: false, result: { wc, dcf, dupont } };
    }
    if (type === 'RUN_PIVOT') {
      const indices = filterIndices(inlineTable, filters, null, { calendar });
      const rawOpts = payload?.pivotOpts || {};
      const mappedGroup = calendar === 'calendar'
        ? (rawOpts.groupBy === 'year' ? 'calYear' : (rawOpts.groupBy === 'quarter' ? 'calQuarter' : rawOpts.groupBy))
        : rawOpts.groupBy;
      const pivot = computePivot(inlineTable, indices, { ...rawOpts, groupBy: mappedGroup });
      const base = aggregateColumnar(inlineTable, indices);
      const wc = computeWorkingCapital(inlineTable, indices);
      const dupont = computeDupont(base, Math.max(1, wc.nMonths), wc);
      const insights = insightsExplorer(pivot, wc, dupont);
      return { cancelled: false, result: { ...pivot, wc, dupont, insights } };
    }
    if (type === 'PARSE_FILE') {
      const file = payload?.file;
      if (/\.json$/i.test(file.name)) {
        const parsedJson = JSON.parse(await file.text());
        const arr = Array.isArray(parsedJson) ? parsedJson : parsedJson?.rows;
        if (!Array.isArray(arr) || arr.length === 0 || typeof arr[0] !== 'object') {
          throw new Error('El JSON debe ser un arreglo de objetos o { rows: [...] } con encabezados.');
        }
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
      const { columnar: colPayload, report } = buildMappedColumnar(
        inlineImport.headers,
        inlineImport.rows,
        payload?.mapping || {},
        inlineImport.isArrayRows,
        payload?.opts || {}
      );
      inlineTable = hydrateColumnar(colPayload);
      return { cancelled: false, result: { columnar: colPayload, report, length: inlineTable.length } };
    }
    throw new Error(`Fallback desconocido: ${type}`);
  }

  return {
    setDataset(columnarPayload) {
      return callWorker('SET_DATASET', { columnar: columnarPayload }, 'dataset');
    },
    runComparatives(filters, calendar = 'fiscal', forecastModel = 'auto') {
      return callWorker('RUN_COMPARATIVES', { filters, calendar, forecastModel }, 'comparatives');
    },
    runForecast(filters, lab, calendar = 'fiscal') {
      return callWorker('RUN_FORECAST', { filters, lab, calendar }, 'forecast');
    },
    runMonteCarlo(filters, whatIf, mcSeed, iterations, onProgress, mcOpts = {}) {
      return callWorker('RUN_MONTECARLO', { filters, whatIf, mcSeed, iterations, ...mcOpts }, 'mc', onProgress);
    },
    runValuation(filters, calendar = 'fiscal', dcf = {}, wacc = 7.5) {
      return callWorker('RUN_VALUATION', { filters, calendar, dcf, wacc }, 'valuation');
    },
    runPivot(filters, pivotOpts, calendar = 'fiscal') {
      return callWorker('RUN_PIVOT', { filters, pivotOpts, calendar }, 'pivot');
    },
    parseFile(file, onProgress) {
      return callWorker('PARSE_FILE', { file }, 'import', onProgress);
    },
    applyMapping(mapping, opts = {}) {
      return callWorker('APPLY_MAPPING', { mapping, opts }, 'import');
    },
    injectFailure,
    dispose() {
      if (worker) {
        worker.terminate();
        worker = null;
      }
      pending.clear();
    }
  };
}
