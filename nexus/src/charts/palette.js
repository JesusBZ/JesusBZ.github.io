export function getPalette(theme = 'dark') {
  const isLight = theme === 'light';
  return {
    isLight,
    paper: isLight ? '#ffffff' : '#102342',
    plot: isLight ? '#ffffff' : '#0B1B33',
    card: isLight ? '#f1f5f9' : '#163259',
    text: isLight ? '#102342' : '#FFFFFF',
    sub: isLight ? '#334155' : '#cbd5e1',
    muted: isLight ? '#64748b' : '#94a3b8',
    grid: isLight ? 'rgba(100,116,139,0.18)' : 'rgba(148,163,184,0.16)',
    gold: isLight ? '#9a7432' : '#B8955A',
    goldBright: '#B8955A',
    sky: isLight ? '#0284c7' : '#38bdf8',
    emerald: isLight ? '#059669' : '#10b981',
    rose: isLight ? '#e11d48' : '#f43f5e',
    indigo: isLight ? '#4f46e5' : '#818cf8',
    teal: isLight ? '#0d9488' : '#2dd4bf',
    cobalt: isLight ? '#2563eb' : '#60a5fa',
    fontSans: '"Plus Jakarta Sans", system-ui, -apple-system, sans-serif',
    fontMono: '"JetBrains Mono", Consolas, monospace',
    donut: isLight
      ? ['#0284c7', '#9a7432', '#059669', '#4f46e5']
      : ['#0ea5e9', '#B8955A', '#10b981', '#6366f1'],
    series: isLight
      ? ['#0284c7', '#b48228', '#059669', '#e11d48', '#4f46e5', '#0d9488', '#2563eb', '#d97706']
      : ['#38bdf8', '#B8955A', '#10b981', '#f43f5e', '#818cf8', '#2dd4bf', '#60a5fa', '#D9C29A']
  };
}
