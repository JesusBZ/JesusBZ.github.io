# Nexus Quant: Arquitectura Modular de Analítica Financiera y FP&A

Suite de analítica financiera interactiva en el cliente para [`FinancialDashboard.htm`](../FinancialDashboard.htm), construida con módulos ES nativos (sin paso de compilación obligatorio), almacenamiento columnar tipado, Web Workers para cómputo pesado y 19 gráficos Canvas mediante ECharts `5.6.0` local.

## Decisiones de Arquitectura y Analítica (Fases 1 y 2)

- **Motor gráfico:** ECharts `5.6.0` alojado localmente en `site_libs/echarts-5.6.0/echarts.min.js` con integridad SRI (`sha384-pPi0zxBAoDu6+JXW/C68UZLvBUUtU+7zonhif43rqj7pxsGyqyqzcian2Rj37Rss`), renderizado en `<canvas>` con carga diferida e inicialización fragmentada en la vista inicial para no bloquear el hilo principal. `site_libs/plotly-main-1.52.2/` se conserva intacto para otras páginas.
- **Calendario fiscal y datos paramétricos:** Esquema `wmt-param-v2` (febrero de 2023 – enero de 2026, 36 meses, cierre fiscal de Walmart al 31 de enero) con conmutador `#selCalendar` (`fiscal` / `calendar`) y rotulación explícita de granularidad mensual simulada (`DEFAULT_SEED = 20261121`, `DEFAULT_MC_SEED = 987654`, `DEFAULT_BOOT_SEED = 20261211`).
- **Metodología cuantitativa (Fase 2):**
  - *Varianzas PVM & Comparativas:* Descomposición PVM en 3 factores (Volumen, Mix, Tarifa), puente de EBITDA de 7 barras por margen de contribución y ventanas `MoM`, `YoY`, `QTD`, `YTD`, `LTM`, `Ppto YTD` y `Forecast YTD`.
  - *Pronóstico & Anomalías:* Holt-Winters FPP (`add`/`mul`/`auto` por AIC con Nelder-Mead), líneas base + backtest móvil (`MAPE`, `sMAPE`, `MASE`), bootstrap de residuos, descomposición `2×12` MA, y detección multi-método (`Z-MAD` sin piso, `IQR`, `GESD`) con atribución de drivers. *(Verificada compatibilidad contra `statsmodels 0.14.0`, documentando el desfase de índice de `statsmodels` en `h=12`.)*
  - *Regresión MCO & Diagnósticos:* Modelos simple y multivariante con errores estándar, $t$, p-valores, Durbin-Watson, Breusch-Pagan, Jarque-Bera, distancia de Cook, gráficos de residuos vs. ajustados y Q-Q plot, y advertencias automáticas.
  - *Monte Carlo, Sensibilidad & Valoración:* Cópula gaussiana por Cholesky (`indep`/`base`/`stress`), muestreo Monte Carlo y LHS, marginales `truncnorm ±3σ` / `lognorm` / `triangular`, elasticidad constante, Spider ±20%, Heatmap 9×9, punto de equilibrio/DOL, valoración DCF 5A + Valor Terminal (`g∞ < WACC`), Capital de Trabajo (`DSO`/`DIO`/`DPO`/`CCC`) y DuPont ROE en 3 factores. *(El umbral de convergencia `< 0.5%` marca honestamente `"No convergido"` en `N = 2,000`, donde el semiancho ronda `±1.8%` por el apalancamiento del margen EBITDA.)*
  - *Importador transparente y Motor de Insights:* Parser numérico multi-formato (`parseLocaleNumber`), reporte explícito de filas excluidas/duplicadas/campos derivados (`#importReport`) y generador determinista de 3–5 hallazgos trazables por vista (`calc/insights.js`).
- **Privacidad y GA4:** Google Analytics 4 (`G-9M6MYPFL3M`) diferido tras la primera interacción del usuario; jamás recibe datos de CSV/JSON ni del cliente.

## Estructura de Directorios

```text
nexus/
├── src/
│   ├── core/          # RNG Mulberry32/Box-Muller, formato, store reactivo, timing, GA4 diferido
│   ├── data/          # Metadatos paramétricos/balance/DuPont, generador fiscal v2 y tabla columnar
│   ├── calc/
│   │   ├── stats/     # Distribuciones CDF/inversas, Cholesky/inversa, cuantiles tipo 7, Pearson, MCO
│   │   ├── forecast/  # Holt-Winters FPP, optimizador Nelder-Mead, backtest, baselines, bootstrap, 2x12 MA
│   │   ├── montecarlo/# Cópula Cholesky, marginales (truncnorm/lognorm/triang) y simulador MC/LHS
│   │   └── *.js       # KPIs, PVM/puente, comparativas, anomalías, sensibilidad, DCF, CCC, DuPont, insights
│   ├── import/        # Parser RFC-4180 en streaming, parser numérico multi-locale y mapeador transparente
│   ├── workers/       # compute.worker.js y cliente inline equivalente con progreso y cancelación
│   ├── charts/        # Cargador SRI diferido, paleta dual tema, ResizeObserver y 19 opciones ECharts
│   ├── ui/            # Toasts, tabla virtualizada, escenarios locales (v1), chrome/KPIs y 5 vistas
│   └── main.js        # Orquestador principal y puente window.__NEXUS__ (.results & metrics)
├── tools/             # Servidor estático, generador de fixtures Python (scipy/statsmodels), Lighthouse, CSV 100k
├── tests/
│   ├── fixtures/      # Fixtures matemáticos verificados en Python (numpy, scipy, statsmodels)
│   ├── unit/          # Pruebas unitarias nativas (node --test) con cobertura >= 90%
│   └── e2e/           # fase 2 (phase2.spec.mjs), humo 19 canvas (smoke.spec.mjs) y presupuesto 100k (perf.spec.mjs)
└── reports/           # Reportes JSON/HTML de Lighthouse móvil (baseline, phase1, phase2)
```

## Comandos

Ejecutar desde `nexus/`:

```bash
# Regenerar fixtures matemáticos desde Python (desde raíz del repo)
python nexus/tools/fixtures/make_fixtures.py

# Pruebas unitarias y verificación de cobertura >= 90%
npm test

# Pruebas E2E (genera nexus/.tmp/big_100k.csv y ejecuta Playwright en Chromium)
npm run e2e

# Servidor estático local en http://127.0.0.1:4173 y auditoría Lighthouse móvil
npm run serve
node tools/lighthouse-run.mjs --label phase2
```
