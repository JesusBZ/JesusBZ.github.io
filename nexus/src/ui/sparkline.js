import { esc } from '../core/format.js';

export function buildSparklineSvg(values = [], { label = 'Sparkline', color = 'currentColor' } = {}) {
  const safe = Array.isArray(values) ? values.filter((v) => Number.isFinite(v)) : [];
  if (safe.length === 0) {
    return `<svg viewBox="0 0 100 28" role="img" aria-label="${esc(label)}"><line x1="2" y1="14" x2="98" y2="14" stroke="${esc(color)}" stroke-width="1.5" stroke-opacity="0.35"/></svg>`;
  }

  const w = 100;
  const h = 28;
  const pad = 3;
  const min = Math.min(...safe);
  const max = Math.max(...safe);
  const span = max - min;

  const pts = safe.map((v, idx) => {
    const x = safe.length === 1 ? w / 2 : pad + (idx / (safe.length - 1)) * (w - 2 * pad);
    const y = span > 0 ? h - pad - ((v - min) / span) * (h - 2 * pad) : h / 2;
    return [Number(x.toFixed(1)), Number(y.toFixed(1))];
  });

  const last = pts[pts.length - 1];
  const poly = pts.length >= 2
    ? `<polyline fill="none" stroke="${esc(color)}" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" points="${pts.map((p) => p.join(',')).join(' ')}"/>`
    : '';

  return `<svg viewBox="0 0 100 28" role="img" aria-label="${esc(label)}">${poly}<circle cx="${last[0]}" cy="${last[1]}" r="2.3" fill="${esc(color)}"/></svg>`;
}

export function renderSparkline(el, values, opts = {}) {
  if (!el) return;
  el.innerHTML = buildSparklineSvg(values, opts);
}
