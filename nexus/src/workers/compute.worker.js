import { setLang } from '../core/i18n.js';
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

let workerTable = createEmptyColumnar();
let cachedImport = null;

function handleRequest(msg) {
  const { reqId, type, payload } = msg;
  setLang(payload?.lang || 'es');
  const calendar = payload?.calendar || 'fiscal';
  const filters = payload?.filters || {};

  if (type === 'SET_DATASET') {
    workerTable = hydrateColumnar(payload?.columnar);
    return { ok: true, length: workerTable.length };
  }

  if (type === 'RUN_COMPARATIVES') {
    const noTime = { ...filters, year: 'ALL', quarter: 'ALL' };
    const indicesNoTime = filterIndices(workerTable, noTime, null, { calendar });
    const forecastModel = payload?.forecastModel || 'auto';
    const forecastFn = (y, h) => fitBestHoltWinters(y, { model: forecastModel, horizon: h }).forecast;
    const comparatives = computeComparatives(workerTable, indicesNoTime, filters, calendar, forecastFn);
    return { ok: true, result: comparatives };
  }

  if (type === 'RUN_FORECAST') {
    const indices = filterIndices(workerTable, filters, null, { calendar });
    const suite = computeAnalyticsSuite(workerTable, indices, payload?.lab || {});
    return { ok: true, result: { ...suite, insights: insightsAnalytics(suite) } };
  }

  if (type === 'RUN_MONTECARLO') {
    const indices = filterIndices(workerTable, filters, null, { calendar });
    const base = aggregateColumnar(workerTable, indices);
    const wc = computeWorkingCapital(workerTable, indices);
    const nMonths = Math.max(1, wc.nMonths || groupByColumnar(workerTable, indices, 'ym').length);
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
        self.postMessage({ reqId, kind: 'PROGRESS', done, total });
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
    return { ok: true, result: { base, nMonths, sim, tornado, mc, sensitivity, wc, dcf, insights } };
  }

  if (type === 'RUN_VALUATION') {
    const indices = filterIndices(workerTable, filters, null, { calendar });
    const base = aggregateColumnar(workerTable, indices);
    const wc = computeWorkingCapital(workerTable, indices);
    const nMonths = Math.max(1, wc.nMonths);
    const dcf = computeDcf(base, nMonths, {
      ...(payload?.dcf || {}),
      wacc: payload?.wacc ?? payload?.whatIf?.wacc ?? 7.5,
      nwcDays: wc.ccc
    });
    const dupont = computeDupont(base, nMonths, wc);
    return { ok: true, result: { wc, dcf, dupont } };
  }

  if (type === 'RUN_PIVOT') {
    const indices = filterIndices(workerTable, filters, null, { calendar });
    const rawOpts = payload?.pivotOpts || {};
    const mappedGroup = calendar === 'calendar'
      ? (rawOpts.groupBy === 'year' ? 'calYear' : (rawOpts.groupBy === 'quarter' ? 'calQuarter' : rawOpts.groupBy))
      : rawOpts.groupBy;
    const pivot = computePivot(workerTable, indices, { ...rawOpts, groupBy: mappedGroup });
    const base = aggregateColumnar(workerTable, indices);
    const wc = computeWorkingCapital(workerTable, indices);
    const dupont = computeDupont(base, Math.max(1, wc.nMonths), wc);
    const insights = insightsExplorer(pivot, wc, dupont);
    return { ok: true, result: { ...pivot, wc, dupont, insights } };
  }

  if (type === 'APPLY_MAPPING') {
    if (!cachedImport) {
      throw new Error('No hay archivo importado en memoria para mapear.');
    }
    const { columnar: colPayload, report } = buildMappedColumnar(
      cachedImport.headers,
      cachedImport.rows,
      payload?.mapping || {},
      cachedImport.isArrayRows,
      payload?.opts || {}
    );
    workerTable = hydrateColumnar(colPayload);
    return { ok: true, result: { columnar: colPayload, report, length: workerTable.length } };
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
      const parsedJson = JSON.parse(txt);
      const arr = Array.isArray(parsedJson) ? parsedJson : parsedJson?.rows;
      if (!Array.isArray(arr) || arr.length === 0 || typeof arr[0] !== 'object') {
        throw new Error('El JSON debe ser un arreglo de objetos o { rows: [...] } con encabezados.');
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
