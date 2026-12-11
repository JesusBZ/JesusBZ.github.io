# Nexus Quant: Arquitectura Modular de Analítica Financiera y FP&A

Suite de analítica financiera interactiva en el cliente para [`FinancialDashboard.htm`](../FinancialDashboard.htm), construida con módulos ES nativos (sin paso de compilación obligatorio), almacenamiento columnar tipado, Web Workers para cómputo pesado y 19 gráficos Canvas mediante ECharts `5.6.0` local (`phase-3-v20261211c`).

## Decisiones de Arquitectura, Analítica y UX/UI (Fases 1–3)

- **Motor gráfico y accesibilidad visual:** ECharts `5.6.0` alojado localmente en `site_libs/echarts-5.6.0/echarts.min.js` con integridad SRI (`sha384-pPi0zxBAoDu6+JXW/C68UZLvBUUtU+7zonhif43rqj7pxsGyqyqzcian2Rj37Rss`), renderizado perezoso en `<canvas>` mediante `IntersectionObserver` (`rootMargin: '200px'`), tabla de datos alternativa (`nexus/src/charts/a11yTable.js`), descarga PNG `2×`, tema **Oscuro / Claro / Auto** y paleta **Okabe-Ito** apta para daltonismo con patrones `decal`. `site_libs/plotly-main-1.52.2/` se conserva intacto para otras páginas.
- **Estado compartible, i18n y KPIs:** Internacionalización ES/EN con formato `Intl` (`es-MX` / `en-US`), preferencias persistentes (`nexus.prefs.v1`), vistas guardadas (`nexus.views.v1`), hash compartible (`defaults < prefs < hash < ?seed=`, sin persistir `seed`), tarjetas KPI con **sparkline SVG** y semáforo configurable, **Drill-Through** virtualizado (`#drillDrawer`), migas en tabla dinámica (`#pivotCrumbs`) y estados accesibles de carga, vacío y error recuperable.
- **Exportaciones e impresión:** Exportación global CSV, exportación por vista **CSV** y **OOXML XLSX** puro (`nexus/src/export/xlsx.js`), escenarios JSON (`nexus.scenario.v1`) e impresión PDF paginada A4 horizontal.
- **Calendario fiscal y datos paramétricos:** Esquema `wmt-param-v2` (febrero de 2023 – enero de 2026, 36 meses, cierre fiscal de Walmart al 31 de enero) con conmutador `#selCalendar` (`fiscal` / `calendar`) y rotulación explícita de granularidad mensual simulada (`DEFAULT_SEED = 20261121`, `DEFAULT_MC_SEED = 987654`, `DEFAULT_BOOT_SEED = 20261211`).
- **Metodología cuantitativa (Fase 2):**
  - *Varianzas PVM & Comparativas:* Descomposición PVM en 3 factores (Volumen, Mix, Tarifa), puente de EBITDA de 7 barras por margen de contribución y ventanas `MoM`, `YoY`, `QTD`, `YTD`, `LTM`, `Ppto YTD` y `Forecast YTD`.
  - *Pronóstico & Anomalías:* Holt-Winters FPP (`add`/`mul`/`auto` por AIC con Nelder-Mead), líneas base + backtest móvil (`MAPE`, `sMAPE`, `MASE`), bootstrap de residuos, descomposición `2×12` MA, y detección multi-método (`Z-MAD` sin piso, `IQR`, `GESD`) con atribución de drivers. *(Verificada compatibilidad contra `statsmodels 0.14.0`, documentando el desfase de índice de `statsmodels` en `h=12`.)*
  - *Regresión MCO & Diagnósticos:* Modelos simple y multivariante con errores estándar, $t$, p-valores, Durbin-Watson, Breusch-Pagan, Jarque-Bera, distancia de Cook, gráficos de residuos vs. ajustados y Q-Q plot, y advertencias automáticas.
  - *Monte Carlo, Sensibilidad & Valoración:* Cópula gaussiana por Cholesky (`indep`/`base`/`stress`), muestreo Monte Carlo y LHS, marginales `truncnorm ±3σ` / `lognorm` / `triangular`, elasticidad constante, Spider ±20%, Heatmap 9×9, punto de equilibrio/DOL, valoración DCF 5A + Valor Terminal (`g∞ < WACC`), Capital de Trabajo (`DSO`/`DIO`/`DPO`/`CCC`) y DuPont ROE en 3 factores. *(El umbral de convergencia `< 0.5%` marca honestamente `"No convergido"` en `N = 2,000`, donde el semiancho ronda `±1.8%` por el apalancamiento del margen EBITDA.)*
  - *Importador transparente y Motor de Insights:* Parser numérico multi-formato (`parseLocaleNumber`), reporte explícito de filas excluidas/duplicadas/campos derivados (`#importReport`) y generador determinista de 3–5 hallazgos trazables por vista (`calc/insights.js`).
