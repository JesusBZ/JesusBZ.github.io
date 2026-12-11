# Nexus Quant — Analítica Financiera y Control Presupuestario (FP&A)

Plataforma cuantitativa de analítica financiera e inteligencia de negocios ejecutada al 100% en el navegador para [`FinancialDashboard.htm`](../FinancialDashboard.htm), alineada con el artículo metodológico [`Dashboard.html`](../Dashboard.html) (`Nexus Quant FP&A v3.0`). Construida sin paso de compilación obligatorio mediante **ES Modules nativos**, almacenamiento columnar tipado, **Web Workers**, validación por esquemas JSON, **ECharts `5.6.0` local** en `<canvas>` con integridad SRI y automatización integral de calidad.

> **Aviso de transparencia:** Los tres conjuntos incorporados (`WALMART_WMT`, `RETAIL_CLUB`, `RETAIL_OMNI`) contienen **datos paramétricos simulados con semilla determinista (`20261121`); no son cifras reportadas por Walmart Inc.** La granularidad mensual es sintética (Walmart reporta resultados trimestrales con cierre fiscal al 31 de enero). Todo archivo `.csv` o `.json` importado permanece localmente en la memoria del navegador.

---

## Mapa de Documentación (Fase 5)

| Documento | Contenido |
| --- | --- |
| [`FinancialDashboard.htm`](../FinancialDashboard.htm) | Aplicación interactiva completa (5 módulos, Dark/Light/Okabe-Ito, ES/EN) |
| [`Dashboard.html`](../Dashboard.html) | Artículo metodológico publicado (`Nexus Quant FP&A v3.0`) |
| [`docs/METHODOLOGY.md`](docs/METHODOLOGY.md) | Fórmulas exactas (PVM 3 factores, puente EBITDA 7 barras, Holt-Winters AIC, Z-MAD/IQR/GESD, MCO diagnósticos, Monte Carlo Cholesky/LHS, DCF/CCC/DuPont y Calidad 0–100) |
| [`docs/DATA_DICTIONARY.md`](docs/DATA_DICTIONARY.md) | Esquema `wmt-param-v2` (`36` columnas), manifiesto SHA-256, mapeo CSV/JSON, hash URL (`35` parámetros) y `localStorage` |
| [`CONTRIBUTING.md`](CONTRIBUTING.md) | Arquitectura, comandos, generación de fixtures Python, presupuestos (`budgets.json`) y GitHub Actions CI/CD |
| [`CHANGELOG.md`](CHANGELOG.md) | Historial detallado por fase (`Fase 1` a `Fase 5`) con resultados medidos |

---

## Galería de Capturas (5 Módulos y Vista Móvil)

Las capturas se generan de forma reproducible con `npm run docs:screenshots` ([`tools/capture-screenshots.mjs`](tools/capture-screenshots.mjs)) tras `window.__NEXUS__.registry.flush()`.

### 1. Resumen BI — KPIs con Sparklines SVG, Semáforos y Filtrado Cruzado
![Módulo 1: Resumen BI en tema oscuro con cabecera agrupada, segmentadores y tarjetas KPI con sparklines SVG](docs/screenshots/01-resumen-bi-dark.png)

### 2. Estado P&G en 4 Niveles, Puente de EBITDA (7 Barras) y Varianzas PVM
![Módulo 2: Cascada P&G hasta FCF y puente explicativo de variación EBITDA en 7 barras](docs/screenshots/02-estado-pnl-puente-dark.png)

### 3. Pronóstico Holt-Winters (AIC), Bandas Bootstrap y Anomalías Z-MAD
![Módulo 3: Serie Holt-Winters con intervalo bootstrap al 95% y marcadores de anomalía Z-MAD](docs/screenshots/03-pronostico-holt-winters-mco-dark.png)

### 4. Sensibilidad (Tornado ±10%, Spider, Heatmap), Equilibrio/DOL y Monte Carlo
![Módulo 4: Simulador de elasticidad, diagrama Tornado y métricas Monte Carlo VaR/CVaR al 95%](docs/screenshots/04-sensibilidad-monte-carlo-dark.png)

### 5. Tabla Dinámica Pareto 80/20, Importador Local y Panel de Calidad de Datos
![Módulo 5: Mapeador de columnas, Panel de Calidad de Datos 98/100 con reconciliación EBITDA 2,592/2,592 OK y tabla Pareto 80/20](docs/screenshots/05-explorador-calidad-datos-dark.png)

### 6. Diseño Responsive Móvil (`390×844`) en Modo Claro
![Vista móvil responsive de 390px en Modo Claro con barra de herramientas compacta y segmentadores sin desbordamiento](docs/screenshots/06-modo-claro-movil.png)

---

## Arquitectura y Capacidades Principales (Fases 1–5)

