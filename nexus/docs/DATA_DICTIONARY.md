# Diccionario de Datos, Esquemas JSON e Importador Local — Nexus Quant FP&A

Esta referencia documenta el esquema **`wmt-param-v2`**, los *snapshots* JSON estáticos publicados en [`nexus/data/`](../data/manifest.json), las reglas del importador cliente `.csv` / `.json`, los parámetros de estado compartible en URL y las claves de almacenamiento local.

---

## 1. Conjuntos Paramétricos Publicados (`nexus/data/`)

Todos los conjuntos se generan de manera determinista mediante [`generator.js`](../src/data/generator.js) y se materializan con [`generate-data.mjs`](../tools/generate-data.mjs) sobre el calendario fiscal **Feb–Ene** (`36` meses continuos desde `2023-02` hasta `2026-01`, ejercicios `FY2024–FY2026`). Cada archivo contiene exactamente **`6 unidades × 4 regiones × 3 segmentos × 36 meses = 2,592` filas**:

| `datasetKey` | Archivo JSON | Nombre / Caso Sectorial | Granularidad (`U × R × S × M`) | Bandera `simulated` |
| --- | --- | --- | --- | --- |
| `WALMART_WMT` | [`walmart_wmt.json`](../data/walmart_wmt.json) | Walmart Inc. (NYSE: WMT) · Retail Omnicanal & Supercenters | `6 × 4 × 3 × 36 = 2,592` | `true` |
| `RETAIL_CLUB` | [`retail_club.json`](../data/retail_club.json) | Club Mayorista & Membresías (Formato Warehouse Retail) | `6 × 4 × 3 × 36 = 2,592` | `true` |
| `RETAIL_OMNI` | [`retail_omni.json`](../data/retail_omni.json) | Cadena Retail Especializado, Supermercados & Farmacia | `6 × 4 × 3 × 36 = 2,592` | `true` |

> **Aviso obligatorio de transparencia:** Los registros tienen `"simulated": true` y campo `"disclaimer"`. No representan cifras reportadas por Walmart Inc.; la compañía reporta estados trimestrales reales, mientras que la granularidad mensual se simula exclusivamente con fines analíticos y de demostración.

---

## 2. Manifiesto e Integridad SHA-256

Los esquemas formales (JSON Schema Draft 2020-12) se encuentran en:
- Manifiesto maestro: [`nexus/data/manifest.schema.json`](../data/manifest.schema.json) y [`nexus/data/manifest.json`](../data/manifest.json)
- Instantánea de datos: [`nexus/data/dataset.schema.json`](../data/dataset.schema.json)
- Validador en runtime sin dependencias: [`nexus/src/data/schema.js`](../src/data/schema.js)

### Cabecera de [`manifest.json`](../data/manifest.json)
| Campo | Tipo | Descripción |
| --- | --- | --- |
| `schemaVersion` | `string` (`const: "wmt-param-v2"`) | Versión fija del esquema tabular |
| `nexusVersion` | `string` | Versión del código declarada en [`src/core/version.js`](../src/core/version.js) |
| `simulated` | `boolean` (`const: true`) | Garantiza rotulación explícita como datos simulados |
| `seed` | `integer >= 1` | Semilla determinista Mulberry32 usada (por defecto `20261121`) |
| `updatedAt` | `string` (`YYYY-MM-DD`) | Fecha UTC de última materialización |
| `datasets` | `array` (mín. `3`) | Lista de `{ datasetKey, file, rowCount, sha256, revReal, ebitdaReal }` |

### Regla de verificación criptográfica e identidades (`npm run data:validate`)
El validador [`validate-data.mjs`](../tools/validate-data.mjs) comprueba para cada dataset:
1. Conformidad estricta contra `dataset.schema.json` (`additionalProperties: false` en raíz, `summary` y cada fila).
2. `sha256 === SHA256(JSON.stringify(snapshot.rows))` en hexadecimal de 64 caracteres, idéntico al registro en `manifest.json`.
3. Consistencia exacta entre `ym`, `fiscalMonth = ((mes + 10) % 12) + 1` y `year = "FY" + (año + (mes >= 2 ? 1 : 0))`.
4. Identidades contables dentro de `1e-4` por fila: `revReal - cogsReal - opexReal === ebitdaReal` y `ebitdaReal - taxCapex === fcfReal`.
5. Cuadre de `summary` frente a la suma exacta de las 2,592 filas.

---

## 3. Diccionario Completo de las 36 Columnas (`wmt-param-v2`)

