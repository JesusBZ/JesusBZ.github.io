export const ECHARTS_SRC = 'site_libs/echarts-5.6.0/echarts.min.js';
export const ECHARTS_SRI = 'sha384-pPi0zxBAoDu6+JXW/C68UZLvBUUtU+7zonhif43rqj7pxsGyqyqzcian2Rj37Rss';

let loadingPromise = null;

export function loadECharts() {
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    return Promise.reject(new Error('ECharts requiere un entorno navegador DOM.'));
  }
  if (window.echarts) {
    return Promise.resolve(window.echarts);
  }
  if (loadingPromise) return loadingPromise;

  loadingPromise = new Promise((resolve, reject) => {
    const existing = document.querySelector(`script[src^="${ECHARTS_SRC}"]`);
    if (existing) {
      if (window.echarts) {
        resolve(window.echarts);
        return;
      }
      existing.addEventListener('load', () => resolve(window.echarts), { once: true });
      existing.addEventListener('error', () => reject(new Error('Error cargando ECharts local.')), { once: true });
      return;
    }

    const script = document.createElement('script');
    script.src = ECHARTS_SRC;
    script.integrity = ECHARTS_SRI;
    script.crossOrigin = 'anonymous';
    script.async = true;
    script.onload = () => {
      if (window.echarts) resolve(window.echarts);
      else reject(new Error('echarts global no disponible tras cargar el script.'));
    };
    script.onerror = () => reject(new Error('No se pudo cargar ECharts 5.6.0 local.'));
    document.head.appendChild(script);
  });

  return loadingPromise;
}
