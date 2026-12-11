# Changelog — Nexus Quant FP&A Suite (`nexus/`)

## [Fase 5] — 2026-12-11 — Documentación Integral, Metodología, Diccionario de Datos y Capturas (`feature/nexus-phase-5`)

### Documentación Técnica y Metodológica
- **Especificación matemática (`nexus/docs/METHODOLOGY.md`):** formalización completa de las ecuaciones implementadas en Fases 1–4 y su correspondencia sección por sección con [`Dashboard.html`](../Dashboard.html) (`§1–§3`): Mulberry32 + Box-Muller, calendario fiscal WMT (`Feb–Ene`), PVM 3 factores y puente EBITDA de 7 barras, Holt-Winters (`add`/`mul`/lineal) con Nelder-Mead AIC, backtest (`MAPE`/`sMAPE`/`MASE`), bootstrap de residuos, `2×12` MA, `Z-MAD`/`IQR`/`GESD`, correlación 6×6 y MCO con diagnósticos (DW, Breusch-Pagan, Jarque-Bera, Cook), elasticidad isoelástica, cópula Cholesky + LHS, DCF/CCC/DuPont y puntaje de Calidad de Datos `0–100`.
- **Diccionario de datos (`nexus/docs/DATA_DICTIONARY.md`):** documentación de las 36 columnas de `wmt-param-v2`, estructura columnar (`Float64Array`/`Uint32Array`/`Uint8Array`), manifiesto e integridad SHA-256, los 9 slots de mapeo e imputación `costSplit` del importador CSV/JSON, los 35 parámetros de estado compartible por URL, `nexus.scenario.v1` y claves `localStorage`.
- **Guía de contribución (`nexus/CONTRIBUTING.md`) y portal (`nexus/README.md`):** principios arquitectónicos sin build obligatorio, flujo con fixtures Python (`make_fixtures.py`), presupuestos `budgets.json`, workflows CI/CD y galería integrada de capturas.

### Capturas Reproducibles y Verificación Automatizada Documental
- **Generador reproducible de capturas (`nexus/tools/capture-screenshots.mjs`, `npm run docs:screenshots`):** captura automatizada con Playwright de los 5 módulos en tema oscuro (incluyendo el Panel de Calidad de Datos tras importar `walmart_wmt.json`) y la vista responsive móvil (`390×844`) en Modo Claro dentro de `nexus/docs/screenshots/` (`0` errores de consola).
- **Integridad de enlaces Markdown y pruebas (`nexus/tools/check-links.mjs`, `nexus/tests/unit/phase5-docs.test.mjs`):** verificación automática de todos los enlaces e imágenes locales en la documentación (`README.md`, `CONTRIBUTING.md`, `CHANGELOG.md`, `docs/*.md`), presencia de las 36 columnas del esquema y los 9 slots de mapeo en el diccionario, y documentación completa de los scripts `npm`.

### Verificación Integral (Fase 5)
- **Lint (`npm run lint`):** `124` archivos JS/MJS, `FinancialDashboard.htm` y `2` workflows CI verificados sin errores.
- **Enlaces, Docs y SRI (`npm run check:links`):** `25` URLs HTML/meta, `13` IDs DOM/ARIA, `2` assets CSS, `114` enlaces/imágenes Markdown y hash SHA-384 de ECharts `5.6.0` verificados.
- **Datos (`npm run data:validate`):** `3 / 3` snapshots JSON (`2,592/2,592` filas c/u) con esquema, SHA-256 y reconciliación OK.
- **Pruebas unitarias (`npm test`):** `47 / 47` aprobadas (incluyendo `phase5-docs.test.mjs`), **97.91% de cobertura de líneas**.
- **Suite E2E (`npm run e2e`):** `16 / 16` aprobadas (`a11y`, `10× layout`, `perf`, `phase2`, `phase3`, `phase4`, `smoke` con `19` canvas), filtro 100k filas (`p50 = 4.90 ms`, `p95 = 13.10 ms`, `max = 14.60 ms`), Monte Carlo `2,000` (`9.20 ms`) y `10,000` (`26.4 ms`, `20` eventos de progreso, `longTasks = []`).
- **Lighthouse móvil (`phase5`, `nexus/reports/lighthouse-phase5.json`):** **Performance `93`, Accessibility `100`, Best Practices `100`, SEO `100`**, `FCP: 1.9 s`, `LCP: 2.7 s`, `TBT: 50 ms` (`52 ms`), `CLS: 0.078`, `SI: 1.9 s`, transferencia inicial `266 KB` (`Lighthouse budget assertions PASSED`).

