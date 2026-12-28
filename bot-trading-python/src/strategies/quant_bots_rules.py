"""
Reglas Cuantitativas Determinísticas y Verificables de los 4 Algoritmos Especializados:
  - BOT A: Microtrading Intradía (15m con filtro tendencial 1H) y paridad de riesgo ATR (<= 0.85%/orden)
  - BOT B: Decisión Sistemática Diaria (1D) con Canal Bollinger, Markowitz SLSQP, GJR-GARCH y Salida Chandelier
  - BOT C: Estrategia Posicional de Largos y Contratos a Futuros Perpetuos (4H SWAP) con Carry 8h
  - BOT D: Red Neuronal Adiestrada MLP(32, 16) Regularizada L2 con Triple Estrategia de Salida ATR

Toda lógica de dimensionamiento, límites de exposición y firma SHA-256 es modular y libre de fuga futura.
"""
import hashlib
from dataclasses import dataclass
from typing import Any, Dict, List, Optional, Tuple

import numpy as np
import pandas as pd
import scipy.optimize as sco
from arch import arch_model
from sklearn.ensemble import HistGradientBoostingClassifier, HistGradientBoostingRegressor
from sklearn.linear_model import LogisticRegression
from sklearn.mixture import GaussianMixture
from sklearn.neural_network import MLPClassifier, MLPRegressor
from sklearn.preprocessing import StandardScaler

GENESIS_HASH = hashlib.sha256(b"JBZ-QUANT-ALGO-LEDGER-V5-TA-MLP-1000USD").hexdigest()


def fmt_px_dec(val: float) -> float:
    v = float(val)
    if v >= 100.0:
        return round(v, 2)
    if v >= 1.0:
        return round(v, 4)
    if 0.0 < abs(v) < 0.01:
        return float(f"{v:.6g}")
    return round(v, 5)


def calc_rsi(series: pd.Series, window: int = 14) -> pd.Series:
    delta = series.diff()
    up = delta.clip(lower=0.0).ewm(alpha=1.0 / window, adjust=False).mean()
    down = (-delta.clip(upper=0.0)).ewm(alpha=1.0 / window, adjust=False).mean()
    rs = up / (down + 1e-9)
    return (100.0 - (100.0 / (1.0 + rs))).fillna(50.0)


def calc_atr(df: pd.DataFrame, window: int = 14) -> pd.Series:
    prev_c = df["close"].shift(1)
    tr = pd.concat(
        [
            (df["high"] - df["low"]).abs(),
            (df["high"] - prev_c).abs(),
            (df["low"] - prev_c).abs(),
        ],
        axis=1,
    ).max(axis=1).ffill().fillna(1e-9)
    return tr.ewm(alpha=1.0 / window, adjust=False).mean().ffill().fillna(1e-9).clip(lower=1e-9)


def calc_stoch_k(df: pd.DataFrame, window: int = 14, smooth: int = 3) -> pd.Series:
    lo = df["low"].rolling(window, min_periods=3).min()
    hi = df["high"].rolling(window, min_periods=3).max()
    raw_k = 100.0 * (df["close"] - lo) / ((hi - lo) + 1e-9)
    return raw_k.rolling(smooth, min_periods=1).mean().fillna(50.0).clip(0.0, 100.0)


def calc_adx_di(df: pd.DataFrame, window: int = 14) -> Tuple[pd.Series, pd.Series, pd.Series]:
    up_move = df["high"].diff()
    down_move = -df["low"].diff()
    plus_dm = pd.Series(np.where((up_move > down_move) & (up_move > 0), up_move, 0.0), index=df.index)
    minus_dm = pd.Series(np.where((down_move > up_move) & (down_move > 0), down_move, 0.0), index=df.index)
    atr_s = calc_atr(df, window).replace(0.0, np.nan)
    plus_di = (100.0 * (plus_dm.ewm(alpha=1.0 / window, adjust=False).mean() / atr_s)).fillna(20.0)
    minus_di = (100.0 * (minus_dm.ewm(alpha=1.0 / window, adjust=False).mean() / atr_s)).fillna(20.0)
    dx = 100.0 * (plus_di - minus_di).abs() / (plus_di + minus_di + 1e-9)
    adx = dx.ewm(alpha=1.0 / window, adjust=False).mean().fillna(20.0)
    return adx, plus_di, minus_di


def calc_obv_slope(close_s: pd.Series, vol_s: pd.Series, window: int = 14) -> pd.Series:
    """Calcula la pendiente normalizada causal del On-Balance Volume (OBV) en [-1.0, +1.0]."""
    diff_c = close_s.diff().fillna(0.0)
    dir_sign = np.where(diff_c > 0.0, 1.0, np.where(diff_c < 0.0, -1.0, 0.0))
    vols = vol_s.fillna(0.0).clip(lower=0.0)
    obv = pd.Series(dir_sign * vols.values, index=close_s.index).cumsum()
    vol_win = vols.rolling(window, min_periods=3).sum() + 1e-9
    return ((obv - obv.shift(window).fillna(0.0)) / vol_win).fillna(0.0).clip(-1.0, 1.0)


def calc_structure_and_btc_metrics(
    close_df: pd.DataFrame,
    high_df: pd.DataFrame,
    low_df: pd.DataFrame,
    btc_col: str = "BTC",
    window: int = 20,
) -> Dict[str, pd.DataFrame]:
    """Calcula distancia a EMA 200, posición en canal máximo-mínimo, aceleración RSI(7-21) y relación con BTC."""
    anchor = btc_col if btc_col in close_df.columns else close_df.columns[0]
    ema200 = close_df.ewm(span=200, min_periods=1, adjust=False).mean().ffill().clip(lower=1e-8)
    ema200_dist = ((close_df / ema200) - 1.0).fillna(0.0).clip(-0.60, 1.20)
    hi_w = high_df.rolling(window, min_periods=1).max().ffill()
    lo_w = low_df.rolling(window, min_periods=1).min().ffill()
    range_pos = ((close_df - lo_w) / (hi_w - lo_w).clip(lower=1e-8)).fillna(0.5).clip(0.0, 1.0)
    rsi_accel = pd.DataFrame(
        {c: (calc_rsi(close_df[c], 7) - calc_rsi(close_df[c], 21)) / 50.0 for c in close_df.columns},
        index=close_df.index,
    ).fillna(0.0).clip(-1.0, 1.0)
    rets = close_df.pct_change().fillna(0.0)
    roc12 = close_df.pct_change(12).fillna(0.0)
    btc_corr = pd.DataFrame(
        {
            c: (
                pd.Series(1.0, index=close_df.index)
                if c == anchor
                else rets[c].rolling(24, min_periods=6).corr(rets[anchor]).fillna(0.6).clip(-1.0, 1.0)
            )
            for c in close_df.columns
        },
        index=close_df.index,
    )
    btc_rel = pd.DataFrame(
        {c: (roc12[c] - roc12[anchor]).fillna(0.0).clip(-0.50, 0.50) for c in close_df.columns},
        index=close_df.index,
    )
    return {
        "ema200_dist": ema200_dist,
        "range_pos": range_pos,
        "rsi_accel": rsi_accel,
        "btc_corr": btc_corr,
        "btc_rel": btc_rel,
    }


def compute_macd_pct(close_s: pd.Series) -> Tuple[pd.Series, pd.Series, pd.Series]:
    ema12 = close_s.ewm(span=12, adjust=False).mean()
    ema26 = close_s.ewm(span=26, adjust=False).mean()
    macd_line = ema12 - ema26
    sig_line = macd_line.ewm(span=9, adjust=False).mean()
    hist = macd_line - sig_line
    denom = close_s.clip(lower=1e-8)
    return (macd_line / denom) * 100.0, (sig_line / denom) * 100.0, (hist / denom) * 100.0


def compute_bollinger(close_s: pd.Series, window: int = 20, mult: float = 2.0):
    mid = close_s.rolling(window, min_periods=1).mean()
    sd = close_s.rolling(window, min_periods=1).std().fillna(0.0)
    up = mid + mult * sd
    dn = mid - mult * sd
    span = (up - dn).replace(0.0, np.nan)
    pct_b = ((close_s - dn) / span).fillna(0.5)
    bw_pct = (((up - dn) / mid.clip(lower=1e-8)) * 100.0).fillna(4.0)
    return mid, up, dn, pct_b, bw_pct


def _filter_gjr_garch_causal(r_pct: np.ndarray, refit_every: int, min_train: int) -> np.ndarray:
    """Filtra volatilidad condicional GJR-GARCH(1,1,1) Skew-t de forma estrictamente causal por bloques."""
    n = len(r_pct)
    out = np.full(n, np.nan, dtype=float)
    step = max(10, int(refit_every))
    for k in range(min_train, n, step):
        w_start = max(0, k - 540)
        train_slice = r_pct[w_start:k]
        if len(train_slice) < 30 or float(np.std(train_slice)) < 1e-8:
            continue
        try:
            am = arch_model(train_slice, vol="Garch", p=1, o=1, q=1, dist="skewt")
            res = am.fit(disp="off")
            params = res.params
            mu = float(params.get("mu", 0.0))
            omega = float(params.get("omega", 0.05))
            alpha = float(params.get("alpha[1]", 0.05))
            gamma = float(params.get("gamma[1]", 0.0))
            beta = float(params.get("beta[1]", 0.85))
            cond_vol = np.asarray(res.conditional_volatility, dtype=float)
            h_prev = float(cond_vol[-1]) ** 2
            if not all(np.isfinite(x) for x in (mu, omega, alpha, gamma, beta, h_prev)) or h_prev <= 0.0:
                continue
            out[k] = np.sqrt(max(1e-6, min(h_prev, 2500.0))) / 100.0
            k_end = min(n, k + step)
            for t in range(k + 1, k_end):
                e_prev = float(r_pct[t - 1]) - mu
                lev = gamma if e_prev < 0.0 else 0.0
                h_cur = omega + (alpha + lev) * (e_prev ** 2) + beta * h_prev
                if not np.isfinite(h_cur) or h_cur <= 0.0:
                    break
                h_prev = max(1e-6, min(h_cur, 2500.0))
                out[t] = np.sqrt(h_prev) / 100.0
        except Exception:
            continue
    return out


def compute_gjr_garch_vols(
    returns: pd.DataFrame,
    refit_every: int = 90,
    min_train: int = 80,
) -> pd.DataFrame:
    """Estima volatilidad condicional GJR-GARCH(1,1,1) Skew-t causal sin fuga de datos futuros."""
    vols = pd.DataFrame(index=returns.index, columns=returns.columns, dtype=float)
    n_rows = len(returns)
    for col in returns.columns:
        fallback_s = returns[col].rolling(20, min_periods=5).std()
        if n_rows > min_train + 20:
            r_pct = (returns[col].fillna(0.0).to_numpy(dtype=float)) * 100.0
            causal_arr = _filter_gjr_garch_causal(r_pct, refit_every=refit_every, min_train=min_train)
            s_garch = pd.Series(causal_arr, index=returns.index, dtype=float)
            vols[col] = s_garch.combine_first(fallback_s)
            continue
        try:
            am = arch_model(returns[col] * 100.0, vol="Garch", p=1, o=1, q=1, dist="skewt")
            res = am.fit(disp="off")
            vols[col] = np.asarray(res.conditional_volatility, dtype=float) / 100.0
        except Exception:
            vols[col] = fallback_s
    return vols.ffill().fillna(returns.expanding(min_periods=2).std()).fillna(0.03)


def calc_metrics(equity: np.ndarray, period_rets: np.ndarray, periods_per_year: float, label: str) -> Dict[str, Any]:
    n = max(1, len(period_rets))
    years = n / max(periods_per_year, 1e-6)
    eff_years = max(years, 1.0 / 365.0)
    eq0 = max(float(equity[0]), 1e-8)
    tot_ret = (float(equity[-1]) / eq0) - 1.0
    base_ratio = max(1e-6, float(equity[-1]) / eq0)
    cagr = float(np.clip((base_ratio ** (1.0 / eff_years)) - 1.0, -0.9999, 100.0))
    ann_vol = float(np.std(period_rets, ddof=1) * np.sqrt(periods_per_year)) if n > 2 else 0.0
    rf_p = 0.04 / periods_per_year
    std_r = float(np.std(period_rets, ddof=1)) if n > 1 else 0.0
    if n < 2 or std_r < 1e-6 or ann_vol < 1e-4:
        sharpe = 0.0
        sortino = 0.0
    else:
        excess_rets = period_rets - rf_p
        mean_ex = float(np.mean(excess_rets))
        sharpe = float(mean_ex / (std_r + 1e-9) * np.sqrt(periods_per_year))
        downside_diff = np.minimum(0.0, excess_rets)
        tdd = float(np.sqrt(np.mean(downside_diff ** 2)))
        if tdd > 1e-7:
            sortino = float((mean_ex / tdd) * np.sqrt(periods_per_year))
        else:
            sortino = sharpe

    peaks = np.maximum.accumulate(equity)
    dd = (equity - peaks) / np.maximum(peaks, 1e-8)
    max_dd = float(np.min(dd))
    calmar = float(cagr / max(abs(max_dd), 1e-6))

    bars_per_day = max(1, int(round(periods_per_year / 365.0)))
    if bars_per_day > 1 and n >= bars_per_day * 5:
        n_days_full = n // bars_per_day
        trimmed = np.asarray(period_rets[-n_days_full * bars_per_day:], dtype=float).reshape(n_days_full, bars_per_day)
        daily_sample = np.prod(1.0 + trimmed, axis=1) - 1.0
    elif bars_per_day > 1 and n > 10:
        daily_sample = np.asarray(period_rets, dtype=float) * np.sqrt(float(bars_per_day))
    else:
        daily_sample = np.asarray(period_rets, dtype=float)

    if len(daily_sample) >= 5:
        p5 = float(np.percentile(daily_sample, 5))
        var_95 = p5 * 100.0
        tail = daily_sample[daily_sample <= p5]
        cvar_95 = float(np.mean(tail) * 100.0) if len(tail) > 0 else var_95
    else:
        var_95 = 0.0
        cvar_95 = 0.0
    win_pct = float(np.mean(period_rets > 0) * 100.0)

    return {
        "label": label,
        "base_usd": round(float(equity[0]), 2),
        "final_usd": round(float(equity[-1]), 2),
        "net_pnl_usd": round(float(equity[-1] - equity[0]), 2),
        "total_return_pct": round(float(tot_ret * 100.0), 2),
        "cagr_pct": round(float(cagr * 100.0), 2),
        "annual_vol_pct": round(float(ann_vol * 100.0), 2),
        "sharpe": round(sharpe, 2),
        "sortino": round(sortino, 2),
        "calmar": round(calmar, 2),
        "var_95_daily_pct": round(var_95, 2),
        "cvar_95_daily_pct": round(cvar_95, 2),
        "max_drawdown_pct": round(float(max_dd * 100.0), 2),
        "win_rate_pct": round(win_pct, 1),
    }


@dataclass(frozen=True)
class BotAConfig:
    """Parámetros de ejecución de BOT A. Flags por defecto reproducen comportamiento histórico."""

    fee_rate: float = 0.0012
    max_risk_per_trade_pct: float = 0.0050
    max_position_weight: float = 0.24
    max_total_invested: float = 0.68
    max_open_positions: int = 3
    daily_circuit_breaker_pct: float = -0.020
    sl_atr_mult: float = 2.00
    tp_atr_mult: float = 3.60
    trail_activate_atr: float = 1.20
    trail_dist_atr: float = 1.45
    trail_floor_mult: float = 1.0065
    partial_tp_atr: float = 1.75
    partial_tp_frac: float = 0.45
    min_atr_pct: float = 0.0036
    min_adx_1h_trend: float = 20.0
    min_vol_rel_trend: float = 1.08
    min_vol_rel_rebound: float = 1.25
    min_order_usd: float = 45.0
    sl_cooldown_bars: int = 8
    # Flag S2: prioriza candidatos simultáneos por score (vrel * roc10 / atr_pct) en vez de orden de lista.
    rank_candidates: bool = False
    # Flag S3: usa eff_atr y min_leg_usd escalado en protecciones en tiempo real.
    rt_use_eff_atr: bool = False
    # Flag Wave-1+: deshabilita el cierre prematuro EMA9/21 para preservar asimetría TP/trailing.
    asymmetric_exit_tuning: bool = False
    # Flags Wave-3 (defaults preservan replay base bit-a-bit).
    slippage_mode: str = "none"
    slippage_extra_bps: float = 1.0
    max_pair_spread_bps: float = 12.0
    require_positive_obv: bool = False
    exclude_forming_bar: bool = False
    check_entry_bar_sl: bool = False

    def __post_init__(self) -> None:
        if self.slippage_mode not in ("none", "spread_half_plus"):
            raise ValueError(f"slippage_mode inválido: {self.slippage_mode!r}")


@dataclass(frozen=True)
class BotBConfig:
    """Parámetros de ejecución y slippage para BOT B. Por defecto slippage_mode='none'."""

    # Flag S4: 'none' (comportamiento actual) | 'spread_half_plus' (spread_bps/2 + extra_bps).
    slippage_mode: str = "none"
    slippage_extra_bps: float = 1.0
    # Flags Wave-3 (defaults preservan replay base bit-a-bit).
    disable_contrarian_dip: bool = False
    max_pair_spread_bps: float = 99.0
    cppi_dd_scale_enabled: bool = False
    exclude_forming_bar: bool = False

    def __post_init__(self) -> None:
        if self.slippage_mode not in ("none", "spread_half_plus"):
            raise ValueError(f"slippage_mode inválido: {self.slippage_mode!r}")


@dataclass(frozen=True)
class BotCConfig:
    """Parámetros de ejecución de BOT C. Flags por defecto reproducen comportamiento histórico."""

    fee_rate: float = 0.0005
    max_gross_leverage: float = 0.70
    sl_atr_mult: float = 2.85
    tp_stop_ratio: float = 1.60
    trail_activate_atr: float = 2.00
    trail_dist_atr: float = 1.95
    trail_floor_long: float = 1.004
    trail_floor_short: float = 0.996
    sl_cooldown_bars: int = 3
    sl_cooldown_hours: int = 8
    # Flag S4: 'none' | 'spread_half_plus'
    slippage_mode: str = "none"
    slippage_extra_bps: float = 1.0
    # Flag S5: intenta usar histórico real de OI en el replay cuando esté disponible en el cliente.
    replay_oi_filter: bool = False
    # Flag Wave-1+: separa criterios de entrada vs mantenimiento (histéresis) para evitar whipsaw 4H.
    exit_hysteresis: bool = False
    # Flag Opción A: usa velas nativas USDT-SWAP 4H para alinear indicadores de BOT C con el contrato operado.
    use_swap_candles: bool = False
    # Flag Wave-2 (Escudo de Rentabilidad CPPI + Freno de Rachas + Régimen Short):
    profit_shield: bool = False
    cppi_activate_profit_pct: float = 0.030
    cppi_lock_fraction: float = 0.45
    cppi_min_scale: float = 0.60
    cppi_cooldown_bars: int = 4
    max_loss_streak: int = 4
    streak_cooldown_bars: int = 6
    multi_stop_cooldown_bars: int = 3
    universal_sl_cooldown: bool = False
    # Flags Wave-3 (defaults preservan replay base bit-a-bit).
    wire_gatekeeper_risk: bool = False
    block_lateral_entries: bool = False
    max_pair_spread_bps: float = 99.0
    dynamic_funding_interval: bool = False
    exclude_forming_bar: bool = False

    def __post_init__(self) -> None:
        if self.slippage_mode not in ("none", "spread_half_plus"):
            raise ValueError(f"slippage_mode inválido: {self.slippage_mode!r}")


