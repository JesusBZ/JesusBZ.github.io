export function createChartRegistry() {
  const instances = new Map();
  let observer = null;

  function ensureObserver() {
    if (observer || typeof ResizeObserver === 'undefined') return;
    observer = new ResizeObserver((entries) => {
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

  function getOrCreate(domId, echartsLib) {
    const el = document.getElementById(domId);
    if (!el || !echartsLib) return null;
    let chart = instances.get(domId);
    let isNew = false;
    if (chart && chart.isDisposed()) {
      instances.delete(domId);
      chart = null;
    }
    if (!chart) {
      const existingDom = echartsLib.getInstanceByDom(el);
      isNew = !existingDom;
      chart = existingDom || echartsLib.init(el, null, { renderer: 'canvas' });
      instances.set(domId, chart);
      ensureObserver();
      if (observer) observer.observe(el);
    }
    return { chart, isNew };
  }

  function setOption(domId, echartsLib, option, onClick = null) {
    const entry = getOrCreate(domId, echartsLib);
    if (!entry) return null;
    const { chart, isNew } = entry;
    chart.setOption(
      option,
      isNew ? { notMerge: true, lazyUpdate: true } : { replaceMerge: ['series'], lazyUpdate: true }
    );
    if (onClick) {
      chart.off('click');
      chart.on('click', onClick);
    }
    return chart;
  }

  function resizeVisible() {
    for (const [domId, chart] of instances.entries()) {
      if (!chart || chart.isDisposed()) continue;
      const el = document.getElementById(domId);
      if (el && el.offsetWidth > 0 && el.offsetHeight > 0) {
        chart.resize();
      }
    }
  }

  function disposeAll() {
    if (observer) {
      observer.disconnect();
      observer = null;
    }
    for (const chart of instances.values()) {
      if (chart && !chart.isDisposed()) chart.dispose();
    }
    instances.clear();
  }

  return { getOrCreate, setOption, resizeVisible, disposeAll };
}