---

## [Fase 4] — 2026-12-11 — Automatización CI/CD, Esquemas JSON y Calidad de Datos (`feature/nexus-phase-4`)

### Esquemas JSON Draft 2020-12 y Snapshots Paramétricos Verificados
- **Validador y reconciliador (`nexus/src/data/schema.js`):** implementación pura sin dependencias de `validateJsonSchema` (Draft 2020-12) y `validateDatasetSnapshot`, verificando bandera `simulated === true`, conteo exacto de filas, calendario fiscal WMT (`feb–ene`) e identidades contables (`revReal - cogsReal - opexReal = ebitdaReal` y `ebitdaReal - taxCapex = fcfReal` dentro de `1e-4`).
- **Esquemas y generación determinista (`nexus/data/*.schema.json`, `nexus/tools/generate-data.mjs`, `nexus/tools/validate-data.mjs`):** materialización y validación SHA-256 de `nexus/data/walmart_wmt.json`, `retail_club.json`, `retail_omni.json` (`2,592` filas cada uno) y `manifest.json`, con soporte CLI `--seed`, `--date` y `--update-version`.

### Motor de Calidad de Datos, Reconciliación EBITDA y Panel UI (`#importReport`)
- **Motor analítico (`nexus/src/import/quality.js`, `nexus/src/import/mapper.js`, `nexus/src/workers/*`):** inferencia automática de tipos (`date_ym`, `numeric`, `categorical`, `empty`), detección `O(N)` de atípicos Z-MAD (`> 3.5`), IQR (`1.5× IQR`) y valores negativos sobre `Float64Array`, puntaje compuesto `0–100` (`Completitud 35` + `Esquema 20` + `Unicidad/Atípicos 20` + `Reconciliación 25`), soporte opcional de `OPEX` y `EBITDA` reportado con tolerancia configurable (`±0.5%` / `±$1`), preservación del grano `segment` cuando existe en el archivo e importación directa de snapshots JSON `{ rows: [...] }`.
- **Panel "Calidad de datos" sin alterar la visual inicial (`nexus/src/ui/views/explorer.js`, `nexus/src/ui/chrome.js`, `nexus/src/core/i18n-en.js`, `css/nexus-analytics-suite.css`, `FinancialDashboard.htm`):** barra de calidad e indicadores dentro de `#importReport` al importar archivos locales en Módulo 5 (`?v=20261211e`), más pie de página `#nxFooter` dinámico (`custom-import-v1` para cargas locales y `wmt-param-v2` / `DATA_UPDATED_AT` / semilla para datos paramétricos).

### Automatización CI/CD y Presupuestos Lighthouse
- **CLI de calidad (`nexus/tools/lint.mjs`, `nexus/tools/check-links.mjs`, `nexus/tools/lighthouse-run.mjs`, `nexus/budgets.json`, `nexus/package.json`):** nuevos scripts `lint`, `check:links` (enlaces HTML/meta/JSON-LD, IDs DOM/ARIA, assets CSS y hash SRI SHA-384 real de ECharts 5.6.0), `data:generate`, `data:validate` y `lighthouse:ci` (`--serve --assert`).
- **GitHub Actions (`.github/workflows/nexus-ci.yml`, `.github/workflows/nexus-data-refresh.yml`):** workflow `Nexus_Quant_CI_Quality_Gate` para validación en `push`/`pull_request` (lint, enlaces/SRI, esquemas, unitarias, E2E y Lighthouse CI previo al gate de Pages) y workflow programado semanal `Nexus_Parametric_Data_Refresh` (`cron: '15 6 * * 1'`) sin interferir con `run_bot.yml`.

