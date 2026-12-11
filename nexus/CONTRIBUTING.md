# Guía de Contribución — Nexus Quant FP&A Suite

Esta guía describe los estándares técnicos, el flujo de desarrollo local, las reglas de paridad matemática y los portones de calidad automatizados que protegen [`FinancialDashboard.htm`](../FinancialDashboard.htm) y el paquete modular `nexus/`.

---

## 1. Principios Arquitectónicos No Negociables

1. **Sitio 100% estático y privado:** Sin backend, sin claves ni envío de datos de usuario a terceros. Cualquier archivo `.csv` o `.json` importado se procesa exclusivamente en la memoria del navegador. Google Analytics 4 (`G-9M6MYPFL3M`) está diferido tras la primera interacción y nunca recibe datos de archivos locales.
2. **Módulos ES nativos sin compilación obligatoria:** Todo el código bajo [`nexus/src/`](src/main.js) se ejecuta directamente en el navegador y en Node.js. Toda importación relativa dentro de `nexus/src/` **debe incluir extensión `.js` explícita** (verificado automáticamente por [`lint.mjs`](tools/lint.mjs)).
3. **Congelamiento visual y frontera del repositorio:**
   - Respetar el diseño, tokens CSS y layout actual en [`FinancialDashboard.htm`](../FinancialDashboard.htm) y [`css/nexus-analytics-suite.css`](../css/nexus-analytics-suite.css).
   - No modificar páginas o proyectos hermanos del portafolio fuera del alcance de `nexus/` (como [`Dashboard.html`](../Dashboard.html), `bot-trading-python/`, `.github/workflows/run_bot.yml`, `site_libs/plotly-main-1.52.2/` o `data/*.csv` raíz).
4. **Seguridad y CSP estricta:** Quedan prohibidos `eval()`, `new Function()`, `document.write()`, atributos manejadores `on*=`, scripts remotos sin SRI y cualquier secreto en código. ECharts `5.6.0` debe permanecer alojado localmente con hash SRI SHA-384 verificado por [`check-links.mjs`](tools/check-links.mjs).
5. **Cómputo pesado fuera del hilo principal:** Las operaciones costosas (importación CSV, Holt-Winters, backtest, Monte Carlo y comparativas temporales) deben ejecutarse en [`compute.worker.js`](src/workers/compute.worker.js) manteniendo paridad en el cliente de respaldo [`worker-client.js`](src/workers/worker-client.js).

---

## 2. Requisitos Previos y Entorno Local

- **Node.js `>= 22`** (requerido para `node --test --experimental-test-coverage`).
- **Playwright Chromium** para pruebas E2E, accesibilidad (`axe-core`) y auditoría Lighthouse móvil.
- **Python `3.11+`** con `numpy`, `scipy` y `statsmodels` *(opcional, solo necesario si se modifica alguna fórmula para regenerar [`tests/fixtures/*.json`](tools/fixtures/make_fixtures.py))*.

Instalación inicial dentro de `nexus/`:

```bash
cd nexus
npm ci
npx playwright install chromium
```

---

## 3. Comandos y Verificaciones Disponibles

Ejecutar desde `nexus/` salvo donde se indique la raíz:

| Comando | Propósito | Criterio de aprobación |
| --- | --- | --- |
| `npm run serve` | Servidor estático local con GZIP y MIME estrictos en `http://127.0.0.1:4173` | Disponible en `/` y `/FinancialDashboard.htm` |
| `npm run lint` | Sintaxis (`node --check`), imports `.js`, patrones prohibidos, HTML/CSP y workflows YAML | `0` errores en JS, HTML y `.github/workflows/nexus-*.yml` |
| `npm run check:links` | Enlaces HTML/meta/JSON-LD, IDs DOM/ARIA, assets CSS, enlaces/imágenes Markdown y SRI ECharts | `0` enlaces rotos y SHA-384 coincidente |
| `npm run data:generate` | Regenera [`nexus/data/*.json`](data/manifest.json) y `manifest.json` (`--seed`, `--date`, `--update-version`) | Valida contra `*.schema.json` antes de escribir |
| `npm run data:validate` | Verifica esquemas JSON Draft 2020-12, hashes SHA-256 e identidades EBITDA/FCF | `3 / 3` datasets (`2,592/2,592` filas c/u) |
| `npm test` | Pruebas unitarias nativas (`node --test`) con cobertura sobre `core`, `data`, `calc`, `import`, `export`, `a11yTable` | `100%` tests en verde y líneas `>= 90%` |
| `npm run pree2e` | Genera `nexus/.tmp/big_100k.csv` (`100,000` filas) previo a E2E | Archivo temporal listo |
| `npm run e2e` | Suite Playwright (`smoke`, `phase2`, `phase3`, `phase4`, `a11y`, `10× layout`, `perf 100k`) | `100%` escenarios en verde y `0` errores consola |
| `npm run lighthouse:ci` | Ejecuta Lighthouse móvil headless (`412×823`) contra presupuestos en [`budgets.json`](budgets.json) | `PASSED` en todas las métricas |
| `npm run docs:screenshots` | Captura las 6 pantallas oficiales en [`docs/screenshots/`](docs/screenshots/) | `6` PNG `> 15 KB` y `0` errores consola |

