# Especificación Metodológica Cuantitativa — Nexus Quant FP&A

Este documento formaliza el modelo matemático, contable y econométrico implementado en [`FinancialDashboard.htm`](../../FinancialDashboard.htm) (módulos ES bajo [`nexus/src/`](../src/)), alineado sección por sección con el artículo metodológico publicado en [`Dashboard.html`](../../Dashboard.html) (`Nexus Quant FP&A v3.0`) y verificado numéricamente contra Python (`numpy`, `scipy`, `statsmodels`) mediante [`make_fixtures.py`](../tools/fixtures/make_fixtures.py).

> **Transparencia de datos:** Los tres conjuntos incorporados (`WALMART_WMT`, `RETAIL_CLUB`, `RETAIL_OMNI`) son **datos paramétricos simulados con semilla determinista; no son cifras reportadas por Walmart Inc.** La granularidad mensual es sintética: los estados financieros reales de Walmart (NYSE: WMT) se reportan de forma trimestral con cierre de ejercicio fiscal al 31 de enero.

---

## 1. Correspondencia con [`Dashboard.html`](../../Dashboard.html)

| Sección en `Dashboard.html` | Alcance base en el artículo | Extensiones implementadas en la plataforma (`nexus/src/calc/`) | Módulo / Archivo |
| --- | --- | --- | --- |
| `§1` Arquitectura de 5 Módulos | Visión general de Resumen BI, P&G, Pronóstico, Monte Carlo y Tabla Dinámica | Almacenamiento columnar tipado (`Float64Array`/`Uint32Array`), Web Worker asíncrono, motor de *insights* deterministas (`3–5` hallazgos por vista) y Panel de Calidad de Datos (`0–100`) | [`src/calc/insights.js`](../src/calc/insights.js) |
| `§2.1` Modelo Paramétrico y $\Delta Q / \Delta P$ | Descomposición agregada en 2 factores sobre ingresos e identidad `P&G -> FCF` | Calendario fiscal exacto `Feb–Ene` (`FY = año + 1` en feb–dic), descomposición **PVM en 3 factores** (Volumen, Mix, Tarifa) y puente de **EBITDA en 7 barras** ponderado por margen de contribución | [`src/data/generator.js`](../src/data/generator.js), [`src/calc/variance.js`](../src/calc/variance.js) |
| `§2.2` Holt-Winters, MCO y Monte Carlo | Suavizamiento aditivo, elasticidad lineal y 2,000 rutas gaussianas | Holt-Winters `add`/`mul`/Holt lineal con optimización **Nelder-Mead por AIC**, backtest móvil (`MAPE`, `sMAPE`, `MASE`), bootstrap de residuos, MCO multivariante con diagnósticos completos, **cópula de Cholesky + LHS** y valoración **DCF + CCC + DuPont** | [`src/calc/forecast/`](../src/calc/forecast/suite.js), [`src/calc/stats/ols.js`](../src/calc/stats/ols.js), [`src/calc/montecarlo/run.js`](../src/calc/montecarlo/run.js) |
| `§2.3` Detector `Z-MAD` e Índice HHI | $Z_{\text{MAD}}$ con piso $0.04\,\tilde{x}$ y concentración $\text{HHI}$ | $Z_{\text{MAD}}$ exacto sin piso sobre residuos estacionales `2×12` MA + **Tukey IQR** + **Rosner GESD** iterativo + atribución automática de unidad y región | [`src/calc/anomalies.js`](../src/calc/anomalies.js), [`src/calc/kpis.js`](../src/calc/kpis.js) |
| `§3` Integración Contable-Econométrica | Cierre ejecutivo `P&G -> FCF` + `VaR/CVaR` | Exportación OOXML `.xlsx`, escenarios `nexus.scenario.v1`, comparativas temporales (`MoM`, `YoY`, `QTD`, `YTD`, `LTM`, `Forecast YTD`) | [`src/calc/periods.js`](../src/calc/periods.js), [`src/calc/valuation.js`](../src/calc/valuation.js) |

---

## 2. Calendario Fiscal y Generador Paramétrico Determinista

### 2.1 Generador Pseudoaleatorio (Mulberry32 + Box-Muller)
Toda generación sintética usa **Mulberry32** sobre enteros sin signo de 32 bits en [`src/core/rng.js`](../src/core/rng.js) (`DEFAULT_SEED = 20261121` para datos, `DEFAULT_MC_SEED = 987654` para Monte Carlo y `DEFAULT_BOOT_SEED = 20261211` para bootstrap):

$$a_{k+1} = (a_k + \text{0x6D2B79F5}) \bmod 2^{32}$$

$$t_1 = \text{imul}\big(a_{k+1} \oplus (a_{k+1} \gg 15),\; a_{k+1} \mid 1\big), \quad t_2 = t_1 \oplus \Big(t_1 + \text{imul}\big(t_1 \oplus (t_1 \gg 7),\; t_1 \mid 61\big)\Big)$$