### Verificación Integral (Fase 4)
- **Lint (`npm run lint`):** `122` archivos JS/MJS, `FinancialDashboard.htm` y `2` workflows CI verificados sin errores.
- **Enlaces y SRI (`npm run check:links`):** `25` URLs HTML/meta, `13` IDs DOM/ARIA, `2` assets CSS y hash SHA-384 de ECharts 5.6.0 verificados.
- **Datos (`npm run data:validate`):** `3 / 3` snapshots JSON (`2,592/2,592` filas c/u) con esquema, SHA-256 y reconciliación OK.
- **Pruebas unitarias (`npm test`):** `44 / 44` aprobadas (incluyendo `phase4-quality-schema.test.mjs`), **97.91% de cobertura de líneas**.
- **Suite E2E (`npm run e2e`):** `16 / 16` aprobadas (`a11y`, `10× layout`, `perf`, `phase2`, `phase3`, `phase4`, `smoke` con `19` canvas), filtro 100k filas (`p50 = 6.10 ms`, `p95 = 12.20 ms`, `max = 14.90 ms`), Monte Carlo `2,000` (`10.40 ms`) y `10,000` (`35.2 ms`, `20` eventos de progreso, `longTasks = []`).
- **Lighthouse móvil (`phase4`, `nexus/reports/lighthouse-phase4.json`):** **Performance `92`, Accessibility `100`, Best Practices `100`, SEO `100`**, `FCP: 2.1 s`, `LCP: 3.0 s`, `TBT: 50 ms` (`46 ms`), `CLS: 0.078`, `SI: 2.1 s`, transferencia inicial `266 KB` (`Lighthouse budget assertions PASSED`).

## [Fase 3.1] — 2026-12-11 — Botonera y solapamientos (`feature/nexus-phase-3`)

### Cabecera, Botonera Agrupada y Barra de Filtros
- **Cabecera de dos filas (`FinancialDashboard.htm`, `css/nexus-analytics-suite.css`, `nexus/src/core/i18n-en.js`, `nexus/src/main.js`):** reestructuración de `.nx-topbar` en `.nx-topbar-row` (marca + barra `role="toolbar"` agrupada en controles de vista, enlace compartido y exportaciones con botones de `34 px` mínimos) y `<nav class="nx-tabs">` en una sola fila desplazable horizontalmente.
- **Responsividad en botonera:** ocultamiento visual accesible (`clip`) de `.nx-btn-label` en botones secundarios a `<= 1180 px` (dejando visible `#btnRandomSeed`) y fusión limpia en `@media (max-width: 720px)` ocultando también la etiqueta de `#btnRandomSeed` y manteniendo `.nx-tab` en `flex: 0 0 auto`.
- **Corrección global `[hidden]` y subtítulo sin saltos CLS:** regla `[hidden] { display: none !important; }` para suprimir círculos vacíos en `.nx-tab-badge[hidden]`; fijación de `.nx-brand-badge` (`flex: 0 0 34px`), punto `.nx-pulse` en línea y `.nx-brand-sub` con `var(--font-sans)` para eliminar el salto tipográfico móvil (`CLS`: `0.233` -> `0.078`).
- **Selectores y semilla (`css/nexus-analytics-suite.css`, `nexus/src/ui/chrome.js`, `nexus/src/main.js`):** rejilla autoajustable `repeat(auto-fit, minmax(195px, 1fr))` en `.nx-slicer-controls` con `.nx-field-wide` (`span 2`, `1 / -1` en `<= 560 px`), truncamiento con puntos suspensivos y `title` actualizado dinámicamente en selectores vía `syncSelectTitles()`, más `.nx-seed-row` flexible para evitar el recorte de `#btnApplySeed` (`Aplicar`).
- **Corrección en selector de umbral Z-MAD (`nexus/src/main.js`):** formateo `Number(st.lab.zThresh).toFixed(1)` en `syncAllControlsFromState` para empatar `"3.0"` con `<option value="3.0">` en `#labZThresh`.

### Eliminación de Solapamientos en Gráficos ECharts y Auditoría de Layout
- **Gráficos (`nexus/src/charts/options/`):** leyendas `type: 'scroll'` en los gráficos multi-serie/categoría; `hideOverlap: true` y `splitNumber: 4` en ejes numéricos y categóricos; marcadores Z-MAD circulares discretos sin texto y etiquetas fiscales en `position: 'insideEndTop'` en `trend.js`; leyenda superior y dona centrada en `regions.js`; formato compacto sin asteriscos `< 600 px` en `corr.js`; mayor margen superior (`grid.top` `54–56 px` / `36 px`) en `reg.js`, `qq.js`, `mcConv.js`, `spider.js` y `bubble.js`; `labelLayout: { hideOverlap: true }` en `waterfall.js` y `units.js`; y separación vertical (`P10` en `insideStartTop` / `P90` en `insideEndTop`) en `mcHist.js` y `mcCdf.js`.
- **Auditoría automatizada (`nexus/tests/e2e/layout.spec.mjs`):** nueva prueba E2E sobre 5 resoluciones (`1440×900`, `1280×800`, `1024×768`, `768×1024`, `390×844`) × 2 temas (`dark`, `light`) × 5 pestañas verificando ausencia de solapamientos, desbordamiento horizontal, badges ocultos visibles, recorte de texto, selectores en blanco, ancho de texto en `<select>` de escritorio, atributo `title` en móvil y cero errores en consola.