En memoria, [`src/data/columnar.js`](../src/data/columnar.js) almacena las variables en formato columnar de alto rendimiento: las `9` dimensiones categóricas usan códigos enteros (`Uint32Array`) + diccionarios ordenados (`CAT_COLS`), `monthIdx` y `fiscalMonth` usan `Uint8Array`, y las `25` métricas numéricas (`NUM_COLS`) usan `Float64Array`.

| # | Campo | Tipo JSON / Columnar | Validación / Patrón | Unidad / Definición y Fórmula |
| --- | --- | --- | --- | --- |
| 1 | `year` | `string` / `CAT` (`Uint32`) | `^FY\d{4}$` | Año fiscal Walmart (`Feb–Ene`), ej. `FY2024` a `FY2026` |
| 2 | `quarter` | `string` / `CAT` (`Uint32`) | `Q1..Q4` | Trimestre fiscal (`Q1` = Feb–Abr, `Q4` = Nov–Ene) |
| 3 | `calYear` | `string` / `CAT` (`Uint32`) | `^\d{4}$` | Año calendario natural (`2023` a `2026`) |
| 4 | `calQuarter` | `string` / `CAT` (`Uint32`) | `Q1..Q4` | Trimestre calendario natural (`Q1` = Ene–Mar) |
| 5 | `monthIdx` | `integer` / `Uint8Array` | `0..11` | Índice de mes calendario base cero (`0 = Ene .. 11 = Dic`) |
| 6 | `fiscalMonth` | `integer` / `Uint8Array` | `1..12` | Mes ordinal dentro del ejercicio fiscal (`1 = Feb .. 12 = Ene`) |
| 7 | `ym` | `string` / `CAT` (`Uint32`) | `^\d{4}-\d{2}$` | Período año-mes ISO (`2023-02` a `2026-01`) |
| 8 | `monthShort` | `string` / `CAT` (`Uint32`) | `minLength: 1` | Etiqueta corta localizada (`Feb 23`, ..., `Ene 26`) |
| 9 | `unit` | `string` / `CAT` (`Uint32`) | `minLength: 1` | Unidad de negocio o línea comercial (6 categorías) |
| 10 | `region` | `string` / `CAT` (`Uint32`) | `minLength: 1` | Región geográfica o canal de distribución (4 categorías) |
| 11 | `segment` | `string` / `CAT` (`Uint32`) | `minLength: 1` | Segmento de tienda o formato comercial (3 categorías) |
| 12 | `qty` | `number` / `Float64` | `>= 0` | Unidades / transacciones físicas reales (`Q_Real`) |
| 13 | `qtyBgt` | `number` / `Float64` | `>= 0` | Unidades / transacciones presupuestadas (`Q_Ppto`) |
| 14 | `price` | `number` / `Float64` | `>= 0` | Tarifa unitaria neta real (`USD / Q`), $P_{\text{bruto}}(1 - d_{\%})$ |
| 15 | `priceBgt` | `number` / `Float64` | `>= 0` | Tarifa unitaria presupuestada (`USD / Q`) |
| 16 | `discPct` | `number` / `Float64` | `0..1` | Tasa porcentual efectiva de descuentos y rebates |
| 17 | `discountAmt` | `number` / `Float64` | `>= 0` | Monto monetario de descuentos (`revGross - revReal`) |
| 18 | `revGross` | `number` / `Float64` | `>= 0` | Facturación bruta comercial (`qty * pGross`, USD) |
| 19 | `mktSpend` | `number` / `Float64` | `>= 0` | Inversión comercial y marketing observada (USD) |
| 20 | `revReal` | `number` / `Float64` | `number` | Ingresos operativos netos reales (`qty * price`, USD) |
| 21 | `revBudget` | `number` / `Float64` | `number` | Ingresos operativos netos presupuestados (`qtyBgt * priceBgt`, USD) |
| 22 | `cogsReal` | `number` / `Float64` | `number` | Costo directo real de ventas y servicios (USD) |
| 23 | `cogsBudget` | `number` / `Float64` | `number` | Costo directo presupuestado (USD) |
| 24 | `opexReal` | `number` / `Float64` | `number` | Gastos operativos reales (estructura + marketing, USD) |
| 25 | `opexBudget` | `number` / `Float64` | `number` | Gastos operativos presupuestados (`revBudget * opexPct`, USD) |
| 26 | `ebitdaReal` | `number` / `Float64` | `number` | EBITDA operativo real (`revReal - cogsReal - opexReal`, USD) |
| 27 | `ebitdaBudget` | `number` / `Float64` | `number` | EBITDA operativo presupuestado (`revBudget - cogsBudget - opexBudget`, USD) |
| 28 | `taxCapex` | `number` / `Float64` | `number` | Impuestos (`24%` EBITDA $> 0$) + CAPEX mantenimiento (`2.6%` ingresos), USD |
| 29 | `fcfReal` | `number` / `Float64` | `number` | Flujo de Caja Libre operativo (`ebitdaReal - taxCapex`, USD) |
| 30 | `revGrossBudget` | `number` / `Float64` | `number` | Facturación bruta presupuestada (`revBudget / (1 - 0.042)`, USD) |
| 31 | `discountBudget` | `number` / `Float64` | `number` | Descuentos presupuestados (`revGrossBudget - revBudget`, USD) |
| 32 | `mktBudget` | `number` / `Float64` | `number` | Presupuesto de marketing (`revBudget * 0.0288`, USD) |
| 33 | `sgaBudget` | `number` / `Float64` | `number` | Presupuesto SG&A residual (`opexBudget - mktBudget`, USD) |
| 34 | `arBal` | `number` / `Float64` | `number` | Saldo de Cuentas por Cobrar (`revReal * dso/30` con ruido balance), USD |
| 35 | `invBal` | `number` / `Float64` | `number` | Saldo de Inventarios (`cogsReal * dio/30` con ruido balance), USD |
| 36 | `apBal` | `number` / `Float64` | `number` | Saldo de Cuentas por Pagar (`cogsReal * dpo/30` con ruido balance), USD |