$$U = \frac{(t_2 \oplus (t_2 \gg 14)) \bmod 2^{32}}{2^{32}} \in [0, 1)$$

Las innovaciones normales estándar se obtienen con **Box-Muller**:

$$Z = \sqrt{-2 \ln \max(10^{-7},\, U_1)} \cdot \cos(2\pi U_2) \sim \mathcal{N}(0, 1)$$

Para las cuentas de balance (`arBal`, `invBal`, `apBal`) se deriva una segunda corriente independiente mediante `(seed ^ 0x9E3779B9) >>> 0`.

### 2.2 Calendario Fiscal WMT (`Feb–Ene`)
El modelo cubre $T = 36$ meses continuos desde `2023-02` hasta `2026-01` (`FY2024`, `FY2025`, `FY2026`). Para un mes calendario $m \in \{1,\dots,12\}$ y año calendario $y$:

$$m_{\text{fiscal}} = ((m + 10) \bmod 12) + 1 \in \{1,\dots,12\}$$

$$\text{FY} = y + \mathbb{I}(m \ge 2), \qquad Q_{\text{fiscal}} = \left\lfloor \frac{m_{\text{fiscal}} - 1}{3} \right\rfloor + 1 \in \{1, 2, 3, 4\}$$

De este modo, febrero corresponde al mes fiscal $1$ (`Q1`), diciembre al mes $11$ (`Q4`) y enero del año siguiente al mes $12$ (`Q4`). El conmutador `#selCalendar` en la interfaz permite alternar dinámicamente entre agrupación fiscal (`year`, `quarter`) y calendario natural (`calYear`, `calQuarter`).

### 2.3 Identidades Contables de 4 Niveles (`P&G → EBITDA → FCF`)
Para cada combinación $(t, \text{unidad}, \text{región}, \text{segmento})$ (`36 × 6 × 4 × 3 = 2,592` filas en [`src/data/generator.js`](../src/data/generator.js)):

$$I_{\text{bruto}} = Q_{\text{real}} \cdot P_{\text{bruto}}, \qquad D = I_{\text{bruto}} \cdot d_{\%}, \qquad I_{\text{neto}} = I_{\text{bruto}} - D = Q_{\text{real}} \cdot P_{\text{neto}}$$

$$\text{Utilidad Bruta} = I_{\text{neto}} - \text{COGS}, \qquad \text{EBITDA} = \text{Utilidad Bruta} - \text{OPEX}$$

$$\text{TaxCapex} = \max\big(0,\; 0.24 \cdot \text{EBITDA}\big) + 0.026 \cdot I_{\text{neto}}, \qquad \text{FCF} = \text{EBITDA} - \text{TaxCapex}$$

En presupuesto (`Budget`), la tasa de descuento base es $4.2\%$ ($I_{\text{bruto,ppto}} = I_{\text{ppto}} / (1 - 0.042)$), marketing presupuestado es $2.88\% \cdot I_{\text{ppto}}$ y `sgaBudget = opexBudget - mktBudget`.

---

## 3. Varianzas PVM de 3 Factores, Puente de EBITDA y Comparativas Temporales

### 3.1 Evolución desde 2 Factores (`Dashboard.html §2.1`) a 3 Factores (`src/calc/variance.js`)
En `Dashboard.html §2.1`, la variación agregada de ingresos se resume como $\Delta I = (Q_1 - Q_0)P_0 + (P_1 - P_0)Q_1$. En [`src/calc/variance.js`](../src/calc/variance.js), la plataforma desagrega esa identidad exacta por unidad de negocio $u$ incorporando el **efecto Mix**, con participación física $w_{u,1} = Q_{u,1}/Q_1$ y $w_{u,0} = Q_{u,0}/Q_0$ (donde $Q_1 = \sum_u Q_{u,1}$ y $Q_0 = \sum_u Q_{u,0}$):

$$\Delta I_{\text{Vol}} = \sum_{u} (Q_1 - Q_0)\,w_{u,0}\,P_{u,0}$$

$$\Delta I_{\text{Mix}} = \sum_{u} Q_1\,(w_{u,1} - w_{u,0})\,P_{u,0}$$

$$\Delta I_{\text{Precio}} = \sum_{u} (P_{u,1} - P_{u,0})\,Q_{u,1}$$

Se cumple exactamente la identidad aditiva:

$$\Delta I_{\text{Vol}} + \Delta I_{\text{Mix}} + \Delta I_{\text{Precio}} \equiv \sum_u Q_{u,1}P_{u,1} - \sum_u Q_{u,0}P_{u,0} = I_{\text{Real}} - I_{\text{Ppto}}$$

### 3.2 Puente de EBITDA en 7 Barras por Margen de Contribución
Sea el margen de contribución unitario presupuestado $cm_{u,0} = \frac{I_{u,0} - \text{COGS}_{u,0}}{Q_{u,0}}$ y el costo unitario $c_{u,t} = \frac{\text{COGS}_{u,t}}{Q_{u,t}}$. Las 5 variaciones intermedias que concilian $\text{EBITDA}_{\text{Ppto}} \to \text{EBITDA}_{\text{Real}}$ son:

$$\Delta\text{CM}_{\text{Vol}} = \sum_u (Q_1 - Q_0)\,w_{u,0}\,cm_{u,0}, \qquad \Delta\text{CM}_{\text{Mix}} = \sum_u Q_1\,(w_{u,1} - w_{u,0})\,cm_{u,0}$$

$$\Delta\text{CM}_{\text{Precio}} = \Delta I_{\text{Precio}}, \qquad \Delta\text{CostoUnit} = -\sum_u (c_{u,1} - c_{u,0})\,Q_{u,1}, \qquad \Delta\text{OPEX} = -(\text{OPEX}_1 - \text{OPEX}_0)$$

$$\text{EBITDA}_{\text{Real}} \equiv \text{EBITDA}_{\text{Ppto}} + \Delta\text{CM}_{\text{Vol}} + \Delta\text{CM}_{\text{Mix}} + \Delta\text{CM}_{\text{Precio}} + \Delta\text{CostoUnit} + \Delta\text{OPEX}$$

### 3.3 Ventanas Temporales y Tarjetas KPI (`src/calc/periods.js`, `src/calc/kpiCards.js`)
Respecto al último mes activo `refYm` del filtro vigente:
- **`MoM`**: mes activo frente al mes inmediatamente anterior ($t - 1$).
- **`YoY`**: mes activo frente al mismo mes del ejercicio previo ($t - 12$).
- **`QTD` / `YTD` / `LTM`**: acumulados desde el inicio del trimestre activo, inicio del ejercicio (fiscal o calendario según `#selCalendar`) y últimos 12 meses móviles, cada uno comparado contra su ventana homóloga desplazada `-12` meses. Se omite la variación relativa si el denominador previo es $\le 0$.
- **`Forecast YTD`**: para `revReal` y `ebitdaReal`, cuando existen $\ge 24$ meses previos al inicio de `YTD`, se ajusta Holt-Winters **fuera de muestra** exclusivamente sobre los meses previos al `YTD` actual para evitar fuga temporal.
- **Semáforos KPI**: por defecto verde si $\Delta \ge 0\%$, ámbar si $\Delta \in [-3\%, 0\%)$ y rojo si $\Delta < -3\%$ (configurable desde `#dlgPrefs`). Para estabilidad Z-MAD: verde $\ge 95\%$, ámbar $[90\%, 95\%)$, rojo $< 90\%$.

---

## 4. Pronóstico Holt-Winters, Optimización AIC, Backtest y Bootstrap

### 4.1 Ecuaciones Recursivas (`src/calc/forecast/hw.js`)
Con período estacional $m = 12$:
- **Inicialización ($T \ge 24$):** $\ell_0 = \frac{1}{m}\sum_{i=0}^{m-1} y_i$, $b_0 = \frac{1}{m}\left(\frac{1}{m}\sum_{i=0}^{m-1} y_{m+i} - \ell_0\right)$, componente estacional $s_i = y_i - \ell_0$ (aditivo) o $s_i = y_i / \ell_0$ (multiplicativo) para $i = 0,\dots,m-1$.
- **Modelo Aditivo (`add`):**
  $$\hat{y}_{t|t-1} = \ell_{t-1} + b_{t-1} + s_{t-m}$$
  $$\ell_t = \alpha(y_t - s_{t-m}) + (1-\alpha)(\ell_{t-1} + b_{t-1}), \quad b_t = \beta(\ell_t - \ell_{t-1}) + (1-\beta)b_{t-1}, \quad s_t = \gamma(y_t - \ell_{t-1} - b_{t-1}) + (1-\gamma)s_{t-m}$$
  $$\hat{y}_{T+h|T} = \ell_T + h\,b_T + s_{(T + h - 1)\bmod m}$$
- **Modelo Multiplicativo (`mul`, cuando $\forall t,\; y_t > 0$):**
  $$\hat{y}_{t|t-1} = (\ell_{t-1} + b_{t-1})s_{t-m}, \qquad \ell_t = \alpha\frac{y_t}{s_{t-m}} + (1-\alpha)(\ell_{t-1} + b_{t-1})$$
  $$s_t = \gamma\frac{y_t}{\ell_{t-1} + b_{t-1}} + (1-\gamma)s_{t-m}, \qquad \hat{y}_{T+h|T} = (\ell_T + h\,b_T)s_{(T + h - 1)\bmod m}$$
- **Fallback lineal de Holt ($4 \le T < 24$):** $\gamma = 0$, $\ell_0 = y_0$, $b_0 = y_1 - y_0$, $\hat{y}_{T+h|T} = \ell_T + h\,b_T$.