---

## 4. Cómo Modificar o Añadir Cálculos Cuantitativos

Todo cambio en [`src/calc/`](src/calc/kpis.js) o [`src/import/`](src/import/quality.js) debe seguir este flujo en cuatro pasos:

1. **Implementación pura sin DOM:** Escribir funciones puras deterministas en `nexus/src/calc/**` o `nexus/src/import/**`, usando los PRNG de [`src/core/rng.js`](src/core/rng.js) si hay estocasticidad.
2. **Paridad con referencia offline en Python:** Añadir el cálculo equivalente en [`tools/fixtures/make_fixtures.py`](tools/fixtures/make_fixtures.py), regenerar el fixture JSON (`python nexus/tools/fixtures/make_fixtures.py` desde la raíz) y añadir aserciones en [`tests/unit/`](tests/unit/calc.test.mjs) con tolerancia `<= 1e-6` (o $\pm 2\text{ EE}$ en Monte Carlo).
3. **Internacionalización ES/EN y Accesibilidad:** Si introduces texto visible nuevo, agrega la clave en ambos archivos (`src/core/i18n.js` e `src/core/i18n-en.js`); [`i18n.test.mjs`](tests/unit/i18n.test.mjs) verifica paridad exacta de llaves y placeholders `{var}`. Todo nuevo gráfico ECharts debe usar [`palette.js`](src/charts/palette.js) (Okabe-Ito + `decal`), registrar su tabla accesible vía [`a11yTable.js`](src/charts/a11yTable.js) y evitar solapamientos en los `5` viewports de [`layout.spec.mjs`](tests/e2e/layout.spec.mjs).
4. **Documentación:** Actualiza las ecuaciones en [`docs/METHODOLOGY.md`](docs/METHODOLOGY.md), los campos en [`docs/DATA_DICTIONARY.md`](docs/DATA_DICTIONARY.md) y una entrada en [`CHANGELOG.md`](CHANGELOG.md).

---

## 5. Presupuestos de Calidad y Automatización CI/CD

### Presupuestos verificados en [`budgets.json`](budgets.json) y `perf.spec.mjs`
- **Lighthouse Móvil:** Rendimiento `>= 90`, Accesibilidad `>= 95`, Mejores Prácticas `>= 95`, SEO `>= 95`, `CLS <= 0.10`, `TBT <= 300 ms`, peso inicial `<= 950 KB`.
- **Latencia de Interfaz:** Filtrado interactivo con `100,000` filas `< 100 ms`; Monte Carlo `2,000` iteraciones `< 1 s`; `10,000` iteraciones en Web Worker reportando progreso continuo sin *long tasks* bloqueantes.
- **Accesibilidad WCAG 2.2 AA:** `0` violaciones `serious` o `critical` en `axe-core` sobre los 5 módulos en tema oscuro y claro.

### Workflows de GitHub Actions
- [`.github/workflows/nexus-ci.yml`](../.github/workflows/nexus-ci.yml) (`Nexus_Quant_CI_Quality_Gate`): se dispara en `push` (`master`, `main`, `feature/nexus-*`) y `pull_request` hacia `master`/`main` al tocar archivos de Nexus. Ejecuta `lint -> check:links -> data:validate -> test -> e2e -> lighthouse:ci` y expone el job `pages_publish_gate`. Se recomienda configurarlo como *Required Status Check* en las reglas de protección de rama antes de publicar en GitHub Pages.
- [`.github/workflows/nexus-data-refresh.yml`](../.github/workflows/nexus-data-refresh.yml) (`Nexus_Parametric_Data_Refresh`): ejecución semanal programada (`cron: '15 6 * * 1'`) o manual (`workflow_dispatch` con parámetro `seed`) que regenera los snapshots JSON, valida esquemas y pruebas unitarias, y realiza commit solo cuando cambian artefactos.

### Convención de Ramas y Commits
- Ramas por fase o funcionalidad: `feature/nexus-*`, `fix/nexus-*`, `docs/nexus-*`.
- Mensajes tipo *Conventional Commits*: `feat(nexus): ...`, `fix(nexus): ...`, `docs(nexus): ...`, `test(nexus): ...`.
- Cada PR o fase independiente debe mantener verde la suite completa (`lint`, `check:links`, `data:validate`, `test`, `e2e`, `lighthouse:ci`) y registrar sus cambios en [`CHANGELOG.md`](CHANGELOG.md).