---

## 4. Importador Local CSV / JSON y Mapeo de Columnas

El procesamiento ocurre **íntegramente en memoria del navegador** ([`src/import/csv-parse.js`](../src/import/csv-parse.js), [`numbers.js`](../src/import/numbers.js), [`mapper.js`](../src/import/mapper.js), [`quality.js`](../src/import/quality.js)). También acepta archivos JSON con arreglo directo de objetos o formato snapshot `{ "rows": [ ... ] }`.

### 4.1 Las 9 Ranuras de Mapeo (`suggestMapping`)
| ID de Selector | Campo Destino | Obligatorio | Patrón de autodetección (Regex insensible a mayúsculas) |
| --- | --- | --- | --- |
| `mapDate` | Fecha / Período (`YYYY-MM`) | Sí | `/^(ym\|fecha\|date\|mes\|month\|periodo)$\|fecha\|date\|periodo\|mes_\|_mes\|month_\|_month/i` |
| `mapUnit` | Dimensión Principal (`unit`) | No (def. `'Línea Principal'`) | `/unidad\|linea\|categoria\|producto\|\bunit\b\|line/i` |
| `mapRegion` | Dimensión Región (`region`) | No (def. `'Consolidado'`) | `/region\|pais\|zona\|canal\|country/i` |
| `mapRev` | Ingresos Reales (`revReal`) | Sí | `/ingreso\|venta\|revenue\|real\|monto\|sales\|revreal/i` |
| `mapBgt` | Presupuesto (`revBudget`) | No (def. `0`) | `/presupuesto\|ppto\|meta\|budget\|target\|revbudget/i` |
| `mapCost` | Costo Total / COGS (`cogsReal`) | No (imputa `costSplit`) | `/costo\|cogs\|gasto\|cost\|expense\|cogsreal/i` |
| `mapQty` | Volumen (`qty`) | No (def. `1`) | `/cantidad\|volumen\|qty\|unidades\|units/i` |
| `mapOpex` | Gasto Operativo (`opexReal`) | No | `/\bopex\b\|opexreal\|\bsga\b\|gasto_operativo\|operating_expense/i` |
| `mapEbitda` | EBITDA Reportado (reconciliación) | No | `/\bebitda\b\|ebitdareal\|resultado_operativo\|operating_income/i` |

> **Nota sobre grano `segment`:** Si el archivo contiene una columna `segment`, `segmento` o `segmento_comercial`, [`mapper.js`](../src/import/mapper.js) la preserva automáticamente en el diccionario `segment` y en la llave de unicidad `${ym}|${unit}|${reg}|${seg}`, evitando falsos duplicados al reimportar `walmart_wmt.json`.

### 4.2 Normalización Numérica, Exclusiones e Imputación
- **Separador decimal (`parseLocaleNumber`):** Soporta símbolos monetarios (`$`, `€`, `£`, `¥`, `%`), espacios duros, signo menos Unicode (`−`), negativos contables entre paréntesis `($1,234.50)` y notación científica. En modo `'auto'`, `detectDecimalMode()` evalúa hasta `200` muestras para distinguir formato `comma` (`1.234,56`) frente a `dot` (`1,234.56`).
- **Exclusiones explícitas:** Filas con fecha inválida fuera de `YYYY-MM` (`fecha_invalida`) o ingresos no finitos (`ingreso_invalido`) se excluyen y se contabilizan en el Panel de Calidad.
- **Derivación de costos (`costSplit = 0.58`, configurable `[5%..95%]`):**
  - Si existen `COGS` y `OPEX` numéricos: se usan literalmente ambos.
  - Si existe costo total (`mapCost`) sin `OPEX`: se divide mediante `cogs = cost * costSplit` y `opex = cost * (1 - costSplit)`.
  - Si faltan `COGS` y `OPEX` pero existe `EBITDA` con `rev >= ebitda`: se deriva `impliedCost = rev - ebitda` y se reparte por `costSplit`.
  - Si falta presupuesto/volumen/balance: `revBudget = 0`, `qty = 1`, `arBal = invBal = apBal = 0`; `year`, `quarter` y `fiscalMonth` se derivan del calendario fiscal WMT (`Feb–Ene`). Todos los campos derivados se enumeran en `report.derivedFields`.