- **Privacidad y GA4:** Google Analytics 4 (`G-9M6MYPFL3M`) diferido tras la primera interacción del usuario; jamás recibe datos de CSV/JSON ni del cliente.

## Atajos de Teclado y Exportaciones (Fase 3)

| Atajo | Acción |
| --- | --- |
| `Alt` + `1..5` | Cambiar entre los 5 módulos analíticos |
| `Alt` + `R` | Limpiar filtros dimensionales |
| `Alt` + `T` | Ciclar tema Oscuro / Claro / Auto |
| `Alt` + `L` | Alternar idioma Español / Inglés |
| `Alt` + `S` | Copiar enlace compartible con el estado activo |
| `?` | Abrir guía de atajos (`#dlgShortcuts`) |
| `Esc` | Cerrar diálogos o panel de detalle (`#drillDrawer`) |
| `←` / `→` / `Home` / `End` | Navegación ARIA dentro de la barra de pestañas |

- **Exportaciones disponibles:** CSV filtrado global (`#btnExportCsv`), plantilla CSV Retail (`#btnDownloadTemplate`), CSV del panel Drill-Through (`#btnDrillCsv`), **CSV y XLSX por vista** (`[data-export-view]`), descarga **PNG `2×`** por gráfico, **JSON de escenario** (`nexus.scenario.v1`) e impresión PDF paginada (`#btnPrint`).

## Estructura de Directorios

```text
nexus/
├── src/
│   ├── core/          # RNG, formato Intl, i18n ES/EN, prefs, URL hash, vistas guardadas, escenario JSON, store
│   ├── data/          # Metadatos paramétricos/balance/DuPont, generador fiscal v2 y tabla columnar
│   ├── calc/
│   │   ├── stats/     # Distribuciones CDF/inversas, Cholesky/inversa, cuantiles tipo 7, Pearson, MCO
│   │   ├── forecast/  # Holt-Winters FPP, optimizador Nelder-Mead, backtest, baselines, bootstrap, 2x12 MA
│   │   ├── montecarlo/# Cópula Cholesky, marginales (truncnorm/lognorm/triangular) y simulador MC/LHS
│   │   └── *.js       # KPIs/cards, PVM/puente, comparativas, anomalías, sensibilidad, DCF, CCC, DuPont, insights
│   ├── import/        # Parser RFC-4180 en streaming, parser numérico multi-locale y mapeador transparente
│   ├── export/        # Generador OOXML XLSX (STORE ZIP + CRC32) y exportadores por vista CSV/XLSX
│   ├── workers/       # compute.worker.js y cliente inline equivalente con progreso, i18n e inyección de fallos
│   ├── charts/        # Cargador SRI, paleta Okabe-Ito, registry perezoso IO, tablas a11y y 19 opciones ECharts
│   ├── ui/            # Sparklines SVG, herramientas de gráfico, estados, toasts, tabla virtualizada, chrome y 5 vistas
│   └── main.js        # Orquestador principal y puente window.__NEXUS__ (.results, .metrics, .registry, .debug)
├── tools/             # Servidor estático, generador de fixtures Python (scipy/statsmodels), Lighthouse, CSV 100k
├── tests/
│   ├── fixtures/      # Fixtures matemáticos verificados en Python (numpy, scipy, statsmodels)
│   ├── unit/          # Pruebas unitarias nativas (node --test) con cobertura >= 90%
│   └── e2e/           # Playwright: smoke, phase2, phase3, a11y (axe-core) y perf (100k)
└── reports/           # Reportes JSON/HTML de Lighthouse móvil (baseline, phase1, phase2, phase3)
```

## Comandos

Ejecutar desde `nexus/`:

```bash
# Regenerar fixtures matemáticos desde Python (desde raíz del repo)
python nexus/tools/fixtures/make_fixtures.py

# Pruebas unitarias y verificación de cobertura >= 90%
npm test

# Pruebas E2E y auditoría axe-core (genera nexus/.tmp/big_100k.csv y ejecuta Playwright)
npm run e2e

# Servidor estático local en http://127.0.0.1:4173 y auditoría Lighthouse móvil
npm run serve
node tools/lighthouse-run.mjs --label phase3
```