### 4.2 Optimización Nelder-Mead y Selección por AIC (`src/calc/forecast/optimize.js`)
Los parámetros $(\alpha, \beta, \gamma)$ se parametrizan en el espacio no acotado $\theta \in \mathbb{R}^3$ vía $\sigma(\theta_j) = (1 + e^{-\theta_j})^{-1}$ (acotando $\theta \in [-30, 30]$) y se optimizan minimizando $\text{SSE} = \sum_{t=0}^{T-1}(y_t - \hat{y}_{t|t-1})^2$ mediante doble pasada del algoritmo **Nelder-Mead** (`800` iteraciones máximas, tolerancia relativa $10^{-12}$). La selección automática elige el mínimo Criterio de Información de Akaike:

$$\text{AIC} = T \ln\!\left(\frac{\text{SSE}}{T}\right) + 2k, \qquad \text{AICc} = \text{AIC} + \frac{2k(k+1)}{T - k - 1}$$

con $k = 16$ grados de libertad efectivos en modelos estacionales ($3$ parámetros de suavizamiento $+ 2$ de estado iniciales $+ 11$ estacionales independientes) y $k = 4$ en Holt lineal.

> **Nota técnica de compatibilidad con `statsmodels 0.14.0`:** Las recursiones de `hw.js` siguen exactamente *Forecasting: Principles and Practice* (`FPP`, ecuación 8.7–8.8). Durante la verificación con `statsmodels 0.14.0` en `make_fixtures.py` se documentó que para el paso $h = 12$, `statsmodels` evalúa un índice estacional desplazado respecto a la fórmula estándar $s_{(T+h-1)\bmod 12}$; los *fixtures* en [`tests/fixtures/forecast.json`](../tests/fixtures/forecast.json) verifican las ecuaciones FPP exactas contra referencia Python.

### 4.3 Backtest de Origen Móvil y Baselines (`src/calc/forecast/backtest.js`, `baselines.js`)
Con muestras $T \ge 24 + H$ (por defecto $H = 3$ meses), para cada origen $t_0 \in \{24, \dots, T - H\}$ se reestiman `hw_add`, `hw_mul`, **Naive Estacional** ($\hat{y}_{t_0+h} = y_{t_0 - m + ((h-1)\bmod m)}$), **Naive** ($\hat{y}_{t_0+h} = y_{t_0-1}$) y **Media Móvil 3M** ($\frac{1}{3}\sum_{j=1}^3 y_{t_0-j}$), evaluando el promedio fuera de muestra:

$$\text{MAPE} = \frac{1}{M}\sum \frac{|y - \hat{y}|}{\max(10^{-9}, |y|)}, \quad \text{sMAPE} = \frac{1}{M}\sum \frac{2|y - \hat{y}|}{\max(10^{-9}, |y| + |\hat{y}|)}, \quad \text{MASE} = \frac{1}{M}\sum \frac{|y - \hat{y}|}{\frac{1}{t_0 - m}\sum_{t=m}^{t_0-1}|y_t - y_{t-m}|}$$

### 4.4 Descomposición `2×12` MA e Intervalos Bootstrap (`src/calc/forecast/decompose.js`, `bootstrap.js`)
- **Tendencia-ciclo $T_t$:** Media móvil centrada simétrica de orden $2 \times 12$ para $t \in [6,\, T-7]$:
  $$T_t = \frac{1}{12}\left(\frac{1}{2}y_{t-6} + \sum_{k=-5}^{5} y_{t+k} + \frac{1}{2}y_{t+6}\right)$$
  con extrapolación lineal OLS sobre $m = 12$ puntos en ambos extremos (equivalente a `extrapolate_trend='freq'` en `statsmodels.tsa.seasonal.seasonal_decompose`). Los índices estacionales $S_{t\bmod 12}$ se centran restando su media anual y el residuo es $R_t = y_t - T_t - S_t$.
- **Bootstrap de trayectorias futuras:** Se simulan $B = 500$ trayectorias recursivas (`DEFAULT_BOOT_SEED = 20261211`) muestreando con reemplazo desde los residuos históricos $\{e_1,\dots,e_T\}$ en cada paso $h = 1,\dots,H$ y propagando el error hacia la actualización de $\ell, b, s$. Las bandas al nivel $c \in \{0.80, 0.90, 0.95\}$ corresponden a los cuantiles empíricos tipo 7 de niveles $\alpha_{\text{lo}} = \frac{1-c}{2}$ y $\alpha_{\text{hi}} = 1 - \alpha_{\text{lo}}$.

---

## 5. Detección de Anomalías (`Z-MAD`, `IQR`, `GESD`) y Concentración `HHI`

- **Z-MAD (`src/calc/anomalies.js`):** A diferencia de la fórmula preliminar con piso en `Dashboard.html §2.3` ($\max(1.4826\,\text{MAD}, 0.04\,\tilde{x})$), el detector implementado aplica la escala robusta pura sobre los residuos estacionales $e_t$:
  $$\text{MAD} = \operatorname{Mediana}(|e_t - \tilde{e}|), \qquad Z_{\text{MAD},t} = \frac{e_t - \tilde{e}}{1.4826 \cdot \text{MAD}} \approx 0.67448975\,\frac{e_t - \tilde{e}}{\text{MAD}}$$
  Si $\text{MAD} = 0$, el vector devuelve ceros (sin división por cero). Un mes es atípico si $|Z_{\text{MAD},t}| > z_{\text{umbral}}$ (`1.8`, `2.1`, `2.8` o `3.0`).