@dataclass(frozen=True)
class BotDConfig:
    """
    Parámetros y flags de Fase 3 para BOT D (ensemble 4H).
    Default reproduce exactamente la ventana (3600 filas, 960 velas 4H) y reglas históricas.
    """

    # Flag S2: prioriza candidatos simultáneos por |p_bull - p_bear| ajustado por pred_net_ret.
    rank_candidates: bool = False
    # Flag S4: 'none' | 'spread_half_plus'
    slippage_mode: str = "none"
    slippage_extra_bps: float = 1.0
    # Parámetros S6 / Opción A: ventana de entrenamiento y descarga paginada 4H (<= 3,000 velas).
    train_max_rows: int = 3600
    fetch_bars_4h: int = 960
    # Flag S6: calibración Platt OOS sobre probabilidades del ensemble 3-clases.
    calibrate_probs: bool = False
    # Flag Opción A: compuerta defensiva por Brier Skill Score OOS (veta < -0.05; escala 0.65x en [-0.05, 0)).
    brier_skill_gate: bool = False
    # Flag Wave-2: impide promover un retador con BSS < -0.05 sobre un campeón sano (BSS >= -0.05).
    bss_promotion_guard: bool = False
    # Flags Wave-3 (defaults preservan replay base bit-a-bit).
    max_pair_spread_bps: float = 99.0
    post_gap_causal_order: bool = False
    strict_oos_holdout_model: bool = False
    exclude_forming_bar: bool = False

    def __post_init__(self) -> None:
        if self.slippage_mode not in ("none", "spread_half_plus"):
            raise ValueError(f"slippage_mode inválido: {self.slippage_mode!r}")
        if int(self.fetch_bars_4h) < 1 or int(self.fetch_bars_4h) > 3000:
            raise ValueError(
                f"fetch_bars_4h={self.fetch_bars_4h} excede el máximo de 3000 velas paginadas en MultiExchangeCryptoOracle."
            )


def update_daily_equity_anchor(
    pf_state: Dict[str, Any],
    ts_utc: Any,
    cur_eq: float,
) -> float:
    """Actualiza de forma causal el ancla diaria UTC (00:00 UTC) y retorna el rendimiento relativo del día."""
    day_val = ts_utc.date() if hasattr(ts_utc, "date") else ts_utc
    day_str = day_val.strftime("%Y-%m-%d") if hasattr(day_val, "strftime") else str(day_val)[:10]
    prev_day = pf_state.get("cur_day")
    prev_str = prev_day.strftime("%Y-%m-%d") if hasattr(prev_day, "strftime") else (str(prev_day)[:10] if prev_day is not None else "")
    eq_val = max(1e-6, float(cur_eq))
    if prev_str != day_str:
        pf_state["cur_day"] = day_val
        pf_state["day_anchor_eq"] = eq_val
        pf_state["circuit_halted_day"] = False
    elif float(pf_state.get("day_anchor_eq", 0.0) or 0.0) <= 0.0:
        pf_state["day_anchor_eq"] = eq_val
    anchor = max(float(pf_state.get("day_anchor_eq", eq_val)), 1e-6)
    return (eq_val - anchor) / anchor


@dataclass(frozen=True)
class RiskGatekeeperConfig:
    """Parámetros del gatekeeper de riesgo (Nivel 3). Flags S1/S7 apagados por defecto."""

    base_risk_per_trade_pct: float = 0.0050
    daily_loss_limit_pct: float = -0.020
    kill_switch_drawdown_pct: float = -0.085
    max_spread_bps: float = 12.0
    max_cross_exchange_bps: float = 45.0
    min_net_rr_ratio: float = 1.50
    dd_lookback_bars: int = 540
    # Flag S1: evalúa RR neto tras costos (2*fee + 2*slippage) contra net_rr_min.
    use_net_rr: bool = False
    net_rr_min: float = 1.30
    # Flag S7: gobernador de beta BTC agregado en portafolios A–D.
    portfolio_governor_enabled: bool = False
    max_abs_beta: float = 0.60


def advance_drawdown_guard_state(
    pf_state: Dict[str, Any],
    equity_curve: List[float],
    dd_limit: float = -0.085,
    cooldown_bars: int = 36,
    lookback_bars: int = 540,
    recovery_gain_pct: float = 0.030,
    recovery_extra_loss_pct: float = -0.045,
) -> Dict[str, Any]:
    """
    Gestiona de forma causal el freno por drawdown acumulado evitando bloqueos perpetuos en liquidez:
      - Al perforar `dd_limit` sobre la ventana activa: activa enfriamiento por `cooldown_bars` barras (`scale=0.0`).
      - Al concluir el enfriamiento: re-ancla referencia y pasa a modo recuperación (`scale=0.50`) con stop secundario `recovery_extra_loss_pct`.
      - Al recuperar `recovery_gain_pct` desde el piso post-pausa (o marcar nuevo máximo de ventana): restablece escala normal (`scale=1.0`).
    """
    n_eq = len(equity_curve) if equity_curve is not None else 0
    cur_eq = float(equity_curve[-1]) if n_eq > 0 else 1000.0
    cd_rem = int(pf_state.get("dd_cooldown_rem", 0) or 0)
    rec_active = bool(pf_state.get("dd_recovery_active", False))
    anchor_eq = float(pf_state.get("dd_anchor_eq", cur_eq) or cur_eq)
    post_peak = float(pf_state.get("dd_post_halt_peak", cur_eq) or cur_eq)
    bars_since = int(pf_state.get("dd_bars_since_halt", 0) or 0)

    if cd_rem > 0:
        cd_rem -= 1
        bars_since += 1
        pf_state["dd_cooldown_rem"] = cd_rem
        pf_state["dd_bars_since_halt"] = bars_since
        pf_state["dd_anchor_eq"] = cur_eq
        pf_state["dd_post_halt_peak"] = cur_eq
        if cd_rem > 0:
            return {"halted": True, "recovery": False, "scale": 0.0, "active_dd_pct": 0.0, "veto_code": "KILL_SWITCH_COOLDOWN"}
        pf_state["dd_recovery_active"] = True
        pf_state["dd_bars_since_halt"] = 1
        return {"halted": False, "recovery": True, "scale": 0.50, "active_dd_pct": 0.0, "veto_code": None}

    if rec_active:
        bars_since += 1
        post_peak = max(post_peak, cur_eq)
        pf_state["dd_bars_since_halt"] = bars_since
        pf_state["dd_post_halt_peak"] = post_peak
        rec_dd = (cur_eq - post_peak) / max(post_peak, 1e-6)
        if rec_dd <= recovery_extra_loss_pct:
            pf_state["dd_cooldown_rem"] = max(1, int(cooldown_bars))
            pf_state["dd_recovery_active"] = False
            pf_state["dd_anchor_eq"] = cur_eq
            pf_state["dd_post_halt_peak"] = cur_eq
            pf_state["dd_bars_since_halt"] = 1
            return {"halted": True, "recovery": False, "scale": 0.0, "active_dd_pct": round(rec_dd * 100.0, 2), "veto_code": "KILL_SWITCH_DRAWDOWN"}
        w_full = min(n_eq, max(2, int(lookback_bars)))
        win_full = float(max(equity_curve[-w_full:])) if n_eq > 0 else cur_eq
        if cur_eq >= anchor_eq * (1.0 + recovery_gain_pct) or cur_eq >= win_full:
            pf_state["dd_recovery_active"] = False
            return {"halted": False, "recovery": False, "scale": 1.0, "active_dd_pct": round(rec_dd * 100.0, 2), "veto_code": None}
        return {"halted": False, "recovery": True, "scale": 0.50, "active_dd_pct": round(rec_dd * 100.0, 2), "veto_code": None}

    if bars_since > 0:
        bars_since += 1
        pf_state["dd_bars_since_halt"] = bars_since
        eff_win = min(n_eq, max(2, int(lookback_bars)), bars_since)
    else:
        eff_win = min(n_eq, max(2, int(lookback_bars)))
    peak_eq = float(max(equity_curve[-max(1, eff_win):])) if n_eq > 0 else cur_eq
    cur_dd = (cur_eq - peak_eq) / max(peak_eq, 1e-6)
    if cur_dd <= dd_limit:
        pf_state["dd_cooldown_rem"] = max(1, int(cooldown_bars))
        pf_state["dd_recovery_active"] = False
        pf_state["dd_anchor_eq"] = cur_eq
        pf_state["dd_post_halt_peak"] = cur_eq
        pf_state["dd_bars_since_halt"] = 1
        return {"halted": True, "recovery": False, "scale": 0.0, "active_dd_pct": round(cur_dd * 100.0, 2), "veto_code": "KILL_SWITCH_DRAWDOWN"}
    return {"halted": False, "recovery": False, "scale": 1.0, "active_dd_pct": round(cur_dd * 100.0, 2), "veto_code": None}


def compute_side_slippage_bps(
    spread_bps: float = 0.0,
    extra_bps: float = 1.0,
    mode: str = "none",
) -> float:
    """Retorna slippage por lado en bps según `mode` ('none' o 'spread_half_plus')."""
    if mode != "spread_half_plus":
        return 0.0
    sp = max(0.0, float(spread_bps)) if np.isfinite(float(spread_bps)) else 0.0
    ex = max(0.0, float(extra_bps)) if np.isfinite(float(extra_bps)) else 0.0
    return sp * 0.5 + ex


def apply_adverse_slippage(
    px: float,
    side: str,
    spread_bps: float = 0.0,
    extra_bps: float = 1.0,
    mode: str = "none",
) -> float:
    """Aplica slippage adverso al precio de ejecución en entradas/salidas a mercado (BUY/COVER suben, SELL/SHORT bajan)."""
    px_f = float(px)
    if mode != "spread_half_plus" or not np.isfinite(px_f) or px_f <= 0.0:
        return px_f
    slip_bps = compute_side_slippage_bps(spread_bps=spread_bps, extra_bps=extra_bps, mode=mode)
    if slip_bps <= 0.0:
        return px_f
    slip_frac = slip_bps / 10000.0
    side_u = str(side or "").upper()
    if side_u in ("BUY", "COVER"):
        return px_f * (1.0 + slip_frac)
    if side_u in ("SELL", "SHORT"):
        return max(1e-9, px_f * (1.0 - slip_frac))
    raise ValueError(f"Lado de orden desconocido para slippage: {side!r}")


def evaluate_risk_gatekeeper(
    equity_curve: List[float],
    day_anchor_eq: float,
    current_invested_ratio: float,
    max_invested_ratio: float,
    spread_bps: float = 1.0,
    cross_exchange_bps: float = 2.0,
    regime_info: Optional[Dict[str, Any]] = None,
    rr_ratio: float = 2.0,
    cfg: RiskGatekeeperConfig = RiskGatekeeperConfig(),
    dd_guard: Optional[Dict[str, Any]] = None,
    tp_pct: Optional[float] = None,
    sl_pct: Optional[float] = None,
    fee_rate: float = 0.0,
    slippage_bps: float = 0.0,
) -> Dict[str, Any]:
    """
    Módulo independiente de Inteligencia de Capital y Riesgo (Nivel 3) con control pre-ejecución:
      1) Parada por drawdown máximo acumulado en ventana activa (<= -8.50%) con enfriamiento y reentrada 0.50x
      2) Límite máximo de pérdida diaria (<= -2.00%)
      3) Filtro de liquidez / spread Bid-Ask (<= 12 bps)
      4) Verificación de consistencia entre libros OKX/Bybit/KuCoin (<= 45 bps)
      5) Tope de exposición simultánea y relación riesgo-beneficio mínima (>= 1.50)
    """
    n_eq = len(equity_curve) if equity_curve is not None else 0
    cur_eq = float(equity_curve[-1]) if n_eq > 0 else 1000.0
    lb = max(2, int(cfg.dd_lookback_bars)) if cfg.dd_lookback_bars > 0 else max(1, n_eq)
    peak_eq = float(max(equity_curve[-min(n_eq, lb):])) if n_eq > 0 else cur_eq
    current_dd = (cur_eq - peak_eq) / max(peak_eq, 1e-6)
    daily_pnl = (cur_eq - float(day_anchor_eq)) / max(float(day_anchor_eq), 1e-6)

    guard_scale = float(dd_guard.get("scale", 1.0)) if dd_guard is not None else 1.0
    risk_mult = float((regime_info or {}).get("risk_multiplier", 1.0))
    sl_buf = float((regime_info or {}).get("sl_atr_buffer", 1.0))
    eff_risk = float(np.clip(cfg.base_risk_per_trade_pct * risk_mult, 0.0020, 0.0060)) * (guard_scale if guard_scale > 0.0 else 1.0)
    eff_max_inv = float(max_invested_ratio) * (0.55 if (dd_guard and dd_guard.get("recovery")) else 1.0)

    veto_code: Optional[str] = None
    if dd_guard is not None:
        if dd_guard.get("halted"):
            veto_code = str(dd_guard.get("veto_code") or "KILL_SWITCH_DRAWDOWN")
    elif current_dd <= cfg.kill_switch_drawdown_pct:
        veto_code = "KILL_SWITCH_DRAWDOWN"

    if veto_code is None:
        if daily_pnl <= cfg.daily_loss_limit_pct:
            veto_code = "DAILY_LOSS_LIMIT"
        elif float(spread_bps) > cfg.max_spread_bps:
            veto_code = "LIQUIDITY_SPREAD_HIGH"
        elif float(cross_exchange_bps) > cfg.max_cross_exchange_bps:
            veto_code = "ORACLE_DIVERGENCE"
        elif float(current_invested_ratio) >= eff_max_inv - 1e-4:
            veto_code = "EXPOSURE_CAP_REACHED"
        else:
            if cfg.use_net_rr and tp_pct is not None and sl_pct is not None:
                costo_rt = 2.0 * max(0.0, float(fee_rate)) + 2.0 * max(0.0, float(slippage_bps)) / 10000.0
                eff_rr = (float(tp_pct) - costo_rt) / max(float(sl_pct) + costo_rt, 1e-9)
                rr_min_req = float(cfg.net_rr_min)
            else:
                eff_rr = float(rr_ratio)
                rr_min_req = float(cfg.min_net_rr_ratio)
            if eff_rr < rr_min_req:
                veto_code = "RR_BELOW_MINIMUM"

    rep_dd_pct = float(dd_guard["active_dd_pct"]) if (dd_guard is not None and "active_dd_pct" in dd_guard) else round(current_dd * 100.0, 2)
    return {
        "approved": veto_code is None,
        "veto_code": veto_code,
        "effective_risk_pct": round(eff_risk, 6),
        "sl_buffer_mult": round(sl_buf, 3),
        "current_dd_pct": rep_dd_pct,
        "daily_pnl_pct": round(daily_pnl * 100.0, 2),
        "recovery_mode": bool(dd_guard.get("recovery")) if dd_guard is not None else False,
        "risk_scale": round(guard_scale, 2),
    }


def init_bot_a_state(coins: List[str], base_cap: float = 1000.0) -> Dict[str, Any]:
    return {
        "cash_usd": float(base_cap),
        "units": {c: 0.0 for c in coins},
        "entry": {c: 0.0 for c in coins},
        "entry_fee": {c: 0.0 for c in coins},
        "partial_taken": {c: False for c in coins},
        "peak": {c: 0.0 for c in coins},
        "sl": {c: 0.0 for c in coins},
        "tp": {c: 0.0 for c in coins},
        "sl_buf": {c: 1.0 for c in coins},
        "fees_cum": 0.0,
        "eq_curve": [float(base_cap)],
        "rets": [],
        "trades": [],
        "cur_day": None,
        "day_anchor_eq": float(base_cap),
        "circuit_halted_day": False,
    }


