import { loadECharts } from './loader.js';
import { t } from '../core/i18n.js';

export function createChartRegistry({ loadLib = loadECharts } = {}) {
  const instances = new Map();
  const options = new Map();
  const handlers = new Map();
  const pending = new Map();
  const renderedSet = new Set();
  const flushedIds = new Set();
  const observedEls = new WeakSet();
  const visibleEls = new WeakSet();
  const inflightById = new Map();

  let lib = typeof window !== 'undefined' && window.echarts ? window.echarts : null;
  let libPromise = null;
  let resizeObserver = null;
  let io = null;
  let prefs = { reducedMotion: false, decal: false };

  function ensureLib() {
    if (lib) return Promise.resolve(lib);
    if (typeof window !== 'undefined' && window.echarts) {
      lib = window.echarts;
      return Promise.resolve(lib);
    }
    if (!libPromise) {
      libPromise = Promise.resolve(loadLib()).then((loaded) => {
        lib = loaded;
        return lib;
      });
    }
    return libPromise;
  }

  function applyPrefs(option) {
    if (!option || typeof option !== 'object') return option;
    const baseAria = option.aria || {};
    const out = {
      ...option,
      aria: {
        ...baseAria,
        enabled: true,
        decal: {
          ...(baseAria.decal || {}),
          show: Boolean(prefs.decal)
        }
      }
    };
    if (prefs.reducedMotion) {
      out.animation = false;
      out.animationDuration = 0;
      out.animationDurationUpdate = 0;
    }
    return out;
  }

  function bindHandlers(chart, handler) {
    chart.off('click');
    chart.off('brushselected');
    if (!handler) return;
    if (typeof handler === 'function') {
      chart.on('click', handler);
    } else if (typeof handler === 'object') {
      if (typeof handler.click === 'function') chart.on('click', handler.click);
      if (typeof handler.brushSelected === 'function') chart.on('brushselected', handler.brushSelected);
      if (typeof handler.brushselected === 'function') chart.on('brushselected', handler.brushselected);
    }
  }

  function ensureResizeObserver() {
    if (resizeObserver || typeof ResizeObserver === 'undefined') return;
    resizeObserver = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const id = entry.target.id;
        const chart = instances.get(id);
        if (chart && !chart.isDisposed()) {
          const rect = entry.contentRect;
          if (rect.width > 0 && rect.height > 0) {
            chart.resize();
          }
        }
      }
    });
  }

  function ensureIntersectionObserver() {
    if (io || typeof IntersectionObserver === 'undefined') return;
    io = new IntersectionObserver((entries) => {
      for (const entry of entries) {
        const id = entry.target.id;
        if (entry.isIntersecting) {
          visibleEls.add(entry.target);
          if (id && pending.has(id)) {
            scheduleRender(id);
          }
        } else {
          visibleEls.delete(entry.target);
        }
      }
    }, { rootMargin: '200px' });
  }

  function renderDomIdNow(domId, forceHidden = false) {
    if (inflightById.has(domId)) return inflightById.get(domId);
    const item = pending.get(domId);
    if (!item) return Promise.resolve(instances.get(domId) || null);
    const el = typeof document !== 'undefined' ? document.getElementById(domId) : null;
    if (!el) return Promise.resolve(null);
    if (!forceHidden && (el.offsetWidth <= 0 || el.offsetHeight <= 0)) {
      return Promise.resolve(null);
    }

    const job = ensureLib().then((echartsLib) => {
      if (!echartsLib) return null;
      const latest = pending.get(domId);
      const option = latest ? latest.option : options.get(domId);
      const onClick = latest ? latest.onClick : handlers.get(domId);
      if (!option) return null;

      pending.delete(domId);
      const curEl = document.getElementById(domId);
      if (!curEl) return null;

      if (curEl.querySelector('.nx-empty-chart') && !instances.has(domId)) {
        curEl.replaceChildren();
      }

      let chart = instances.get(domId);
      let isNew = false;
      if (chart && chart.isDisposed()) {
        instances.delete(domId);
        chart = null;
      }
      if (!chart) {
        const existingDom = echartsLib.getInstanceByDom(curEl);
        isNew = !existingDom;
        chart = existingDom || echartsLib.init(curEl, null, { renderer: 'canvas' });
        instances.set(domId, chart);
        ensureResizeObserver();
        if (resizeObserver) resizeObserver.observe(curEl);
      }

      const finalOpt = applyPrefs(option);
      chart.setOption(
        finalOpt,
        isNew ? { notMerge: true, lazyUpdate: true } : { replaceMerge: ['series'], lazyUpdate: true }
      );
      bindHandlers(chart, onClick);
      renderedSet.add(domId);
      return chart;
    }).finally(() => {
      inflightById.delete(domId);
      if (pending.has(domId) && (flushedIds.has(domId) || visibleEls.has(el))) {
        renderDomIdNow(domId, flushedIds.has(domId));
      }
    });

    inflightById.set(domId, job);
    return job;
  }

  function scheduleRender(domId, forceHidden = false) {
    return renderDomIdNow(domId, forceHidden);
  }

  function setOption(domId, option, onClick = null) {
    options.set(domId, option);
    handlers.set(domId, onClick || null);
    pending.set(domId, { option, onClick: onClick || null });

    if (typeof document === 'undefined') return null;
    const el = document.getElementById(domId);
    if (!el) return null;

    if (typeof IntersectionObserver === 'undefined' || flushedIds.has(domId) || instances.has(domId) || visibleEls.has(el)) {
      return scheduleRender(domId, flushedIds.has(domId));
    }

    ensureIntersectionObserver();
    if (io && !observedEls.has(el)) {
      observedEls.add(el);
      io.observe(el);
    }
    return null;
  }

  async function flush(domIds = null) {
    const ids = Array.isArray(domIds) && domIds.length > 0
      ? domIds
      : Array.from(new Set([...pending.keys(), ...inflightById.keys()]));
    for (const id of ids) {
      flushedIds.add(id);
    }
    await ensureLib();
    await Promise.all(ids.map((id) => renderDomIdNow(id, true)));
  }

  function getOption(domId) {
    return options.get(domId) || null;
  }

  function getInstance(domId) {
    const ch = instances.get(domId);
    if (ch && ch.isDisposed()) {
      instances.delete(domId);
      return null;
    }
    return ch || null;
  }

  function getHandler(domId) {
    return handlers.get(domId) || null;
  }

  function clear(domId, msg = null) {
    pending.delete(domId);
    options.delete(domId);
    handlers.delete(domId);
    const ch = instances.get(domId);
    if (ch) {
      if (!ch.isDisposed()) ch.dispose();
      instances.delete(domId);
    }
    if (typeof document !== 'undefined') {
      const el = document.getElementById(domId);
      if (el) {
        const box = document.createElement('div');
        box.className = 'nx-empty-chart';
        box.textContent = msg || t('empty.chart', 'Sin datos para los filtros activos');
        el.replaceChildren(box);
      }
    }
  }

  function setRenderPrefs({ reducedMotion, decal } = {}) {
    const next = {
      reducedMotion: reducedMotion !== undefined ? Boolean(reducedMotion) : prefs.reducedMotion,
      decal: decal !== undefined ? Boolean(decal) : prefs.decal
    };
    const changed = next.reducedMotion !== prefs.reducedMotion || next.decal !== prefs.decal;
    prefs = next;
    if (!changed) return;
    for (const [domId, chart] of instances.entries()) {
      if (!chart || chart.isDisposed()) continue;
      const opt = options.get(domId);
      if (opt) {
        chart.setOption(applyPrefs(opt), { notMerge: true, lazyUpdate: true });
      }
    }
  }

  function resizeVisible() {
    for (const [domId, chart] of instances.entries()) {
      if (!chart || chart.isDisposed()) continue;
      const el = document.getElementById(domId);
      if (el && el.offsetWidth > 0 && el.offsetHeight > 0) {
        chart.resize();
      }
    }
    for (const domId of Array.from(pending.keys())) {
      const el = document.getElementById(domId);
      if (el && el.offsetWidth > 0 && el.offsetHeight > 0 && io) {
        io.unobserve(el);
        io.observe(el);
      }
    }
  }

  function disposeAll() {
    if (resizeObserver) {
      resizeObserver.disconnect();
      resizeObserver = null;
    }
    if (io) {
      io.disconnect();
      io = null;
    }
    for (const chart of instances.values()) {
      if (chart && !chart.isDisposed()) chart.dispose();
    }
    instances.clear();
    pending.clear();
    renderedSet.clear();
    inflightById.clear();
  }

  return {
    setOption,
    flush,
    getOption,
    getInstance,
    getHandler,
    clear,
    setRenderPrefs,
    resizeVisible,
    disposeAll,
    renderedIds: () => Array.from(renderedSet),
    renderedCount: () => renderedSet.size
  };
}