- **Tukey IQR:** Marca valores fuera de $[Q_1 - 1.5\,\text{IQR},\; Q_3 + 1.5\,\text{IQR}]$, usando cuantiles lineales tipo 7 de Hyndman & Fan.
- **Rosner GESD (Generalized Extreme Studentized Deviate):** Prueba iterativa en $r = 1,\dots,r_{\max}$ ($r_{\max} = \lfloor 0.1 T \rfloor$), extrayendo secuencialmente la observación de mayor estadístico $R_i = \frac{|x_k - \bar{x}_i|}{s_i}$ frente al valor crítico:
  $$\lambda_i = \frac{(T - i)\,t_{p,\, T-i-1}}{\sqrt{(T - i - 1 + t_{p,\, T-i-1}^2)(T - i + 1)}}, \qquad p = 1 - \frac{\alpha}{2(T - i + 1)}, \quad \alpha = 0.05$$
  El número de atípicos es el mayor índice $k$ donde $R_k > \lambda_k$. Cada anomalía se enriquece vía `explainDriver()` atribuyendo la unidad y región de mayor brecha absoluta $|I_{\text{Real}} - I_{\text{Ppto}}|$ en ese mes.
- **Índice HHI (`src/calc/kpis.js`):** Con participación de ingresos $s_u = I_{\text{Real},u} / I_{\text{Real}}$ por unidad de negocio:
  $$\text{HHI} = \operatorname{round}\!\left(\sum_{u} (100\,s_u)^2\right) \in [0, 10{,}000]$$
  Clasificación determinista en `insights.js`: diversificada ($< 1{,}500$), concentración moderada ($1{,}500\text{–}2{,}500$) y concentración alta ($> 2{,}500$).

---

## 6. Correlación de Pearson y Regresión MCO con Diagnósticos (`src/calc/stats/`)

- **Matriz de Correlación $6\times 6$:** Evalúa $(Q,\; P,\; \text{Descuento }\%,\; \text{Marketing } \$,\; I_{\text{Real}},\; \text{EBITDA})$ mediante el coeficiente de Pearson $r$ y significancia bilateral Student-$t$:
  $$t = r\sqrt{\frac{n - 2}{1 - r^2}} \sim t_{n-2}$$
- **Mínimos Cuadrados Ordinarios (`ols.js`):** Admite especificación simple ($\text{EBITDA} \sim I_{\text{Real}}$) y multivariante ($\text{EBITDA} \sim Q + P + \text{Mkt}$) resolviendo el sistema escalado por columnas para estabilidad numérica:
  $$\hat{\beta} = (X^\top X)^{-1}X^\top y, \qquad \text{EE}(\hat{\beta}_j) = \sqrt{\hat{\sigma}^2\,[(X^\top X)^{-1}]_{jj}}, \qquad \hat{\sigma}^2 = \frac{\text{SSE}}{n - k}$$
  $$\text{IC}_{95\%}(\beta_j) = \hat{\beta}_j \pm t_{0.975,\,n-k}\,\text{EE}(\hat{\beta}_j)$$
- **Batería automática de diagnósticos y alertas:**
  1. **Durbin-Watson (autocorrelación):** $\text{DW} = \frac{\sum_{i=2}^n (e_i - e_{i-1})^2}{\sum_{i=1}^n e_i^2}$; alerta si $\text{DW} \notin [1.5, 2.5]$.
  2. **Breusch-Pagan (heterocedasticidad):** Regresión auxiliar $e^2 \sim X$, estadístico $\text{LM} = n R^2_{e^2} \sim \chi^2_{k-1}$; alerta si $p < 0.05$.
  3. **Jarque-Bera (normalidad):** $\text{JB} = \frac{n}{6}\left(S^2 + \frac{(K-3)^2}{4}\right) \sim \chi^2_2$; alerta si $p < 0.05$.
  4. **Distancia de Cook (puntos influyentes):** $D_i = \frac{e_i^2}{k\,\hat{\sigma}^2}\frac{h_{ii}}{(1 - h_{ii})^2}$ donde $h_{ii} = x_i^\top (X^\top X)^{-1} x_i$; alerta si $D_i > \frac{4}{n}$.
  5. **Q-Q Plot normal:** Cuantiles teóricos por aproximación de Blom $\Phi^{-1}\!\left(\frac{i + 1 - 0.375}{n + 0.25}\right)$ frente a residuos estandarizados ordenados.
  6. **Advertencia de endogeneidad paramétrica:** Si la serie activa proviene de datos simulados, advierte que la relación $\text{EBITDA} \sim I_{\text{Real}}$ refleja identidad contable sintética más que causalidad exógena.