def step_bot_a_microtrading(
    state: Dict[str, Any],
    ts: pd.Timestamp,
    coins: List[str],
    bar_open_prev: Dict[str, float],
    bar_close_prev: Dict[str, float],
    bar_close_cur: Dict[str, float],
    bar_low_cur: Dict[str, float],
    bar_high_cur: Dict[str, float],
    atr_prev: Dict[str, float],
    ema9_prev: Dict[str, float],
    ema21_prev: Dict[str, float],
    ema21_1h_prev: Dict[str, float],
    ema55_1h_prev: Dict[str, float],
    roc10_prev: Dict[str, float],
    mh_prev: Dict[str, float],
    mh_prev2: Dict[str, float],
    pb_prev: Dict[str, float],
    pb_prev2: Dict[str, float],
    rsi_prev: Dict[str, float],
    vrel_prev: Dict[str, float],
    breadth_1h: float,
    cfg: BotAConfig = BotAConfig(),
    adx_1h_prev: Optional[Dict[str, float]] = None,
    obv_prev: Optional[Dict[str, float]] = None,
    ema200_dist_prev: Optional[Dict[str, float]] = None,
    regime_code: Optional[str] = None,
    spread_bps_map: Optional[Dict[str, float]] = None,
    risk_mult: float = 1.0,
    cross_bps_map: Optional[Dict[str, float]] = None,
    gatekeeper_cfg: RiskGatekeeperConfig = RiskGatekeeperConfig(),
    bar_open_cur: Optional[Dict[str, float]] = None,
    allow_long_entries: bool = True,
    allow_short_entries: bool = True,
) -> None:
    """
    Ejecuta un paso intradía (15m con filtro 1H) de BOT A respetando:
      - Límite máximo de pérdida diaria (-2.00% desde apertura diaria UTC) y RiskGatekeeper pre-ejecución
      - Filtro mínimo de rango ATR/Precio (>= 0.36%), ADX 1H (>= 20), liquidez Bid-Ask (<= 12 bps) y régimen
      - Dimensionamiento por paridad ATR (riesgo base 0.50% modulado por régimen, tope 24%/par, máx. 68% total)
      - Salidas estrictamente causales (sin fuga intra-barra y con slippage de gap de apertura):
        SL 2.00x ATR, Toma Parcial 45% (1.75x ATR), Trailing Stop dinámico (+0.65% piso neto) tras +1.20x ATR y TP objetivo 3.60x ATR
    """
    entry_fee_map = state.setdefault("entry_fee", {c: 0.0 for c in coins})
    partial_map = state.setdefault("partial_taken", {c: False for c in coins})
    sl_buf_map = state.setdefault("sl_buf", {c: 1.0 for c in coins})
    sl_cd_map = state.setdefault("sl_cooldown_step", {c: -1 for c in coins})
    sl_cd_until_map = state.setdefault("sl_cooldown_until_utc", {c: "" for c in coins})
    ts_cur_str = ts.strftime("%Y-%m-%d %H:%M")
    bar_step_a = int(state.get("bar_step_a", 0)) + 1
    state["bar_step_a"] = bar_step_a
    prev_eq = state["eq_curve"][-1]
    daily_dd = update_daily_equity_anchor(state, ts, prev_eq)

    dd_guard_a = advance_drawdown_guard_state(
        state, state["eq_curve"], dd_limit=-0.085, cooldown_bars=96, lookback_bars=960,
        recovery_gain_pct=0.025, recovery_extra_loss_pct=-0.040,
    )
    if daily_dd <= cfg.daily_circuit_breaker_pct or state.get("circuit_halted_day") or dd_guard_a["halted"]:
        if daily_dd <= cfg.daily_circuit_breaker_pct:
            state["circuit_halted_day"] = True
        act_halt_lbl = "PARADA DRAWDOWN ACUMULADO (-8.5%)" if dd_guard_a["halted"] and not state.get("circuit_halted_day") else "CORTE DIARIO RIESGO (-2.0%)"
        for c in coins:
            qty = state["units"][c]
            if qty > 0.0:
                b_lo, b_hi = float(bar_low_cur[c]), float(bar_high_cur[c])
                px_exec = float(np.clip(float(bar_close_cur[c]), b_lo, b_hi))
                gross = qty * px_exec
                fee = gross * cfg.fee_rate
                ent_fee = float(entry_fee_map.get(c, 0.0))
                pnl_u = gross - fee - (qty * state["entry"][c]) - ent_fee
                fee_legs = 2.0 if ent_fee > 0.0 else 1.0
                pnl_p = ((px_exec / max(state["entry"][c], 1e-8)) - 1.0) * 100.0 - (fee_legs * cfg.fee_rate * 100.0)
                state["cash_usd"] += gross - fee
                state["fees_cum"] += fee
                state["trades"].append({
                    "bot_id": "bot_a", "bot_code": "BOT A",
                    "time_utc": ts.strftime("%Y-%m-%d %H:%M UTC"), "ts_iso": ts.strftime("%Y-%m-%d %H:%M"),
                    "coin": c, "instrument": f"{c}-USDT", "side_type": "CLOSE",
                    "action": act_halt_lbl,
                    "units": round(qty, 6), "price": fmt_px_dec(px_exec),
                    "bar_low": fmt_px_dec(b_lo), "bar_high": fmt_px_dec(b_hi),
                    "volume_rel": round(float(vrel_prev[c]), 2),
                    "notional_usd": round(gross, 2), "fee_usd": round(fee, 3),
                    "realized_pnl_usd": round(pnl_u, 2), "realized_pnl_pct": round(pnl_p, 2),
                    "telemetry": f"Corte Intradía={daily_dd*100:.2f}% | Vol={float(vrel_prev[c]):.2f}x",
                })
                state["units"][c] = 0.0
                state["sl"][c] = 0.0
                state["tp"][c] = 0.0
                entry_fee_map[c] = 0.0
                partial_map[c] = False
                sl_buf_map[c] = 1.0
        cur_eq = state["cash_usd"] + sum(state["units"][c] * float(bar_close_cur[c]) for c in coins)
        state["rets"].append((cur_eq / prev_eq) - 1.0)
        state["eq_curve"].append(cur_eq)
        return

    def _try_open_a(cand_a: Dict[str, Any]) -> bool:
        c_sym = cand_a["c"]
        if state["units"][c_sym] > 0.0:
            return False
        open_count = sum(1 for k in coins if state["units"][k] > 0.0)
        invested_now = sum(state["units"][k] * float(bar_close_prev[k]) for k in coins)
        eq_est = state["cash_usd"] + invested_now
        inv_ratio = invested_now / max(eq_est, 1.0)
        eff_cap_a = cfg.max_total_invested * (0.55 if dd_guard_a["recovery"] else 1.0)
        if not ((cand_a["setup_trend"] or cand_a["setup_bb_reclaim"]) and open_count < cfg.max_open_positions and inv_ratio < eff_cap_a):
            return False
        px_prev_c = cand_a["px_prev"]
        b_lo_c = cand_a["b_lo"]
        b_hi_c = cand_a["b_hi"]
        atr_v_c = cand_a["atr_v"]
        atr_pct_c = cand_a["atr_pct"]
        adx_1h_val_c = cand_a["adx_1h_val"]
        obv_val_c = cand_a["obv_val"]
        vrel_c = cand_a["vrel"]
        sl_buf = 1.15 if regime_code == "ALTA_VOLATILIDAD" else 1.00
        tp_ratio = (cfg.tp_atr_mult / (cfg.sl_atr_mult * sl_buf)) if cand_a["setup_trend"] else 1.75
        stop_dist_pct = max(0.0085, (cfg.sl_atr_mult * sl_buf * atr_v_c) / max(px_prev_c, 1e-6))
        sp_val = float(spread_bps_map.get(c_sym, 1.0)) if spread_bps_map is not None else 1.0
        cx_val = float(cross_bps_map.get(c_sym, 2.0)) if cross_bps_map is not None else 2.0
        if cfg.max_pair_spread_bps < 12.0 and sp_val > cfg.max_pair_spread_bps:
            return False
        slip_active_a = cfg.slippage_mode != "none"
        sbps_a = compute_side_slippage_bps(sp_val, cfg.slippage_extra_bps, cfg.slippage_mode)
        gate_a = evaluate_risk_gatekeeper(
            state["eq_curve"],
            state["day_anchor_eq"],
            inv_ratio,
            cfg.max_total_invested,
            spread_bps=sp_val,
            cross_exchange_bps=cx_val,
            regime_info={"risk_multiplier": float(risk_mult), "sl_atr_buffer": sl_buf},
            rr_ratio=tp_ratio,
            cfg=gatekeeper_cfg,
            dd_guard=dd_guard_a,
            tp_pct=tp_ratio * stop_dist_pct,
            sl_pct=stop_dist_pct,
            fee_rate=cfg.fee_rate,
            slippage_bps=sbps_a,
        )
        if not gate_a["approved"]:
            return False
        eff_risk_pct = float(np.clip(cfg.max_risk_per_trade_pct * float(risk_mult), 0.0022, 0.0065)) * float(dd_guard_a["scale"])
        risk_w = eff_risk_pct / stop_dist_pct
        rem_w = max(0.0, eff_cap_a - inv_ratio)
        target_w = min(cfg.max_position_weight, risk_w, rem_w)
        alloc_usd = min(target_w * eq_est, (eff_risk_pct * eq_est) / stop_dist_pct)
        eff_min_order_usd = max(15.0, float(cfg.min_order_usd) * (eq_est / 1000.0))
        if alloc_usd >= eff_min_order_usd and state["cash_usd"] >= alloc_usd * (1.0 + cfg.fee_rate * 2.0):
            px_base = float(np.clip(px_prev_c, b_lo_c, b_hi_c))
            px_exec = apply_adverse_slippage(px_base, "BUY", sp_val, cfg.slippage_extra_bps, cfg.slippage_mode) if slip_active_a else px_base
            lo_out = min(b_lo_c, px_exec) if slip_active_a else b_lo_c
            hi_out = max(b_hi_c, px_exec) if slip_active_a else b_hi_c
            fee = alloc_usd * cfg.fee_rate
            qty_new = alloc_usd / px_exec
            state["cash_usd"] -= (alloc_usd + fee)
            state["fees_cum"] += fee
            state["units"][c_sym] = qty_new
            state["entry"][c_sym] = px_exec
            entry_fee_map[c_sym] = fee
            partial_map[c_sym] = False
            sl_buf_map[c_sym] = sl_buf
            state["peak"][c_sym] = px_exec
            state["sl"][c_sym] = px_exec * (1.0 - stop_dist_pct)
            state["tp"][c_sym] = px_exec * (1.0 + tp_ratio * stop_dist_pct)
            act_in = "COMPRA IMPULSO 15M/VOLUMEN" if cand_a["setup_trend"] else "COMPRA REBOTE BOLLINGER 15M"
            reg_tag = f" | Reg={regime_code}" if regime_code else ""
            tr_in = {
                "bot_id": "bot_a", "bot_code": "BOT A",
                "time_utc": ts.strftime("%Y-%m-%d %H:%M UTC"), "ts_iso": ts.strftime("%Y-%m-%d %H:%M"),
                "coin": c_sym, "instrument": f"{c_sym}-USDT", "side_type": "BUY",
                "action": act_in, "units": round(qty_new, 6), "price": fmt_px_dec(px_exec),
                "bar_low": fmt_px_dec(lo_out), "bar_high": fmt_px_dec(hi_out),
                "sl_price": fmt_px_dec(state["sl"][c_sym]), "tp_price": fmt_px_dec(state["tp"][c_sym]),
                "volume_rel": round(vrel_c, 2), "notional_usd": round(alloc_usd, 2), "fee_usd": round(fee, 3),
                "realized_pnl_usd": None, "realized_pnl_pct": None,
                "telemetry": f"EMA9>21 | ATR={atr_pct_c*100:.2f}% | ADX1H={adx_1h_val_c:.0f} | OBV={obv_val_c:+.2f} | Vol={vrel_c:.2f}x{reg_tag}",
            }
            if slip_active_a:
                tr_in["slippage_bps"] = round(sbps_a, 3)
            state["trades"].append(tr_in)
            if cfg.check_entry_bar_sl and float(bar_close_cur[c_sym]) <= state["sl"][c_sym]:
                px_sl_base = float(np.clip(float(bar_close_cur[c_sym]), b_lo_c, b_hi_c))
                px_sl_e = apply_adverse_slippage(px_sl_base, "SELL", sp_val, cfg.slippage_extra_bps, cfg.slippage_mode) if slip_active_a else px_sl_base
                lo_sl_e = min(b_lo_c, px_sl_e) if slip_active_a else b_lo_c
                hi_sl_e = max(b_hi_c, px_sl_e) if slip_active_a else b_hi_c
                gross_e = qty_new * px_sl_e
                fee_e = gross_e * cfg.fee_rate
                pnl_ue = gross_e - fee_e - (qty_new * px_exec) - fee
                pnl_pe = ((px_sl_e / max(px_exec, 1e-8)) - 1.0) * 100.0 - (2.0 * cfg.fee_rate * 100.0)
                state["cash_usd"] += gross_e - fee_e
                state["fees_cum"] += fee_e
                tr_sl_e = {
                    "bot_id": "bot_a", "bot_code": "BOT A",
                    "time_utc": ts.strftime("%Y-%m-%d %H:%M UTC"), "ts_iso": ts.strftime("%Y-%m-%d %H:%M"),
                    "coin": c_sym, "instrument": f"{c_sym}-USDT", "side_type": "SELL",
                    "action": f"SALIDA STOP-LOSS BARRA ENTRADA ({cfg.sl_atr_mult:.2f}x ATR)",
                    "units": round(qty_new, 6), "price": fmt_px_dec(px_sl_e),
                    "bar_low": fmt_px_dec(lo_sl_e), "bar_high": fmt_px_dec(hi_sl_e),
                    "volume_rel": round(vrel_c, 2), "notional_usd": round(gross_e, 2), "fee_usd": round(fee_e, 3),
                    "realized_pnl_usd": round(pnl_ue, 2), "realized_pnl_pct": round(pnl_pe, 2),
                    "telemetry": f"Sin inmunidad barra entrada | Close={fmt_px_dec(bar_close_cur[c_sym])} <= SL={fmt_px_dec(state['sl'][c_sym])}",
                }
                if slip_active_a:
                    tr_sl_e["slippage_bps"] = round(sbps_a, 3)
                state["trades"].append(tr_sl_e)
                if int(cfg.sl_cooldown_bars) > 0:
                    sl_cd_map[c_sym] = bar_step_a + int(cfg.sl_cooldown_bars)
                state["units"][c_sym] = 0.0
                state["sl"][c_sym] = 0.0
                state["tp"][c_sym] = 0.0
                entry_fee_map[c_sym] = 0.0
                partial_map[c_sym] = False
                sl_buf_map[c_sym] = 1.0
            return True
        return False

    candidates_a: List[Tuple[float, int, Dict[str, Any]]] = []
    for idx_c, c in enumerate(coins):
        px_prev = float(bar_close_prev[c])
        b_lo = float(bar_low_cur[c])
        b_hi = float(bar_high_cur[c])
        atr_v = max(1e-9, float(atr_prev[c]))
        e9 = float(ema9_prev[c])
        e21 = float(ema21_prev[c])
        e21_1h = float(ema21_1h_prev[c])
        e55_1h = float(ema55_1h_prev[c])
        roc10 = float(roc10_prev[c])
        mh = float(mh_prev[c])
        mhp = float(mh_prev2[c])
        pb = float(pb_prev[c])
        pbp = float(pb_prev2[c])
        rv = float(rsi_prev[c])
        vrel = float(vrel_prev[c])

        qty = state["units"][c]
        if qty > 0.0:
            # 1) Evaluar salidas contra bandas pre-barra (estrictamente causal: nunca actualiza SL y detiene en la misma barra)
            ema_cross_exit = (
                False
                if cfg.asymmetric_exit_tuning
                else ((e9 < e21 * 0.9980) and (mh < 0.0) and (px_prev > state["entry"][c] * 1.006))
            )
            if b_lo <= state["sl"][c]:
                sl_lvl = float(state["sl"][c])
                sp_ex_a = float(spread_bps_map.get(c, 1.0)) if spread_bps_map is not None else 1.0
                slip_ex_a = cfg.slippage_mode != "none"
                sbps_ex_a = compute_side_slippage_bps(sp_ex_a, cfg.slippage_extra_bps, cfg.slippage_mode)
                raw_sl_fill = min(sl_lvl, float(bar_open_cur[c])) if (bar_open_cur is not None and c in bar_open_cur) else sl_lvl
                px_sl_base = float(np.clip(raw_sl_fill, b_lo, b_hi))
                px_exec = apply_adverse_slippage(px_sl_base, "SELL", sp_ex_a, cfg.slippage_extra_bps, cfg.slippage_mode) if slip_ex_a else px_sl_base
                lo_ex = min(b_lo, px_exec) if slip_ex_a else b_lo
                hi_ex = max(b_hi, px_exec) if slip_ex_a else b_hi
                gross = qty * px_exec
                fee = gross * cfg.fee_rate
                ent_fee = float(entry_fee_map.get(c, 0.0))
                pnl_u = gross - fee - (qty * state["entry"][c]) - ent_fee
                fee_legs = 2.0 if ent_fee > 0.0 else 1.0
                pnl_p = ((px_exec / max(state["entry"][c], 1e-8)) - 1.0) * 100.0 - (fee_legs * cfg.fee_rate * 100.0)
                state["cash_usd"] += gross - fee
                state["fees_cum"] += fee
                act_lbl = "TOMA TRAILING ATR" if px_exec > state["entry"][c] else f"SALIDA STOP-LOSS ({cfg.sl_atr_mult:.2f}x ATR)"
                tr_sl_a = {
                    "bot_id": "bot_a", "bot_code": "BOT A",
                    "time_utc": ts.strftime("%Y-%m-%d %H:%M UTC"), "ts_iso": ts.strftime("%Y-%m-%d %H:%M"),
                    "coin": c, "instrument": f"{c}-USDT", "side_type": "SELL",
                    "action": act_lbl, "units": round(qty, 6), "price": fmt_px_dec(px_exec),
                    "bar_low": fmt_px_dec(lo_ex), "bar_high": fmt_px_dec(hi_ex),
                    "volume_rel": round(vrel, 2), "notional_usd": round(gross, 2), "fee_usd": round(fee, 3),
                    "realized_pnl_usd": round(pnl_u, 2), "realized_pnl_pct": round(pnl_p, 2),
                    "telemetry": f"EMA9/21={(e9/max(e21,1e-8)-1)*100:+.2f}% | %B={pb:.2f} | Mom={roc10:+.1f}% | Vol={vrel:.2f}x",
                }
                if slip_ex_a:
                    tr_sl_a["slippage_bps"] = round(sbps_ex_a, 3)
                state["trades"].append(tr_sl_a)
                if px_exec <= state["entry"][c] and int(cfg.sl_cooldown_bars) > 0:
                    sl_cd_map[c] = bar_step_a + int(cfg.sl_cooldown_bars)
                state["units"][c] = 0.0
                state["sl"][c] = 0.0
                state["tp"][c] = 0.0
                entry_fee_map[c] = 0.0
                partial_map[c] = False
                sl_buf_map[c] = 1.0
            elif b_hi >= state["tp"][c] or ema_cross_exit:
                if b_hi >= state["tp"][c]:
                    tp_lvl = float(state["tp"][c])
                    px_target = max(tp_lvl, float(bar_open_cur[c])) if (bar_open_cur is not None and c in bar_open_cur) else tp_lvl
                else:
                    px_target = float(bar_open_cur[c]) if (bar_open_cur is not None and c in bar_open_cur) else px_prev
                sp_tp_a = float(spread_bps_map.get(c, 1.0)) if spread_bps_map is not None else 1.0
                slip_tp_a = cfg.slippage_mode != "none"
                sbps_tp_a = compute_side_slippage_bps(sp_tp_a, cfg.slippage_extra_bps, cfg.slippage_mode)
                px_tp_base = float(np.clip(px_target, b_lo, b_hi))
                px_exec = apply_adverse_slippage(px_tp_base, "SELL", sp_tp_a, cfg.slippage_extra_bps, cfg.slippage_mode) if slip_tp_a else px_tp_base
                lo_tp = min(b_lo, px_exec) if slip_tp_a else b_lo
                hi_tp = max(b_hi, px_exec) if slip_tp_a else b_hi
                gross = qty * px_exec
                fee = gross * cfg.fee_rate
                ent_fee = float(entry_fee_map.get(c, 0.0))
                pnl_u = gross - fee - (qty * state["entry"][c]) - ent_fee
                fee_legs = 2.0 if ent_fee > 0.0 else 1.0
                pnl_p = ((px_exec / max(state["entry"][c], 1e-8)) - 1.0) * 100.0 - (fee_legs * cfg.fee_rate * 100.0)
                state["cash_usd"] += gross - fee
                state["fees_cum"] += fee
                act_lbl = f"TOMA DE BENEFICIO ({cfg.tp_atr_mult:.2f}x ATR)" if b_hi >= state["tp"][c] else "SALIDA CRUCE EMA 9/21"
                tr_tp_a = {
                    "bot_id": "bot_a", "bot_code": "BOT A",
                    "time_utc": ts.strftime("%Y-%m-%d %H:%M UTC"), "ts_iso": ts.strftime("%Y-%m-%d %H:%M"),
                    "coin": c, "instrument": f"{c}-USDT", "side_type": "SELL",
                    "action": act_lbl, "units": round(qty, 6), "price": fmt_px_dec(px_exec),
                    "bar_low": fmt_px_dec(lo_tp), "bar_high": fmt_px_dec(hi_tp),
                    "volume_rel": round(vrel, 2), "notional_usd": round(gross, 2), "fee_usd": round(fee, 3),
                    "realized_pnl_usd": round(pnl_u, 2), "realized_pnl_pct": round(pnl_p, 2),
                    "telemetry": f"EMA9/21={(e9/max(e21,1e-8)-1)*100:+.2f}% | %B={pb:.2f} | RSI={rv:.1f} | Vol={vrel:.2f}x",
                }
                if slip_tp_a:
                    tr_tp_a["slippage_bps"] = round(sbps_tp_a, 3)
                state["trades"].append(tr_tp_a)
                state["units"][c] = 0.0
                state["sl"][c] = 0.0
                state["tp"][c] = 0.0
                entry_fee_map[c] = 0.0
                partial_map[c] = False
                sl_buf_map[c] = 1.0
            else:
                # 2) Toma parcial 45% unificada con sl_buf y umbral mínimo escalado al patrimonio
                pos_sl_buf = float(sl_buf_map.get(c, 1.0) or 1.0)
                min_unit_atr = state["entry"][c] * (0.0085 / max(cfg.sl_atr_mult, 1e-6))
                eff_atr = max(atr_v * pos_sl_buf, min_unit_atr)
                part_target = state["entry"][c] + cfg.partial_tp_atr * eff_atr
                part_notional = qty * cfg.partial_tp_frac * part_target
                rem_notional = qty * (1.0 - cfg.partial_tp_frac) * part_target
                eq_now_c = state["cash_usd"] + sum(state["units"][k] * float(bar_close_cur[k]) for k in coins)
                min_leg_usd = max(10.0, 12.0 * min(eq_now_c / 1000.0, 2.5))
                if (cfg.partial_tp_frac > 0.0) and (not partial_map.get(c, False)) and (b_hi >= part_target) and (part_notional >= min_leg_usd) and (rem_notional >= min_leg_usd):
                    qty_part = qty * cfg.partial_tp_frac
                    px_part = float(np.clip(part_target, b_lo, b_hi))
                    gross_p = qty_part * px_part
                    fee_p = gross_p * cfg.fee_rate
                    ent_fee_part = float(entry_fee_map.get(c, 0.0)) * cfg.partial_tp_frac
                    pnl_u_p = gross_p - fee_p - (qty_part * state["entry"][c]) - ent_fee_part
                    fee_legs_p = 2.0 if ent_fee_part > 0.0 else 1.0
                    pnl_p_p = ((px_part / max(state["entry"][c], 1e-8)) - 1.0) * 100.0 - (fee_legs_p * cfg.fee_rate * 100.0)
                    state["cash_usd"] += gross_p - fee_p
                    state["fees_cum"] += fee_p
                    state["units"][c] = qty - qty_part
                    entry_fee_map[c] = max(0.0, float(entry_fee_map.get(c, 0.0)) - ent_fee_part)
                    partial_map[c] = True
                    safe_part_sl = min(state["entry"][c] * cfg.trail_floor_mult, float(bar_close_cur[c]) - 0.60 * eff_atr)
                    state["sl"][c] = max(state["sl"][c], safe_part_sl)
                    pct_lbl = int(round(cfg.partial_tp_frac * 100))
                    state["trades"].append({
                        "bot_id": "bot_a", "bot_code": "BOT A",
                        "time_utc": ts.strftime("%Y-%m-%d %H:%M UTC"), "ts_iso": ts.strftime("%Y-%m-%d %H:%M"),
                        "coin": c, "instrument": f"{c}-USDT", "side_type": "SELL",
                        "action": f"TOMA PARCIAL {pct_lbl}% ({cfg.partial_tp_atr:.2f}x ATR)",
                        "units": round(qty_part, 6), "price": fmt_px_dec(px_part),
                        "bar_low": fmt_px_dec(b_lo), "bar_high": fmt_px_dec(b_hi),
                        "volume_rel": round(vrel, 2), "notional_usd": round(gross_p, 2), "fee_usd": round(fee_p, 3),
                        "realized_pnl_usd": round(pnl_u_p, 2), "realized_pnl_pct": round(pnl_p_p, 2),
                        "telemetry": f"Parcial {pct_lbl}% | SL Protegido={fmt_px_dec(state['sl'][c])} | Vol={vrel:.2f}x",
                    })

                # 3) Actualizar pico y trailing stop al cierre de la barra garantizando colchón bajo bar_close_cur
                state["peak"][c] = max(state["peak"][c], b_hi)
                if state["peak"][c] >= state["entry"][c] + cfg.trail_activate_atr * eff_atr:
                    raw_trail = max(
                        state["entry"][c] * cfg.trail_floor_mult,
                        state["peak"][c] - cfg.trail_dist_atr * eff_atr,
                    )
                    capped_trail = min(raw_trail, float(bar_close_cur[c]) - 0.50 * eff_atr)
                    state["sl"][c] = max(state["sl"][c], capped_trail)
        else:
            if not allow_long_entries:
                continue
            cd_until_str = str(sl_cd_until_map.get(c, "") or "")
            if bar_step_a < int(sl_cd_map.get(c, -1)) or (cd_until_str and ts_cur_str < cd_until_str):
                continue
            atr_pct = atr_v / max(px_prev, 1e-8)
            vol_edge_ok = (atr_pct >= cfg.min_atr_pct) and ((cfg.tp_atr_mult * atr_pct) >= 4.0 * (2.0 * cfg.fee_rate))
            adx_1h_val = float(adx_1h_prev.get(c, 22.0)) if adx_1h_prev is not None else 22.0
            adx_ok = adx_1h_val >= cfg.min_adx_1h_trend
            bull_candle = px_prev > float(bar_open_prev[c])
            htf_ok = (breadth_1h >= 0.375) or (e21_1h >= e55_1h * 0.995)
            obv_val = float(obv_prev.get(c, 0.0)) if obv_prev is not None else 0.0
            e200_d = float(ema200_dist_prev.get(c, 0.0)) if ema200_dist_prev is not None else 0.0
            spread_ok = (float(spread_bps_map.get(c, 1.0)) <= 12.0) if spread_bps_map is not None else True
            if regime_code is None:
                allow_trend = True
            elif regime_code == "MERCADO_LATERAL":
                allow_trend = (adx_1h_val >= 20.5) and (vrel >= 1.10)
            else:
                allow_trend = regime_code != "TENDENCIA_BAJISTA"
            setup_trend = (
                spread_ok
                and allow_trend
                and vol_edge_ok
                and adx_ok
                and htf_ok
                and bull_candle
                and (px_prev > e9 > e21)
                and (roc10 > 0.35)
                and (mh > 0.0 and mh > mhp)
                and (48.0 <= rv <= 70.0)
                and (0.50 <= pb <= 0.90)
                and (vrel >= cfg.min_vol_rel_trend)
                and (obv_val >= (0.02 if cfg.require_positive_obv else -0.08))
                and (e200_d <= 0.35)
            )
            rebound_regime_ok = (regime_code != "TENDENCIA_BAJISTA") and (e21_1h >= e55_1h * 0.990)
            setup_bb_reclaim = (
                spread_ok
                and rebound_regime_ok
                and vol_edge_ok
                and (pbp < 0.14)
                and (pb > 0.22)
                and bull_candle
                and (mh > mhp)
                and (px_prev > e9 * 0.996)
                and (rv < 46.0)
                and (vrel >= cfg.min_vol_rel_rebound)
                and (obv_val >= (-0.02 if cfg.require_positive_obv else -0.18))
            )

            if setup_trend or setup_bb_reclaim:
                score_a = (float(vrel) * float(roc10)) / max(float(atr_pct), 1e-9)
                cand_a = {
                    "c": c,
                    "px_prev": px_prev,
                    "b_lo": b_lo,
                    "b_hi": b_hi,
                    "atr_v": atr_v,
                    "atr_pct": atr_pct,
                    "adx_1h_val": adx_1h_val,
                    "obv_val": obv_val,
                    "vrel": vrel,
                    "setup_trend": setup_trend,
                    "setup_bb_reclaim": setup_bb_reclaim,
                    "score": score_a,
                }
                if cfg.rank_candidates:
                    candidates_a.append((score_a, idx_c, cand_a))
                else:
                    _try_open_a(cand_a)

    if cfg.rank_candidates and candidates_a:
        candidates_a.sort(key=lambda item: (-item[0], item[1]))
        for _, _, cand_a in candidates_a:
            _try_open_a(cand_a)

    cur_eq = state["cash_usd"] + sum(state["units"][c] * float(bar_close_cur[c]) for c in coins)
    state["rets"].append((cur_eq / prev_eq) - 1.0)
    state["eq_curve"].append(cur_eq)


