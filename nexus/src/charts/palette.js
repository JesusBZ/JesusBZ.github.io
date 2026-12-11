export const OKABE_ITO = ['#E69F00', '#56B4E9', '#009E73', '#F0E442', '#0072B2', '#D55E00', '#CC79A7', '#999999'];

export function getPalette(theme = 'dark', paletteMode = 'brand') {
  const isLight = theme === 'light';
  const isCvd = paletteMode === 'cvd';

  const emerald = isCvd
    ? (isLight ? '#005a8e' : '#56B4E9')
    : (isLight ? '#047857' : '#34d399');
  const rose = isCvd
    ? (isLight ? '#a84300' : '#ff9e44')
    : (isLight ? '#be123c' : '#fb7185');

  return {
    isLight,
    isCvd,
    paper: isLight ? '#ffffff' : '#102342',
    plot: isLight ? '#ffffff' : '#0B1B33',
    card: isLight ? '#f1f5f9' : '#163259',
    text: isLight ? '#102342' : '#FFFFFF',
    sub: isLight ? '#334155' : '#cbd5e1',
    muted: isLight ? '#475569' : '#a5b4c7',
    grid: isLight ? 'rgba(100,116,139,0.18)' : 'rgba(148,163,184,0.16)',
    gold: isLight ? '#855c18' : '#B8955A',
    goldBright: '#B8955A',
    sky: isLight ? '#0369a1' : '#38bdf8',
    emerald,
    rose,
    indigo: isLight ? '#4f46e5' : '#818cf8',
    teal: isLight ? '#0d9488' : '#2dd4bf',
    cobalt: isLight ? '#2563eb' : '#60a5fa',
    fontSans: '"Plus Jakarta Sans", system-ui, -apple-system, sans-serif',
    fontMono: '"JetBrains Mono", Consolas, monospace',
    donut: isCvd
      ? OKABE_ITO.slice(0, 4)
      : (isLight
        ? ['#0369a1', '#855c18', '#047857', '#4f46e5']
        : ['#0ea5e9', '#B8955A', '#10b981', '#6366f1']),
    series: isCvd
      ? OKABE_ITO
      : (isLight
        ? ['#0369a1', '#9a7432', '#047857', '#be123c', '#4f46e5', '#0d9488', '#2563eb', '#b45309']
        : ['#38bdf8', '#B8955A', '#34d399', '#fb7185', '#818cf8', '#2dd4bf', '#60a5fa', '#D9C29A'])
  };
}