---

## 7. Sensibilidad Determinista, Elasticidad, Equilibrio y DOL

A diferencia de la linealización $1 + \varepsilon\cdot\Delta P$ mencionada en `Dashboard.html §2.2`, [`src/calc/scenario.js`](../src/calc/scenario.js) implementa elasticidad constante isoelástica acotada por seguridad:

$$m_P = \max(0.2,\; 1 + \Delta P), \qquad m_Q = \max\big(0.2,\; (1 + \Delta Q)\cdot m_P^{\varepsilon}\big)$$

$$I_{\text{sim}} = I_{\text{base}}\,m_Q\,m_P, \qquad \text{COGS}_{\text{sim}} = \text{COGS}_{\text{base}}\,m_Q\,(1 + \Delta\text{COGS}), \qquad \text{OPEX}_{\text{sim}} = \text{OPEX}_{\text{base}}\,(1 + \Delta\text{OPEX})$$

$$\text{EBITDA}_{\text{sim}} = I_{\text{sim}} - \text{COGS}_{\text{sim}} - \text{OPEX}_{\text{sim}}, \qquad \text{FCF}_{\text{sim}} = \text{EBITDA}_{\text{sim}} - \big(\max(0, 0.24\,\text{EBITDA}_{\text{sim}}) + 0.026\,I_{\text{sim}}\big)$$

El VAN operativo anualizado a 5 años del módulo de escenarios proyecta crecimiento constante del $4\%$ anual descontado al WACC ($\ge 3\%$):
$$\text{VAN}_{5\text{A}} = \sum_{t=1}^{5} \frac{\text{FCF}_{\text{anual}}\,(1.04)^{t-1}}{(1 + \text{WACC})^t}$$

Sobre este motor se calculan en [`src/calc/sensitivity.js`](../src/calc/sensitivity.js):
- **Diagrama Tornado ($\pm 10\%$):** Impacto marginal en EBITDA al perturbar cada palanca $\pm 10\%$ respecto al escenario actual, ordenado por amplitud.
- **Gráfico Spider ($\pm 20\%$):** Trayectoria continua de 9 puntos en $[-20\%, +20\%]$ con paso $5\%$.
- **Mapa de Calor bidimensional (`9×9`):** Matriz $\Delta P \times \Delta Q \in [-20\%, +20\%]^2$.
- **Punto de Equilibrio y Apalancamiento Operativo:** Con $\text{CM} = I_{\text{sim}} - \text{COGS}_{\text{sim}}$ y razón de contribución $r_{\text{CM}} = \text{CM} / I_{\text{sim}}$:
  $$I_{\text{BE}} = \frac{\text{OPEX}_{\text{sim}}}{r_{\text{CM}}}, \qquad \text{Margen Seg.} = \frac{I_{\text{sim}} - I_{\text{BE}}}{I_{\text{sim}}}, \qquad \text{DOL} = \frac{\text{CM}}{\text{EBITDA}_{\text{sim}}}$$

---

## 8. Simulación Monte Carlo Correlacionada por Cholesky y LHS

[`src/calc/montecarlo/run.js`](../src/calc/montecarlo/run.js) y [`correlation.js`](../src/calc/montecarlo/correlation.js) simulan choques estocásticos correlacionados sobre $(\Delta Q, \Delta P, \Delta\text{COGS}, \Delta\text{OPEX})$ con desviaciones estándar $\sigma = (0.085,\, 0.042,\, 0.048,\, 0.038)$:

1. **Matrices de correlación $\Sigma$ y descomposición $\Sigma = L L^\top$ (Cholesky):**
   - `indep`: matriz identidad $I_4$.
   - `base`: $\rho_{QP} = -0.30,\; \rho_{QC} = 0.20,\; \rho_{QO} = 0.15,\; \rho_{PC} = 0.25,\; \rho_{PO} = 0.10,\; \rho_{CO} = 0.45$.
   - `stress`: $\rho_{QP} = -0.55,\; \rho_{QC} = 0.35,\; \rho_{QO} = 0.30,\; \rho_{PC} = 0.55,\; \rho_{PO} = 0.40,\; \rho_{CO} = 0.70$.
2. **Muestreo Estándar vs. Latin Hypercube Sampling (`lhs`):** En modo LHS, para cada dimensión $d \in \{1..4\}$ se permuta $\{0,\dots,N-1\}$ con Fisher-Yates y se estratifica $u_{d,i} = (\pi_d(i) + U)/N \mapsto z_{d,i} = \Phi^{-1}(u_{d,i})$.
3. **Transformación de Cópula Gaussiana hacia Marginales (`dists.js`):** Con vector correlacionado $\mathbf{z}_{\text{corr}} = L\,\mathbf{z}_{\text{indep}}$ y probabilidad uniforme $u_j = \Phi(z_{\text{corr},j})$:
   - **`truncnorm`** (normal truncada a $\pm 3\sigma$): $\mu + \sigma\,\Phi^{-1}(\Phi(-3) + u(\Phi(3)-\Phi(-3)))$.
   - **`lognorm`**: preserva media multiplicativa $m = \max(0.05, 1+\mu)$ y varianza relativa vía $s^2 = \ln(1 + \sigma^2/m^2)$, retornando $\exp(\ln m - \frac{1}{2}s^2 + s\Phi^{-1}(u)) - 1$.
   - **`triangular`**: simétrica con semiancho $a = \sigma\sqrt{6}$ alrededor de $\mu$.