### Verificación (Fase 3.1)
- **Pruebas unitarias (`npm test`):** `40 / 40` aprobadas, **98.30% de cobertura de líneas**.
- **Suite E2E (`npm run e2e`):** `15 / 15` aprobadas (`a11y`, `10× layout`, `perf`, `phase2`, `phase3`, `smoke`), incluyendo filtro 100k filas (`p50 = 6.10 ms`, `p95 = 20.60 ms`, `max = 23.60 ms`), Monte Carlo `2,000` iteraciones (`10.40 ms`) y `10,000` iteraciones (`26.5 ms`, `20` eventos de progreso, `longTasks = []`). (Una ejecución previa al ajuste final de `.nx-brand-sub` pasó `14/15` con 3 `longTasks` `[53, 61, 162 ms]` en `perf.spec.mjs`, y pasó `1/1` sin `longTasks` al re-ejecutar `perf.spec.mjs`.)
- **Lighthouse móvil (`phase3b`):** **Performance 97**, **Accessibility 100**, **Best Practices 100**, **SEO 100** (`FCP 1.4 s`, `LCP 1.8 s`, `TBT 120 ms`, `CLS 0.078`, `SI 1.4 s`).

## [Fase 3] — 2026-12-11 (`feature/nexus-phase-3`)

### Sistema de Diseño, Temas, Daltonismo e Internacionalización (ES / EN)
- Refactorización de tokens de diseño en [`css/nexus-analytics-suite.css`](../css/nexus-analytics-suite.css) (`NEXUS_VERSION = "phase-3-v20261211c"`): tokens de espaciado, radios, elevación y tipografía (`>= 12 px`), objetivos táctiles `>= 28 px`, contorno `:focus-visible`, soporte `prefers-reduced-motion` y contraste WCAG 2.2 AA en paneles y badges tanto en modo oscuro como claro.
- Ciclo de temas **Oscuro (`dark`) / Claro (`light`) / Auto (`auto`)** sincronizado con `matchMedia('(prefers-color-scheme: dark)')`, conmutador de paleta **Okabe-Ito** para daltonismo (`html[data-palette="cvd"]` + patrones `aria.decal` en ECharts) y preferencias persistentes (`nexus.prefs.v1`) configurables en `#dlgPrefs`.
- Internacionalización cliente **ES / EN** (`nexus/src/core/i18n.js`, `i18n-en.js`) mediante `t()` y `data-i18n` / `data-i18n-attr`, junto con formateadores cacheados sobre `Intl.NumberFormat` (`es-MX` / `en-US`, conservando sufijo compacto `K` en mayúscula) en texto, cálculos, worker y los 19 gráficos.

### Estado Compartible por URL, Vistas Guardadas e Indicadores de Pestaña
- Serialización bidireccional del estado en hash URL (`nexus/src/core/urlState.js`) sin necesidad de backend y con precedencia estricta `defaults < prefs < hash < ?seed=` (sin incluir `seed` dentro del hash), botón `#btnShareLink` y CRUD local de hasta 12 **Vistas Guardadas** (`nexus.views.v1`).
- Contadores dinámicos de filtros/ajustes activos por módulo en `.nx-tab-badge` (`nexus/src/core/activeSettings.js`), chips de filtro removibles con un clic y sincronización inmediata en cambios discretos (con debounce `150 ms` en sliders/búsqueda).