def step_bot_b_daily(
    px_y: np.ndarray,
    s20_y: np.ndarray,
    e12_y: np.ndarray,
    e26_y: np.ndarray,
    e50_y: np.ndarray,
    r14_y: np.ndarray,
    mh_y: np.ndarray,
    pb_y: np.ndarray,
    atr_y: np.ndarray,
    pk15_y: np.ndarray,
    adx_y: np.ndarray,
    vol_y: np.ndarray,
    cov_lw: np.ndarray,
    coins: List[str],
    max_asset_weight: float = 0.34,
    chandelier_mult: float = 2.1,
    prev_w: Optional[np.ndarray] = None,
    turnover_penalty: float = 0.06,
    obv_y: Optional[np.ndarray] = None,
    btc_rel_y: Optional[np.ndarray] = None,
    regime_code: Optional[str] = None,
    disable_contrarian_dip: bool = False,
) -> Tuple[np.ndarray, np.ndarray, bool]:
    """Calcula vector de pesos diarios de BOT B con Markowitz/GARCH sin doble penalización, SLSQP sobre subconjunto alcista, penalización L1 y salida Chandelier ATR."""
    n_assets = len(coins)
    btc_j = coins.index("BTC") if "BTC" in coins else 0
    if regime_code == "TENDENCIA_BAJISTA":
        macro_b = bool(px_y[btc_j] > e50_y[btc_j])
    else:
        macro_b = bool((px_y[btc_j] > e50_y[btc_j]) or (float(np.mean(px_y > s20_y)) >= 0.375))
    chandelier_b = px_y >= (pk15_y - chandelier_mult * atr_y)
    bull_b = macro_b & (px_y > s20_y) & (e12_y > e26_y) & (r14_y > 0.5) & (pb_y > 0.52) & chandelier_b
    breadth_b = float(np.mean(bull_b))

    regime_exp_cap = {
        "TENDENCIA_ALCISTA": 0.92,
        "MERCADO_LATERAL": 0.55,
        "ALTA_VOLATILIDAD": 0.35,
        "TENDENCIA_BAJISTA": 0.18,
    }.get(regime_code or "", 0.92)

    obv_arr = np.asarray(obv_y, dtype=float) if obv_y is not None else np.zeros(n_assets, dtype=float)
    idx_bull = np.where(bull_b)[0]
    wb = np.zeros(n_assets, dtype=float)

    if len(idx_bull) > 0:
        exp_target = min(regime_exp_cap, 0.42 + 0.55 * breadth_b)
        if len(idx_bull) == 1:
            wb[idx_bull[0]] = min(max_asset_weight, exp_target)
        else:
            obv_mult = np.clip(1.0 + 0.35 * obv_arr, 0.70, 1.35)
            rel_mult = np.clip(1.0 + 1.15 * np.asarray(btc_rel_y, dtype=float), 0.75, 1.35) if btc_rel_y is not None else np.ones(n_assets, dtype=float)
            mu_sub = (
                (0.55 * np.maximum(0.0, r14_y[idx_bull] / 100.0) + 0.45 * np.maximum(0.0, mh_y[idx_bull] / 10.0) + 0.008)
                * np.where(px_y[idx_bull] > e50_y[idx_bull], 1.25, 0.90)
                * np.clip(adx_y[idx_bull] / 20.0, 0.80, 1.45)
                * obv_mult[idx_bull]
                * rel_mult[idx_bull]
            )
            diag_lw = np.sqrt(np.maximum(np.diag(cov_lw), 1e-10))
            corr_lw = np.clip(cov_lw / np.outer(diag_lw, diag_lw), -0.999, 0.999)
            np.fill_diagonal(corr_lw, 1.0)
            vol_vec = np.maximum(np.asarray(vol_y, dtype=float), 0.012)
            eff_sig = 0.50 * diag_lw + 0.50 * vol_vec
            cov_eff = np.outer(eff_sig, eff_sig) * corr_lw + np.eye(n_assets) * 1e-6
            cov_sub = cov_eff[np.ix_(idx_bull, idx_bull)]

            eff_exp = min(exp_target, len(idx_bull) * max_asset_weight)
            sub_cap = min(1.0, max(max_asset_weight / max(eff_exp, 1e-6), (1.0 / len(idx_bull)) + 1e-4))

            prev_arr = np.asarray(prev_w, dtype=float) if prev_w is not None else None
            prev_sub: Optional[np.ndarray] = None
            if prev_arr is not None and float(np.sum(prev_arr[idx_bull])) > 0.02:
                raw_ps = np.clip(prev_arr[idx_bull], 0.0, max_asset_weight)
                ps_sum = float(np.sum(raw_ps))
                if ps_sum > 1e-6:
                    prev_sub = np.clip(raw_ps / ps_sum, 0.0, sub_cap)
                    prev_sub = prev_sub / max(float(np.sum(prev_sub)), 1e-6)

            x0 = prev_sub.copy() if prev_sub is not None else (np.ones(len(idx_bull)) / len(idx_bull))
            sr_ref = abs(float(np.dot(mu_sub, x0)) / (float(np.sqrt(max(1e-12, x0.T @ cov_sub @ x0))) + 1e-6))
            pen_scale = max(1.0, sr_ref) * float(turnover_penalty)

            def _obj_b(x: np.ndarray) -> float:
                sr = float(np.dot(mu_sub, x)) / (float(np.sqrt(max(1e-12, x.T @ cov_sub @ x))) + 1e-6)
                if prev_sub is not None and pen_scale > 0.0:
                    sr -= pen_scale * float(np.sum(np.sqrt((x - prev_sub) ** 2 + 1e-6)))
                return -sr

            res_b = sco.minimize(
                _obj_b,
                x0,
                method="SLSQP",
                bounds=tuple((0.0, sub_cap) for _ in range(len(idx_bull))),
                constraints=({"type": "eq", "fun": lambda x: np.sum(x) - 1.0},),
                tol=1e-3,
            )
            x_opt = np.clip(res_b.x if res_b.success else x0, 0.0, sub_cap)
            s_opt = float(np.sum(x_opt))
            if s_opt > 1e-6:
                wb[idx_bull] = (x_opt / s_opt) * eff_exp
    elif not disable_contrarian_dip:
        obv_gate = (obv_arr >= 0.0) if obv_y is not None else np.ones(n_assets, dtype=bool)
        oversold_b = np.where((pb_y < 0.16) & (mh_y > -0.35) & obv_gate)[0]
        if len(oversold_b) > 0 and regime_code in (None, "TENDENCIA_ALCISTA", "MERCADO_LATERAL"):
            score_os = (0.20 - pb_y[oversold_b]) + 0.25 * obv_arr[oversold_b] + 0.08 * mh_y[oversold_b]
            best_os = int(oversold_b[int(np.argmax(score_os))])
            wb[best_os] = min(0.18, max_asset_weight)

    wb = np.clip(wb, 0.0, max_asset_weight)
    tot_w = float(np.sum(wb))
    if tot_w > 1.0:
        wb = wb / tot_w
    return wb, bull_b, macro_b


def evaluate_bot_c_profit_shield(
    pf_c: Dict[str, Any],
    cur_eq: float,
    base_cap: float,
    bar_step: int,
    cfg_c: BotCConfig = BotCConfig(),
) -> Tuple[float, bool]:
    """
    Evalúa de forma causal el Escudo de Rentabilidad CPPI (High-Water Mark) y el freno de rachas de BOT C.
    Retorna (entry_risk_scale, block_new_entries) aplicados exclusivamente a nuevas aperturas para evitar
    churn por delta-rebalance sobre posiciones ganadoras ya abiertas.
    """
    if not cfg_c.profit_shield:
        return 1.0, False

    eq_now = max(1e-6, float(cur_eq))
    b_cap = max(1e-6, float(base_cap))
    hwm_prev = float(pf_c.get("profit_hwm_usd", max(b_cap, eq_now)) or max(b_cap, eq_now))
    hwm = max(hwm_prev, eq_now)
    pf_c["profit_hwm_usd"] = hwm

    entry_scale = 1.0
    block_new = False

    streak_cd_until = int(pf_c.get("streak_cd_until_step", -1) or -1)
    consec_losses = int(pf_c.get("consec_losses", 0) or 0)
    warn_streak = max(1, int(cfg_c.max_loss_streak) - 1)
    if int(bar_step) < streak_cd_until:
        block_new = True
    elif consec_losses >= warn_streak:
        entry_scale = min(entry_scale, 0.55)

    ratchet_cd_until = int(pf_c.get("ratchet_cd_until_step", -1) or -1)
    peak_profit = hwm - b_cap
    act_profit_usd = b_cap * max(0.005, float(cfg_c.cppi_activate_profit_pct))
    if int(bar_step) < ratchet_cd_until:
        block_new = True
    elif peak_profit >= act_profit_usd:
        lock_frac = float(np.clip(cfg_c.cppi_lock_fraction, 0.10, 0.90))
        floor_eq = b_cap + lock_frac * peak_profit
        if eq_now <= floor_eq:
            pf_c["ratchet_cd_until_step"] = int(bar_step) + max(1, int(cfg_c.cppi_cooldown_bars))
            # Re-anclar HWM al patrimonio actual (>= base_cap) para evitar bloqueo perpetuo post-pausa
            pf_c["profit_hwm_usd"] = max(b_cap, eq_now)
            block_new = True
        else:
            min_s = float(np.clip(cfg_c.cppi_min_scale, 0.25, 1.0))
            cushion = (eq_now - floor_eq) / max(hwm - floor_eq, 1e-6)
            cppi_scale = float(np.clip(min_s + (1.0 - min_s) * cushion, min_s, 1.0))
            entry_scale = min(entry_scale, cppi_scale)

    return (0.0 if block_new else round(float(entry_scale), 6)), bool(block_new)


