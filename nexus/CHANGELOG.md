# Changelog — Nexus Quant FP&A Suite (`nexus/`)

## [Fase 1] — 2026-12-11 (`feature/nexus-phase-1`)

### Arquitectura y Modularización
- Separación del monolito anterior en módulos ES nativos sin build obligatorio bajo `nexus/src/{core,data,calc,import,workers,charts,ui}` manteniendo compatibilidad estricta con [`FinancialDashboard.htm`](../FinancialDashboard.htm).
- Estado centralizado con suscripciones (`nexus/src/core/store.js`), puente de depuración/sincronización `window.__NEXUS__` con `whenIdle()`, delegación de eventos y carga perezosa por pestaña activa.
- Conservación íntegra de los 5 módulos analíticos, metas SEO/Open Graph/JSON-LD, canonical URL, botones de exportación (`#btnExportCsv`, `#btnExportCsv2`, `#btnDownloadTemplate`), impresión PDF (`#btnPrint`) y comportamiento embebido en `Dashboard.html` (`#btnBackToPost`).

### Gráficos Canvas, Fuentes y Analítica Diferida
- Migración de los 11 gráficos a **ECharts `5.6.0`** alojado localmente en `site_libs/echarts-5.6.0/echarts.min.js` con SRI (`sha384-pPi0zxBAoDu6+JXW/C68UZLvBUUtU+7zonhif43rqj7pxsGyqyqzcian2Rj37Rss`), carga diferida y actualización incremental `{ replaceMerge: ['series'], lazyUpdate: true }`. `site_libs/plotly-main-1.52.2/` permanece intacto para otras páginas.
- Tipografías variables *Plus Jakarta Sans* y *JetBrains Mono* auto-hospedadas en `fonts/nexus/` y cargadas mediante `css/nexus-fonts.css`.
- Google Analytics 4 (`G-9M6MYPFL3M`) diferido hasta la primera interacción del usuario (`pointerdown`, `keydown`, `touchstart`, `scroll`).

### Rendimiento, Almacenamiento Columnar y Web Workers
- Almacenamiento columnar en `TypedArray` (`Float64Array`, `Uint32Array`, `Uint8Array`) con diccionarios de categorías, caché `WeakMap` de `getAllIndices`, buffer scratch sin retención de subarreglos sobredimensionados y memoización por tabla (`nexus/src/ui/memo.js`) evitando agrupaciones redundantes.
- Web Worker modular (`nexus/src/workers/compute.worker.js`) con cancelación *latest-wins* para Holt-Winters/Correlación/MCO, simulación Monte Carlo (2,000 y 10,000 iteraciones con barra `#mcProgress` y semilla configurable `#inpMcSeed`), tabla dinámica pivote y parser CSV RFC-4180 en streaming (`nexus/src/import/csv-parse.js`) sin los límites heredados de 2 MB y 15,000 filas.
- Tabla virtualizada (`nexus/src/ui/vtable.js`) activada automáticamente en pivotes con más de 200 filas.
- Etiqueta visible de transparencia (`#dataTransparencyTag`), selector de semilla del dataset (`#inpSeed` sincronizado con `?seed=`) y pie de página con versión de datos (`wmt-param-v1`), fecha (`2026-12-11`) y semilla.

### Verificación y Métricas Medidas
- **Pruebas unitarias (`npm test`):** `14 / 14` aprobadas contra fixtures independientes generados en Python (`numpy` / `scipy`), con **96.92% de cobertura de líneas** en `nexus/src/{core,data,calc,import}` (umbral mínimo: 90%).
- **Paridad E2E (`tests/e2e/parity.spec.mjs`):** paridad exacta frente a `legacy-ui-snapshot.json` en los 5 escenarios (`default`, `year_2025`, `quarter_Q4`, `unit_grocery`, `region_us`) y las 5 pestañas (`pnl`, `analytics`, `whatifDefault` incluyendo VaR `$97.05M` / CVaR `$47.26M` / Prob `41.4%`, `whatifBullPreset` y `explorer`) en 2.4 s con 0 errores de consola o página.
- **Pruebas de humo (`tests/e2e/smoke.spec.mjs`):** 11 contenedores `<canvas>` renderizados (`width > 0`), 0 peticiones externas antes de interacción (GA4 diferido comprobado tras clic), descargas CSV/plantilla válidas, reproducibilidad vía `?seed=123` y ocultación en `<iframe>` en 5.0 s.
- **Presupuesto de rendimiento (`tests/e2e/perf.spec.mjs`):**
  - Importación de 100,000 filas CSV y 20 alternancias medidas de `#selRegion` tras 2 iteraciones de calentamiento descartadas: **`p50 = 3.50 ms`**, **`p95 = 12.20 ms`** (presupuesto `< 100 ms`), `max = 15.60 ms`.
  - Monte Carlo 2,000 iteraciones en Worker: **`3.10 ms`** (presupuesto `< 1000 ms`).
  - Monte Carlo 10,000 iteraciones en Worker: **`7.80 ms`**, **20 eventos de progreso** (mínimo requerido: 5) y **0 long tasks > 50 ms**.
- **Lighthouse móvil (`baseline-legacy` vs `phase1`):**
  - Performance: `38` → **`89`** (FCP `7.0 s` → `1.2 s`, LCP `7.2 s` → `1.7 s`, TBT `960 ms` → `440 ms`, SI `7.0 s` → `1.6 s`, CLS `0` → `0.051`).
  - Accessibility: `91` → **`92`**.
  - Best Practices: `96` → **`96`**.
  - SEO: `92` → **`100`**.