### KPI Cards, Render Perezoso, Interactividad BI y Accesibilidad (WCAG 2.2 AA)
- Enriquecimiento de las 6 tarjetas KPI globales (`nexus/src/calc/kpiCards.js`, `nexus/src/ui/sparkline.js`) con **sparklines SVG**, deltas frente al período previo y presupuesto, e indicador **semáforo** con icono + etiqueta localizada y umbrales editables.
- Render perezoso de gráficos ECharts (`nexus/src/charts/registry.js`) mediante `IntersectionObserver` (`rootMargin: '200px'`) y método `flush()`, filtrado cruzado bidireccional desde burbujas/barras/pastel, `dataZoom` (slider + inside), selección `brush` en tendencia con resumen (`#trendBrushSummary`), marcadores de inicio fiscal (`FY2024`–`FY2026`) y atípicos Z-MAD.
- **Drill-Through** virtualizado a registros subyacentes (`#drillDrawer` + exportación CSV), profundización jerárquica en la tabla dinámica con migas de navegación (`#pivotCrumbs`), tablas de datos alternativas por gráfico (`nexus/src/charts/a11yTable.js`, `nexus/src/ui/chartTools.js`) y descarga PNG `2×` por gráfico.
- Pestañas ARIA (`tablist` / `tab` / `tabpanel` con navegación por flechas, `Home`/`End`), atajos de teclado (`Alt+1..5`, `Alt+R`, `Alt+T`, `Alt+L`, `Alt+S`, `?` en `#dlgShortcuts`, `Esc`), encabezados de tabla desplazables con foco de teclado (`tabindex="0"`), estados de carga (`aria-busy`), vacío (`#emptyState`) y error recuperable con reintento (`nexus/src/ui/states.js`).

### Exportaciones Nativas y Diseño Móvil
- Generador determinista **OOXML XLSX** (`nexus/src/export/xlsx.js`) en ZIP STORE con CRC32 propio y fecha DOS `1980-01-01` (cero dependencias externas), exportaciones **CSV / XLSX por vista** (`nexus/src/export/viewData.js`), importación/exportación de **escenarios en JSON** (`nexus/src/core/scenarioJson.js`) e impresión PDF paginada (`@media print` A4 horizontal con cambio automático a tema claro y encabezado `.nx-print-header`).
- Layout móvil-primero sin desbordamiento horizontal a `390×844` mediante pistas `minmax(0, 1fr)`, `min-width: 0` y primera columna fija en tablas.

### Verificación y Métricas Medidas (Fase 3)
- **Pruebas unitarias (`npm test`):** `40 / 40` aprobadas (incluyendo `palette-wp1`, `i18n`, `wp3-state`, `kpi-cards-wp4`, `a11y-table` y `export-wp7`), con **98.30% de cobertura de líneas** en `nexus/src/{core,data,calc,import,export}` y `nexus/src/charts/a11yTable.js`.
- **Pruebas E2E & `axe-core` (`npm run e2e`):** `5 / 5` especificaciones aprobadas (`a11y`, `perf`, `phase2`, `phase3`, `smoke`): `0` violaciones `serious`/`critical` en `axe-core` en los 5 módulos tanto en modo oscuro como claro, `19` `<canvas>` activos, `0` errores de consola/página, filtro `100,000` filas en **`p50 = 5.40 ms`**, **`p95 = 13.60 ms`** (`max = 17.30 ms`), `MC 2,000 = 9.10 ms`, `MC 10,000 = 28.0 ms` (`0` long tasks `> 50 ms`) y `0 px` de desbordamiento en `390×844`.
- **Lighthouse móvil (`phase3`, v12.8.2):**
  - Performance: **`97`** (`FCP 1.7 s`, `LCP 2.4 s`, `TBT 50 ms`, `CLS 0.024`, `SI 1.7 s`).
  - Accessibility: **`100`** (sube desde `92`).
  - Best Practices: **`100`** (sube desde `96`).
  - SEO: **`100`**.

---

## [Fase 2] — 2026-12-11 (`feature/nexus-phase-2`)

### Calendario Fiscal, PVM y Comparativas
- Corrección de esquema a `DATA_SCHEMA_VERSION = "wmt-param-v2"` (`NEXUS_VERSION = "phase-2-v20261211b"`): 36 meses continuos de febrero de 2023 a enero de 2026 (`FY2024`–`FY2026`) respetando el cierre fiscal de Walmart al 31 de enero (`FY = añoCalendario + 1` para feb–dic), además de un selector `#selCalendar` para alternar entre vista fiscal (`Feb–Ene`) y año calendario (`Ene–Dic`) y rotulación explícita de granularidad mensual simulada.
- Descomposición **PVM de 3 factores** (Volumen $\Delta Q$, Mix de unidades y Tarifa neta $\Delta P$) exacta sobre ingresos y puente de variación de **EBITDA en 7 barras** basado en margen de contribución por unidad (`nexus/src/calc/variance.js`), sustituyendo el factor heurístico de Fase 1.
- Comparativas temporales (`nexus/src/calc/periods.js`) en tablas cruzadas (`Mes`, `MoM %`, `YoY %`, `QTD`, `YTD`, `LTM`, `Ppto YTD`, `Forecast YTD Holt-Winters` fuera de muestra y `Real vs Ppto`), ejecutadas asíncronamente en el Web Worker (`RUN_COMPARATIVES`) fuera de la ruta síncrona de filtros.