def step_bot_c_futures(
    px_v: np.ndarray,
    e21_v: np.ndarray,
    e55_v: np.ndarray,
    r24_v: np.ndarray,
    mh_v: np.ndarray,
    pb_v: np.ndarray,
    adx_v: np.ndarray,
    pdi_v: np.ndarray,
    mdi_v: np.ndarray,
    atr_v: np.ndarray,
    max_gross_leverage: float = 1.05,
    funding_8h: Optional[np.ndarray] = None,
    prev_wc: Optional[np.ndarray] = None,
    oi_vol_ratio: Optional[np.ndarray] = None,
    obv_v: Optional[np.ndarray] = None,
    regime_code: Optional[str] = None,
    risk_per_leg: float = 0.0090,
    btc_corr_v: Optional[np.ndarray] = None,
    sl_atr_mult: float = 2.85,
    exit_hysteresis: bool = False,
    e200_v: Optional[np.ndarray] = None,
    profit_shield: bool = False,
    entry_risk_scale: float = 1.0,
    block_new_entries: bool = False,
    block_lateral_entries: bool = False,
) -> np.ndarray:
    """Calcula pesos direccionales (Largos > 0 y Cortos < 0) de BOT C dimensionados sobre stop real 2.85x ATR, carry 8h efectivo (550x), OI y tope <= 1.05x."""
    n_assets = len(px_v)
    wc = np.zeros(n_assets)
    dir_scores = np.zeros(n_assets)
    fund_arr = np.asarray(funding_8h, dtype=float) if funding_8h is not None else None
    prev_arr = np.asarray(prev_wc, dtype=float) if prev_wc is not None else None
    oi_arr = np.asarray(oi_vol_ratio, dtype=float) if oi_vol_ratio is not None else None
    obv_arr = np.asarray(obv_v, dtype=float) if obv_v is not None else None

    min_score_thr = 0.44 if regime_code == "MERCADO_LATERAL" else 0.38
    leg_risk_mult = {"ALTA_VOLATILIDAD": 0.75, "MERCADO_LATERAL": 0.82, "TENDENCIA_BAJISTA": 0.88}.get(regime_code or "", 1.0)
    eff_leg_risk = float(risk_per_leg) * leg_risk_mult
    allow_long_reg = (regime_code is None) or (regime_code != "TENDENCIA_BAJISTA")
    allow_short_reg = (regime_code is None) or (regime_code != "TENDENCIA_ALCISTA")
    min_adx_long = 20.0 if regime_code is not None else 0.0

    for j in range(n_assets):
        atr_pct = max(0.012, atr_v[j] / max(px_v[j], 1e-6))
        oi_overheat = oi_arr is not None and oi_arr[j] > 6.50
        has_long = prev_arr is not None and prev_arr[j] > 0.04
        has_short = prev_arr is not None and prev_arr[j] < -0.04
        entry_long_ok = (
            allow_long_reg
            and (px_v[j] > e21_v[j] > e55_v[j])
            and (r24_v[j] > 1.2)
            and (pdi_v[j] > mdi_v[j])
            and (pb_v[j] > 0.52)
            and (adx_v[j] >= min_adx_long)
        )
        hold_long_ok = bool(
            exit_hysteresis
            and has_long
            and allow_long_reg
            and (px_v[j] > e55_v[j] * 0.992)
            and (e21_v[j] >= e55_v[j] * 0.992)
            and (r24_v[j] > -0.60)
            and (pb_v[j] > 0.36)
            and (pdi_v[j] >= mdi_v[j] * 0.88)
        )
        entry_short_ok = (
            allow_short_reg
            and (px_v[j] < e21_v[j] < e55_v[j])
            and (r24_v[j] < -1.2)
            and (mdi_v[j] > pdi_v[j])
            and (pb_v[j] < 0.48)
            and (adx_v[j] > 20.5)
        )
        hold_short_ok = bool(
            exit_hysteresis
            and has_short
            and allow_short_reg
            and (px_v[j] < e55_v[j] * 1.008)
            and (e21_v[j] <= e55_v[j] * 1.008)
            and (r24_v[j] < 0.60)
            and (pb_v[j] < 0.64)
            and (mdi_v[j] >= pdi_v[j] * 0.88)
        )

        if entry_long_ok or (hold_long_ok and not entry_short_ok):
            score = (r24_v[j] + 4.0 * mh_v[j]) / (atr_pct * 100.0)
            if fund_arr is not None:
                score += float(np.clip(-fund_arr[j] * 550.0, -0.35, 0.35))
            if obv_arr is not None:
                score += float(np.clip(obv_arr[j] * 0.12, -0.08, 0.08))
            if has_long:
                score += 0.55 if exit_hysteresis else 0.45
                if hold_long_ok:
                    score = max(min_score_thr + 0.05, score)
            if oi_overheat and not has_long:
                score = 0.0
            dir_scores[j] = score
        elif entry_short_ok or (hold_short_ok and not entry_long_ok):
            score = (r24_v[j] + 4.0 * mh_v[j]) / (atr_pct * 100.0)
            if fund_arr is not None:
                score -= float(np.clip(fund_arr[j] * 550.0, -0.35, 0.35))
            if obv_arr is not None:
                score += float(np.clip(obv_arr[j] * 0.12, -0.08, 0.08))
            if has_short:
                score -= 0.55 if exit_hysteresis else 0.45
                if hold_short_ok:
                    score = min(-(min_score_thr + 0.05), score)
            if oi_overheat and not has_short:
                score = 0.0
            dir_scores[j] = score

    pos_idx = np.argsort(dir_scores)[::-1]
    neg_idx = np.argsort(dir_scores)
    for j in pos_idx[:3]:
        if dir_scores[j] > min_score_thr:
            atr_pct = max(0.012, atr_v[j] / max(px_v[j], 1e-6))
            stop_dist_pct = max(0.018, float(sl_atr_mult) * atr_pct)
            wc[j] = min(0.26, eff_leg_risk / stop_dist_pct)
    for j in neg_idx[:3]:
        if dir_scores[j] < -min_score_thr:
            atr_pct = max(0.012, atr_v[j] / max(px_v[j], 1e-6))
            stop_dist_pct = max(0.018, float(sl_atr_mult) * atr_pct)
            wc[j] = -min(0.24, (eff_leg_risk * 0.94) / stop_dist_pct)

    if btc_corr_v is not None:
        corr_arr = np.asarray(btc_corr_v, dtype=float)
        for sign_mask in (wc > 1e-6, wc < -1e-6):
            if int(np.sum(sign_mask)) >= 3 and float(np.mean(np.abs(corr_arr[sign_mask]))) > 0.82:
                wc[sign_mask] *= 0.90

    gross_lev = float(np.sum(np.abs(wc)))
    if gross_lev > max_gross_leverage:
        wc *= max_gross_leverage / gross_lev

    if profit_shield:
        for j in range(n_assets):
            was_open = prev_arr is not None and abs(prev_arr[j]) > 0.04 and (prev_arr[j] * wc[j] > 0.0)
            if was_open:
                continue
            if regime_code == "ALTA_VOLATILIDAD":
                wc[j] = 0.0
            elif wc[j] < 0.0 and regime_code is not None and (
                regime_code != "TENDENCIA_BAJISTA"
                or (e200_v is not None and px_v[j] > float(e200_v[j]))
                or adx_v[j] < 24.0
                or mh_v[j] >= 0.0
            ):
                wc[j] = 0.0
            elif wc[j] > 0.0 and regime_code == "MERCADO_LATERAL" and (adx_v[j] < 22.0 or mh_v[j] <= 0.0):
                wc[j] = 0.0
            if wc[j] != 0.0:
                wc[j] = 0.0 if block_new_entries else (wc[j] * float(entry_risk_scale))
    if block_lateral_entries and regime_code == "MERCADO_LATERAL":
        for j in range(n_assets):
            was_open = prev_arr is not None and abs(prev_arr[j]) > 0.04 and (prev_arr[j] * wc[j] > 0.0)
            if not was_open:
                wc[j] = 0.0
    return wc


def calc_futures_account_state(
    units_c: Dict[str, float],
    entry_c: Dict[str, float],
    realized_cash_c: float,
    perp_prices: Dict[str, float],
) -> Tuple[float, float, float]:
    """Retorna (patrimonio_total, nocional_bruto, margen_libre) exactos para perpetuos."""
    unreal = 0.0
    gross = 0.0
    for c, qty in units_c.items():
        if abs(qty) > 1e-9:
            px = float(perp_prices[c])
            unreal += qty * (px - float(entry_c[c]))
            gross += abs(qty) * px
    total_eq = float(realized_cash_c) + unreal
    free_margin = max(0.0, total_eq - (gross * 0.35))
    return total_eq, gross, free_margin


def apply_futures_funding_8h(
    units_c: Dict[str, float],
    ref_prices: Dict[str, float],
    funding_rates_8h: np.ndarray,
    coins: List[str],
) -> float:
    """Calcula el flujo neto en USD de carry de financiamiento 8h sobre posiciones SWAP abiertas."""
    cash_delta = 0.0
    for j, c in enumerate(coins):
        qty = float(units_c.get(c, 0.0))
        if abs(qty) > 1e-9:
            notional_signed = qty * float(ref_prices[c])
            cash_delta -= notional_signed * float(funding_rates_8h[j])
    return float(cash_delta)


def extract_ta_features_row(
    idx_pos: int,
    coin_sym: str,
    ema9_df: pd.DataFrame,
    ema21_df: pd.DataFrame,
    ema55_df: pd.DataFrame,
    bb_pctb_df: pd.DataFrame,
    bb_bw_df: pd.DataFrame,
    roc12_df: pd.DataFrame,
    roc24_df: pd.DataFrame,
    macd_h_df: pd.DataFrame,
    rsi_df: pd.DataFrame,
    stoch_df: pd.DataFrame,
    vol_rel_df: pd.DataFrame,
    obv_slope_df: Optional[pd.DataFrame] = None,
    ema200_dist_df: Optional[pd.DataFrame] = None,
    range_pos_df: Optional[pd.DataFrame] = None,
    btc_rel_df: Optional[pd.DataFrame] = None,
    rsi_accel_df: Optional[pd.DataFrame] = None,
) -> List[float]:
    e9_i = float(ema9_df.iloc[idx_pos][coin_sym])
    e21_i = float(ema21_df.iloc[idx_pos][coin_sym])
    e55_i = float(ema55_df.iloc[idx_pos][coin_sym])
    base = [
        (e9_i / max(e21_i, 1e-8)) - 1.0,
        (e21_i / max(e55_i, 1e-8)) - 1.0,
        float(bb_pctb_df.iloc[idx_pos][coin_sym]) - 0.5,
        float(bb_bw_df.iloc[idx_pos][coin_sym]) / 100.0,
        float(roc12_df.iloc[idx_pos][coin_sym]) / 100.0,
        float(roc24_df.iloc[idx_pos][coin_sym]) / 100.0,
        float(macd_h_df.iloc[idx_pos][coin_sym]) / 10.0,
        (float(rsi_df.iloc[idx_pos][coin_sym]) - 50.0) / 50.0,
        (float(stoch_df.iloc[idx_pos][coin_sym]) - 50.0) / 50.0,
        float(vol_rel_df.iloc[idx_pos][coin_sym]) - 1.0,
    ]
    if (
        obv_slope_df is not None
        and ema200_dist_df is not None
        and range_pos_df is not None
        and btc_rel_df is not None
        and rsi_accel_df is not None
    ):
        base.extend([
            float(obv_slope_df.iloc[idx_pos][coin_sym]),
            float(ema200_dist_df.iloc[idx_pos][coin_sym]),
            float(range_pos_df.iloc[idx_pos][coin_sym]) - 0.5,
            float(btc_rel_df.iloc[idx_pos][coin_sym]),
            float(rsi_accel_df.iloc[idx_pos][coin_sym]),
        ])
    return base


def build_ta_feature_tensor(
    ema9_df: pd.DataFrame,
    ema21_df: pd.DataFrame,
    ema55_df: pd.DataFrame,
    bb_pctb_df: pd.DataFrame,
    bb_bw_df: pd.DataFrame,
    roc12_df: pd.DataFrame,
    roc24_df: pd.DataFrame,
    macd_h_df: pd.DataFrame,
    rsi_df: pd.DataFrame,
    stoch_df: pd.DataFrame,
    vol_rel_df: pd.DataFrame,
    obv_slope_df: Optional[pd.DataFrame] = None,
    ema200_dist_df: Optional[pd.DataFrame] = None,
    range_pos_df: Optional[pd.DataFrame] = None,
    btc_rel_df: Optional[pd.DataFrame] = None,
    rsi_accel_df: Optional[pd.DataFrame] = None,
) -> np.ndarray:
    """Construye tensor 3D (T_bars, N_coins, F_features) en NumPy sin bucles .iloc."""
    e9 = ema9_df.to_numpy(dtype=float)
    e21 = np.maximum(ema21_df.to_numpy(dtype=float), 1e-8)
    e55 = np.maximum(ema55_df.to_numpy(dtype=float), 1e-8)
    feats = [
        (e9 / e21) - 1.0,
        (e21 / e55) - 1.0,
        bb_pctb_df.to_numpy(dtype=float) - 0.5,
        bb_bw_df.to_numpy(dtype=float) / 100.0,
        roc12_df.to_numpy(dtype=float) / 100.0,
        roc24_df.to_numpy(dtype=float) / 100.0,
        macd_h_df.to_numpy(dtype=float) / 10.0,
        (rsi_df.to_numpy(dtype=float) - 50.0) / 50.0,
        (stoch_df.to_numpy(dtype=float) - 50.0) / 50.0,
        vol_rel_df.to_numpy(dtype=float) - 1.0,
    ]
    if (
        obv_slope_df is not None
        and ema200_dist_df is not None
        and range_pos_df is not None
        and btc_rel_df is not None
        and rsi_accel_df is not None
    ):
        feats.extend([
            obv_slope_df.to_numpy(dtype=float),
            ema200_dist_df.to_numpy(dtype=float),
            range_pos_df.to_numpy(dtype=float) - 0.5,
            btc_rel_df.to_numpy(dtype=float),
            rsi_accel_df.to_numpy(dtype=float),
        ])
    tensor = np.stack(feats, axis=-1)
    return np.nan_to_num(tensor, nan=0.0, posinf=0.0, neginf=0.0)


def compute_triple_barrier_labels(
    close_df: pd.DataFrame,
    high_df: pd.DataFrame,
    low_df: pd.DataFrame,
    atr_df: pd.DataFrame,
    horizon: int = 6,
    tp_atr_mult: float = 2.40,
    sl_atr_mult: float = 1.45,
    roundtrip_fee: float = 0.0020,
) -> Tuple[pd.DataFrame, pd.DataFrame]:
    """
    Etiquetado causal vectorizado de Triple Barrera (Fase 2):
      - Clase 2 (ALCISTA): alcanza Take-Profit ATR antes que Stop-Loss y neto de comisiones
      - Clase 0 (BAJISTA): alcanza Stop-Loss ATR primero o cae bajo -0.45% neto
      - Clase 1 (LATERAL): rango estrecho sin expectativa positiva suficiente (enseña a esperar)
    Las últimas `horizon` filas quedan estrictamente en NaN para impedir fuga de información futura.
    """
    h_steps = max(1, int(horizon))
    labels = pd.DataFrame(np.nan, index=close_df.index, columns=close_df.columns, dtype=float)
    net_rets = pd.DataFrame(np.nan, index=close_df.index, columns=close_df.columns, dtype=float)
    n_rows = len(close_df)
    if n_rows <= h_steps:
        return labels, net_rets

    m = n_rows - h_steps
    c_mat = close_df.to_numpy(dtype=float)
    h_mat = high_df.to_numpy(dtype=float)
    l_mat = low_df.to_numpy(dtype=float)
    a_mat = atr_df.to_numpy(dtype=float)

    p0 = c_mat[:m, :]
    atr_raw = a_mat[:m, :]
    valid = np.isfinite(p0) & (p0 > 0.0) & np.isfinite(atr_raw)
    p0_safe = np.where(valid, p0, 1.0)
    atr0 = np.maximum(1e-9, np.where(valid, atr_raw, 1e-9))

    up_pct = np.maximum(2.2 * roundtrip_fee, (tp_atr_mult * atr0) / p0_safe)
    dn_pct = np.maximum(0.010, (sl_atr_mult * atr0) / p0_safe)
    ub = p0_safe * (1.0 + up_pct)
    lb = p0_safe * (1.0 - dn_pct)

    lo_win = np.lib.stride_tricks.sliding_window_view(l_mat[1:], window_shape=h_steps, axis=0)
    hi_win = np.lib.stride_tricks.sliding_window_view(h_mat[1:], window_shape=h_steps, axis=0)
    hit_sl_mat = lo_win <= lb[:, :, None]
    hit_tp_mat = hi_win >= ub[:, :, None]

    any_sl = np.any(hit_sl_mat, axis=2)
    any_tp = np.any(hit_tp_mat, axis=2)
    first_sl = np.where(any_sl, np.argmax(hit_sl_mat, axis=2), h_steps)
    first_tp = np.where(any_tp, np.argmax(hit_tp_mat, axis=2), h_steps)

    sl_first = any_sl & (first_sl <= first_tp)
    tp_first = any_tp & (first_tp < first_sl)

    c_end = c_mat[h_steps:, :]
    net_end = ((c_end / p0_safe) - 1.0) - roundtrip_fee
    vert_cls = np.where(net_end > 0.0045, 2.0, np.where(net_end < -0.0045, 0.0, 1.0))

    cls_m = np.where(sl_first, 0.0, np.where(tp_first, 2.0, vert_cls))
    ret_m = np.where(sl_first, -dn_pct - roundtrip_fee, np.where(tp_first, up_pct - roundtrip_fee, net_end))
    ret_m = np.clip(ret_m, -0.12, 0.12)

    out_lbl = np.full_like(c_mat, np.nan, dtype=float)
    out_ret = np.full_like(c_mat, np.nan, dtype=float)
    out_lbl[:m, :] = np.where(valid, cls_m, np.nan)
    out_ret[:m, :] = np.where(valid, ret_m, np.nan)

    labels.iloc[:, :] = out_lbl
    net_rets.iloc[:, :] = out_ret
    return labels, net_rets


def _label_gmm_components(raw_centers: np.ndarray, n_comp: int) -> Dict[int, str]:
    comp_to_code: Dict[int, str] = {}
    remaining = list(range(n_comp))
    if len(remaining) == 4:
        vol_sorted = sorted((float(raw_centers[k, 2]) for k in remaining), reverse=True)
        hv_idx = max(remaining, key=lambda k: raw_centers[k, 2])
        hv_is_extreme = vol_sorted[0] >= 2.0 and vol_sorted[0] >= 1.45 * max(vol_sorted[1], 1e-6)
        if hv_is_extreme:
            comp_to_code[hv_idx] = "ALTA_VOLATILIDAD"
            remaining.remove(hv_idx)
        bull_idx = max(remaining, key=lambda k: raw_centers[k, 0] + 0.35 * raw_centers[k, 1])
        bull_sc = float(raw_centers[bull_idx, 0] + 0.35 * raw_centers[bull_idx, 1])
        if bull_sc > 0.004 or float(raw_centers[bull_idx, 0]) > -0.003:
            comp_to_code[bull_idx] = "TENDENCIA_ALCISTA"
            remaining.remove(bull_idx)
        if remaining:
            bear_idx = min(remaining, key=lambda k: raw_centers[k, 0] + 0.35 * raw_centers[k, 1])
            bear_sc = float(raw_centers[bear_idx, 0] + 0.35 * raw_centers[bear_idx, 1])
            if bear_sc < -0.004 or float(raw_centers[bear_idx, 0]) < 0.003:
                comp_to_code[bear_idx] = "TENDENCIA_BAJISTA"
                remaining.remove(bear_idx)
        for k in remaining:
            comp_to_code[k] = "MERCADO_LATERAL"
    else:
        for k in remaining:
            if raw_centers[k, 0] > 0.01:
                comp_to_code[k] = "TENDENCIA_ALCISTA"
            elif raw_centers[k, 0] < -0.01:
                comp_to_code[k] = "TENDENCIA_BAJISTA"
            else:
                comp_to_code[k] = "MERCADO_LATERAL"
    return comp_to_code


_REGIME_CODE_ORDER = (
    "TENDENCIA_ALCISTA",
    "MERCADO_LATERAL",
    "TENDENCIA_BAJISTA",
    "ALTA_VOLATILIDAD",
)


def _calibrate_regime_probs_row(
    post_vec: np.ndarray,
    comp_to_code: Dict[int, str],
    resolved_code: str,
    hv_override: bool,
) -> List[float]:
    last_p = np.clip(post_vec, 0.0, 1.0)
    last_p = last_p / max(float(np.sum(last_p)), 1e-12)
    reg_raw = {k: 0.002 for k in _REGIME_CODE_ORDER}
    for comp_i, code_str in comp_to_code.items():
        if code_str in reg_raw:
            reg_raw[code_str] += float(last_p[comp_i])
    if hv_override and resolved_code == "ALTA_VOLATILIDAD":
        max_other = max(v for k, v in reg_raw.items() if k != resolved_code)
        reg_raw[resolved_code] = max(reg_raw[resolved_code], max_other * 1.25)
    s_prob = sum(reg_raw.values()) or 1.0
    return [float(reg_raw[k] / s_prob) for k in _REGIME_CODE_ORDER]


def _resolve_regime_with_hysteresis(
    post_vec: np.ndarray,
    comp_to_code: Dict[int, str],
    prev_code: Optional[str],
    is_hv: bool,
    margin: float = 0.08,
) -> str:
    if is_hv:
        return "ALTA_VOLATILIDAD"
    bar_probs = {
        "TENDENCIA_ALCISTA": 0.0,
        "MERCADO_LATERAL": 0.0,
        "TENDENCIA_BAJISTA": 0.0,
        "ALTA_VOLATILIDAD": 0.0,
    }
    for comp_i, code_str in comp_to_code.items():
        if code_str in bar_probs:
            bar_probs[code_str] += float(post_vec[comp_i])
    cand_code = max(bar_probs, key=lambda k: bar_probs[k])
    if cand_code == "ALTA_VOLATILIDAD":
        return "ALTA_VOLATILIDAD"
    if prev_code is not None and prev_code != "ALTA_VOLATILIDAD" and cand_code != prev_code:
        if bar_probs.get(cand_code, 0.0) < bar_probs.get(prev_code, 0.0) + max(0.0, float(margin)):
            return prev_code
    return cand_code