- **Motor gráfico y accesibilidad (`WCAG 2.2 AA`):** ECharts `5.6.0` alojado localmente en `site_libs/echarts-5.6.0/echarts.min.js` con SRI (`sha384-pPi0zxBAoDu6+JXW/C68UZLvBUUtU+7zonhif43rqj7pxsGyqyqzcian2Rj37Rss`), renderizado perezoso por `IntersectionObserver`, tabla de datos accesible por gráfico ([`a11yTable.js`](src/charts/a11yTable.js)), descarga **PNG `2×`**, temas **Oscuro / Claro / Auto** y paleta **Okabe-Ito** para daltonismo con patrones `decal`.
- **Analítica FP&A y Econometría:**
  - *Calendario y PVM:* Conmutador `#selCalendar` (`Feb–Ene` fiscal Walmart / `Ene–Dic` natural), PVM en 3 factores (Volumen, Mix, Tarifa), puente EBITDA de 7 barras y comparativas `MoM`, `YoY`, `QTD`, `YTD`, `LTM`, `Ppto YTD` y `Forecast YTD` fuera de muestra.
  - *Series Temporales y MCO:* Holt-Winters (`auto`/`add`/`mul`/lineal) optimizado con Nelder-Mead por AIC, backtest móvil (`MAPE`, `sMAPE`, `MASE`), bootstrap de residuos (`500` rutas), descomposición `2×12` MA, detección `Z-MAD` + `IQR` + `GESD` con atribución de drivers, correlación `6×6` y MCO con Durbin-Watson, Breusch-Pagan, Jarque-Bera y distancia de Cook.
  - *Riesgo y Valoración:* Cópula gaussiana por Cholesky (`indep`/`base`/`stress`), Monte Carlo y LHS, marginales `truncnorm`/`lognorm`/`triangular`, Tornado/Spider/Heatmap `9×9`, Punto de Equilibrio/DOL, DCF 5A + Valor Terminal conectado al `CCC` (`DSO + DIO - DPO`) y DuPont ROE en 3 factores.
- **Calidad de Datos, Automatización y Seguridad:**
  - Esquemas JSON Draft 2020-12 ([`dataset.schema.json`](data/dataset.schema.json), [`manifest.schema.json`](data/manifest.schema.json)) y verificación SHA-256 + identidades contables sobre `walmart_wmt.json`, `retail_club.json` y `retail_omni.json`.
  - Importador cliente `.csv` / `.json` con detección decimal automática, puntuación **`0–100`** (Completitud, Esquema, Unicidad/Atípicos y Reconciliación EBITDA) e informes explícitos en `#importReport` y pie `#nxFooter`.
  - Pipelining completo en GitHub Actions ([`nexus-ci.yml`](../.github/workflows/nexus-ci.yml) y [`nexus-data-refresh.yml`](../.github/workflows/nexus-data-refresh.yml)). GA4 (`G-9M6MYPFL3M`) diferido tras la primera interacción y aislado de cargas locales.

---

## Atajos de Teclado y Exportaciones

| Atajo | Acción |
| --- | --- |
| `Alt` + `1..5` | Cambiar entre los 5 módulos analíticos |
| `Alt` + `R` | Reiniciar filtros dimensionales |
| `Alt` + `T` | Alternar tema Oscuro / Claro / Auto |
| `Alt` + `L` | Cambiar idioma Español / Inglés (`Intl` `es-MX` / `en-US`) |
| `Alt` + `S` | Copiar enlace compartible con el estado vigente |
| `?` | Abrir guía de atajos (`#dlgShortcuts`) |
| `Esc` | Cerrar modales o panel Drill-Through (`#drillDrawer`) |
| `←` / `→` / `Home` / `End` | Navegación ARIA en la barra de pestañas |

- **Exportaciones sin dependencias externas:** CSV filtrado global (`#btnExportCsv`), plantilla CSV Retail (`#btnDownloadTemplate`), CSV del panel Drill-Through (`#btnDrillCsv`), **CSV y OOXML XLSX por vista** ([`xlsx.js`](src/export/xlsx.js)), descarga **PNG `2×`** por gráfico, escenarios **JSON** (`nexus.scenario.v1`) e impresión PDF paginada A4 horizontal.

---

## Estructura de Directorios