4. **Métricas de Riesgo y Convergencia:** Con las $N \in \{2{,}000,\, 10{,}000\}$ simulaciones ordenadas de EBITDA:
   - **$\text{VaR}_{95\%}$ (déficit respecto a la media):** $\bar{X} - Q_{0.05}(X)$.
   - **$\text{CVaR}_{95\%}$ (Expected Shortfall):** $\bar{X} - \mathbb{E}[X \mid X \le Q_{0.05}(X)]$.
   - **Probabilidad de superar presupuesto:** $\frac{1}{N}\sum_{i=1}^N \mathbb{I}(X_i \ge \text{EBITDA}_{\text{Ppto}})$.
   - **Criterio de convergencia:** El semiancho relativo del IC al 95% de la media muestral es $h_{\text{rel}} = \frac{1.96\,\hat{\sigma}/\sqrt{N}}{|\bar{X}|}\times 100\%$. Se considera convergido si $h_{\text{rel}} < 0.5\%$ (reportando honestamente `"No convergido"` en $N=2{,}000$ cuando el apalancamiento operativo produce $h_{\text{rel}} > 0.5\%$).

---

## 9. Valoración DCF a 5 Años, Capital de Trabajo (CCC) y ROE DuPont

### 9.1 Capital de Trabajo (`src/calc/liquidity.js`)
Sobre los balances mensuales `arBal`, `invBal` y `apBal` agregados en el corte activo:

$$\text{DSO} = 30\,\frac{\sum \text{AR}}{\sum I_{\text{Real}}}, \qquad \text{DIO} = 30\,\frac{\sum \text{Inv}}{\sum \text{COGS}}, \qquad \text{DPO} = 30\,\frac{\sum \text{AP}}{\sum \text{COGS}}$$

$$\text{CCC} = \text{DSO} + \text{DIO} - \text{DPO}$$

Cuando hay al menos $24$ meses en la selección, calcula además la variación del último período de 12 meses frente a los 12 meses precedentes ($\Delta\text{DSO}, \Delta\text{DIO}, \Delta\text{DPO}, \Delta\text{CCC}$).

### 9.2 Valoración DCF (`src/calc/valuation.js`)
Partiendo del ingreso anualizado $I_{\text{anual}} = I_{\text{Real}}\cdot \frac{12}{n_{\text{meses}}}$ y margen EBITDA constante $m = \text{EBITDA}_{\text{Real}}/I_{\text{Real}}$, para $t = 1,\dots,5$ (exigiendo $g_\infty < \text{WACC}$ y $\text{WACC} > 0$):

$$I_t = I_{\text{anual}}(1 + g_5)^t, \qquad \text{EBIT}_t = m\,I_t - d_{\text{D\&A}}\,I_t, \qquad \text{NOPAT}_t = \begin{cases} \text{EBIT}_t(1-\tau) & \text{si }\text{EBIT}_t > 0 \\ \text{EBIT}_t & \text{en otro caso} \end{cases}$$

$$\Delta\text{NWC}_t = \frac{\text{CCC}}{365}(I_t - I_{t-1}), \qquad \text{FCF}_t = \text{NOPAT}_t + d_{\text{D\&A}}I_t - c_{\text{CAPEX}}I_t - \Delta\text{NWC}_t$$

$$\text{TV}_5 = \frac{\text{FCF}_5\,(1 + g_\infty)}{\text{WACC} - g_\infty}, \qquad \text{Valor Empresa (EV)} = \sum_{t=1}^{5}\frac{\text{FCF}_t}{(1+\text{WACC})^t} + \frac{\text{TV}_5}{(1+\text{WACC})^5}$$

### 9.3 Descomposición DuPont en 3 Factores (`src/calc/dupont.js`)
Usando parámetros estructurales estándar (`daPct = 2.2%`, `interestPct = 0.4%`, `taxRate = 24%`, `fixedAssetsToRev = 38%`, `cashToRev = 4%`, `debtToRev = 20%`) combinados con los saldos promedio reales de `AR`, `Inv` y `AP`:

$$\text{Margen Neto} = \frac{\text{Utilidad Neta}}{I_{\text{anual}}}, \qquad \text{Rotación Activos} = \frac{I_{\text{anual}}}{\text{Activos Totales}}, \qquad \text{Multiplicador Capital} = \frac{\text{Activos Totales}}{\text{Patrimonio}}$$