def detect_market_regimes_gmm(
    close_df: pd.DataFrame,
    adx_df: pd.DataFrame,
    btc_col: str = "BTC",
    seed: int = 42,
    causal_refit_step: int = 42,
    hysteresis_margin: float = 0.08,
) -> Dict[str, Any]:
    """
    Detector Causal de 4 Regímenes de Mercado con GaussianMixture (GMM):
      - TENDENCIA_ALCISTA
      - MERCADO_LATERAL
      - TENDENCIA_BAJISTA
      - ALTA_VOLATILIDAD
    Clasifica la historia por bloques rodantes estrictamente causales (sin usar datos > t),
    aplica histéresis de transición posterior (>= 0.08) y entrega probabilidades bayesianas reales.
    """
    anchor = btc_col if btc_col in close_df.columns else close_df.columns[0]
    btc_s = close_df[anchor].clip(lower=1e-8)
    btc_e50 = btc_s.ewm(span=50, min_periods=5, adjust=False).mean().clip(lower=1e-8)
    btc_roc12 = btc_s.pct_change(12).fillna(0.0)
    f_trend = ((btc_s / btc_e50) - 1.0).fillna(0.0) + 0.55 * btc_roc12

    e50_all = close_df.ewm(span=50, min_periods=5, adjust=False).mean().clip(lower=1e-8)
    f_breadth = (close_df > e50_all).mean(axis=1).fillna(0.5) - 0.5
    rets = close_df.pct_change().fillna(0.0)
    cross_vol = rets.rolling(18, min_periods=4).std().mean(axis=1).fillna(0.015).clip(lower=1e-5)
    f_adx = (adx_df.reindex(close_df.index).ffill().fillna(20.0).mean(axis=1) / 25.0).clip(0.2, 3.0)

    feat_mat = np.column_stack([
        f_trend.values,
        f_breadth.values,
        cross_vol.values * 100.0,
        f_adx.values,
    ])
    n_rows = len(feat_mat)
    fit_end = max(12, n_rows - 1) if n_rows >= 25 else n_rows
    cv_q75 = (
        cross_vol.rolling(180, min_periods=24)
        .quantile(0.75)
        .shift(1)
        .fillna(cross_vol.expanding(min_periods=2).median().shift(1))
        .fillna(0.015)
    )

    codes_out: List[str] = ["MERCADO_LATERAL"] * n_rows
    probs_rows: List[List[float]] = [[0.25, 0.45, 0.15, 0.15] for _ in range(n_rows)]
    prev_reg_code: Optional[str] = None
    if n_rows > 120:
        warmup = min(max(48, n_rows // 5), 120)
        for i in range(warmup):
            if float(cross_vol.iloc[i]) >= max(0.025, 1.35 * float(cv_q75.iloc[i])):
                codes_out[i] = "ALTA_VOLATILIDAD"
            elif float(f_trend.iloc[i]) > 0.01:
                codes_out[i] = "TENDENCIA_ALCISTA"
            elif float(f_trend.iloc[i]) < -0.01:
                codes_out[i] = "TENDENCIA_BAJISTA"
            w_row = {k: 0.05 for k in _REGIME_CODE_ORDER}
            w_row[codes_out[i]] += 0.80
            probs_rows[i] = [w_row[k] for k in _REGIME_CODE_ORDER]
            prev_reg_code = codes_out[i]
        step_refit = max(12, int(causal_refit_step))
        for k in range(warmup, fit_end, step_refit):
            w_start = max(0, k - 720)
            sc_k = StandardScaler()
            x_fit_k = sc_k.fit_transform(feat_mat[w_start:k])
            n_comp_k = min(4, max(2, len(np.unique(x_fit_k, axis=0))))
            gmm_k = GaussianMixture(n_components=n_comp_k, covariance_type="diag", reg_covar=1e-4, max_iter=180, random_state=seed)
            gmm_k.fit(x_fit_k)
            c2c_k = _label_gmm_components(sc_k.inverse_transform(gmm_k.means_), n_comp_k)
            k_end = min(fit_end, k + step_refit)
            post_k = gmm_k.predict_proba(sc_k.transform(feat_mat[k:k_end]))
            for off, t_idx in enumerate(range(k, k_end)):
                best_k = int(np.argmax(post_k[off]))
                is_hv_t = float(cross_vol.iloc[t_idx]) >= max(0.025, 1.35 * float(cv_q75.iloc[t_idx]))
                code_t = _resolve_regime_with_hysteresis(post_k[off], c2c_k, prev_reg_code, is_hv_t, hysteresis_margin)
                hv_ov_t = is_hv_t and (c2c_k.get(best_k) != "ALTA_VOLATILIDAD")
                probs_rows[t_idx] = _calibrate_regime_probs_row(post_k[off], c2c_k, code_t, hv_ov_t)
                codes_out[t_idx] = code_t
                prev_reg_code = code_t

    scaler = StandardScaler()
    X_fit = scaler.fit_transform(feat_mat[:fit_end])
    n_comp = min(4, max(2, len(np.unique(X_fit, axis=0))))
    gmm = GaussianMixture(n_components=n_comp, covariance_type="diag", reg_covar=1e-4, max_iter=180, random_state=seed)
    gmm.fit(X_fit)
    comp_to_code = _label_gmm_components(scaler.inverse_transform(gmm.means_), n_comp)

    start_tail = 0 if n_rows <= 120 else fit_end
    post_tail = gmm.predict_proba(scaler.transform(feat_mat[start_tail:]))
    for off, i in enumerate(range(start_tail, n_rows)):
        best_c = int(np.argmax(post_tail[off]))
        is_hv = float(cross_vol.iloc[i]) >= max(0.025, 1.35 * float(cv_q75.iloc[i]))
        code_i = _resolve_regime_with_hysteresis(post_tail[off], comp_to_code, prev_reg_code, is_hv, hysteresis_margin)
        hv_ov_i = is_hv and (comp_to_code.get(best_c) != "ALTA_VOLATILIDAD")
        probs_rows[i] = _calibrate_regime_probs_row(post_tail[off], comp_to_code, code_i, hv_ov_i)
        codes_out[i] = code_i
        prev_reg_code = code_i

    meta_map = {
        "TENDENCIA_ALCISTA": ("Tendencia Alcista", 1.00, 1.00),
        "MERCADO_LATERAL": ("Mercado Lateral", 0.75, 1.00),
        "TENDENCIA_BAJISTA": ("Tendencia Bajista", 0.60, 1.08),
        "ALTA_VOLATILIDAD": ("Alta Volatilidad", 0.50, 1.20),
    }

    cur_code = codes_out[-1]
    reg_probs = {k: round(probs_rows[-1][idx_k], 4) for idx_k, k in enumerate(_REGIME_CODE_ORDER)}
    top_prob_code = max(reg_probs, key=lambda k: reg_probs[k])
    diff_p = round(1.0 - sum(reg_probs.values()), 4)
    reg_probs[top_prob_code] = round(reg_probs[top_prob_code] + diff_p, 4)

    lbl, r_mult, sl_buf = meta_map[cur_code]
    return {
        "current_regime": {
            "code": cur_code,
            "label": lbl,
            "probabilities": reg_probs,
            "risk_multiplier": r_mult,
            "sl_atr_buffer": sl_buf,
            "cross_vol_pct": round(float(cross_vol.iloc[-1]) * 100.0, 2),
        },
        "regime_codes_series": pd.Series(codes_out, index=close_df.index),
        "regime_probs_df": pd.DataFrame(probs_rows, index=close_df.index, columns=list(_REGIME_CODE_ORDER)),
    }


def _align_proba_3class(clf: Any, X_in: np.ndarray) -> np.ndarray:
    raw_p = clf.predict_proba(X_in)
    out = np.full((len(X_in), 3), 1e-6, dtype=float)
    for col_i, cls_val in enumerate(getattr(clf, "classes_", [])):
        c_int = int(cls_val)
        if 0 <= c_int <= 2:
            out[:, c_int] = raw_p[:, col_i]
    return out / np.sum(out, axis=1, keepdims=True)


def fit_causal_mlp_ensemble(
    X_train: np.ndarray,
    yr_train: np.ndarray,
    yc_train: np.ndarray,
    seed: int = 101,
) -> Tuple[StandardScaler, MLPRegressor, MLPClassifier]:
    """Entrena el ensamble MLP(32,16) regularizado L2 con parada temprana causal exclusivamente sobre ventana pasada."""
    scaler = StandardScaler()
    Xs = scaler.fit_transform(np.asarray(X_train, dtype=float))
    yr_arr = np.asarray(yr_train, dtype=float)
    yc_arr = np.asarray(yc_train, dtype=int)
    uniq_cls = np.unique(yc_arr)
    min_cls = int(np.min(np.bincount(yc_arr))) if len(uniq_cls) >= 2 and np.min(uniq_cls) >= 0 else 0
    use_es = len(Xs) >= 160 and min_cls >= 12
    reg = MLPRegressor(
        hidden_layer_sizes=(32, 16),
        activation="tanh",
        alpha=3.0,
        learning_rate_init=0.003,
        max_iter=600,
        early_stopping=use_es,
        validation_fraction=0.15 if use_es else 0.1,
        n_iter_no_change=16,
        random_state=seed,
    )
    clf = MLPClassifier(
        hidden_layer_sizes=(32, 16),
        activation="tanh",
        alpha=2.5,
        learning_rate_init=0.003,
        max_iter=600,
        early_stopping=use_es,
        validation_fraction=0.15 if use_es else 0.1,
        n_iter_no_change=16,
        random_state=seed,
    )
    reg.fit(Xs, yr_arr)
    clf.fit(Xs, yc_arr)
    return scaler, reg, clf


def _fit_supervised_3class_models(
    X_in: np.ndarray,
    yc_in: np.ndarray,
    yr_in: np.ndarray,
    seed: int = 101,
) -> Dict[str, Any]:
    """Ajusta el ensemble sin barajado aleatorio intra-entrenamiento (early_stopping=False) sobre series temporales purgadas."""
    scaler = StandardScaler()
    Xs = scaler.fit_transform(X_in)
    leaf_n = max(5, min(20, len(X_in) // 16))
    hgb_clf = HistGradientBoostingClassifier(
        max_depth=4, learning_rate=0.045, max_iter=105,
        min_samples_leaf=leaf_n, early_stopping=False,
        l2_regularization=2.5, random_state=seed,
    )
    hgb_reg = HistGradientBoostingRegressor(
        max_depth=3, learning_rate=0.04, max_iter=95,
        min_samples_leaf=leaf_n, early_stopping=False,
        l2_regularization=3.0, random_state=seed,
    )
    mlp_clf = MLPClassifier(
        hidden_layer_sizes=(32, 16), activation="tanh", alpha=3.5,
        learning_rate_init=0.004, tol=1e-3, max_iter=800,
        early_stopping=False, n_iter_no_change=12, random_state=seed,
    )
    log_clf = LogisticRegression(C=0.40, tol=1e-3, max_iter=500, random_state=seed)
    hgb_clf.fit(X_in, yc_in)
    hgb_reg.fit(X_in, yr_in)
    mlp_clf.fit(Xs, yc_in)
    log_clf.fit(Xs, yc_in)
    return {
        "scaler": scaler,
        "hgb_clf": hgb_clf,
        "hgb_reg": hgb_reg,
        "mlp_clf": mlp_clf,
        "log_clf": log_clf,
    }


def _score_ensemble_oos(
    eval_bundle: Dict[str, Any],
    X_val: np.ndarray,
    yc_val: np.ndarray,
    yr_val: np.ndarray,
) -> Tuple[float, float]:
    val_pred = predict_supervised_3class_ensemble(eval_bundle, X_val)
    p_mat = np.column_stack([val_pred["prob_bear"], val_pred["prob_flat"], val_pred["prob_bull"]])
    y_oh = np.eye(3)[yc_val]
    brier = float(np.mean((p_mat - y_oh) ** 2))
    top_q = float(np.quantile(val_pred["prob_bull"], 0.75)) if len(val_pred["prob_bull"]) >= 4 else 0.5
    sel_rets = yr_val[val_pred["prob_bull"] >= top_q]
    oos_exp = float(np.mean(sel_rets) * 100.0) if len(sel_rets) > 0 else float(np.mean(yr_val) * 100.0)
    return brier, oos_exp


def _fit_platt_calibrators(
    oos_bundle: Dict[str, Any],
    X_val: np.ndarray,
    yc_val: np.ndarray,
) -> Optional[List[Optional[LogisticRegression]]]:
    """Ajusta calibración Platt 1-vs-rest sobre logits OOS del conjunto `_val_data`."""
    if len(X_val) < 12:
        return None
    pred_val = predict_supervised_3class_ensemble(oos_bundle, X_val, regime_probs=None)
    p_mat = np.column_stack([pred_val["prob_bear"], pred_val["prob_flat"], pred_val["prob_bull"]])
    p_clip = np.clip(p_mat, 1e-6, 1.0 - 1e-6)
    logits = np.log(p_clip / (1.0 - p_clip))
    calibrators: List[Optional[LogisticRegression]] = []
    for cls_idx in range(3):
        y_bin = (yc_val == cls_idx).astype(int)
        if int(np.sum(y_bin == 1)) < 2 or int(np.sum(y_bin == 0)) < 2:
            calibrators.append(None)
            continue
        lr = LogisticRegression(C=1e6, solver="lbfgs", max_iter=500)
        lr.fit(logits[:, cls_idx : cls_idx + 1], y_bin)
        calibrators.append(lr)
    return calibrators if any(cal is not None for cal in calibrators) else None


def fit_supervised_3class_ensemble(
    X_seq: np.ndarray,
    y_cls3_seq: np.ndarray,
    y_ret_seq: np.ndarray,
    purge_samples: int = 48,
    seed: int = 101,
    calibrate: bool = False,
    keep_validated_split_models: bool = False,
) -> Dict[str, Any]:
    """
    Entrena el Ensemble Supervisado de 3 Probabilidades (Bajista=0, Lateral=1, Alcista=2)
    mediante validación cronológica sin barajado aleatorio con brecha de purga anti-solapamiento,
    calcula Brier Skill Score frente a línea base marginal causal y reajusta el modelo vivo con el 100%
    de las muestras causales disponibles al cierre. Con `calibrate=True` ajusta calibración Platt sobre `_val_data`.
    """
    X_arr = np.asarray(X_seq, dtype=np.float32)
    yc_arr = np.clip(np.asarray(y_cls3_seq, dtype=int), 0, 2)
    yr_arr = np.asarray(y_ret_seq, dtype=np.float32)
    n_tot = len(X_arr)
    split_tr = max(36, int(n_tot * 0.74))
    gap = min(max(4, int(purge_samples)), max(4, (n_tot - split_tr) // 2))
    val_start = min(n_tot - 10, split_tr + gap) if n_tot >= 60 else split_tr

    X_tr, yc_tr, yr_tr = X_arr[:split_tr].copy(), yc_arr[:split_tr].copy(), yr_arr[:split_tr].copy()
    X_val, yc_val, yr_val = X_arr[val_start:].copy(), yc_arr[val_start:].copy(), yr_arr[val_start:].copy()
    if len(X_val) < 6:
        X_val, yc_val, yr_val = X_tr[-12:].copy(), yc_tr[-12:].copy(), yr_tr[-12:].copy()

    oos_bundle = _fit_supervised_3class_models(X_tr, yc_tr, yr_tr, seed=seed)
    brier, oos_exp = _score_ensemble_oos(oos_bundle, X_val, yc_val, yr_val)
    platt_cals = _fit_platt_calibrators(oos_bundle, X_val, yc_val) if calibrate else None

    counts_tr = np.bincount(yc_tr, minlength=3)[:3].astype(float)
    p_base = (counts_tr + 1.0) / float(np.sum(counts_tr) + 3.0)
    y_oh = np.eye(3)[yc_val]
    base_brier = float(np.mean((p_base[None, :] - y_oh) ** 2))
    brier_skill = 1.0 - (brier / max(base_brier, 1e-8))

    full_models = (
        oos_bundle
        if keep_validated_split_models
        else (
            _fit_supervised_3class_models(X_arr.copy(), yc_arr.copy(), yr_arr.copy(), seed=seed)
            if len(X_arr) > len(X_tr)
            else oos_bundle
        )
    )
    del X_arr, X_tr
    bundle = {
        **full_models,
        "version": 1,
        "train_samples": int(n_tot),
        "oos_train_samples": int(split_tr),
        "purged_gap": int(max(0, val_start - split_tr)),
        "val_samples": int(len(X_val)),
        "trained_bar": "",
        "oos_brier_score": round(brier, 4),
        "oos_baseline_brier": round(base_brier, 4),
        "oos_brier_skill_score": round(brier_skill, 4),
        "oos_expectancy_pct": round(oos_exp, 3),
        "platt": platt_cals,
        "calibrated": bool(platt_cals is not None),
        "_oos_bundle": oos_bundle,
        "_val_data": (X_val, yc_val, yr_val),
    }
    return bundle


def predict_supervised_3class_ensemble(
    bundle: Dict[str, Any],
    X_rows: np.ndarray,
    regime_probs: Optional[Dict[str, float]] = None,
) -> Dict[str, np.ndarray]:
    """Combina HistGradientBoosting + MLP + Regresión Logística + Prior de Régimen GMM en 3 probabilidades que suman 1.0."""
    X_arr = np.asarray(X_rows, dtype=float)
    Xs = bundle["scaler"].transform(X_arr)
    p_hgb = _align_proba_3class(bundle["hgb_clf"], X_arr)
    p_mlp = _align_proba_3class(bundle["mlp_clf"], Xs)
    p_log = _align_proba_3class(bundle["log_clf"], Xs)
    pred_ret = np.asarray(bundle["hgb_reg"].predict(X_arr), dtype=float)

    if regime_probs:
        p_alc = float(regime_probs.get("TENDENCIA_ALCISTA", 0.25))
        p_lat = float(regime_probs.get("MERCADO_LATERAL", 0.45))
        p_baj = float(regime_probs.get("TENDENCIA_BAJISTA", 0.15))
        p_vol = float(regime_probs.get("ALTA_VOLATILIDAD", 0.15))
        prior_vec = (
            p_alc * np.array([0.15, 0.25, 0.60])
            + p_lat * np.array([0.20, 0.60, 0.20])
            + p_baj * np.array([0.60, 0.25, 0.15])
            + p_vol * np.array([0.35, 0.45, 0.20])
        )
        prior_vec = prior_vec / max(float(np.sum(prior_vec)), 1e-8)
    else:
        prior_vec = np.array([0.33, 0.34, 0.33])

    prior_mat = np.tile(prior_vec, (len(X_arr), 1))
    comb = 0.44 * p_hgb + 0.26 * p_mlp + 0.15 * p_log + 0.15 * prior_mat
    comb = comb / np.sum(comb, axis=1, keepdims=True)
    platt_cals = bundle.get("platt")
    if platt_cals is not None:
        comb_clip = np.clip(comb, 1e-6, 1.0 - 1e-6)
        logits_mat = np.log(comb_clip / (1.0 - comb_clip))
        cal_cols = []
        for cls_idx in range(3):
            cal = platt_cals[cls_idx] if cls_idx < len(platt_cals) else None
            if cal is not None:
                cal_cols.append(cal.predict_proba(logits_mat[:, cls_idx : cls_idx + 1])[:, 1])
            else:
                cal_cols.append(comb[:, cls_idx])
        comb = np.column_stack(cal_cols)
        comb = comb / np.maximum(np.sum(comb, axis=1, keepdims=True), 1e-8)
    return {
        "prob_bear": comb[:, 0],
        "prob_flat": comb[:, 1],
        "prob_bull": comb[:, 2],
        "pred_net_ret": pred_ret,
    }


def govern_champion_challenger(
    champion_bundle: Optional[Dict[str, Any]],
    challenger_bundle: Dict[str, Any],
    bar_tag: str,
    min_challenger_bss: Optional[float] = None,
) -> Tuple[Dict[str, Any], Dict[str, Any]]:
    """Gobernanza Econométrica Walk-Forward OOS en igualdad de ventana de validación con ancla High-Water Mark."""
    ch = dict(challenger_bundle)
    val_data = ch.pop("_val_data", None)
    if isinstance(ch.get("_oos_bundle"), dict):
        ch["_oos_bundle"].pop("_val_data", None)
    ch["trained_bar"] = bar_tag
    if champion_bundle is None:
        ch["version"] = 1
        ch["best_oos_brier"] = round(float(ch.get("oos_brier_score", 1.0)), 4)
        ch["best_oos_expectancy_pct"] = round(float(ch.get("oos_expectancy_pct", -99.0)), 3)
        decision = {
            "promoted": True,
            "active_version": 1,
            "reason": "Especificación Rev. 1 inicializada con validación cronológica purgada",
            "bar_tag": bar_tag,
        }
        return ch, decision

    chall_brier = float(ch.get("oos_brier_score", 1.0))
    chall_exp = float(ch.get("oos_expectancy_pct", -99.0))
    best_brier = float(champion_bundle.get("best_oos_brier", float(champion_bundle.get("oos_brier_score", 1.0))))
    best_exp = float(champion_bundle.get("best_oos_expectancy_pct", float(champion_bundle.get("oos_expectancy_pct", -99.0))))

    champ_eval = champion_bundle.get("_oos_bundle") or (champion_bundle if "scaler" in champion_bundle else None)
    same_window_ok = False
    if val_data is not None and isinstance(champ_eval, dict) and "scaler" in champ_eval:
        X_v, yc_v, yr_v = val_data
        champ_brier, champ_exp = _score_ensemble_oos(champ_eval, X_v, yc_v, yr_v)
        same_window_ok = True
        strictly_better = (chall_brier <= champ_brier) and (chall_exp >= champ_exp) and (
            chall_brier < champ_brier - 1e-6 or chall_exp > champ_exp + 1e-6
        )
        within_tol_and_hwm = (
            (chall_brier <= champ_brier + 0.004)
            and (chall_exp >= champ_exp - 0.08)
            and ((chall_brier <= champ_brier) or (chall_exp >= champ_exp))
            and (chall_brier <= best_brier + 0.006)
            and (chall_exp >= best_exp - 0.10)
        )
        promote = strictly_better or within_tol_and_hwm
    else:
        champ_brier = float(champion_bundle.get("oos_brier_score", 1.0))
        champ_exp = float(champion_bundle.get("oos_expectancy_pct", -99.0))
        promote = (
            (chall_brier <= champ_brier + 0.004)
            and (chall_exp >= champ_exp - 0.08)
            and (chall_brier <= best_brier + 0.006)
            and (chall_exp >= best_exp - 0.10)
        )

    champ_bss = float(champion_bundle.get("oos_brier_skill_score", -1.0))
    chall_bss = float(ch.get("oos_brier_skill_score", 0.0))
    bss_blocked = False
    if min_challenger_bss is not None and champ_bss >= float(min_challenger_bss) and chall_bss < float(min_challenger_bss):
        promote = False
        bss_blocked = True

    win_lbl = "misma ventana OOS" if same_window_ok else "validación OOS"
    if promote:
        new_ver = int(champion_bundle.get("version", 1)) + 1
        ch["version"] = new_ver
        ch["best_oos_brier"] = round(min(best_brier, chall_brier), 4)
        ch["best_oos_expectancy_pct"] = round(max(best_exp, chall_exp), 3)
        decision = {
            "promoted": True,
            "active_version": new_ver,
            "reason": f"Reestimación Rev. {new_ver} adoptada en {win_lbl} (Brier {chall_brier:.4f} vs {champ_brier:.4f} · E[R] {chall_exp:+.3f}%)",
            "bar_tag": bar_tag,
        }
        return ch, decision

    retained = dict(champion_bundle)
    retained.pop("_val_data", None)
    if isinstance(retained.get("_oos_bundle"), dict):
        retained["_oos_bundle"].pop("_val_data", None)
    retained.setdefault("best_oos_brier", round(best_brier, 4))
    retained.setdefault("best_oos_expectancy_pct", round(best_exp, 3))
    cur_ver = int(retained.get("version", 1))
    veto_suffix = f" · Veto BSS {chall_bss:+.4f} < {float(min_challenger_bss):+.2f}" if bss_blocked else ""
    decision = {
        "promoted": False,
        "active_version": cur_ver,
        "reason": f"Especificación Rev. {cur_ver} confirmada en {win_lbl} (Candidato Brier {chall_brier:.4f} vs {champ_brier:.4f} · E[R] {chall_exp:+.3f}%{veto_suffix})",
        "bar_tag": bar_tag,
    }
    return retained, decision


def compute_bot_d_sizing(
    equity_usd: float,
    cash_usd: float,
    invested_usd: float,
    price_now: float,
    atr_14: float,
    prob_up: float,
    max_risk_pct: float = 0.0055,
    max_asset_weight: float = 0.25,
    min_cash_reserve_pct: float = 0.25,
) -> Tuple[float, float]:
    """
    Calcula (alloc_usd, stop_dist_pct) de BOT D garantizando:
      - Riesgo máximo por operación <= max_risk_pct (0.55% base modulado por régimen)
      - Tope por activo <= 25% del patrimonio
      - Reserva mínima permanente >= 25% en USDT
    """
    stop_dist = max(0.011, (1.45 * max(atr_14, 1e-9)) / max(price_now, 1e-8))
    max_invested_ratio = 1.0 - min_cash_reserve_pct
    rem_ratio = max(0.0, max_invested_ratio - (invested_usd / max(equity_usd, 1.0)))
    conv_scale = float(np.clip(0.50 + ((float(prob_up) - 0.45) / 0.27) * 0.50, 0.50, 1.00))
    eff_risk_pct = max_risk_pct * conv_scale
    risk_ratio = eff_risk_pct / stop_dist
    w_opt = min(max_asset_weight, risk_ratio, rem_ratio)
    alloc_by_reserve = max(0.0, cash_usd - (min_cash_reserve_pct * equity_usd))
    alloc_by_risk = (eff_risk_pct * equity_usd) / stop_dist
    alloc_usd = max(0.0, min(w_opt * equity_usd, alloc_by_reserve, alloc_by_risk))
    return alloc_usd, stop_dist


def evaluate_bot_d_exit_decision(
    prob_up: float,
    pred_ret: float,
    e9: float,
    e21: float,
    low_bar: float,
    high_bar: float,
    sl_price: float,
    tp_price: float,
    peak_price: float,
    entry_price: float,
    atr_14: float,
    ref_open_px: Optional[float] = None,
    bars_held: int = 0,
    max_horizon_bars: int = 6,
) -> Tuple[bool, Optional[str], float, float]:
    """
    Evalúa el protocolo determinístico de salida de BOT D alineado con Triple-Barrera (h=6, TP=2.40x ATR, SL=1.45x ATR):
      (1) Stop-Loss 1.45x ATR / Trailing Stop 1.30x ATR tras +1.25x ATR (usando pico pre-barra)
      (2) Take-Profit objetivo ATR (2.4x ATR)
      (3) Giro de inferencia neuronal (Prob < 45% o pred < -0.2% junto con EMA9 < EMA21)
      (4) Barrera vertical / expiración temporal tras `max_horizon_bars` si Prob < 52%
    Retorna: (debe_salir, etiqueta_accion, px_ejecucion, nuevo_sl)
    """
    new_sl = float(sl_price)
    if peak_price >= entry_price + 1.25 * atr_14:
        new_sl = max(new_sl, entry_price * 1.0065, peak_price - 1.30 * atr_14)

    if low_bar <= new_sl:
        raw_sl_d = min(new_sl, float(ref_open_px)) if ref_open_px is not None else new_sl
        px_exec = float(np.clip(raw_sl_d, low_bar, high_bar))
        lbl = "SALIDA TRAILING MLP/ATR" if px_exec > entry_price else "CORTE STOP-LOSS MLP (1.45x ATR)"
        return True, lbl, px_exec, new_sl

    if high_bar >= tp_price:
        raw_tp_d = max(tp_price, float(ref_open_px)) if ref_open_px is not None else tp_price
        px_exec = float(np.clip(raw_tp_d, low_bar, high_bar))
        return True, "TOMA DE BENEFICIO MLP (2.4x ATR)", px_exec, new_sl

    causal_px = float(np.clip(ref_open_px if ref_open_px is not None else 0.5 * (low_bar + high_bar), low_bar, high_bar))
    nn_reversal = (prob_up < 0.45 or pred_ret < -0.002) and (e9 < e21)
    if nn_reversal:
        return True, "SALIDA POR GIRO DE SEÑAL MLP", causal_px, new_sl

    if max_horizon_bars > 0 and int(bars_held) >= int(max_horizon_bars):
        if prob_up < 0.52:
            return True, "SALIDA EXPIRACIÓN HORIZONTE MLP", causal_px, new_sl
        new_sl = max(new_sl, entry_price * 1.0065)

    return False, None, 0.0, new_sl


def _validate_and_format_ohlc_bounds(raw_px: float, raw_lo: float, raw_hi: float) -> Tuple[float, float, float]:
    if not (np.isfinite(raw_px) and np.isfinite(raw_lo) and np.isfinite(raw_hi)):
        raise ValueError("Precio o cotas OHLC no finitas")
    if raw_lo > raw_hi + 1e-6:
        raise ValueError(f"Cotas OHLC invertidas: bar_low={raw_lo} > bar_high={raw_hi}")
    tol = max(1e-5, abs(raw_px) * 1e-4)
    if raw_px < raw_lo - tol or raw_px > raw_hi + tol:
        raise ValueError(f"Precio {raw_px} fuera de rango OHLC real [{raw_lo}, {raw_hi}]")
    px_f = fmt_px_dec(raw_px)
    lo_f = fmt_px_dec(min(raw_lo, raw_px))
    hi_f = fmt_px_dec(max(raw_hi, raw_px))
    return px_f, lo_f, hi_f


def _fmt_optional_audit_num(val: Any, decimals: int) -> str:
    if val is None or val == "":
        return "NONE"
    return f"{float(val):.{decimals}f}"


def _compute_order_audit_seal(ord_item: Dict[str, Any], base_sha256: str) -> str:
    seal_payload = (
        f"{base_sha256}|"
        f"{_fmt_optional_audit_num(ord_item.get('notional_usd'), 2)}|"
        f"{_fmt_optional_audit_num(ord_item.get('fee_usd'), 4)}|"
        f"{_fmt_optional_audit_num(ord_item.get('realized_pnl_usd'), 2)}|"
        f"{_fmt_optional_audit_num(ord_item.get('realized_pnl_pct'), 2)}|"
        f"{_fmt_optional_audit_num(ord_item.get('sl_price'), 5)}|"
        f"{_fmt_optional_audit_num(ord_item.get('tp_price'), 5)}"
    )
    return hashlib.sha256(seal_payload.encode("utf-8")).hexdigest()


def _extract_tx_seq(tx_id: Any) -> Optional[int]:
    s = str(tx_id or "").strip()
    if "-" not in s:
        return None
    tail = s.rsplit("-", 1)[-1]
    return int(tail) if tail.isdigit() else None


def sign_orders_sha256_chain(
    trades_chrono: List[Dict[str, Any]],
    genesis_hash: str = GENESIS_HASH,
    start_seq: Optional[int] = None,
) -> Tuple[List[Dict[str, Any]], str]:
    """Encadena y firma criptográficamente todas las órdenes cronológicas en SHA-256 con validación OHLC estricta y sello de PnL/SL/TP."""
    prev_h = genesis_hash
    base_seq = 1 if start_seq is None else max(1, int(start_seq))
    for offset, tr in enumerate(trades_chrono):
        seq_i = base_seq + offset
        tx_id = f"JBZ-{tr['bot_id'][-1].upper()}-{seq_i:04d}"
        px_f, lo_f, hi_f = _validate_and_format_ohlc_bounds(float(tr["price"]), float(tr["bar_low"]), float(tr["bar_high"]))
        tr["price"] = px_f
        tr["bar_low"] = lo_f
        tr["bar_high"] = hi_f
        canonical = (
            f"{prev_h}|{tx_id}|{tr['bot_id']}|{tr['time_utc']}|{tr['instrument']}|"
            f"{tr['side_type']}|{float(tr['units']):.6f}|{px_f}|{lo_f}|{hi_f}"
        )
        digest = hashlib.sha256(canonical.encode("utf-8")).hexdigest()
        tr["tx_id"] = tx_id
        tr["prev_hash"] = prev_h
        tr["canonical_payload"] = canonical
        tr["sha256"] = digest
        tr["audit_seal_sha256"] = _compute_order_audit_seal(tr, digest)
        prev_h = digest
    return trades_chrono, prev_h


def append_orders_sha256_chain(
    existing_chrono: List[Dict[str, Any]],
    new_trades: List[Dict[str, Any]],
    genesis_hash: str = GENESIS_HASH,
    start_seq: Optional[int] = None,
) -> Tuple[List[Dict[str, Any]], str]:
    """
    Extiende en complejidad O(K) de forma estrictamente aditiva (append-only) una cadena SHA-256
    existente validando cotas OHLC reales y sellando PnL/SL/TP sin clonar ni alterar firmas previas.
    """
    prev_h = str(existing_chrono[-1]["sha256"]) if existing_chrono else genesis_hash
    if not new_trades:
        return list(existing_chrono), prev_h
    chain = list(existing_chrono)
    if start_seq is not None:
        next_seq = max(1, int(start_seq))
    elif existing_chrono:
        last_seq = _extract_tx_seq(existing_chrono[-1].get("tx_id"))
        next_seq = (last_seq + 1) if last_seq is not None else (len(chain) + 1)
    else:
        next_seq = 1
    for offset, raw_tr in enumerate(new_trades):
        tr = dict(raw_tr)
        seq_i = next_seq + offset
        tx_id = f"JBZ-{tr['bot_id'][-1].upper()}-{seq_i:04d}"
        px_f, lo_f, hi_f = _validate_and_format_ohlc_bounds(float(tr["price"]), float(tr["bar_low"]), float(tr["bar_high"]))
        tr["price"] = px_f
        tr["bar_low"] = lo_f
        tr["bar_high"] = hi_f
        canonical = (
            f"{prev_h}|{tx_id}|{tr['bot_id']}|{tr['time_utc']}|{tr['instrument']}|"
            f"{tr['side_type']}|{float(tr['units']):.6f}|{px_f}|{lo_f}|{hi_f}"
        )
        digest = hashlib.sha256(canonical.encode("utf-8")).hexdigest()
        tr["tx_id"] = tx_id
        tr["prev_hash"] = prev_h
        tr["canonical_payload"] = canonical
        tr["sha256"] = digest
        tr["audit_seal_sha256"] = _compute_order_audit_seal(tr, digest)
        chain.append(tr)
        prev_h = digest
    return chain, prev_h


def rollup_orders_sha256_window(
    orders_chrono: List[Dict[str, Any]],
    max_len: int = 1600,
    keep_last: int = 1200,
    default_anchor: str = GENESIS_HASH,
) -> Tuple[List[Dict[str, Any]], str]:
    """Mantiene una ventana deslizante inmutable sin re-firmar órdenes, preservando el hash ancla de verificación."""
    if len(orders_chrono) > max(1, int(max_len)) and int(keep_last) > 0:
        tail = list(orders_chrono[-int(keep_last):])
        anchor = str(tail[0].get("prev_hash") or default_anchor)
        return tail, anchor
    anchor = str(orders_chrono[0].get("prev_hash") or default_anchor) if orders_chrono else str(default_anchor)
    return list(orders_chrono), anchor


def _rt_exit_price_bounds(
    px: float,
    side: str,
    b_lo: float,
    b_hi: float,
    slippage_bps_map: Optional[Dict[str, float]],
    coin: str,
) -> Tuple[float, float, float, Optional[float]]:
    """Calcula precio ejecutado y cotas OHLC coherentes para salidas en tiempo real con slippage opcional."""
    if slippage_bps_map is None:
        return fmt_px_dec(px), fmt_px_dec(b_lo), fmt_px_dec(b_hi), None
    sbps = max(0.0, float(slippage_bps_map.get(coin, 0.0)))
    px_slip = apply_adverse_slippage(px, side=side, spread_bps=0.0, extra_bps=sbps, mode="spread_half_plus") if sbps > 0.0 else float(px)
    px_exec = fmt_px_dec(px_slip)
    return px_exec, fmt_px_dec(min(b_lo, px_exec)), fmt_px_dec(max(b_hi, px_exec)), round(sbps, 3)


def step_realtime_spot_protections(
    pf: Dict[str, Any],
    bot_id: str,
    bot_code: str,
    coins: List[str],
    live_prices: Dict[str, float],
    forming_lows: Dict[str, float],
    forming_highs: Dict[str, float],
    atr_map: Dict[str, float],
    vrel_map: Dict[str, float],
    now_time_utc: str,
    now_ts_iso: str,
    fee_rate: float,
    trail_activate_atr: float = 0.0,
    trail_dist_atr: float = 0.0,
    trail_floor_mult: float = 1.0055,
    partial_tp_atr: float = 0.0,
    partial_tp_frac: float = 0.45,
    min_leg_usd: Optional[float] = None,
    slippage_bps_map: Optional[Dict[str, float]] = None,
) -> List[Dict[str, Any]]:
    """
    Evalúa en tiempo real (cada ciclo de 30s) las cotizaciones actuales del libro Spot
    frente a las bandas SL / TP / Toma Parcial / Trailing de las posiciones abiertas,
    grabando de inmediato cualquier cierre parcial o total con su PnL realizado exacto.
    """
    emitted: List[Dict[str, Any]] = []
    eff_min_leg_usd = 12.0 if min_leg_usd is None else float(min_leg_usd)
    units = pf["units"]
    entry = pf["entry"]
    entry_fee = pf.setdefault("entry_fee", {c: 0.0 for c in coins})
    partial_map = pf.setdefault("partial_taken", {c: False for c in coins})
    peak_map = pf.setdefault("peak", {c: 0.0 for c in coins})
    sl_map = pf["sl"]
    tp_map = pf["tp"]

    for c in coins:
        qty = float(units.get(c, 0.0))
        if qty <= 1e-8:
            continue
        px = float(live_prices[c])
        if px <= 0.0:
            continue
        b_lo = min(float(forming_lows.get(c, px)), px)
        b_hi = max(float(forming_highs.get(c, px)), px)
        ep = float(entry.get(c, px))
        sl_v = float(sl_map.get(c, 0.0))
        tp_v = float(tp_map.get(c, 0.0))
        atr_v = max(1e-9, float(atr_map.get(c, px * 0.01)))
        vrel = float(vrel_map.get(c, 1.0))

        if sl_v > 0.0 and px <= sl_v:
            px_exec, bar_lo_exec, bar_hi_exec, sbps_val = _rt_exit_price_bounds(px, "SELL", b_lo, b_hi, slippage_bps_map, c)
            gross = qty * px_exec
            fee = gross * fee_rate
            ent_f = float(entry_fee.get(c, 0.0))
            pnl_u = gross - fee - (qty * ep) - ent_f
            fee_legs = 2.0 if ent_f > 0.0 else 1.0
            pnl_p = ((px_exec / max(ep, 1e-8)) - 1.0) * 100.0 - (fee_legs * fee_rate * 100.0)
            pf["cash_usd"] = float(pf["cash_usd"]) + gross - fee
            pf["fees_cum"] = float(pf["fees_cum"]) + fee
            act_lbl = "TOMA TRAILING ATR" if px_exec > ep else "SALIDA STOP-LOSS ATR"
            tr_out = {
                "bot_id": bot_id, "bot_code": bot_code,
                "time_utc": now_time_utc, "ts_iso": now_ts_iso,
                "coin": c, "instrument": f"{c}-USDT", "side_type": "SELL",
                "action": act_lbl, "units": round(qty, 6), "price": px_exec,
                "bar_low": bar_lo_exec, "bar_high": bar_hi_exec,
                "volume_rel": round(vrel, 2), "notional_usd": round(gross, 2), "fee_usd": round(fee, 3),
                "realized_pnl_usd": round(pnl_u, 2), "realized_pnl_pct": round(pnl_p, 2),
                "telemetry": f"Cierre Tiempo Real | Entrada={fmt_px_dec(ep)} | SL={fmt_px_dec(sl_v)} | Vol={vrel:.2f}x",
            }
            if sbps_val is not None:
                tr_out["slippage_bps"] = sbps_val
            pf["trades"].append(tr_out)
            emitted.append(tr_out)
            if px_exec <= ep and bot_id == "bot_a":
                pf.setdefault("sl_cooldown_step", {})[c] = int(pf.get("bar_step_a", 0)) + 8
                try:
                    pf.setdefault("sl_cooldown_until_utc", {})[c] = (
                        pd.Timestamp(now_ts_iso) + pd.Timedelta(hours=2)
                    ).strftime("%Y-%m-%d %H:%M")
                except Exception:
                    pass
            units[c] = 0.0
            sl_map[c] = 0.0
            tp_map[c] = 0.0
            peak_map[c] = 0.0
            entry_fee[c] = 0.0
            partial_map[c] = False
            if isinstance(pf.get("sl_buf"), dict):
                pf["sl_buf"][c] = 1.0
        elif tp_v > 0.0 and px >= tp_v:
            px_exec, bar_lo_exec, bar_hi_exec, sbps_val = _rt_exit_price_bounds(px, "SELL", b_lo, b_hi, slippage_bps_map, c)
            gross = qty * px_exec
            fee = gross * fee_rate
            ent_f = float(entry_fee.get(c, 0.0))
            pnl_u = gross - fee - (qty * ep) - ent_f
            fee_legs = 2.0 if ent_f > 0.0 else 1.0
            pnl_p = ((px_exec / max(ep, 1e-8)) - 1.0) * 100.0 - (fee_legs * fee_rate * 100.0)
            pf["cash_usd"] = float(pf["cash_usd"]) + gross - fee
            pf["fees_cum"] = float(pf["fees_cum"]) + fee
            tr_out = {
                "bot_id": bot_id, "bot_code": bot_code,
                "time_utc": now_time_utc, "ts_iso": now_ts_iso,
                "coin": c, "instrument": f"{c}-USDT", "side_type": "SELL",
                "action": "TOMA DE BENEFICIO ATR", "units": round(qty, 6), "price": px_exec,
                "bar_low": bar_lo_exec, "bar_high": bar_hi_exec,
                "volume_rel": round(vrel, 2), "notional_usd": round(gross, 2), "fee_usd": round(fee, 3),
                "realized_pnl_usd": round(pnl_u, 2), "realized_pnl_pct": round(pnl_p, 2),
                "telemetry": f"Objetivo TP Alcanzado | Entrada={fmt_px_dec(ep)} | TP={fmt_px_dec(tp_v)} | Vol={vrel:.2f}x",
            }
            if sbps_val is not None:
                tr_out["slippage_bps"] = sbps_val
            pf["trades"].append(tr_out)
            emitted.append(tr_out)
            units[c] = 0.0
            sl_map[c] = 0.0
            tp_map[c] = 0.0
            peak_map[c] = 0.0
            entry_fee[c] = 0.0
            partial_map[c] = False
            if isinstance(pf.get("sl_buf"), dict):
                pf["sl_buf"][c] = 1.0
        else:
            if partial_tp_atr > 0.0 and (not partial_map.get(c, False)):
                part_target = ep + partial_tp_atr * atr_v
                part_notional_rt = qty * partial_tp_frac * px
                rem_notional_rt = qty * (1.0 - partial_tp_frac) * px
                if px >= part_target and part_notional_rt >= eff_min_leg_usd and rem_notional_rt >= eff_min_leg_usd:
                    qty_part = qty * partial_tp_frac
                    px_exec, bar_lo_exec, bar_hi_exec, sbps_val = _rt_exit_price_bounds(px, "SELL", b_lo, b_hi, slippage_bps_map, c)
                    gross_p = qty_part * px_exec
                    fee_p = gross_p * fee_rate
                    ent_f_part = float(entry_fee.get(c, 0.0)) * partial_tp_frac
                    pnl_u_p = gross_p - fee_p - (qty_part * ep) - ent_f_part
                    fee_legs_p = 2.0 if ent_f_part > 0.0 else 1.0
                    pnl_p_p = ((px_exec / max(ep, 1e-8)) - 1.0) * 100.0 - (fee_legs_p * fee_rate * 100.0)
                    pf["cash_usd"] = float(pf["cash_usd"]) + gross_p - fee_p
                    pf["fees_cum"] = float(pf["fees_cum"]) + fee_p
                    units[c] = qty - qty_part
                    entry_fee[c] = max(0.0, float(entry_fee.get(c, 0.0)) - ent_f_part)
                    partial_map[c] = True
                    sl_map[c] = max(sl_v, ep * trail_floor_mult)
                    tr_part = {
                        "bot_id": bot_id, "bot_code": bot_code,
                        "time_utc": now_time_utc, "ts_iso": now_ts_iso,
                        "coin": c, "instrument": f"{c}-USDT", "side_type": "SELL",
                        "action": f"TOMA PARCIAL 45% ({partial_tp_atr:.2f}x ATR)",
                        "units": round(qty_part, 6), "price": px_exec,
                        "bar_low": bar_lo_exec, "bar_high": bar_hi_exec,
                        "volume_rel": round(vrel, 2), "notional_usd": round(gross_p, 2), "fee_usd": round(fee_p, 3),
                        "realized_pnl_usd": round(pnl_u_p, 2), "realized_pnl_pct": round(pnl_p_p, 2),
                        "telemetry": f"Parcial Tiempo Real | SL Protegido={fmt_px_dec(sl_map[c])} | Vol={vrel:.2f}x",
                    }
                    if sbps_val is not None:
                        tr_part["slippage_bps"] = sbps_val
                    pf["trades"].append(tr_part)
                    emitted.append(tr_part)

            peak_map[c] = max(float(peak_map.get(c, ep)), px)
            if trail_activate_atr > 0.0 and peak_map[c] >= ep + trail_activate_atr * atr_v:
                cand_sl = max(float(sl_map.get(c, 0.0)), ep * trail_floor_mult, peak_map[c] - trail_dist_atr * atr_v)
                if cand_sl < px * 0.998:
                    sl_map[c] = cand_sl

    return emitted


def step_realtime_futures_protections(
    pf_c: Dict[str, Any],
    coins: List[str],
    perp_prices: Dict[str, float],
    forming_lows: Dict[str, float],
    forming_highs: Dict[str, float],
    atr_map: Dict[str, float],
    vrel_map: Dict[str, float],
    now_time_utc: str,
    now_ts_iso: str,
    fee_rate: float,
    cfg_c: BotCConfig = BotCConfig(),
    slippage_bps_map: Optional[Dict[str, float]] = None,
) -> List[Dict[str, Any]]:
    """
    Evalúa en tiempo real las cotizaciones perpetuas SWAP de BOT C (LONG y SHORT)
    frente a sus niveles de SL, TP y Trailing ATR unificados vía BotCConfig, grabando cierres inmediatos.
    """
    emitted: List[Dict[str, Any]] = []
    units_c = pf_c["units"]
    entry_c = pf_c["entry"]
    entry_fee_c = pf_c.setdefault("entry_fee", {c: 0.0 for c in coins})
    sl_c = pf_c["sl"]
    tp_c = pf_c.setdefault("tp", {c: 0.0 for c in coins})
    peak_c = pf_c.setdefault("peak", {c: 0.0 for c in coins})

    for c in coins:
        qty_c = float(units_c.get(c, 0.0))
        if abs(qty_c) <= 1e-9:
            continue
        px = float(perp_prices[c])
        if px <= 0.0:
            continue
        b_lo = min(float(forming_lows.get(c, px)), px)
        b_hi = max(float(forming_highs.get(c, px)), px)
        ep = float(entry_c.get(c, px))
        sl_v = float(sl_c.get(c, 0.0))
        tp_v = float(tp_c.get(c, 0.0))
        atr_v = max(1e-9, float(atr_map.get(c, px * 0.015)))
        vrel = float(vrel_map.get(c, 1.0))

        if qty_c > 0.0:
            hit_sl = sl_v > 0.0 and px <= sl_v
            hit_tp = tp_v > 0.0 and px >= tp_v
            if hit_sl or hit_tp:
                px_exec, bar_lo_exec, bar_hi_exec, sbps_val = _rt_exit_price_bounds(px, "SELL", b_lo, b_hi, slippage_bps_map, c)
                pnl_close = qty_c * (px_exec - ep)
                fee_close = abs(qty_c * px_exec) * fee_rate
                ent_f = float(entry_fee_c.get(c, 0.0))
                pf_c["realized_cash_c"] = float(pf_c["realized_cash_c"]) + pnl_close - fee_close
                pf_c["fees_cum"] = float(pf_c["fees_cum"]) + fee_close
                pnl_u = round(pnl_close - fee_close - ent_f, 2)
                pnl_p = round((((px_exec / max(ep, 1e-8)) - 1.0) * 100.0) - (2.0 * fee_rate * 100.0), 2)
                lbl = "TOMA DE BENEFICIO SWAP ATR" if hit_tp else ("SALIDA TRAILING SWAP ATR" if px_exec > ep else f"CORTE STOP-LOSS SWAP ({cfg_c.sl_atr_mult:.2f}x ATR)")
                tr_out = {
                    "bot_id": "bot_c", "bot_code": "BOT C",
                    "time_utc": now_time_utc, "ts_iso": now_ts_iso,
                    "coin": c, "instrument": f"{c}-USDT-SWAP", "side_type": "CLOSE",
                    "action": lbl, "units": round(abs(qty_c), 6), "price": px_exec,
                    "bar_low": bar_lo_exec, "bar_high": bar_hi_exec,
                    "volume_rel": round(vrel, 2), "notional_usd": round(abs(qty_c * px_exec), 2), "fee_usd": round(fee_close, 3),
                    "realized_pnl_usd": pnl_u, "realized_pnl_pct": pnl_p,
                    "telemetry": f"Cierre SWAP Tiempo Real | Entrada={fmt_px_dec(ep)} | Px={px_exec} | Vol={vrel:.2f}x",
                }
                if sbps_val is not None:
                    tr_out["slippage_bps"] = sbps_val
                pf_c["trades"].append(tr_out)
                emitted.append(tr_out)
                if cfg_c.profit_shield:
                    if pnl_u < -0.05:
                        pf_c["consec_losses"] = int(pf_c.get("consec_losses", 0) or 0) + 1
                        if pf_c["consec_losses"] >= int(cfg_c.max_loss_streak):
                            pf_c["streak_cd_until_step"] = int(pf_c.get("bar_step", 0) or 0) + int(cfg_c.streak_cooldown_bars)
                            pf_c["consec_losses"] = 2
                    elif pnl_u > 0.25:
                        pf_c["consec_losses"] = 0
                if hit_sl and not hit_tp and px_exec <= ep:
                    pf_c.setdefault("cooldown_step", {})[c] = int(pf_c.get("bar_step", 0)) + cfg_c.sl_cooldown_bars
                    try:
                        pf_c.setdefault("sl_cooldown_until", {})[c] = {
                            "until": (pd.Timestamp(now_ts_iso) + pd.Timedelta(hours=cfg_c.sl_cooldown_hours)).strftime("%Y-%m-%d %H:%M"),
                            "dir": 0 if cfg_c.universal_sl_cooldown else 1,
                        }
                    except Exception:
                        pass
                units_c[c] = 0.0
                sl_c[c] = 0.0
                tp_c[c] = 0.0
                peak_c[c] = 0.0
                entry_fee_c[c] = 0.0
            else:
                peak_c[c] = max(float(peak_c.get(c, ep)), px)
                if peak_c[c] >= ep + cfg_c.trail_activate_atr * atr_v:
                    cand_sl = max(sl_v, ep * cfg_c.trail_floor_long, peak_c[c] - cfg_c.trail_dist_atr * atr_v)
                    if cand_sl < px * 0.998:
                        sl_c[c] = cand_sl
        else:
            hit_sl_s = sl_v > 0.0 and px >= sl_v
            hit_tp_s = tp_v > 0.0 and px <= tp_v
            if hit_sl_s or hit_tp_s:
                px_exec, bar_lo_exec, bar_hi_exec, sbps_val = _rt_exit_price_bounds(px, "COVER", b_lo, b_hi, slippage_bps_map, c)
                pnl_close = qty_c * (px_exec - ep)
                fee_close = abs(qty_c * px_exec) * fee_rate
                ent_f = float(entry_fee_c.get(c, 0.0))
                pf_c["realized_cash_c"] = float(pf_c["realized_cash_c"]) + pnl_close - fee_close
                pf_c["fees_cum"] = float(pf_c["fees_cum"]) + fee_close
                pnl_u = round(pnl_close - fee_close - ent_f, 2)
                pnl_p = round(((-1.0 * ((px_exec / max(ep, 1e-8)) - 1.0)) * 100.0) - (2.0 * fee_rate * 100.0), 2)
                lbl = "TOMA BENEFICIO SHORT SWAP" if hit_tp_s else ("SALIDA TRAILING SHORT ATR" if px_exec < ep else f"CORTE STOP-LOSS SHORT ({cfg_c.sl_atr_mult:.2f}x ATR)")
                tr_out = {
                    "bot_id": "bot_c", "bot_code": "BOT C",
                    "time_utc": now_time_utc, "ts_iso": now_ts_iso,
                    "coin": c, "instrument": f"{c}-USDT-SWAP", "side_type": "CLOSE",
                    "action": lbl, "units": round(abs(qty_c), 6), "price": px_exec,
                    "bar_low": bar_lo_exec, "bar_high": bar_hi_exec,
                    "volume_rel": round(vrel, 2), "notional_usd": round(abs(qty_c * px_exec), 2), "fee_usd": round(fee_close, 3),
                    "realized_pnl_usd": pnl_u, "realized_pnl_pct": pnl_p,
                    "telemetry": f"Cierre Short Tiempo Real | Entrada={fmt_px_dec(ep)} | Px={px_exec} | Vol={vrel:.2f}x",
                }
                if sbps_val is not None:
                    tr_out["slippage_bps"] = sbps_val
                pf_c["trades"].append(tr_out)
                emitted.append(tr_out)
                if cfg_c.profit_shield:
                    if pnl_u < -0.05:
                        pf_c["consec_losses"] = int(pf_c.get("consec_losses", 0) or 0) + 1
                        if pf_c["consec_losses"] >= int(cfg_c.max_loss_streak):
                            pf_c["streak_cd_until_step"] = int(pf_c.get("bar_step", 0) or 0) + int(cfg_c.streak_cooldown_bars)
                            pf_c["consec_losses"] = 2
                    elif pnl_u > 0.25:
                        pf_c["consec_losses"] = 0
                if hit_sl_s and not hit_tp_s and px_exec >= ep:
                    pf_c.setdefault("cooldown_step", {})[c] = int(pf_c.get("bar_step", 0)) + cfg_c.sl_cooldown_bars
                    try:
                        pf_c.setdefault("sl_cooldown_until", {})[c] = {
                            "until": (pd.Timestamp(now_ts_iso) + pd.Timedelta(hours=cfg_c.sl_cooldown_hours)).strftime("%Y-%m-%d %H:%M"),
                            "dir": 0 if cfg_c.universal_sl_cooldown else -1,
                        }
                    except Exception:
                        pass
                units_c[c] = 0.0
                sl_c[c] = 0.0
                tp_c[c] = 0.0
                peak_c[c] = 0.0
                entry_fee_c[c] = 0.0
            else:
                cur_pk = float(peak_c.get(c, ep))
                peak_c[c] = min(cur_pk, px) if cur_pk > 0.0 else px
                if peak_c[c] <= ep - cfg_c.trail_activate_atr * atr_v:
                    cand_sl = min(sl_v if sl_v > 0.0 else ep * 1.10, ep * cfg_c.trail_floor_short, peak_c[c] + cfg_c.trail_dist_atr * atr_v)
                    if cand_sl > px * 1.002:
                        sl_c[c] = cand_sl

    if cfg_c.profit_shield and sum(1 for t in emitted if "STOP-LOSS" in str(t.get("action", ""))) >= 2:
        pf_c["streak_cd_until_step"] = max(
            int(pf_c.get("streak_cd_until_step", -1) or -1),
            int(pf_c.get("bar_step", 0) or 0) + int(cfg_c.multi_stop_cooldown_bars),
        )

    return emitted


def verify_orders_sha256_chain(
    orders_chrono: List[Dict[str, Any]],
    genesis_hash: str,
    expected_root: str,
) -> Tuple[bool, int, int, List[str]]:
    """Verifica 100% de integridad SHA-256 y cotas OHLC [bar_low, bar_high] de la cadena."""
    errors: List[str] = []
    valid_hashes = 0
    valid_bounds = 0
    prev_h = genesis_hash

    for ord_item in orders_chrono:
        tx = ord_item.get("tx_id", "?")
        canonical = (
            f"{prev_h}|{tx}|{ord_item['bot_id']}|{ord_item['time_utc']}|{ord_item['instrument']}|"
            f"{ord_item['side_type']}|{float(ord_item['units']):.6f}|{ord_item['price']}|{ord_item['bar_low']}|{ord_item['bar_high']}"
        )
        recomp = hashlib.sha256(canonical.encode("utf-8")).hexdigest()
        if ord_item.get("prev_hash") == prev_h and ord_item.get("sha256") == recomp and ord_item.get("canonical_payload") == canonical:
            valid_hashes += 1
        else:
            errors.append(f"Hash/payload inválido en {tx}")
        lo, hi, px = float(ord_item["bar_low"]), float(ord_item["bar_high"]), float(ord_item["price"])
        if lo <= hi + 1e-6 and (lo - 1e-6 <= px <= hi + 1e-6):
            valid_bounds += 1
        else:
            errors.append(f"Precio fuera de rango OHLC en {tx}: {px} no en [{lo}, {hi}]")
        if ord_item.get("audit_seal_sha256"):
            expected_seal = _compute_order_audit_seal(ord_item, recomp)
            if ord_item.get("audit_seal_sha256") != expected_seal:
                errors.append(f"Sello de auditoría PnL/SL/TP inválido en {tx}")
        prev_h = recomp

    if prev_h != expected_root:
        errors.append(f"Raíz SHA-256 discordante: {prev_h} != {expected_root}")

    return len(errors) == 0, valid_hashes, valid_bounds, errors
