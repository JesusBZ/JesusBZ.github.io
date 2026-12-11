# Nexus Quant: Arquitectura Modular de Analítica Financiera y FP&A

Suite de analítica financiera interactiva en el cliente para [`FinancialDashboard.htm`](../FinancialDashboard.htm), construida con módulos ES nativos (sin paso de compilación obligatorio), almacenamiento columnar tipado, Web Workers para cómputo pesado y gráficos Canvas mediante ECharts 5.6.0 local.

## Decisiones de Arquitectura (Fase 1)

- **Motor gráfico (Q1):** ECharts `5.6.0` alojado localmente en `site_libs/echarts-5.6.0/echarts.min.js` con integridad SRI (`sha384-pPi0zxBAoDu6+JXW/C68UZLvBUUtU+7zonhif43rqj7pxsGyqyqzcian2Rj37Rss`), renderizado sobre `<canvas>`, cargado de forma diferida tras la pintura inicial de KPIs. Los 11 gráficos fueron migrados desde Plotly (`site_libs/plotly-main-1.52.2/` se conserva intacto para compatibilidad con otras páginas del sitio).
- **Publicación y CI (Q2):** Trabajo aislado en rama `feature/nexus-phase-1` mediante Pull Request hacia `master` para GitHub Pages.
- **Privacidad, GA4 y tipografías (Q3):** Google Analytics 4 (`G-9M6MYPFL3M`) se inicializa únicamente después de la primera interacción del usuario (`pointerdown`, `keydown`, `touchstart`, `scroll`) y jamás recibe registros ni métricas de archivos CSV/JSON importados. Tipografías variables *Plus Jakarta Sans* y *JetBrains Mono* auto-hospedadas en `fonts/nexus/`.
- **Datos y reproducibilidad (Q4):** Modelo paramétrico semillado (`DEFAULT_SEED = 20261121`, `DEFAULT_MC_SEED = 987654`) con rotulación visible de datos simulados, selector de semilla sincronizado con `?seed=` y pie con versión de esquema (`wmt-param-v1`). Las mejoras estadísticas y el ajuste de calendario fiscal WMT corresponden a la Fase 2.

## Estructura de Directorios

```text
nexus/
├── src/
│   ├── core/          # RNG Mulberry32/Box-Muller, formato, store reactivo, debounce/throttle, GA4 diferido
│   ├── data/          # Metadatos paramétricos, generador WMT y tabla columnar en TypedArrays
│   ├── calc/          # Estadística (Z-MAD, Pearson, MCO), KPIs, cascada P&G, Holt-Winters, What-If/Monte Carlo, pivote
│   ├── import/        # Parser RFC-4180 en streaming + mapeador columnar sin tope de filas ni 2 MB
│   ├── workers/       # compute.worker.js y cliente con cancelación latest-wins y reporte de progreso
│   ├── charts/        # Cargador SRI diferido, paleta dual tema, ResizeObserver y 11 opciones ECharts
│   ├── ui/            # Toasts, tabla virtualizada (>200 filas), chrome/KPIs y 5 vistas por pestaña
│   └── main.js        # Orquestador principal y puente window.__NEXUS__
├── tools/             # Servidor estático local, generador de fixtures Python, capturador legacy, Lighthouse, CSV 100k
├── tests/
│   ├── fixtures/      # Snapshots UI legacy y fixtures matemáticos offline (Python numpy/scipy)
│   ├── unit/          # Pruebas unitarias nativas (node --test) con cobertura >= 90%
│   └── e2e/           # Paridad exacta, humo, descargas, iframe y presupuesto de rendimiento (100k filas)
└── reports/           # Reportes JSON de Lighthouse móvil (baseline vs fases)
```

## Comandos

Ejecutar desde `nexus/`:

```bash
# Pruebas unitarias y verificación de cobertura >= 90%
npm test

# Pruebas E2E (genera nexus/.tmp/big_100k.csv y ejecuta Playwright en Chromium)
npm run e2e

# Servidor estático local en http://127.0.0.1:4173
npm run serve

# Auditoría Lighthouse móvil
node tools/lighthouse-run.mjs --label phase1
```