$$\text{ROE}_{\text{DuPont}} = \text{Margen Neto} \times \text{Rotación Activos} \times \text{Multiplicador Capital} \equiv \frac{\text{Utilidad Neta}}{\text{Patrimonio}}$$

---

## 10. Calidad de Datos (`0–100`) y Reconciliación Contable (`src/import/quality.js`, `mapper.js`)

Al importar un archivo local (`.csv` o `.json`), el motor calcula una puntuación compuesta sobre **100 puntos** formada por cuatro pilares acotados al rango indicado:

1. **Completitud (máx. $35$ pts):**
   $$S_{\text{comp}} = 35 \cdot \left(\frac{n_{\text{válidas}}}{N_{\text{leídas}}}\right)\cdot\left(1 - 0.25\,\bar{r}_{\text{nulos,opt}}\right)$$
   donde $\bar{r}_{\text{nulos,opt}}$ es la tasa media de vacíos entre las columnas opcionales mapeadas (`budget`, `cost`, `opex`, `ebitda`, `qty`).
2. **Esquema y Tipos (máx. $20$ pts):** Parte de $12$ pts base + hasta $8$ pts por ranuras opcionales cubiertas ($1.6$ pts c/u hasta $5$), menos penalización por errores de tipo ($20 \cdot \text{err}/N_{\text{leídas}}$) y $3$ pts por advertencia de tipo de columna.
3. **Unicidad y Atípicos (máx. $20$ pts):** Penaliza duplicados de clave `(ym|unit|region|segment)` hasta $-12$ pts y valores extremos en ingresos (`Z-MAD > 3.5` + negativos) hasta $-8$ pts.
4. **Reconciliación Contable EBITDA (máx. $25$ pts):** Cuando se mapea columna `EBITDA` reportado, verifica fila a fila:
   $$\big|\text{EBITDA}_{\text{reportado}} - (I_{\text{Real}} - \text{COGS} - \text{OPEX})\big| \le \max\big(\text{tol}_{\text{abs}},\; \text{tol}_{\text{rel}}\cdot\max(|I_{\text{Real}}|, 1)\big)$$
   con valores por defecto `tol_abs = $1.00` y `tol_rel = 0.005` (`0.5%`), asignando $25 \cdot \frac{\text{aprobadas}}{\text{verificadas}}$ pts ($20$ pts si hay costo sin EBITDA explícito; $15$ pts si ambos son derivados).

Los niveles de calidad son: **Óptima (`good`) $\ge 85$**, **Aceptable (`warn`) $65\text{–}84$** y **Riesgo (`risk`) $< 65$**.

---

## 11. Verificación Numérica Offline contra Python (`tests/fixtures/*.json`)

El script [`make_fixtures.py`](../tools/fixtures/make_fixtures.py) genera los valores de referencia independientes con `numpy`, `scipy` y `statsmodels`, validados por la suite `npm test` dentro de tolerancia estricta (`1e-6` en cálculos deterministas; $\pm 2\text{ EE}$ en distribuciones simuladas):

| Módulo JS | Fixture de referencia | Verificación clave |
| --- | --- | --- |
| `core/rng.js`, `core/format.js` | [`rng.json`](../tests/fixtures/rng.json), [`ui-expected.json`](../tests/fixtures/ui-expected.json) | Paridad bit a bit de Mulberry32 + Box-Muller y formato compacto |
| `data/generator.js`, `data/columnar.js` | [`generator.json`](../tests/fixtures/generator.json) | 2,592 filas por dataset, calendario `Feb–Ene` y sumas consolidadas |
| `calc/variance.js`, `calc/periods.js` | [`variance.json`](../tests/fixtures/variance.json) | PVM 3 factores, puente EBITDA 7 barras y comparativas |
| `calc/stats/basic.js`, `distributions.js`, `quantile.js` | [`stats.json`](../tests/fixtures/stats.json) | CDF/inversas (`norm`, `t`, `chi2`, `f`), cuantiles tipo 7 y Pearson |
| `calc/forecast/*`, `calc/anomalies.js` | [`forecast.json`](../tests/fixtures/forecast.json) | Holt-Winters, Nelder-Mead, `2×12` MA, backtest, bootstrap, Z-MAD/IQR/GESD |
| `calc/stats/ols.js` | [`ols.json`](../tests/fixtures/ols.json) | $\hat{\beta}$, EE, $t$, $p$, DW, Breusch-Pagan, Jarque-Bera y Cook |
| `calc/scenario.js`, `calc/montecarlo/*` | [`scenario.json`](../tests/fixtures/scenario.json), [`mc_reference.json`](../tests/fixtures/mc_reference.json) | Elasticidad, Tornado, cópula Cholesky, LHS, VaR/CVaR 95% |
| `calc/valuation.js`, `liquidity.js`, `dupont.js` | [`valuation.json`](../tests/fixtures/valuation.json) | `DSO/DIO/DPO/CCC`, EV DCF 5A + TV y ROE DuPont |