### Pronóstico, Backtest, Anomalías y Diagnóstico MCO
- Reescritura del módulo Holt-Winters según Hyndman & Athanasopoulos (FPP) con optimización Nelder-Mead por SSE y selección automática por AIC (`auto`, `add`, `mul`), líneas base (`Naive`, `Seasonal Naive m=12`, `MA3`), backtest de origen móvil (`MAPE`, `sMAPE`, `MASE`), intervalos predictivos por bootstrap de residuos (`bootSeed = 20261211`) y descomposición clásica `2×12` MA con extrapolación lineal (`nexus/src/calc/forecast/*`).
  - *Nota técnica documentada (`statsmodels 0.14.0`):* se verificó que `ExponentialSmoothing.forecast(12)` presenta un desfase de índice en `h = 12` (`season[-13]` en lugar de `season[-1]`), mientras coincide a `< 1e-6` para `h = 1..11` y `fittedvalues`. La implementación en JS sigue la recursión estándar de FPP y se valida mediante `fixedForecastTextbook12` en `nexus/tools/fixtures/make_fixtures.py`.
- Eliminación del piso artificial de `0.02` en `Z-MAD`; comparación paralela con **IQR** y **GESD** (`statsmodels`/`scipy`), más explicación automática de drivers por unidad y región (`nexus/src/calc/anomalies.js`).
- Regresión MCO simple (`EBITDA ~ Ingresos`) y multivariante (`EBITDA ~ Q + Tarifa + Mkt`) con errores estándar, estadísticos $t$, p-valores, IC 95%, $R^2$ ajustado, **Durbin-Watson**, **Breusch-Pagan**, **Jarque-Bera**, distancia de **Cook**, Q-Q plot, matriz de correlación con significancia (`*`/`**`/`***`) y advertencias automáticas (`nexus/src/calc/stats/ols.js`).

### Monte Carlo Correlado, Sensibilidad, DCF, Liquidez, DuPont e Insights
- Elasticidad constante en escenarios (`qMult = max(0.2, (1 + dQ) * max(0.2, 1 + dP)^ε)`), gráfico Spider ±20%, mapa de calor 9×9 ($\Delta P \times \Delta Q$), punto de equilibrio y apalancamiento operativo **DOL**, más guardado/comparación local de hasta 8 escenarios (`nexus.scenarios.v1`).
- Simulación estocástica con cópula gaussiana por factorización de **Cholesky** (`base`, `indep`, `stress`), muestreo **Monte Carlo** y **Latin Hypercube (LHS)**, marginales configurables (`Normal truncada ±3σ`, `Lognormal`, `Triangular`), FDA acumulada (CDF) y diagnóstico de convergencia (`relHalfWidthPct < 0.5%`). Por el apalancamiento del margen EBITDA (~10% de ingresos), `N = 2,000` arroja un semiancho IC 95% cercano a `±1.8%` (marcado honestamente como *"No convergido (<0,5%) — aumente iteraciones"* hasta ampliar a iteraciones mayores).
- Valoración **DCF 5 años + Valor Terminal Gordon** (`g∞ < WACC`), días de Capital de Trabajo (`DSO`, `DIO`, `DPO`, `CCC` + comparativa 12M previos) y descomposición **DuPont ROE** en 3 factores (`nexus/src/calc/{valuation,liquidity,dupont}.js`).
- Importador CSV/JSON transparente (`nexus/src/import/{numbers,mapper}.js`) con soporte decimal multi-idioma (`1.234,56`, `1,234.56`, paréntesis negativos, signo menos Unicode), exclusión sin imputación silenciosa de fechas o ingresos inválidos, reparto configurable `costSplit` (58% por defecto) y reporte `#importReport`.
- Motor de **Insights deterministas trazables** (`nexus/src/calc/insights.js`) que entrega 3 a 5 hallazgos verificables por módulo.
- Ampliación de **11 a 19 gráficos ECharts Canvas**, consolidando las 5 pestañas en [`FinancialDashboard.htm`](../FinancialDashboard.htm).