---

## 5. Estado Compartible en URL, Escenarios JSON y `localStorage`

### 5.1 Precedencia de Arranque (`src/core/urlState.js`)
Al cargar [`FinancialDashboard.htm`](../../FinancialDashboard.htm), la configuración se fusiona en orden estricto:
$$\text{Valores por defecto} \;<\; \text{Preferencias locales} \;<\; \text{Parámetros URL Hash (\#)} \;<\; \text{Semilla (?seed=)}$$
La semilla `?seed=` **nunca** se escribe dentro del hash compartible ni sustituye preferencias guardadas.

| Parámetro Hash | Campo de Estado | Rango / Valores válidos | Default |
| --- | --- | --- | --- |
| `tab` | `activeTab` | `view-bi`, `view-pnl`, `view-analytics`, `view-whatif`, `view-explorer` | `view-bi` |
| `cal` | `calendar` | `fiscal`, `calendar` | `fiscal` |
| `y`, `q`, `r`, `s`, `u` | `filters.*` | Año, `Q1..Q4`/`ALL`, región, segmento, unidad | `ALL` |
| `lang`, `th`, `pal` | Idioma, tema, paleta | `es`/`en`, `dark`/`light`/`auto`, `brand`/`cvd` | `es`, `dark`, `brand` |
| `m`, `h`, `ci`, `z` | Pronóstico / Anomalías | `revReal`/`ebitdaReal`/`fcfReal`/`qty`, `6`/`12`/`18`, `0.8`/`0.9`/`0.95`, `1.0..5.0` | `revReal`, `12`, `0.95`, `3.0` |
| `hw`, `bs`, `reg` | Modelo HW / Boot / MCO | `auto`/`add`/`mul`, entero `>=1`, `simple`/`multi` | `auto`, `20261211`, `simple` |
| `dq`, `dp`, `el`, `dc`, `do`, `w` | Controles What-If | `dQ[-30..40]`, `dP[-20..30]`, `elast[-1.8..0]`, `dCogs[-20..25]`, `dOpex[-25..25]`, `wacc[5..22]` | `0, 0, -0.65, 0, 0, 7.5` |
| `tax`, `capex`, `da`, `g5`, `gt` | Parámetros DCF | `tax[0..60]`, `capex[0..30]`, `da[0..25]`, `g5[-20..30]`, `gTerm[-5..15]` | `24, 2.6, 2.2, 4, 2` |
| `it`, `ms`, `dist`, `smp`, `corr` | Monte Carlo | `2000`/`10000`, `mcSeed >= 1`, `truncnorm`/`lognorm`/`triangular`, `mc`/`lhs`, `base`/`indep`/`stress` | `2000`, `987654`, `truncnorm`, `mc`, `base` |
| `pg`, `ps` | Tabla dinámica | `unit`/`region`/`segment`/`year`/`quarter`/`ym`, texto filtro | `unit`, `""` |

### 5.2 Escenarios Portables (`nexus.scenario.v1`) y Claves `localStorage`
- **Exportación / Importación JSON ([`scenarioJson.js`](../src/core/scenarioJson.js)):** Los archivos `.json` exportados desde Módulo 4 validan obligatoriamente `"schema": "nexus.scenario.v1"` e incluyen `version`, `seed`, `mcIterations`, `mcSeed`, `mcDist`, `mcSampling`, `mcCorr`, `whatIf` y `dcf`.
- **Persistencia local en el navegador (nunca se envía a servidores):**
  - `nexus.prefs.v1` ([`prefs.js`](../src/core/prefs.js)): `{ theme, lang, palette, thresholds: { green, amber } }`.
  - `nexus.views.v1` ([`savedViews.js`](../src/core/savedViews.js)): hasta `12` vistas guardadas con `{ id, name, hash, savedAt }`.
  - `nexus.scenarios.v1` ([`src/ui/scenarios.js`](../src/ui/scenarios.js)): escenarios personalizados guardados para comparación lado a lado.
