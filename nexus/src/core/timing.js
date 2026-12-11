export function debounce(fn, waitMs = 80) {
  let timer = null;
  function debounced(...args) {
    if (timer !== null) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      fn.apply(this, args);
    }, waitMs);
  }
  debounced.cancel = () => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
  };
  return debounced;
}

export function throttle(fn, intervalMs = 100) {
  let lastRun = 0;
  let trailingTimer = null;
  let lastArgs = null;
  return function throttled(...args) {
    const now = Date.now();
    const remaining = intervalMs - (now - lastRun);
    if (remaining <= 0) {
      if (trailingTimer !== null) {
        clearTimeout(trailingTimer);
        trailingTimer = null;
      }
      lastRun = now;
      fn.apply(this, args);
    } else {
      lastArgs = args;
      if (trailingTimer === null) {
        trailingTimer = setTimeout(() => {
          lastRun = Date.now();
          trailingTimer = null;
          const a = lastArgs;
          lastArgs = null;
          fn.apply(this, a);
        }, remaining);
      }
    }
  };
}

export function withPerfMark(name, fn) {
  const start = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
  const res = fn();
  const end = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
  return { result: res, durationMs: end - start, mark: name };
}