### Verificación y Métricas Medidas (Fase 2)
- **Pruebas unitarias (`npm test`):** `30 / 30` aprobadas contra fixtures offline generados con Python (`numpy`, `scipy`, `statsmodels 0.14.0`), con **98.03% de cobertura de líneas** en `nexus/src/{core,data,calc,import}`.
- **Pruebas E2E Playwright (`npm run e2e`):** `perf.spec.mjs`, `phase2.spec.mjs` y `smoke.spec.mjs` aprobadas (`19` `<canvas>` activos, `0` errores de consola/página, filtro en `100,000` filas con **`p50 = 3.30 ms`**, **`p95 = 11.30 ms`** (`max = 11.60 ms`), `MC 2,000 = 7.00 ms`, `MC 10,000 = 25.8 ms` con `20` eventos de progreso y `0` long tasks `> 50 ms`).
- **Lighthouse móvil (`phase2` vs `phase1` vs `baseline-legacy`):**
  - Performance: `38` → `89` → **`88`** (`FCP 1.3 s`, `LCP 1.8 s`, `TBT 460 ms`, `CLS 0.037`, `SI 1.9 s`).
  - Accessibility: `91` → `92` → **`92`**.
  - Best Practices: `96` → `96` → **`96`**.
  - SEO: `92` → `100` → **`100`**.

---

## [Fase 1] — 2026-12-11 (`feature/nexus-phase-1`)

### Arquitectura y Modularización
- Separación del monolito anterior en módulos ES nativos sin build obligatorio bajo `nexus/src/{core,data,calc,import,workers,charts,ui}` manteniendo compatibilidad estricta con [`FinancialDashboard.htm`](../FinancialDashboard.htm).
- Estado centralizado con suscripciones (`nexus/src/core/store.js`), puente de depuración/sincronización `window.__NEXUS__` con `whenIdle()`, delegación de eventos y carga perezosa por pestaña activa.
- Conservación íntegra de los 5 módulos analíticos, metas SEO/Open Graph/JSON-LD, canonical URL, botones de exportación (`#btnExportCsv`, `#btnExportCsv2`, `#btnDownloadTemplate`), impresión PDF (`#btnPrint`) y comportamiento embebido en `Dashboard.html` (`#btnBackToPost`).

### Gráficos Canvas, Fuentes y Analítica Diferida
- Migración de los 11 gráficos a **ECharts `5.6.0`** alojado localmente en `site_libs/echarts-5.6.0/echarts.min.js` con SRI (`sha384-pPi0zxBAoDu6+JXW/C68UZLvBUUtU+7zonhif43rqj7pxsGyqyqzcian2Rj37Rss`), renderizado sobre `<canvas>`, cargado de forma diferida tras la pintura inicial de KPIs. `site_libs/plotly-main-1.52.2/` permanece intacto para otras páginas.
- Tipografías variables *Plus Jakarta Sans* y *JetBrains Mono* auto-hospedadas en `fonts/nexus/` y cargadas mediante `css/nexus-fonts.css`.
- Google Analytics 4 (`G-9M6MYPFL3M`) diferido hasta la primera interacción del usuario (`pointerdown`, `keydown`, `touchstart`, `scroll`).

### Rendimiento, Almacenamiento Columnar y Web Workers
- Almacenamiento columnar en `TypedArray` (`Float64Array`, `Uint32Array`, `Uint8Array`) con diccionarios de categorías, caché `WeakMap` de `getAllIndices`, buffer scratch sin retención de subarreglos sobredimensionados y memoización por tabla (`nexus/src/ui/memo.js`) evitando agrupaciones redundantes.
- Web Worker modular (`nexus/src/workers/compute.worker.js`) con cancelación *latest-wins* para Holt-Winters/Correlación/MCO, simulación Monte Carlo (2,000 y 10,000 iteraciones con barra `#mcProgress` y semilla configurable `#inpMcSeed`), tabla dinámica pivote y parser CSV RFC-4180 en streaming (`nexus/src/import/csv-parse.js`) sin los límites heredados de 2 MB y 15,000 filas.
- Tabla virtualizada (`nexus/src/ui/vtable.js`) activada automáticamente en pivotes con más de 200 filas.
- Etiqueta visible de transparencia (`#dataTransparencyTag`), selector de semilla del dataset (`#inpSeed` sincronizado con `?seed=`) y pie de página con versión de datos (`wmt-param-v1`), fecha (`2026-12-11`) y semilla.