```text
JesusBZ.github.io/
├── FinancialDashboard.htm          # Punto de entrada interactivo de Nexus Quant
├── Dashboard.html                  # Artículo metodológico publicado (v3.0)
├── css/                            # nexus-fonts.css y nexus-analytics-suite.css
├── site_libs/echarts-5.6.0/        # Motor ECharts Canvas local (con hash SRI)
├── .github/workflows/
│   ├── nexus-ci.yml                # Quality Gate CI (lint, links, data, unit, e2e, lighthouse)
│   └── nexus-data-refresh.yml      # Regeneración semanal semillada de nexus/data/*.json
└── nexus/
    ├── src/
    │   ├── core/                   # PRNG, Intl, i18n ES/EN, prefs, urlState, vistas, escenario, store
    │   ├── data/                   # Metadatos WMT, generador fiscal v2, tabla columnar y schema.js
    │   ├── calc/
    │   │   ├── stats/              # Distribuciones, Cholesky/inversa, cuantiles tipo 7, Pearson, MCO
    │   │   ├── forecast/           # Holt-Winters FPP, Nelder-Mead, backtest, baselines, bootstrap, 2x12 MA
    │   │   ├── montecarlo/         # Cópula Cholesky, marginales y simulador MC/LHS
    │   │   └── *.js                # KPIs/cards, PVM/puente, comparativas, anomalías, sensibilidad, DCF, CCC, DuPont, insights
    │   ├── import/                 # Parser RFC-4180, parser multi-locale, mapeador y motor quality.js (0-100)
    │   ├── export/                 # Generador OOXML XLSX puro y exportadores por vista CSV/XLSX
    │   ├── workers/                # compute.worker.js y worker-client.js con progreso e inyección de fallos
    │   ├── charts/                 # Loader SRI, Okabe-Ito, registry IO perezoso, a11yTable y 19 opciones ECharts
    │   ├── ui/                     # sparkline.js, chartTools.js, states.js, toast.js, vtable.js, chrome.js y 5 vistas
    │   └── main.js                 # Orquestador principal y API de depuración window.__NEXUS__
    ├── data/                       # manifest.json, *.schema.json y 3 snapshots JSON (2,592 filas c/u)
    ├── docs/
    │   ├── METHODOLOGY.md          # Especificación matemática completa alineada a Dashboard.html
    │   ├── DATA_DICTIONARY.md      # Diccionario de 36 columnas, importador y esquema URL/storage
    │   └── screenshots/            # Capturas reproducibles en tema oscuro y móvil claro
    ├── tools/                      # serve.mjs, lint.mjs, check-links.mjs, generate/validate-data, lighthouse-run, capture-screenshots, make_fixtures.py
    ├── tests/
    │   ├── fixtures/               # Referencias verificadas offline en Python (numpy, scipy, statsmodels)
    │   ├── unit/                   # Pruebas unitarias nativas (node --test, cobertura >= 90%)
    │   └── e2e/                    # Playwright: smoke, phase2, phase3, phase4, a11y, 10× layout y perf 100k
    ├── reports/                    # Reportes JSON/HTML de Lighthouse móvil (baseline..phase5)
    ├── budgets.json                # Presupuestos de calidad para Lighthouse CI
    ├── CHANGELOG.md                # Registro detallado de cambios Fases 1–5
    ├── CONTRIBUTING.md             # Guía de desarrollo, fixtures y CI/CD
    └── package.json                # Scripts npm de verificación, datos y documentación
```

---

## Comandos Rápidos y Calidad Medida

Ejecutar desde `nexus/`:

```bash
npm run lint              # Verificación sintáctica, imports .js, CSP y workflows CI
npm run check:links       # Verificación de URLs HTML/meta/docs, IDs ARIA y hash SRI ECharts
npm run data:validate     # Esquemas JSON Draft 2020-12, SHA-256 y reconciliación contable
npm test                  # Pruebas unitarias (node --test) con cobertura >= 90%
npm run e2e               # Playwright completo (smoke, phase2-4, a11y axe-core, 10x layout, perf 100k)
npm run lighthouse:ci     # Auditoría Lighthouse móvil con validación de budgets.json
npm run docs:screenshots  # Regenera las 6 capturas en nexus/docs/screenshots/
```

Métricas recientes verificadas en la suite (ver detalles exactos en [`CHANGELOG.md`](CHANGELOG.md)):
- **Cobertura de la capa de cálculo e importación:** `97.91%` de líneas ejecutadas en `npm test` (`47 / 47` pruebas aprobadas).
- **Rendimiento en cliente:** Filtro sobre `100,000` filas (`p50 = 4.90 ms`, `p95 = 13.10 ms`, `max = 14.60 ms`); Monte Carlo `2,000` iteraciones `9.20 ms` y `10,000` iteraciones `26.4 ms` en Web Worker sin tareas bloqueantes (`longTasks = []`).
- **Auditoría Lighthouse Móvil (`phase5` / [`lighthouse-phase5.json`](reports/lighthouse-phase5.json)):** Rendimiento `93`, Accesibilidad `100`, Mejores Prácticas `100`, SEO `100`, `CLS: 0.078`, `TBT: 50 ms`, `266 KB` transferidos (`Lighthouse budget assertions PASSED`).
