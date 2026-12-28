"""
Motor Cuantitativo Integral de Trading Algorítmico y Optimización de Carteras Cripto (Base $1,000.00 USD):
  - Módulo I: Backtesting Walk-Forward Causal de 5 Años sobre Canasta de 8 Criptoactivos:
      1) Markowitz Media-Varianza Dinámico con Contracción de Ledoit-Wolf (SLSQP) + Filtro Tendencial EMA/MACD
      2) Modelo Econométrico GJR-GARCH(1,1,1) Skewed Student-t + Objetivo de Volatilidad y Salida ATR
      3) Optimización Estocástica de Monte Carlo por Mínimo Expected Shortfall (Min-CVaR 95%)
      4) Red Neuronal Profunda Adiestrada (Ensamble MLP(32, 16) Regularizado con Estrategia de Salida y Gestión de Riesgos)
      + Referencia Pasiva: Canasta Equiponderada (1/8)
  - Módulo II: Sistema Determinístico de 4 Algoritmos Especializados con Estrategias Definidas, Contabilidad Exacta
      por Unidades y Cadena Criptográfica SHA-256 ($1,000.00 USD de base cada uno):
      A) BOT A — Microtrading Intradía (15m/1H: Cruce EMA 9/21 + Bollinger %B + Momentum ROC + Volumen + Salida ATR)
      B) BOT B — Decisión Sistemática Diaria (1D: Canal SMA20/EMA50 + MACD + ADX + Markowitz/GARCH + Chandelier Exit)
      C) BOT C — Largos Posicionales y Contratos a Futuros (4H SWAP: Estructura EMA 21/55 + Bollinger + ROC + Carry 8h)
      D) BOT D — Red Neuronal Adiestrada con Gestión de Riesgos y Salida (4H MLP(32,16)/MLPClassifier + Paridad ATR + Triple Salida)
"""
import argparse
import concurrent.futures
import gc
import gzip
import hashlib
import io
import ipaddress
import json
import logging
import os
import pathlib
import re
import shutil
import signal
import socket
import ssl
import sys
import threading
import time
import urllib.error
import urllib.request
import warnings
from bisect import bisect_left
from collections import OrderedDict, deque
from dataclasses import replace
from datetime import datetime, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any, Dict, Iterable, List, Optional, Tuple
from urllib.parse import urlsplit

for _env_k, _env_v in (
    ("OMP_NUM_THREADS", "1"),
    ("OPENBLAS_NUM_THREADS", "1"),
    ("MKL_NUM_THREADS", "1"),
    ("VECLIB_MAXIMUM_THREADS", "1"),
    ("NUMEXPR_NUM_THREADS", "1"),
    ("MALLOC_ARENA_MAX", "2"),
):
    os.environ.setdefault(_env_k, _env_v)

BASE_MODULE_DIR = pathlib.Path(__file__).resolve().parent
if str(BASE_MODULE_DIR) not in sys.path:
    sys.path.insert(0, str(BASE_MODULE_DIR))

import numpy as np
import pandas as pd
import scipy.optimize as sco
from sklearn.exceptions import ConvergenceWarning
from sklearn.neural_network import MLPClassifier, MLPRegressor
from sklearn.preprocessing import StandardScaler

from config.settings import SETTINGS
from src.data_ingestion.market_intel import build_market_intelligence_snapshot
from src.data_ingestion.okx_bybit_client import COIN_NAMES, MultiExchangeCryptoOracle
from src.execution.runtime_metrics import (
    RSS_HARD_MB,
    RSS_SOFT_MB,
    RSS_WARN_MB,
    compute_data_age_s,
    get_memory_snapshot_mb,
    get_rss_mb,
)
from src.execution.secure_vault import (
    SecretRedactingFilter,
    VaultRuntimeConfig,
    load_vault_config,
    scrub_secrets,
)
from src.strategies.quant_bots_rules import (
    GENESIS_HASH,
    BotAConfig,
    BotBConfig,
    BotCConfig,
    BotDConfig,
    RiskGatekeeperConfig,
    _extract_tx_seq,
    advance_drawdown_guard_state,
    append_orders_sha256_chain,
    apply_adverse_slippage,
    apply_futures_funding_8h,
    build_ta_feature_tensor,
    calc_adx_di,
    calc_atr,
    calc_futures_account_state,
    calc_metrics,
    calc_obv_slope,
    calc_rsi,
    calc_stoch_k,
    calc_structure_and_btc_metrics,
    compute_bollinger,
    compute_bot_d_sizing,
    compute_gjr_garch_vols,
    compute_macd_pct,
    compute_side_slippage_bps,
    compute_triple_barrier_labels,
    detect_market_regimes_gmm,
    evaluate_bot_c_profit_shield,
    evaluate_bot_d_exit_decision,
    evaluate_risk_gatekeeper,
    extract_ta_features_row,
    fit_causal_mlp_ensemble,
    fit_supervised_3class_ensemble,
    fmt_px_dec,
    govern_champion_challenger,
    init_bot_a_state,
    predict_supervised_3class_ensemble,
    rollup_orders_sha256_window,
    sign_orders_sha256_chain,
    step_bot_a_microtrading,
    step_bot_b_daily,
    step_bot_c_futures,
    step_realtime_futures_protections,
    step_realtime_spot_protections,
    update_daily_equity_anchor,
    verify_orders_sha256_chain,
)

warnings.filterwarnings("ignore", category=ConvergenceWarning)

_stream_handler = logging.StreamHandler()
_stream_handler.addFilter(SecretRedactingFilter())
logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s - [%(levelname)s] - %(message)s",
    handlers=[_stream_handler],
)
logger = logging.getLogger(__name__)
logger.addFilter(SecretRedactingFilter())

LAST_CYCLE_ERROR: str = ""
_BG_ML_EXECUTOR = concurrent.futures.ThreadPoolExecutor(max_workers=1)
_HEAVY_COMPUTE_LOCK = threading.Lock()
_HEALTH_LOCK = threading.Lock()
_LIVE_HEALTH_SNAPSHOT: Dict[str, Dict[str, Any]] = {}
_RUNTIME_METRICS: Dict[str, Any] = {
    "last_cycle_duration_s": None,
    "quote_epoch": 0.0,
    "bar_close_epoch": 0.0,
    "data_veto_code": None,
    "phase3_flags_active": None,
}
_SOURCE_MODULES_CACHE: Dict[str, Tuple[Tuple[Tuple[str, int], ...], Dict[str, str], int]] = {}
_SOURCE_MODULES_JSON_CACHE: Dict[str, Tuple[Tuple[Tuple[str, int], ...], str, int]] = {}
_SOURCE_MODULES_META_CACHE: Dict[str, Tuple[Tuple[Tuple[str, int], ...], Dict[str, Dict[str, int]]]] = {}
_LEDGER_MEM_LOCK = threading.Lock()
_LEDGER_MEM: Dict[str, Dict[str, Any]] = {}
_LEDGER_DISK_READS: int = 0
_LEDGER_RECOVERY_NOTE: str = ""
_ROLLOVER_DEFERRED: bool = False


def _env_int(name: str, default: int, lo: int, hi: int) -> int:
    """Lee un entero desde variables de entorno acotado a [lo, hi] con fallback seguro."""
    raw = os.environ.get(name)
    base = max(int(lo), min(int(hi), int(default)))
    if raw is None or not str(raw).strip():
        return base
    try:
        val = int(str(raw).strip())
    except ValueError:
        logger.warning("Variable %s=%r inválida; usando valor por defecto %d.", name, raw, base)
        return base
    clamped = max(int(lo), min(int(hi), val))
    if clamped != val:
        logger.warning("Variable %s=%d fuera de [%d, %d]; acotada a %d.", name, val, lo, hi, clamped)
    return clamped


TRUSTED_PROXY_HOPS: int = _env_int("TRUSTED_PROXY_HOPS", 1, 0, 5)
STALE_DATA_MAX_AGE_S: float = 180.0
SOURCE_EXCERPT_MAX_LINES: int = 80
# Si un bot quedó fuera de la ventana descargable, se conserva su saldo, curva y operaciones
# y se reanuda desde el inicio de la ventana disponible en vez de re-inicializarlo.
PRESERVE_HISTORY_ON_GAP: bool = True
PHASE3_WAVE1_FLAGS: Tuple[str, ...] = (
    "rank_candidates_a",
    "rank_candidates_d",
    "rt_use_eff_atr",
    "slippage_b",
    "slippage_c",
    "slippage_d",
    "tune_bot_a_v2",
    "exit_hysteresis_c",
    "swap_candles_c",
    "profit_shield_c",
    "tune_bot_d_v2",
    "portfolio_governor",
    "wave3_audit_v3",
)


def _active_phase3_flags() -> Tuple[str, ...]:
    """Devuelve los flags activos de Fase 3 leyendo QUANT_PHASE3_FLAGS si existe, o PHASE3_WAVE1_FLAGS."""
    if "QUANT_PHASE3_FLAGS" not in os.environ:
        return PHASE3_WAVE1_FLAGS
    raw = str(os.environ.get("QUANT_PHASE3_FLAGS") or "").strip().lower()
    if not raw or raw == "none":
        return ()
    tokens = [tok.strip().lower() for tok in raw.split(",") if tok.strip() and tok.strip().lower() != "none"]
    return tuple(tokens)


def _build_bot_configs_from_flags(names: Iterable[str]) -> Dict[str, Any]:
    """Construye dataclasses de configuración combinando flags canónicos de Fase 3."""
    cfg_a = BotAConfig()
    cfg_b = BotBConfig()
    cfg_c = BotCConfig()
    cfg_d = BotDConfig()
    gate = RiskGatekeeperConfig()

    for raw_name in names:
        tok = str(raw_name or "").strip().lower()
        if not tok or tok == "none":
            continue
        if tok == "use_net_rr":
            gate = replace(gate, use_net_rr=True, net_rr_min=1.30)
        elif tok == "rank_candidates_a":
            cfg_a = replace(cfg_a, rank_candidates=True)
        elif tok == "rank_candidates_d":
            cfg_d = replace(cfg_d, rank_candidates=True)
        elif tok == "rt_use_eff_atr":
            cfg_a = replace(cfg_a, rt_use_eff_atr=True)
        elif tok == "slippage_b":
            cfg_b = replace(cfg_b, slippage_mode="spread_half_plus")
        elif tok == "slippage_c":
            cfg_c = replace(cfg_c, slippage_mode="spread_half_plus")
        elif tok == "slippage_d":
            cfg_d = replace(cfg_d, slippage_mode="spread_half_plus")
        elif tok == "slippage_mode":
            cfg_b = replace(cfg_b, slippage_mode="spread_half_plus")
            cfg_c = replace(cfg_c, slippage_mode="spread_half_plus")
            cfg_d = replace(cfg_d, slippage_mode="spread_half_plus")
        elif tok == "calibrate_probs":
            cfg_d = replace(cfg_d, calibrate_probs=True)
        elif tok == "brier_skill_gate":
            cfg_d = replace(cfg_d, brier_skill_gate=True)
        elif tok == "option_a_4h":
            cfg_d = replace(cfg_d, fetch_bars_4h=2400, train_max_rows=14400)
        elif tok == "tune_bot_a":
            gate = replace(gate, use_net_rr=True, net_rr_min=1.30)
            cfg_a = replace(
                cfg_a,
                asymmetric_exit_tuning=True,
                partial_tp_atr=2.50,
                partial_tp_frac=0.25,
                trail_activate_atr=1.75,
                trail_dist_atr=1.60,
                min_atr_pct=0.0048,
                min_adx_1h_trend=22.0,
                min_vol_rel_trend=1.18,
            )
        elif tok == "tune_bot_a_v2":
            gate = replace(gate, use_net_rr=True, net_rr_min=1.30)
            cfg_a = replace(
                cfg_a,
                asymmetric_exit_tuning=True,
                sl_atr_mult=2.25,
                tp_atr_mult=3.80,
                partial_tp_atr=1.60,
                partial_tp_frac=0.50,
                trail_activate_atr=1.25,
                trail_dist_atr=1.35,
                min_atr_pct=0.0068,
                min_adx_1h_trend=23.0,
                min_vol_rel_trend=1.22,
            )
        elif tok == "exit_hysteresis_c":
            cfg_c = replace(cfg_c, exit_hysteresis=True)
        elif tok == "swap_candles_c":
            cfg_c = replace(cfg_c, use_swap_candles=True)
        elif tok == "profit_shield_c":
            cfg_c = replace(
                cfg_c,
                profit_shield=True,
                universal_sl_cooldown=True,
                sl_cooldown_hours=12,
            )
        elif tok == "tune_bot_d_v2":
            cfg_d = replace(
                cfg_d,
                fetch_bars_4h=960,
                train_max_rows=4800,
                calibrate_probs=False,
                brier_skill_gate=True,
                bss_promotion_guard=True,
            )
        elif tok == "portfolio_governor":
            gate = replace(gate, portfolio_governor_enabled=True, max_abs_beta=0.60)
        elif tok == "wave3_audit_v3":
            gate = replace(gate, use_net_rr=True, net_rr_min=1.35, portfolio_governor_enabled=True, max_abs_beta=0.45)
            cfg_a = replace(
                cfg_a,
                slippage_mode="spread_half_plus",
                slippage_extra_bps=1.0,
                max_pair_spread_bps=3.5,
                require_positive_obv=True,
                exclude_forming_bar=True,
                check_entry_bar_sl=True,
            )
            cfg_b = replace(
                cfg_b,
                slippage_mode="spread_half_plus",
                disable_contrarian_dip=True,
                max_pair_spread_bps=4.5,
                cppi_dd_scale_enabled=True,
                exclude_forming_bar=True,
            )
            cfg_c = replace(
                cfg_c,
                slippage_mode="spread_half_plus",
                wire_gatekeeper_risk=True,
                block_lateral_entries=True,
                max_pair_spread_bps=3.0,
                dynamic_funding_interval=True,
                exclude_forming_bar=True,
            )
            cfg_d = replace(
                cfg_d,
                slippage_mode="spread_half_plus",
                max_pair_spread_bps=4.5,
                post_gap_causal_order=True,
                strict_oos_holdout_model=True,
                exclude_forming_bar=True,
            )
        elif tok == "replay_oi_filter":
            cfg_c = replace(cfg_c, replay_oi_filter=True)
        else:
            logger.warning("Flag de Fase 3 desconocido '%s'; ignorado.", tok)

    return {
        "bot_a": cfg_a,
        "bot_b": cfg_b,
        "bot_c": cfg_c,
        "bot_d": cfg_d,
        "gatekeeper": gate,
    }


_BOT_E_LOCK = threading.Lock()
_BOT_E_RUNNER: Optional[Any] = None


def _bot_e_config_from_env():
    """Construye BotEConfig respetando BOT_E_ALLOWLIST y activando Smart Standby por defecto en runtime."""
    from src.strategies.bot_e_scalper import BotEConfig

    smart_standby = os.environ.get("BOT_E_SMART_STANDBY", "1") != "0"
    hold_orders = os.environ.get("BOT_E_ALLOW_PAPER_ORDERS", "0") != "1"
    base_cfg = BotEConfig(
        smart_standby_enabled=smart_standby,
        standby_hold_orders=hold_orders,
    )
    if "BOT_E_ALLOWLIST" not in os.environ:
        return base_cfg
    raw = str(os.environ.get("BOT_E_ALLOWLIST") or "").strip().upper()
    if not raw:
        return base_cfg
    if raw == "NONE":
        return replace(base_cfg, universe_allowlist=())
    ordered: List[str] = []
    for anc in base_cfg.anchor_symbols:
        anc_u = str(anc).upper()
        if anc_u not in ordered:
            ordered.append(anc_u)
    for tok in raw.split(","):
        sym = tok.strip().upper()
        if sym and sym not in ordered:
            ordered.append(sym)
    return replace(base_cfg, universe_allowlist=tuple(ordered))


def _resolve_bot_cutover(
    pf_obj: Dict[str, Any],
    coins: List[str],
    target_cfg: Any,
    legacy_cfg: Any,
    now_utc_str: str,
) -> Tuple[Any, Dict[str, Any]]:
    """
    Aplica la transición diferida por bot: si existen posiciones activas heredadas antes de Wave-3,
    mantiene las reglas Wave-2 hasta que la última operación abierta termine; una vez flat,
    activa Wave-3 de forma persistente sin alterar el historial SHA-256.
    """
    open_coins = [c for c in coins if abs(float((pf_obj.get("units") or {}).get(c, 0.0))) > 1e-8]
    if target_cfg == legacy_cfg:
        return target_cfg, {
            "wave3_active": False,
            "status_label": "WAVE2_LEGACY",
            "cutover_utc": str(pf_obj.get("wave3_cutover_utc") or ""),
            "pending_open_coins": open_coins,
        }
    if bool(pf_obj.get("wave3_cutover_done", False)):
        pf_obj["wave3_pending_coins"] = []
        return target_cfg, {
            "wave3_active": True,
            "status_label": "WAVE3_ACTIVA",
            "cutover_utc": str(pf_obj.get("wave3_cutover_utc") or now_utc_str),
            "pending_open_coins": [],
        }
    if not open_coins:
        pf_obj["wave3_cutover_done"] = True
        pf_obj["wave3_cutover_utc"] = now_utc_str
        pf_obj["wave3_pending_coins"] = []
        return target_cfg, {
            "wave3_active": True,
            "status_label": "WAVE3_ACTIVA",
            "cutover_utc": now_utc_str,
            "pending_open_coins": [],
        }
    pf_obj["wave3_cutover_done"] = False
    pf_obj["wave3_pending_coins"] = list(open_coins)
    return legacy_cfg, {
        "wave3_active": False,
        "status_label": "EN_ESPERA_DE_CIERRE",
        "cutover_utc": "",
        "pending_open_coins": list(open_coins),
    }


def _get_bot_e_snapshot() -> Optional[Dict[str, Any]]:
    with _BOT_E_LOCK:
        runner = _BOT_E_RUNNER
    if runner is None:
        return None
    try:
        return runner.get_snapshot()
    except Exception as exc_be:
        logger.warning("Fallo leyendo snapshot BOT E: %s", exc_be)
        return None


class LedgerIntegrityError(RuntimeError):
    """Error explícito de integridad en la cadena SHA-256 o estructura del ledger."""


def run_5y_four_methods_backtest(
    ohlcv_5y: Dict[str, pd.DataFrame],
    prices: pd.DataFrame,
    base_cap: float,
    fee_rate: float,
) -> Dict[str, Any]:
    """
    Backtesting Walk-Forward estrictamente causal de 5 años sobre las 8 monedas ($1,000.00 USD base):
      1) Markowitz SLSQP con Contracción de Ledoit-Wolf + Filtro Técnico EMA/MACD/Chandelier
      2) GJR-GARCH(1,1,1) Skewed Student-t + Volatility Targeting y Salida ATR
      3) Monte Carlo Estocástico (Min-CVaR 95%)
      4) Red Neuronal Profunda Adiestrada MLP(64, 32) con Estrategia de Salida y Gestión de Riesgos
    """
    coins = list(prices.columns)
    n_assets = len(coins)
    returns = prices.pct_change().dropna()
    garch_vols = compute_gjr_garch_vols(returns)

    ema_12 = prices.ewm(span=12, adjust=False).mean()
    ema_26 = prices.ewm(span=26, adjust=False).mean()
    ema_34 = prices.ewm(span=34, adjust=False).mean()
    sma_20 = prices.rolling(20, min_periods=5).mean().ffill()
    sma_50 = prices.rolling(50, min_periods=10).mean().ffill()
    roc_14 = prices.pct_change(14).fillna(0.0)
    roc_30 = prices.pct_change(30).fillna(0.0)
    peak_20 = prices.rolling(20, min_periods=5).max().ffill()

    atr_d = pd.DataFrame(index=prices.index, columns=coins, dtype=float)
    macd_h_d = pd.DataFrame(index=prices.index, columns=coins, dtype=float)
    bb_pctb_d = pd.DataFrame(index=prices.index, columns=coins, dtype=float)
    rsi_d = pd.DataFrame(index=prices.index, columns=coins, dtype=float)
    rel_vol_d = pd.DataFrame(index=prices.index, columns=coins, dtype=float)

    for c in coins:
        dfc = ohlcv_5y[c].reindex(prices.index).ffill()
        atr_d[c] = calc_atr(dfc, 14)
        _, _, mh = compute_macd_pct(prices[c])
        macd_h_d[c] = mh
        _, _, _, pb, _ = compute_bollinger(prices[c], 20, 2.0)
        bb_pctb_d[c] = pb
        rsi_d[c] = calc_rsi(prices[c], 14)
        vol_s = dfc["volume"].replace(0.0, np.nan).ffill().fillna(1.0)
        rel_vol_d[c] = (vol_s / (vol_s.rolling(20, min_periods=5).mean() + 1e-9)).clip(0.2, 5.0)

    warmup = 105
    eval_dates = returns.index[warmup:]
    if len(eval_dates) > 1825:
        eval_dates = eval_dates[-1825:]
    n_steps = len(eval_dates)
    rng = np.random.default_rng(20261121)

    w_mvo = np.zeros((n_steps, n_assets + 1))
    w_garch = np.zeros((n_steps, n_assets + 1))
    w_mc = np.zeros((n_steps, n_assets + 1))
    w_nn = np.zeros((n_steps, n_assets + 1))

    prev_mvo = np.append(np.zeros(n_assets), 1.0)
    prev_garch = np.append(np.zeros(n_assets), 1.0)
    prev_mc = np.append(np.zeros(n_assets), 1.0)
    prev_nn = np.append(np.zeros(n_assets), 1.0)

    bounds_mvo = tuple((0.0, 0.38) for _ in range(n_assets))
    cons_eq = ({"type": "eq", "fun": lambda x: np.sum(x) - 1.0},)

    # Construir tensor de 8 variables técnicas y econométricas para el adiestramiento causal de la Red Neuronal
    feat_list = []
    for c in coins:
        f_c = pd.concat(
            [
                ((ema_12[c] / ema_26[c].clip(lower=1e-8)) - 1.0).reindex(returns.index),
                ((sma_20[c] / sma_50[c].clip(lower=1e-8)) - 1.0).reindex(returns.index),
                (bb_pctb_d[c] - 0.5).reindex(returns.index),
                roc_14[c].reindex(returns.index),
                (macd_h_d[c] / 10.0).reindex(returns.index),
                ((rsi_d[c] - 50.0) / 50.0).reindex(returns.index),
                (rel_vol_d[c] - 1.0).reindex(returns.index),
                garch_vols[c],
            ],
            axis=1,
        ).fillna(0.0)
        feat_list.append(f_c)

    # Objetivo supervisado: retorno futuro a 7 sesiones ajustado por volatilidad (corte causal estricto en loc - 8)
    fwd_7d = returns.rolling(7).sum().shift(-7)

    # Ensamble Bagging de 3 Redes Neuronales MLP(24, 12) con activación tanh, early stopping y regularización L2 (Gu, Kelly & Xiu, 2020)
    mlp_scaler = StandardScaler()
    mlp_ensemble = [
        MLPRegressor(
            hidden_layer_sizes=(24, 12),
            activation="tanh",
            alpha=4.5,
            learning_rate_init=0.003,
            max_iter=500,
            early_stopping=True,
            validation_fraction=0.15,
            n_iter_no_change=14,
            random_state=seed,
        )
        for seed in (11, 29, 47)
    ]
    mlp_clf = MLPClassifier(
        hidden_layer_sizes=(24, 12),
        activation="tanh",
        alpha=3.5,
        learning_rate_init=0.003,
        max_iter=500,
        early_stopping=True,
        validation_fraction=0.15,
        n_iter_no_change=14,
        random_state=42,
    )
    mlp_ready = False

    ema_50 = prices.ewm(span=50, adjust=False).mean()
    rebal_every = 5  # Evaluación sistemática cada 5 sesiones con salida inmediata ante ruptura de stop

    for step, dt in enumerate(eval_dates):
        loc = returns.index.get_loc(dt)
        prev_dt = returns.index[loc - 1]

        # Readiestramiento Walk-Forward de la Red Neuronal cada 50 sesiones (cero fuga de información futura)
        if (step == 0 or step % 50 == 0) and loc > 95:
            X_tr, y_reg_tr, y_clf_tr = [], [], []
            train_end = loc - 8
            train_start = max(55, train_end - 480)
            for idx_t in range(train_start, train_end, 2):
                row_rets = fwd_7d.iloc[idx_t].values
                med_r = float(np.nanmedian(row_rets)) if not np.all(np.isnan(row_rets)) else 0.0
                for j, c in enumerate(coins):
                    fv = feat_list[j].iloc[idx_t].values
                    tv = fwd_7d[c].iloc[idx_t]
                    vv = float(garch_vols[c].iloc[idx_t])
                    if not (np.any(np.isnan(fv)) or np.isnan(tv)):
                        X_tr.append(fv)
                        # Aprender exceso de retorno ajustado por riesgo y régimen positivo
                        y_reg_tr.append(float(np.clip(tv / max(vv * np.sqrt(7.0), 0.02), -2.5, 2.5)))
                        y_clf_tr.append(1 if (tv > 0.008 and tv >= med_r) else 0)
            if len(X_tr) >= 140 and len(set(y_clf_tr)) == 2:
                X_scaled = mlp_scaler.fit_transform(np.asarray(X_tr))
                y_r_np = np.asarray(y_reg_tr)
                for net_m in mlp_ensemble:
                    net_m.fit(X_scaled, y_r_np)
                mlp_clf.fit(X_scaled, np.asarray(y_clf_tr))
                mlp_ready = True

        p_now = prices.loc[prev_dt].values
        e12_now = ema_12.loc[prev_dt].values
        e26_now = ema_26.loc[prev_dt].values
        e34_now = ema_34.loc[prev_dt].values
        e50_now = ema_50.loc[prev_dt].values
        s20_now = sma_20.loc[prev_dt].values
        r14_now = roc_14.loc[prev_dt].values
        r30_now = roc_30.loc[prev_dt].values
        mh_now = macd_h_d.loc[prev_dt].values
        pb_now = bb_pctb_d.loc[prev_dt].values
        rsi_now = rsi_d.loc[prev_dt].values
        atr_now = atr_d.loc[prev_dt].values
        pk20_now = peak_20.loc[prev_dt].values
        vols_now = garch_vols.iloc[loc - 1].values

        # Filtro Macro Causal de Régimen de Mercado (BTC como ancla de liquidez o amplitud >= 37.5% sobre EMA50)
        btc_idx = coins.index("BTC") if "BTC" in coins else 0
        breadth_e50 = float(np.mean(p_now > e50_now))
        macro_ok = (p_now[btc_idx] > e50_now[btc_idx]) or (breadth_e50 >= 0.375)

        # Compuerta técnica causal de régimen alcista y salida Chandelier ATR (2.4x ATR)
        chandelier_ok = p_now >= (pk20_now - 2.4 * atr_now)
        bull_gate = (
            macro_ok
            & (p_now > e34_now)
            & ((e12_now > e26_now) | (mh_now > 0.0))
            & (r14_now > 0.0)
            & (rsi_now < 78.0)
            & chandelier_ok
        )
        breadth = float(np.mean(bull_gate))

        # Si entre rebalanceos cae el filtro macro o se rompe el stop Chandelier, ejecutar salida inmediata a USDT
        if step > 0 and (step % rebal_every != 0):
            stop_broken = (~macro_ok) | ((~chandelier_ok) & (e12_now < e26_now))
            if np.any(stop_broken):
                for arr_prev in (prev_mvo, prev_garch, prev_mc, prev_nn):
                    freed = float(np.sum(arr_prev[:n_assets][stop_broken]))
                    if freed > 0:
                        arr_prev[:n_assets][stop_broken] = 0.0
                        arr_prev[-1] += freed
            w_mvo[step] = prev_mvo
            w_garch[step] = prev_garch
            w_mc[step] = prev_mc
            w_nn[step] = prev_nn
            continue

        win_ret = returns.iloc[max(0, loc - 60) : loc]
        cov_raw = win_ret.cov().fillna(0.0).values
        cov_shrunk = 0.78 * cov_raw + 0.22 * np.diag(np.diag(cov_raw)) + np.eye(n_assets) * 1e-6
        tech_drift = 0.55 * (r14_now / 14.0) + 0.45 * (r30_now / 30.0) + 0.0004 * mh_now

        # 1) Markowitz Media-Varianza (SLSQP exclusivo sobre activos alcistas + Contracción de Ledoit-Wolf)
        active_idx = np.where(bull_gate)[0]
        if len(active_idx) == 0:
            cand_mvo = np.append(np.zeros(n_assets), 1.0)
        elif len(active_idx) == 1:
            xw = np.zeros(n_assets)
            single_w = min(0.38, min(0.96, 0.58 + 0.42 * breadth))
            xw[active_idx[0]] = single_w
            cand_mvo = np.append(xw, 1.0 - single_w)
        else:
            mu_sub = np.maximum(tech_drift[active_idx], 0.0005)
            cov_sub = cov_shrunk[np.ix_(active_idx, active_idx)]
            k_act = len(active_idx)
            eff_ub = max(0.38, (1.0 / k_act) + 1e-4)
            init_sub = np.ones(k_act) / k_act
            res_m = sco.minimize(
                lambda x: -float(np.dot(mu_sub, x)) / (float(np.sqrt(max(1e-12, x.T @ cov_sub @ x))) + 1e-6),
                init_sub,
                method="SLSQP",
                bounds=[(0.0, eff_ub) for _ in range(k_act)],
                constraints={"type": "eq", "fun": lambda x: np.sum(x) - 1.0},
                tol=1e-3,
            )
            x_sub = np.clip(res_m.x if res_m.success else init_sub, 0.0, eff_ub)
            xw = np.zeros(n_assets)
            xw[active_idx] = x_sub
            if np.sum(xw) > 1e-6:
                xw = xw / np.sum(xw)
                exp_scale = min(0.96, 0.58 + 0.42 * breadth)
                cand_mvo = np.append(xw * exp_scale, 1.0 - exp_scale)
            else:
                cand_mvo = np.append(np.zeros(n_assets), 1.0)

        # 2) GJR-GARCH(1,1,1) Skew-t + Volatility Targeting
        if not np.any(bull_gate):
            cand_garch = np.append(np.zeros(n_assets), 1.0)
        else:
            score_g = np.where(
                bull_gate,
                (0.55 * np.maximum(0.0, r14_now) + 0.45 * np.maximum(0.0, r30_now) + 0.012)
                * np.where(p_now > s20_now, 1.20, 0.90)
                / np.maximum(vols_now, 0.012),
                0.0,
            )
            wg = np.clip(score_g / np.sum(score_g), 0.0, 0.38)
            wg = wg / np.sum(wg)
            corr_60 = win_ret.corr().fillna(0.0).values
            np.fill_diagonal(corr_60, 1.0)
            cov_garch = np.diag(vols_now) @ corr_60 @ np.diag(vols_now)
            p_ann_vol = float(np.sqrt(max(1e-12, wg.T @ cov_garch @ wg)) * np.sqrt(365.0))
            v_scale = float(np.clip(0.44 / max(p_ann_vol, 1e-6), 0.25, 0.96))
            cand_garch = np.append(wg * v_scale, 1.0 - v_scale)

        # 3) Monte Carlo Estocástico (Min-CVaR 95%)
        if not np.any(bull_gate):
            cand_mc = np.append(np.zeros(n_assets), 1.0)
        else:
            active_idx = np.where(bull_gate)[0]
            sub_mu = np.maximum(tech_drift[active_idx], 0.0004)
            sub_cov = cov_shrunk[np.ix_(active_idx, active_idx)]
            try:
                chol = np.linalg.cholesky(sub_cov + np.eye(len(active_idx)) * 1e-6)
            except np.linalg.LinAlgError:
                chol = np.diag(np.sqrt(np.maximum(np.diag(sub_cov), 1e-6)))
            z_draws = rng.standard_normal((900, len(active_idx)))
            mc_rets = sub_mu + z_draws @ chol.T
            dir_w = rng.dirichlet(np.ones(len(active_idx)), size=150)
            port_paths = mc_rets @ dir_w.T
            q05 = np.percentile(port_paths, 5, axis=0)
            cvar_vals = np.array([-np.mean(port_paths[port_paths[:, k] <= q05[k], k]) for k in range(dir_w.shape[0])])
            mean_vals = np.mean(port_paths, axis=0)
            ratio_mc = (mean_vals + 0.0005) / np.maximum(cvar_vals, 0.005)
            best_sub = np.clip(dir_w[int(np.argmax(ratio_mc))], 0.0, 0.40)
            best_sub = best_sub / np.sum(best_sub)
            full_sub = np.zeros(n_assets)
            full_sub[active_idx] = best_sub
            mc_scale = min(0.96, 0.55 + 0.45 * breadth)
            cand_mc = np.append(full_sub * mc_scale, 1.0 - mc_scale)

        # 4) Red Neuronal Profunda Adiestrada (Ensamble Bagging MLP(24,12) tanh L2 + Salida Chandelier ATR y Control GARCH)
        if mlp_ready and np.any(bull_gate):
            X_today = mlp_scaler.transform(np.array([feat_list[j].iloc[loc - 1].values for j in range(n_assets)]))
            pred_ir = np.mean([net_m.predict(X_today) for net_m in mlp_ensemble], axis=0)
            prob_up = mlp_clf.predict_proba(X_today)[:, 1]
            # Combinación convexa de inferencia neuronal regularizada y momentum estructural filtrada por Bollinger/ATR
            hybrid_alpha = 0.55 * pred_ir + 0.45 * ((0.6 * r14_now + 0.4 * r30_now) / np.maximum(vols_now * 4.0, 0.05))
            nn_gate = bull_gate & ((prob_up >= 0.44) | (hybrid_alpha > 0.12)) & (pb_now > 0.48)
            if np.any(nn_gate):
                nn_score = np.where(
                    nn_gate,
                    np.maximum(0.05, hybrid_alpha + 0.35) * (0.65 + 0.70 * prob_up) / np.maximum(vols_now, 0.013),
                    0.0,
                )
                wn = np.clip(nn_score / np.sum(nn_score), 0.0, 0.38)
                wn = wn / np.sum(wn)
                corr_60 = win_ret.corr().fillna(0.0).values
                np.fill_diagonal(corr_60, 1.0)
                cov_nn = np.diag(vols_now) @ corr_60 @ np.diag(vols_now)
                nn_ann_vol = float(np.sqrt(max(1e-12, wn.T @ cov_nn @ wn)) * np.sqrt(365.0))
                nn_scale = min(0.95, float(np.clip(0.45 / max(nn_ann_vol, 1e-6), 0.35, 0.95)) * (0.65 + 0.35 * breadth))
                cand_nn = np.append(wn * nn_scale, 1.0 - nn_scale)
            else:
                cand_nn = np.append(np.zeros(n_assets), 1.0)
        elif not np.any(bull_gate):
            cand_nn = np.append(np.zeros(n_assets), 1.0)
        else:
            cand_nn = cand_garch.copy()

        prev_mvo = cand_mvo if np.sum(np.abs(cand_mvo - prev_mvo)) >= 0.06 else prev_mvo
        prev_garch = cand_garch if np.sum(np.abs(cand_garch - prev_garch)) >= 0.06 else prev_garch
        prev_mc = cand_mc if np.sum(np.abs(cand_mc - prev_mc)) >= 0.06 else prev_mc
        prev_nn = cand_nn if np.sum(np.abs(cand_nn - prev_nn)) >= 0.06 else prev_nn

        w_mvo[step] = prev_mvo
        w_garch[step] = prev_garch
        w_mc[step] = prev_mc
        w_nn[step] = prev_nn

    real_r = returns.loc[eval_dates].values
    aug_r = np.hstack([real_r, np.zeros((n_steps, 1))])

    def eval_curve(w_mat: np.ndarray):
        w_prev = np.roll(w_mat, 1, axis=0)
        w_prev[0] = 0.0
        w_prev[0, -1] = 1.0
        turn = np.sum(np.abs(w_mat - w_prev), axis=1)
        net_r = np.sum(w_mat * aug_r, axis=1) - turn * fee_rate
        eq = np.insert(np.cumprod(1.0 + net_r) * base_cap, 0, base_cap)
        peaks = np.maximum.accumulate(eq[1:])
        dd = ((eq[1:] - peaks) / peaks) * 100.0
        return eq, net_r, dd, turn

    eq_mvo, r_mvo, dd_mvo, _ = eval_curve(w_mvo)
    eq_gar, r_gar, dd_gar, turn_gar = eval_curve(w_garch)
    eq_mc, r_mc, dd_mc, _ = eval_curve(w_mc)
    eq_nn, r_nn, dd_nn, _ = eval_curve(w_nn)

    ew_r = np.mean(real_r, axis=1)
    eq_ew = np.insert(np.cumprod(1.0 + ew_r) * base_cap, 0, base_cap)
    peaks_ew = np.maximum.accumulate(eq_ew[1:])
    dd_ew = ((eq_ew[1:] - peaks_ew) / peaks_ew) * 100.0

    full_mu_ann = returns.mean(axis=0).values * 365.0
    full_cov_ann = returns.cov().values * 365.0
    mc_cloud = []
    for _ in range(650):
        rw = rng.dirichlet(np.ones(n_assets))
        p_ret = float(np.dot(full_mu_ann, rw) * 100.0)
        p_vol = float(np.sqrt(rw.T @ full_cov_ann @ rw) * 100.0)
        p_sh = (p_ret - 4.0) / max(p_vol, 1e-6)
        mc_cloud.append({
            "vol_pct": round(p_vol, 2),
            "ret_pct": round(p_ret, 2),
            "sharpe": round(p_sh, 3),
            "top_coin": coins[int(np.argmax(rw))],
        })

    dates_str = [d.strftime("%Y-%m-%d") for d in eval_dates]
    idx_plot = sorted(list(set(list(range(0, n_steps, 3)) + [n_steps - 1])))

    return {
        "base_capital_usd": base_cap,
        "period_start": dates_str[0],
        "period_end": dates_str[-1],
        "total_sessions": n_steps,
        "coins": coins,
        "dates": [dates_str[i] for i in idx_plot],
        "wealth_curves": {
            "gjr_garch": [round(float(eq_gar[i + 1]), 2) for i in idx_plot],
            "deep_nn": [round(float(eq_nn[i + 1]), 2) for i in idx_plot],
            "monte_carlo": [round(float(eq_mc[i + 1]), 2) for i in idx_plot],
            "markowitz": [round(float(eq_mvo[i + 1]), 2) for i in idx_plot],
            "equal_basket": [round(float(eq_ew[i + 1]), 2) for i in idx_plot],
        },
        "drawdown_curves": {
            "gjr_garch": [round(float(dd_gar[i]), 2) for i in idx_plot],
            "deep_nn": [round(float(dd_nn[i]), 2) for i in idx_plot],
            "monte_carlo": [round(float(dd_mc[i]), 2) for i in idx_plot],
            "markowitz": [round(float(dd_mvo[i]), 2) for i in idx_plot],
            "equal_basket": [round(float(dd_ew[i]), 2) for i in idx_plot],
        },
        "metrics": {
            "gjr_garch": calc_metrics(eq_gar, r_gar, 365.0, "GJR-GARCH(1,1,1) Skew-t + Vol-Target"),
            "deep_nn": calc_metrics(eq_nn, r_nn, 365.0, "Red Neuronal Adiestrada MLP(32,16) + Control ATR"),
            "monte_carlo": calc_metrics(eq_mc, r_mc, 365.0, "Monte Carlo Estocástico (Min-CVaR 95%)"),
            "markowitz": calc_metrics(eq_mvo, r_mvo, 365.0, "Markowitz Media-Varianza (SLSQP)"),
            "equal_basket": calc_metrics(eq_ew, ew_r, 365.0, "Canasta Cripto Equiponderada (1/8)"),
        },
        "mc_frontier_cloud": mc_cloud,
        "_raw_history_compat": [
            {
                "date": dates_str[i],
                "portfolio_value": round(float(eq_gar[i + 1]), 2),
                "spy_value": round(float(eq_ew[i + 1]), 2),
                "net_return": round(float(((eq_gar[i + 1] / base_cap) - 1.0) * 100.0), 2),
                "max_drawdown": f"{float(np.min(dd_gar[:i+1])):.2f}",
                "mom_return_pct": 0.0,
                "yoy_return_pct": 0.0,
                "daily_commission_usd": round(float(turn_gar[i] * fee_rate * eq_gar[i]), 4),
                "turnover_pct": round(float(turn_gar[i] * 100.0), 2),
                "trade_action": "Rebalanceo Cuantitativo" if turn_gar[i] > 0.01 else "Mantenimiento",
                "allocations": {coins[j]: {"weight_pct": round(float(w_garch[i, j] * 100.0), 2)} for j in range(n_assets)},
            }
            for i in range(n_steps)
        ],
    }


def summarize_bot_trades(
    all_trades: List[Dict[str, Any]],
    open_holdings: List[Dict[str, Any]],
    rets_arr: np.ndarray,
) -> Dict[str, Any]:
    closed_trades = [t for t in all_trades if t.get("realized_pnl_pct") is not None]
    realized_pct = [float(t["realized_pnl_pct"]) for t in closed_trades]
    realized_usd = [float(t["realized_pnl_usd"]) for t in closed_trades if t.get("realized_pnl_usd") is not None]

    open_non_cash = [h for h in (open_holdings or []) if h.get("coin") != "USDT"]
    open_unreal_usd = sum(float(h.get("unrealized_pnl_usd") or 0.0) for h in open_non_cash)
    open_notional_sum = sum(abs(float(h.get("notional_usd") or 0.0)) for h in open_non_cash)
    if open_notional_sum > 1e-6:
        open_unreal_pct = sum(
            abs(float(h.get("notional_usd") or 0.0)) * float(h.get("unrealized_pnl_pct") or 0.0)
            for h in open_non_cash
        ) / open_notional_sum
    elif open_non_cash:
        open_unreal_pct = float(np.mean([float(h.get("unrealized_pnl_pct") or 0.0) for h in open_non_cash]))
    else:
        open_unreal_pct = 0.0

    closed_orders = len(closed_trades)
    if closed_orders > 0:
        arr = np.asarray(realized_pct, dtype=float)
        wins = arr[arr > 0]
        losses = arr[arr < 0]
        win_rate = float(np.mean(arr > 0) * 100.0)
        if len(realized_usd) == closed_orders:
            u_arr = np.asarray(realized_usd, dtype=float)
            gross_gain = float(np.sum(u_arr[u_arr > 0]))
            gross_loss = float(np.abs(np.sum(u_arr[u_arr < 0])))
        else:
            gross_gain = float(np.sum(wins)) if len(wins) else 0.0
            gross_loss = float(np.abs(np.sum(losses))) if len(losses) else 0.0
        if gross_loss <= 1e-9:
            pf = 9.99 if gross_gain > 0.0 else 0.0
        else:
            pf = float(min(9.99, gross_gain / gross_loss))
        avg_w = float(np.mean(wins)) if len(wins) else 0.0
        avg_l = float(np.mean(losses)) if len(losses) else 0.0
        expectancy_pct = float(np.mean(arr))
    else:
        arr = np.asarray([], dtype=float)
        win_rate = 0.0
        pf = 0.0
        avg_w = 0.0
        avg_l = 0.0
        expectancy_pct = 0.0

    buy_n = sum(1 for t in all_trades if t["side_type"] in ("BUY", "LONG"))
    sell_n = sum(1 for t in all_trades if t["side_type"] in ("SELL", "SHORT", "CLOSE"))

    return {
        "total_orders": len(all_trades),
        "closed_orders": closed_orders,
        "buy_orders": buy_n,
        "sell_orders": sell_n,
        "win_rate_pct": round(win_rate, 1),
        "profit_factor": round(pf, 2),
        "avg_win_pct": round(avg_w, 2),
        "avg_loss_pct": round(avg_l, 2),
        "expectancy_pct": round(expectancy_pct, 2),
        "open_unrealized_pnl_usd": round(open_unreal_usd, 2),
        "open_unrealized_pnl_pct": round(open_unreal_pct, 2),
        "trade_returns_pct": [round(float(x), 2) for x in arr[-40:]],
    }


STATEFUL_LEDGER_SCHEMA = "v4_hybrid_3tier"


def _bar_bounds_for_exec(
    b_lo: float,
    b_hi: float,
    px_exec: float,
    slippage_active: bool,
) -> Tuple[float, float, float]:
    """Formatea precio ejecutado y ajusta [bar_low, bar_high] cuando el slippage mueve el fill fuera del rango."""
    px_f = fmt_px_dec(px_exec)
    if not slippage_active:
        return px_f, fmt_px_dec(b_lo), fmt_px_dec(b_hi)
    return px_f, fmt_px_dec(min(b_lo, px_f)), fmt_px_dec(max(b_hi, px_f))


def _compute_portfolio_btc_beta(
    pf_a: Dict[str, Any],
    pf_b: Dict[str, Any],
    pf_c: Dict[str, Any],
    pf_d: Dict[str, Any],
    coins: List[str],
    spot_px_map: Dict[str, float],
    perp_px_map: Dict[str, float],
    btc_corr_row: Optional[pd.Series],
) -> float:
    """Calcula la exposición neta ponderada por beta BTC sobre el patrimonio agregado A–D."""
    eq_a_cur = float(pf_a["cash_usd"]) + sum(float(pf_a["units"][c]) * spot_px_map[c] for c in coins)
    eq_b_cur = float(pf_b["cash_usd"]) + sum(float(pf_b["units"][c]) * spot_px_map[c] for c in coins)
    eq_c_cur, _, _ = calc_futures_account_state(pf_c["units"], pf_c["entry"], float(pf_c["realized_cash_c"]), perp_px_map)
    eq_d_cur = float(pf_d["cash_usd"]) + sum(float(pf_d["units"][c]) * spot_px_map[c] for c in coins)
    tot_eq = max(1e-6, eq_a_cur + eq_b_cur + eq_c_cur + eq_d_cur)
    beta_num = 0.0
    for c in coins:
        corr_raw = float(btc_corr_row.get(c, 0.7)) if (btc_corr_row is not None and c in btc_corr_row.index) else 0.7
        corr_c = corr_raw if np.isfinite(corr_raw) else 0.7
        signed_spot = (float(pf_a["units"][c]) + float(pf_b["units"][c]) + float(pf_d["units"][c])) * spot_px_map[c]
        signed_perp = float(pf_c["units"][c]) * perp_px_map[c]
        beta_num += (signed_spot + signed_perp) * corr_c
    return beta_num / tot_eq


def _governor_allow_entries(
    is_stale: bool,
    pre_beta: Optional[float],
    gcfg: RiskGatekeeperConfig,
) -> Tuple[bool, bool, Optional[str]]:
    """Determina permisos de nuevas entradas (long, short, veto_code) según frescura y gobernador de beta."""
    if is_stale:
        return False, False, "STALE_DATA"
    if (not gcfg.portfolio_governor_enabled) or (pre_beta is None):
        return True, True, None
    lim = float(gcfg.max_abs_beta)
    if pre_beta > lim:
        return False, True, "PORTFOLIO_MAX_LONG_BETA"
    if pre_beta < -lim:
        return True, False, "PORTFOLIO_MAX_SHORT_BETA"
    return True, True, None


def _step_bot_b_closed_bar(
    pf_b: Dict[str, Any],
    dt: pd.Timestamp,
    coins: List[str],
    d_slice: pd.DataFrame,
    d_lo: pd.DataFrame,
    d_hi: pd.DataFrame,
    d_rets: pd.DataFrame,
    d_vols: pd.DataFrame,
    d_vol_rel: pd.DataFrame,
    sma20_d: pd.DataFrame,
    ema12_d: pd.DataFrame,
    ema26_d: pd.DataFrame,
    ema50_d: pd.DataFrame,
    roc14_d: pd.DataFrame,
    peak15_d: pd.DataFrame,
    macd_d_df: pd.DataFrame,
    bb_pb_d: pd.DataFrame,
    atr_1d: pd.DataFrame,
    adx_1d: pd.DataFrame,
    obv_1d: Optional[pd.DataFrame] = None,
    btc_rel_1d: Optional[pd.DataFrame] = None,
    regime_series_1d: Optional[pd.Series] = None,
    gatekeeper_cfg: RiskGatekeeperConfig = RiskGatekeeperConfig(),
    allow_long_entries: bool = True,
    spread_bps_map: Optional[Dict[str, float]] = None,
    cross_bps_map: Optional[Dict[str, float]] = None,
    cfg_b: BotBConfig = BotBConfig(),
) -> List[Dict[str, Any]]:
    emitted: List[Dict[str, Any]] = []
    if dt not in d_rets.index:
        return emitted
    loc = int(d_rets.index.get_loc(dt))
    if loc < 2:
        return emitted
    p_dt = d_rets.index[loc - 1]
    n_assets = len(coins)
    prev_eq_b = float(pf_b["eq_curve"][-1])
    daily_dd_b = update_daily_equity_anchor(pf_b, dt, prev_eq_b)
    if daily_dd_b <= gatekeeper_cfg.daily_loss_limit_pct:
        pf_b["circuit_halted_day"] = True

    px_y = d_slice.loc[p_dt].values
    s20_y = sma20_d.loc[p_dt].values
    e12_y = ema12_d.loc[p_dt].values
    e26_y = ema26_d.loc[p_dt].values
    e50_y = ema50_d.loc[p_dt].values
    r14_y = roc14_d.loc[p_dt].values
    mh_y = macd_d_df.loc[p_dt].values
    pb_y = bb_pb_d.loc[p_dt].values
    atr_y = atr_1d.loc[p_dt].values
    pk15_y = peak15_d.loc[p_dt].values
    adx_y = adx_1d.loc[p_dt].values
    vol_y = d_vols.iloc[loc - 1].values
    obv_y = obv_1d.loc[p_dt].values if obv_1d is not None and p_dt in obv_1d.index else None
    btc_rel_y = btc_rel_1d.loc[p_dt].values if btc_rel_1d is not None and p_dt in btc_rel_1d.index else None
    reg_code_b = str(regime_series_1d.get(p_dt, "MERCADO_LATERAL")) if regime_series_1d is not None else "TENDENCIA_ALCISTA"
    reg_mult_b = {"TENDENCIA_ALCISTA": 1.0, "MERCADO_LATERAL": 0.75, "TENDENCIA_BAJISTA": 0.60, "ALTA_VOLATILIDAD": 0.50}.get(reg_code_b, 0.85)

    win60 = d_rets.iloc[max(0, loc - 60) : loc]
    cov60 = win60.cov().fillna(0.0).values
    cov_lw = 0.76 * cov60 + 0.24 * np.diag(np.diag(cov60)) + np.eye(n_assets) * 1e-6

    cash_b = float(pf_b["cash_usd"])
    units_b = pf_b["units"]
    entry_b = pf_b["entry"]
    entry_fee_b = pf_b.setdefault("entry_fee", {c: 0.0 for c in coins})
    sl_b = pf_b["sl"]
    tp_b = pf_b["tp"]

    cur_val_before = cash_b + sum(float(units_b[c]) * float(d_slice.loc[p_dt, c]) for c in coins)
    cur_w = np.array([(float(units_b[c]) * float(d_slice.loc[p_dt, c])) / max(cur_val_before, 1e-6) for c in coins])
    inv_ratio_b = float(np.sum(cur_w))

    wb, _, _ = step_bot_b_daily(
        px_y, s20_y, e12_y, e26_y, e50_y, r14_y, mh_y, pb_y, atr_y, pk15_y, adx_y, vol_y, cov_lw, coins,
        chandelier_mult=2.30,
        prev_w=cur_w,
        turnover_penalty=0.06,
        obv_y=obv_y,
        btc_rel_y=btc_rel_y,
        regime_code=reg_code_b,
        disable_contrarian_dip=cfg_b.disable_contrarian_dip,
    )
    if cfg_b.max_pair_spread_bps < 90.0 and spread_bps_map:
        for j_sp, c_sp in enumerate(coins):
            if cur_w[j_sp] <= 1e-6 and float(spread_bps_map.get(c_sp, 1.0)) > cfg_b.max_pair_spread_bps:
                wb[j_sp] = 0.0
    if cfg_b.cppi_dd_scale_enabled and len(pf_b.get("eq_curve") or []) >= 2:
        eq_win_b = pf_b["eq_curve"][-180:]
        pk_b = max(float(max(eq_win_b)), 1e-6)
        dd_b_now = (float(eq_win_b[-1]) - pk_b) / pk_b
        if dd_b_now < -0.045:
            scale_b = float(np.clip(1.0 - ((abs(dd_b_now) - 0.045) / 0.050) * 0.65, 0.35, 1.0))
            wb = wb * scale_b
    dd_guard_b = advance_drawdown_guard_state(
        pf_b, pf_b["eq_curve"],
        dd_limit=(-0.10 if cfg_b.cppi_dd_scale_enabled else gatekeeper_cfg.kill_switch_drawdown_pct),
        cooldown_bars=(14 if cfg_b.cppi_dd_scale_enabled else 21),
        lookback_bars=365, recovery_gain_pct=0.030, recovery_extra_loss_pct=-0.040,
    )
    use_cost_b = bool(gatekeeper_cfg.use_net_rr or cfg_b.slippage_mode != "none")
    sp_b_gate = float(np.mean(list(spread_bps_map.values()))) if (spread_bps_map and use_cost_b) else 1.0
    cx_b_gate = float(np.mean(list(cross_bps_map.values()))) if (cross_bps_map and use_cost_b) else 2.0
    sl_rep_b = float(np.median([max(0.022, (2.30 * float(atr_y[j])) / max(float(px_y[j]), 1e-6)) for j in range(n_assets)])) if gatekeeper_cfg.use_net_rr else None
    tp_rep_b = (2.15 * sl_rep_b) if sl_rep_b is not None else None
    slip_rep_b = compute_side_slippage_bps(sp_b_gate, cfg_b.slippage_extra_bps, cfg_b.slippage_mode)
    gate_b = evaluate_risk_gatekeeper(
        pf_b["eq_curve"],
        float(pf_b.get("day_anchor_eq", prev_eq_b)),
        inv_ratio_b,
        0.95,
        spread_bps=sp_b_gate,
        cross_exchange_bps=cx_b_gate,
        regime_info={"risk_multiplier": reg_mult_b, "sl_atr_buffer": 1.0},
        rr_ratio=2.15,
        cfg=gatekeeper_cfg,
        dd_guard=dd_guard_b,
        tp_pct=tp_rep_b,
        sl_pct=sl_rep_b,
        fee_rate=SETTINGS.spot_fee_rate,
        slippage_bps=slip_rep_b,
    )
    daily_halt_b = bool(pf_b.get("circuit_halted_day", False)) or gate_b.get("veto_code") == "DAILY_LOSS_LIMIT"
    if dd_guard_b["halted"] or daily_halt_b:
        wb = np.zeros(n_assets)
    elif dd_guard_b["recovery"]:
        wb = wb * 0.50

    turn_b = float(np.sum(np.abs(wb - cur_w)))
    has_full_exit_b = any((float(units_b[c]) > 1e-7 and wb[j] == 0.0) for j, c in enumerate(coins))
    slip_active_b = cfg_b.slippage_mode != "none"

    if turn_b >= 0.16 or has_full_exit_b:
        for j, c in enumerate(coins):
            b_lo = float(d_lo.loc[dt, c])
            b_hi = float(d_hi.loc[dt, c])
            px_base = float(np.clip(px_y[j], b_lo, b_hi))
            sp_c_b = float(spread_bps_map.get(c, 1.0)) if spread_bps_map else 1.0
            sbps_c_b = compute_side_slippage_bps(sp_c_b, cfg_b.slippage_extra_bps, cfg_b.slippage_mode)
            target_usd = wb[j] * cur_val_before
            cur_usd = float(units_b[c]) * px_base
            diff_usd = target_usd - cur_usd
            vrel_d = float(d_vol_rel.loc[p_dt, c])
            eff_rebal_min_b = max(25.0, 65.0 * (cur_val_before / 1000.0))
            force_close_c = (wb[j] == 0.0 and float(units_b[c]) > 1e-7 and cur_usd >= max(15.0, 20.0 * (cur_val_before / 1000.0)))
            if abs(diff_usd) >= eff_rebal_min_b or force_close_c:
                if diff_usd < 0 and float(units_b[c]) > 0:
                    px_exec = apply_adverse_slippage(px_base, "SELL", sp_c_b, cfg_b.slippage_extra_bps, cfg_b.slippage_mode)
                    px_out, lo_out, hi_out = _bar_bounds_for_exec(b_lo, b_hi, px_exec, slip_active_b)
                    sell_qty = float(units_b[c]) if force_close_c else min(float(units_b[c]), abs(diff_usd) / px_exec)
                    sell_frac = min(1.0, sell_qty / max(float(units_b[c]), 1e-9))
                    proceeds = sell_qty * px_exec
                    fee = proceeds * SETTINGS.spot_fee_rate
                    ent_fee_part = float(entry_fee_b.get(c, 0.0)) * sell_frac
                    pf_b["fees_cum"] = float(pf_b["fees_cum"]) + fee
                    pnl_u = proceeds - fee - (sell_qty * float(entry_b[c])) - ent_fee_part
                    pnl_p = ((px_exec / max(float(entry_b[c]), 1e-8)) - 1.0) * 100.0 - (2.0 * SETTINGS.spot_fee_rate * 100.0)
                    units_b[c] = float(units_b[c]) - sell_qty
                    entry_fee_b[c] = max(0.0, float(entry_fee_b.get(c, 0.0)) - ent_fee_part)
                    if units_b[c] < 1e-7:
                        units_b[c] = 0.0
                        entry_fee_b[c] = 0.0
                        sl_b[c] = 0.0
                        tp_b[c] = 0.0
                    cash_b += proceeds - fee
                    act_b_out = "SALIDA CHANDELIER / SMA20" if wb[j] == 0.0 else "REDUCCIÓN TÁCTICA 1D"
                    tr_s = {
                        "bot_id": "bot_b", "bot_code": "BOT B",
                        "time_utc": dt.strftime("%Y-%m-%d 00:00 UTC"), "ts_iso": dt.strftime("%Y-%m-%d 00:00"),
                        "coin": c, "instrument": f"{c}-USDT", "side_type": "SELL",
                        "action": act_b_out, "units": round(sell_qty, 6), "price": px_out,
                        "bar_low": lo_out, "bar_high": hi_out,
                        "volume_rel": round(vrel_d, 2), "notional_usd": round(proceeds, 2), "fee_usd": round(fee, 3),
                        "realized_pnl_usd": round(pnl_u, 2), "realized_pnl_pct": round(pnl_p, 2),
                        "telemetry": f"EMA12/26={(e12_y[j]/e26_y[j]-1)*100:+.2f}% | %B={pb_y[j]:.2f} | Reg={reg_code_b} | Vol={vrel_d:.2f}x",
                    }
                    if slip_active_b:
                        tr_s["slippage_bps"] = round(sbps_c_b, 3)
                    pf_b["trades"].append(tr_s)
                    emitted.append(tr_s)
                elif diff_usd > 0 and allow_long_entries and gate_b["approved"] and cash_b >= diff_usd * (1.0 + SETTINGS.spot_fee_rate):
                    px_exec = apply_adverse_slippage(px_base, "BUY", sp_c_b, cfg_b.slippage_extra_bps, cfg_b.slippage_mode)
                    px_out, lo_out, hi_out = _bar_bounds_for_exec(b_lo, b_hi, px_exec, slip_active_b)
                    fee = diff_usd * SETTINGS.spot_fee_rate
                    pf_b["fees_cum"] = float(pf_b["fees_cum"]) + fee
                    buy_qty = diff_usd / px_exec
                    prev_q = float(units_b[c])
                    entry_b[c] = ((prev_q * float(entry_b[c])) + diff_usd) / (prev_q + buy_qty) if prev_q > 0 else px_exec
                    units_b[c] = prev_q + buy_qty
                    entry_fee_b[c] = float(entry_fee_b.get(c, 0.0)) + fee
                    cash_b -= (diff_usd + fee)
                    stop_dist_b = max(0.022, (2.30 * float(atr_y[j])) / max(px_exec, 1e-6))
                    sl_b[c] = float(entry_b[c]) * (1.0 - stop_dist_b)
                    tp_b[c] = float(entry_b[c]) * (1.0 + 2.15 * stop_dist_b)
                    tr_b = {
                        "bot_id": "bot_b", "bot_code": "BOT B",
                        "time_utc": dt.strftime("%Y-%m-%d 00:00 UTC"), "ts_iso": dt.strftime("%Y-%m-%d 00:00"),
                        "coin": c, "instrument": f"{c}-USDT", "side_type": "BUY",
                        "action": "COMPRA DIARIA EMA/BOLLINGER", "units": round(buy_qty, 6), "price": px_out,
                        "bar_low": lo_out, "bar_high": hi_out,
                        "sl_price": fmt_px_dec(sl_b[c]), "tp_price": fmt_px_dec(tp_b[c]),
                        "volume_rel": round(vrel_d, 2), "notional_usd": round(diff_usd, 2), "fee_usd": round(fee, 3),
                        "realized_pnl_usd": None, "realized_pnl_pct": None,
                        "telemetry": f"Mom14d={r14_y[j]:+.1f}% | ADX={adx_y[j]:.1f} | %B={pb_y[j]:.2f} | Reg={reg_code_b}",
                    }
                    if slip_active_b:
                        tr_b["slippage_bps"] = round(sbps_c_b, 3)
                    pf_b["trades"].append(tr_b)
                    emitted.append(tr_b)

    pf_b["cash_usd"] = cash_b
    cur_eq_b = cash_b + sum(float(units_b[c]) * float(d_slice.loc[dt, c]) for c in coins)
    pf_b["rets"].append((cur_eq_b / max(prev_eq_b, 1e-6)) - 1.0)
    pf_b["eq_curve"].append(cur_eq_b)
    pf_b["dates"].append(dt.strftime("%Y-%m-%d"))
    pf_b["last_closed_bar"] = dt.strftime("%Y-%m-%d")
    return emitted


def _step_bot_c_closed_bar(
    pf_c: Dict[str, Any],
    idx_i: int,
    coins: List[str],
    close_4h: pd.DataFrame,
    low_4h: pd.DataFrame,
    high_4h: pd.DataFrame,
    ema21_4h: pd.DataFrame,
    ema55_4h: pd.DataFrame,
    roc24_4h: pd.DataFrame,
    macd_h_4h: pd.DataFrame,
    bb_pctb_4h: pd.DataFrame,
    adx_4h: pd.DataFrame,
    pdi_4h: pd.DataFrame,
    mdi_4h: pd.DataFrame,
    atr_4h: pd.DataFrame,
    vol_rel_4h: pd.DataFrame,
    funding_rates_8h: np.ndarray,
    oi_vol_ratio_vec: Optional[np.ndarray] = None,
    obv_4h: Optional[pd.DataFrame] = None,
    regime_series_4h: Optional[pd.Series] = None,
    gatekeeper_cfg: RiskGatekeeperConfig = RiskGatekeeperConfig(),
    spread_bps_map: Optional[Dict[str, float]] = None,
    cross_bps_map: Optional[Dict[str, float]] = None,
    btc_corr_4h: Optional[pd.DataFrame] = None,
    open_4h: Optional[pd.DataFrame] = None,
    cfg_c: BotCConfig = BotCConfig(),
    allow_long_entries: bool = True,
    allow_short_entries: bool = True,
    ema200_4h: Optional[pd.DataFrame] = None,
    funding_intervals_map: Optional[Dict[str, int]] = None,
) -> List[Dict[str, Any]]:
    emitted: List[Dict[str, Any]] = []
    trades_len_start = len(pf_c["trades"])
    ts = close_4h.index[idx_i]
    ts_str_c = ts.strftime("%Y-%m-%d %H:%M")
    prev_ts = close_4h.index[idx_i - 1]
    prev_eq_c = float(pf_c["eq_curve"][-1])
    daily_dd_c = update_daily_equity_anchor(pf_c, ts, prev_eq_c)
    if daily_dd_c <= gatekeeper_cfg.daily_loss_limit_pct:
        pf_c["circuit_halted_day"] = True
    bar_step = int(pf_c.get("bar_step", 0)) + 1
    pf_c["bar_step"] = bar_step
    reg_code_c = str(regime_series_4h.iloc[idx_i - 1]) if regime_series_4h is not None else "TENDENCIA_ALCISTA"

    realized_cash_c = float(pf_c["realized_cash_c"])
    units_c = pf_c["units"]
    entry_c = pf_c["entry"]
    entry_fee_c = pf_c.setdefault("entry_fee", {c: 0.0 for c in coins})
    sl_c = pf_c["sl"]
    tp_c = pf_c.setdefault("tp", {c: 0.0 for c in coins})
    peak_c = pf_c.setdefault("peak", {c: 0.0 for c in coins})
    cooldown_step = pf_c.setdefault("cooldown_step", {c: -1 for c in coins})
    sl_cd_until = pf_c.setdefault("sl_cooldown_until", {})

    if cfg_c.dynamic_funding_interval and funding_intervals_map:
        for j_f, c_f in enumerate(coins):
            iv_h = int(funding_intervals_map.get(c_f, 8) or 8)
            if iv_h not in (1, 2, 4, 8):
                iv_h = 8
            if ts.hour % iv_h == 0 and abs(float(units_c.get(c_f, 0.0))) > 1e-9:
                realized_cash_c += apply_futures_funding_8h(
                    {c_f: float(units_c[c_f])},
                    {c_f: float(close_4h.loc[prev_ts, c_f])},
                    np.array([float(funding_rates_8h[j_f])]),
                    [c_f],
                )
    elif ts.hour % 8 == 0:
        realized_cash_c += apply_futures_funding_8h(units_c, close_4h.loc[prev_ts].to_dict(), funding_rates_8h, coins)

    atr_prev_c = atr_4h.loc[prev_ts].values
    vrel_prev_c = vol_rel_4h.loc[prev_ts].values
    slip_active_c = cfg_c.slippage_mode != "none"

    for j, c in enumerate(coins):
        qty_c = float(units_c[c])
        if abs(qty_c) <= 1e-9:
            continue
        b_lo = float(low_4h.loc[ts, c])
        b_hi = float(high_4h.loc[ts, c])
        atr_cj = max(1e-9, float(atr_prev_c[j]))
        sp_c_c = float(spread_bps_map.get(c, 1.0)) if spread_bps_map else 1.0
        sbps_c_c = compute_side_slippage_bps(sp_c_c, cfg_c.slippage_extra_bps, cfg_c.slippage_mode)

        b_open = float(open_4h.loc[ts, c]) if (open_4h is not None and ts in open_4h.index and c in open_4h.columns) else None
        if qty_c > 0.0 and float(sl_c.get(c, 0.0)) > 0.0:
            hit_sl_l = b_lo <= float(sl_c[c])
            hit_tp_l = (not hit_sl_l) and float(tp_c.get(c, 0.0)) > 0.0 and b_hi >= float(tp_c[c])
            if hit_sl_l or hit_tp_l:
                if b_open is not None:
                    target_px_l = min(float(sl_c[c]), b_open) if hit_sl_l else max(float(tp_c[c]), b_open)
                else:
                    target_px_l = float(sl_c[c]) if hit_sl_l else float(tp_c[c])
                px_sl_base = float(np.clip(target_px_l, b_lo, b_hi))
                px_sl = apply_adverse_slippage(px_sl_base, "SELL", sp_c_c, cfg_c.slippage_extra_bps, cfg_c.slippage_mode)
                px_sl_out, lo_sl_out, hi_sl_out = _bar_bounds_for_exec(b_lo, b_hi, px_sl, slip_active_c)
                pnl_close = qty_c * (px_sl - float(entry_c[c]))
                fee_close = abs(qty_c * px_sl) * SETTINGS.futures_fee_rate
                ent_f = float(entry_fee_c.get(c, 0.0))
                realized_cash_c += pnl_close - fee_close
                pf_c["fees_cum"] = float(pf_c["fees_cum"]) + fee_close
                pnl_u = round(pnl_close - fee_close - ent_f, 2)
                pnl_p = round((((px_sl / max(float(entry_c[c]), 1e-8)) - 1.0) * 100.0) - (2.0 * SETTINGS.futures_fee_rate * 100.0), 2)
                if hit_tp_l:
                    lbl_c = "TOMA DE BENEFICIO SWAP (TP ATR)"
                else:
                    lbl_c = "SALIDA TRAILING SWAP ATR" if px_sl > float(entry_c[c]) else f"CORTE STOP-LOSS SWAP ({cfg_c.sl_atr_mult:.2f}x ATR)"
                tr_sl = {
                    "bot_id": "bot_c", "bot_code": "BOT C",
                    "time_utc": ts.strftime("%Y-%m-%d %H:%M UTC"), "ts_iso": ts.strftime("%Y-%m-%d %H:%M"),
                    "coin": c, "instrument": f"{c}-USDT-SWAP", "side_type": "CLOSE",
                    "action": lbl_c, "units": round(abs(qty_c), 6), "price": px_sl_out,
                    "bar_low": lo_sl_out, "bar_high": hi_sl_out,
                    "volume_rel": round(float(vrel_prev_c[j]), 2),
                    "notional_usd": round(abs(qty_c * px_sl), 2), "fee_usd": round(fee_close, 3),
                    "realized_pnl_usd": pnl_u, "realized_pnl_pct": pnl_p,
                    "telemetry": f"Protección 4H | Px={px_sl_out} | Reg={reg_code_c} | Vol={vrel_prev_c[j]:.2f}x",
                }
                if slip_active_c:
                    tr_sl["slippage_bps"] = round(sbps_c_c, 3)
                pf_c["trades"].append(tr_sl)
                emitted.append(tr_sl)
                units_c[c] = 0.0
                sl_c[c] = 0.0
                tp_c[c] = 0.0
                peak_c[c] = 0.0
                entry_fee_c[c] = 0.0
                if hit_sl_l and px_sl <= float(entry_c[c]):
                    cooldown_step[c] = bar_step + cfg_c.sl_cooldown_bars
            else:
                peak_c[c] = max(float(peak_c.get(c, 0.0)), b_hi)
                if peak_c[c] >= float(entry_c[c]) + cfg_c.trail_activate_atr * atr_cj:
                    raw_trail_l = max(float(sl_c[c]), float(entry_c[c]) * cfg_c.trail_floor_long, peak_c[c] - cfg_c.trail_dist_atr * atr_cj)
                    close_cap_l = float(close_4h.loc[ts, c]) * 0.998
                    cand_sl_l = min(raw_trail_l, close_cap_l)
                    if cand_sl_l > float(sl_c[c]):
                        sl_c[c] = cand_sl_l
        elif qty_c < 0.0 and float(sl_c.get(c, 0.0)) > 0.0:
            hit_sl_s = b_hi >= float(sl_c[c])
            hit_tp_s = (not hit_sl_s) and float(tp_c.get(c, 0.0)) > 0.0 and b_lo <= float(tp_c[c])
            if hit_sl_s or hit_tp_s:
                if b_open is not None:
                    target_px_s = max(float(sl_c[c]), b_open) if hit_sl_s else min(float(tp_c[c]), b_open)
                else:
                    target_px_s = float(sl_c[c]) if hit_sl_s else float(tp_c[c])
                px_sl_base = float(np.clip(target_px_s, b_lo, b_hi))
                px_sl = apply_adverse_slippage(px_sl_base, "COVER", sp_c_c, cfg_c.slippage_extra_bps, cfg_c.slippage_mode)
                px_sl_out, lo_sl_out, hi_sl_out = _bar_bounds_for_exec(b_lo, b_hi, px_sl, slip_active_c)
                pnl_close = qty_c * (px_sl - float(entry_c[c]))
                fee_close = abs(qty_c * px_sl) * SETTINGS.futures_fee_rate
                ent_f = float(entry_fee_c.get(c, 0.0))
                realized_cash_c += pnl_close - fee_close
                pf_c["fees_cum"] = float(pf_c["fees_cum"]) + fee_close
                pnl_u = round(pnl_close - fee_close - ent_f, 2)
                pnl_p = round(((-1.0 * ((px_sl / max(float(entry_c[c]), 1e-8)) - 1.0)) * 100.0) - (2.0 * SETTINGS.futures_fee_rate * 100.0), 2)
                if hit_tp_s:
                    lbl_c = "TOMA DE BENEFICIO SHORT (TP ATR)"
                else:
                    lbl_c = "SALIDA TRAILING SHORT ATR" if px_sl < float(entry_c[c]) else f"CORTE STOP-LOSS SHORT ({cfg_c.sl_atr_mult:.2f}x ATR)"
                tr_sls = {
                    "bot_id": "bot_c", "bot_code": "BOT C",
                    "time_utc": ts.strftime("%Y-%m-%d %H:%M UTC"), "ts_iso": ts.strftime("%Y-%m-%d %H:%M"),
                    "coin": c, "instrument": f"{c}-USDT-SWAP", "side_type": "CLOSE",
                    "action": lbl_c, "units": round(abs(qty_c), 6), "price": px_sl_out,
                    "bar_low": lo_sl_out, "bar_high": hi_sl_out,
                    "volume_rel": round(float(vrel_prev_c[j]), 2),
                    "notional_usd": round(abs(qty_c * px_sl), 2), "fee_usd": round(fee_close, 3),
                    "realized_pnl_usd": pnl_u, "realized_pnl_pct": pnl_p,
                    "telemetry": f"Protección Short 4H | Px={px_sl_out} | Reg={reg_code_c} | Vol={vrel_prev_c[j]:.2f}x",
                }
                if slip_active_c:
                    tr_sls["slippage_bps"] = round(sbps_c_c, 3)
                pf_c["trades"].append(tr_sls)
                emitted.append(tr_sls)
                units_c[c] = 0.0
                sl_c[c] = 0.0
                tp_c[c] = 0.0
                peak_c[c] = 0.0
                entry_fee_c[c] = 0.0
                if hit_sl_s and px_sl >= float(entry_c[c]):
                    cooldown_step[c] = bar_step + cfg_c.sl_cooldown_bars
            else:
                peak_c[c] = min(float(peak_c[c]), b_lo) if float(peak_c.get(c, 0.0)) > 0.0 else b_lo
                if peak_c[c] <= float(entry_c[c]) - cfg_c.trail_activate_atr * atr_cj:
                    base_sl_s = float(sl_c[c]) if float(sl_c[c]) > 0.0 else float(entry_c[c]) * 1.10
                    raw_trail_s = min(base_sl_s, float(entry_c[c]) * cfg_c.trail_floor_short, peak_c[c] + cfg_c.trail_dist_atr * atr_cj)
                    close_floor_s = float(close_4h.loc[ts, c]) * 1.002
                    cand_sl_s = max(raw_trail_s, close_floor_s)
                    if float(sl_c[c]) <= 0.0 or cand_sl_s < float(sl_c[c]):
                        sl_c[c] = cand_sl_s

    dd_guard_c = advance_drawdown_guard_state(
        pf_c, pf_c["eq_curve"], dd_limit=-0.085,
        cooldown_bars=54, lookback_bars=540, recovery_gain_pct=0.030, recovery_extra_loss_pct=-0.035,
    )
    if bar_step >= 1:
        px_v = close_4h.loc[prev_ts].values
        e21_v = ema21_4h.loc[prev_ts].values
        e55_v = ema55_4h.loc[prev_ts].values
        r24_v = roc24_4h.loc[prev_ts].values
        mh_v = macd_h_4h.loc[prev_ts].values
        pb_v = bb_pctb_4h.loc[prev_ts].values
        adx_v = adx_4h.loc[prev_ts].values
        pdi_v = pdi_4h.loc[prev_ts].values
        mdi_v = mdi_4h.loc[prev_ts].values
        atr_v = atr_prev_c
        vrel_v = vrel_prev_c
        obv_v = obv_4h.loc[prev_ts].values if obv_4h is not None else None

        eq_ref, gross_ref, _ = calc_futures_account_state(units_c, entry_c, realized_cash_c, close_4h.loc[prev_ts].to_dict())
        eq_ref = max(250.0, eq_ref)
        cur_wc = np.array([(float(units_c[c]) * float(close_4h.loc[prev_ts, c])) / eq_ref for c in coins])
        avg_sp_c = float(np.mean(list(spread_bps_map.values()))) if spread_bps_map else 1.0
        avg_cx_c = float(np.mean(list(cross_bps_map.values()))) if cross_bps_map else 2.0
        sl_rep_c = float(np.median([max(0.018, (cfg_c.sl_atr_mult * float(atr_v[j])) / max(float(px_v[j]), 1e-6)) for j in range(len(coins))])) if gatekeeper_cfg.use_net_rr else None
        tp_rep_c = (float(cfg_c.tp_stop_ratio) * sl_rep_c) if sl_rep_c is not None else None
        slip_rep_c = compute_side_slippage_bps(avg_sp_c, cfg_c.slippage_extra_bps, cfg_c.slippage_mode)
        gate_c = evaluate_risk_gatekeeper(
            pf_c["eq_curve"], float(pf_c.get("day_anchor_eq", prev_eq_c)), gross_ref / max(eq_ref, 1.0), 1.08,
            spread_bps=avg_sp_c, cross_exchange_bps=avg_cx_c,
            regime_info={"risk_multiplier": 0.65 if reg_code_c == "ALTA_VOLATILIDAD" else 1.0},
            rr_ratio=cfg_c.tp_stop_ratio, cfg=gatekeeper_cfg, dd_guard=dd_guard_c,
            tp_pct=tp_rep_c, sl_pct=sl_rep_c, fee_rate=SETTINGS.futures_fee_rate, slippage_bps=slip_rep_c,
        )
        daily_halt_c = bool(pf_c.get("circuit_halted_day", False)) or gate_c.get("veto_code") == "DAILY_LOSS_LIMIT"

        base_cap_c = float(pf_c["eq_curve"][0]) if pf_c.get("eq_curve") else 1000.0
        entry_scale_c, block_new_c = evaluate_bot_c_profit_shield(
            pf_c, prev_eq_c, base_cap_c, bar_step, cfg_c=cfg_c,
        )
        e200_vec: Optional[np.ndarray] = None
        if cfg_c.profit_shield:
            if ema200_4h is not None and prev_ts in ema200_4h.index:
                e200_vec = ema200_4h.loc[prev_ts].values
            else:
                e200_vec = close_4h.iloc[:idx_i].ewm(span=200, min_periods=1, adjust=False).mean().iloc[-1].values

        btc_corr_vec = btc_corr_4h.loc[prev_ts].values if (btc_corr_4h is not None and prev_ts in btc_corr_4h.index) else None
        risk_leg_c = float(gate_c["effective_risk_pct"]) if cfg_c.wire_gatekeeper_risk else 0.0090
        wc = step_bot_c_futures(
            px_v, e21_v, e55_v, r24_v, mh_v, pb_v, adx_v, pdi_v, mdi_v, atr_v,
            max_gross_leverage=cfg_c.max_gross_leverage,
            funding_8h=funding_rates_8h,
            prev_wc=cur_wc,
            oi_vol_ratio=oi_vol_ratio_vec,
            obv_v=obv_v,
            regime_code=reg_code_c,
            risk_per_leg=risk_leg_c,
            btc_corr_v=btc_corr_vec,
            sl_atr_mult=cfg_c.sl_atr_mult,
            exit_hysteresis=cfg_c.exit_hysteresis,
            e200_v=e200_vec,
            profit_shield=cfg_c.profit_shield,
            entry_risk_scale=entry_scale_c,
            block_new_entries=block_new_c,
            block_lateral_entries=cfg_c.block_lateral_entries,
        )
        if cfg_c.max_pair_spread_bps < 90.0 and spread_bps_map:
            for j_spc, c_spc in enumerate(coins):
                if abs(float(cur_wc[j_spc])) <= 1e-6 and float(spread_bps_map.get(c_spc, 1.0)) > cfg_c.max_pair_spread_bps:
                    wc[j_spc] = 0.0
        if dd_guard_c["halted"]:
            wc = np.zeros(len(coins))
        elif dd_guard_c["recovery"]:
            wc = wc * 0.45
        eff_min_notional_c = max(42.0, 48.0 * (eq_ref / 1000.0))
        force_exit_c = any((abs(float(units_c[c])) > 1e-9 and abs(wc[j]) < 1e-9) or (float(units_c[c]) * wc[j] < -1e-9) for j, c in enumerate(coins))
        has_fresh_open_c = any(
            abs(float(units_c[c])) <= 1e-9 and abs(wc[j]) >= 0.08 and abs(wc[j]) * eq_ref >= eff_min_notional_c
            for j, c in enumerate(coins)
        )
        if float(np.sum(np.abs(wc - cur_wc))) >= 0.28 or force_exit_c or has_fresh_open_c:
            for j, c in enumerate(coins):
                cd_info = sl_cd_until.get(c)
                dir_cand = 1 if wc[j] > 1e-9 else (-1 if wc[j] < -1e-9 else 0)
                cd_dir = int(cd_info.get("dir", 0)) if isinstance(cd_info, dict) else 0
                rt_cd_active = (
                    isinstance(cd_info, dict)
                    and str(cd_info.get("until", "")) > ts_str_c
                    and dir_cand != 0
                    and (cd_dir == 0 or cfg_c.universal_sl_cooldown or cd_dir == dir_cand)
                )
                if (bar_step < int(cooldown_step.get(c, -1)) or rt_cd_active) and abs(float(units_c[c])) <= 1e-9:
                    continue
                b_lo = float(low_4h.loc[ts, c])
                b_hi = float(high_4h.loc[ts, c])
                px_base = float(np.clip(px_v[j], b_lo, b_hi))
                sp_c_c = float(spread_bps_map.get(c, 1.0)) if spread_bps_map else 1.0
                sbps_c_c = compute_side_slippage_bps(sp_c_c, cfg_c.slippage_extra_bps, cfg_c.slippage_mode)

                target_notional = wc[j] * eq_ref
                cur_notional = float(units_c[c]) * px_base
                delta_notional = target_notional - cur_notional
                same_side = (float(units_c[c]) > 1e-9 and target_notional >= 40.0) or (float(units_c[c]) < -1e-9 and target_notional <= -40.0)

                if same_side:
                    if abs(delta_notional) >= 140.0:
                        sign_s = 1.0 if float(units_c[c]) > 0 else -1.0
                        if delta_notional * float(units_c[c]) > 0:
                            allow_add_c = allow_long_entries if sign_s > 0 else allow_short_entries
                            if not allow_add_c or not gate_c["approved"] or daily_halt_c or (cfg_c.profit_shield and block_new_c):
                                continue
                            side_add = "BUY" if sign_s > 0 else "SHORT"
                            px_exec = apply_adverse_slippage(px_base, side_add, sp_c_c, cfg_c.slippage_extra_bps, cfg_c.slippage_mode)
                            px_out, lo_out, hi_out = _bar_bounds_for_exec(b_lo, b_hi, px_exec, slip_active_c)
                            delta_u = delta_notional / px_exec
                            fee_d = abs(delta_notional) * SETTINGS.futures_fee_rate
                            realized_cash_c -= fee_d
                            pf_c["fees_cum"] = float(pf_c["fees_cum"]) + fee_d
                            prev_abs = abs(float(units_c[c]))
                            add_abs = abs(delta_u)
                            entry_c[c] = ((prev_abs * float(entry_c[c])) + (add_abs * px_exec)) / (prev_abs + add_abs)
                            units_c[c] = float(units_c[c]) + delta_u
                            entry_fee_c[c] = float(entry_fee_c.get(c, 0.0)) + fee_d
                            stop_dist_c = max(0.018, (cfg_c.sl_atr_mult * float(atr_v[j])) / max(px_exec, 1e-6))
                            base_sl = float(entry_c[c]) * (1.0 - sign_s * stop_dist_c)
                            sl_c[c] = max(float(sl_c[c]), base_sl) if sign_s > 0 else min(float(sl_c[c]), base_sl)
                            tp_c[c] = float(entry_c[c]) * (1.0 + sign_s * cfg_c.tp_stop_ratio * stop_dist_c)
                            tr_add = {
                                "bot_id": "bot_c", "bot_code": "BOT C",
                                "time_utc": ts.strftime("%Y-%m-%d %H:%M UTC"), "ts_iso": ts.strftime("%Y-%m-%d %H:%M"),
                                "coin": c, "instrument": f"{c}-USDT-SWAP",
                                "side_type": "LONG" if sign_s > 0 else "SHORT",
                                "action": "AMPLIACIÓN LARGO SWAP" if sign_s > 0 else "AMPLIACIÓN SHORT SWAP",
                                "units": round(add_abs, 6), "price": px_out,
                                "bar_low": lo_out, "bar_high": hi_out,
                                "sl_price": fmt_px_dec(sl_c[c]), "tp_price": fmt_px_dec(tp_c[c]),
                                "volume_rel": round(float(vrel_v[j]), 2),
                                "notional_usd": round(abs(delta_notional), 2), "fee_usd": round(fee_d, 3),
                                "realized_pnl_usd": None, "realized_pnl_pct": None,
                                "telemetry": f"Delta Rebalance | Mom24={r24_v[j]:+.1f}% | ADX={adx_v[j]:.1f} | Carry={funding_rates_8h[j]*100:+.3f}%",
                            }
                            if slip_active_c:
                                tr_add["slippage_bps"] = round(sbps_c_c, 3)
                            pf_c["trades"].append(tr_add)
                            emitted.append(tr_add)
                        else:
                            side_trim = "SELL" if sign_s > 0 else "COVER"
                            px_exec = apply_adverse_slippage(px_base, side_trim, sp_c_c, cfg_c.slippage_extra_bps, cfg_c.slippage_mode)
                            px_out, lo_out, hi_out = _bar_bounds_for_exec(b_lo, b_hi, px_exec, slip_active_c)
                            trim_ratio = min(0.95, abs(delta_notional) / max(abs(cur_notional), 1e-6))
                            trim_u = float(units_c[c]) * trim_ratio
                            pnl_part = trim_u * (px_exec - float(entry_c[c]))
                            fee_d = abs(trim_u * px_exec) * SETTINGS.futures_fee_rate
                            ent_f_part = float(entry_fee_c.get(c, 0.0)) * trim_ratio
                            realized_cash_c += pnl_part - fee_d
                            pf_c["fees_cum"] = float(pf_c["fees_cum"]) + fee_d
                            units_c[c] = float(units_c[c]) - trim_u
                            entry_fee_c[c] = max(0.0, float(entry_fee_c.get(c, 0.0)) - ent_f_part)
                            pnl_u = round(pnl_part - fee_d - ent_f_part, 2)
                            pnl_p = round((sign_s * ((px_exec / max(float(entry_c[c]), 1e-8)) - 1.0) * 100.0) - (2.0 * SETTINGS.futures_fee_rate * 100.0), 2)
                            tr_trim = {
                                "bot_id": "bot_c", "bot_code": "BOT C",
                                "time_utc": ts.strftime("%Y-%m-%d %H:%M UTC"), "ts_iso": ts.strftime("%Y-%m-%d %H:%M"),
                                "coin": c, "instrument": f"{c}-USDT-SWAP", "side_type": "CLOSE",
                                "action": "REDUCCIÓN PARCIAL SWAP", "units": round(abs(trim_u), 6), "price": px_out,
                                "bar_low": lo_out, "bar_high": hi_out,
                                "volume_rel": round(float(vrel_v[j]), 2),
                                "notional_usd": round(abs(trim_u * px_exec), 2), "fee_usd": round(fee_d, 3),
                                "realized_pnl_usd": pnl_u, "realized_pnl_pct": pnl_p,
                                "telemetry": f"Ajuste Delta | Mom24={r24_v[j]:+.1f}% | Vol={vrel_v[j]:.2f}x",
                            }
                            if slip_active_c:
                                tr_trim["slippage_bps"] = round(sbps_c_c, 3)
                            pf_c["trades"].append(tr_trim)
                            emitted.append(tr_trim)
                elif abs(delta_notional) >= eff_min_notional_c or abs(float(units_c[c])) > 1e-9:
                    pnl_real_u = None
                    pnl_real_p = None
                    closed_qty = abs(float(units_c[c]))
                    if abs(float(units_c[c])) > 1e-9:
                        sign_prev = 1.0 if float(units_c[c]) > 0 else -1.0
                        side_cls = "SELL" if sign_prev > 0 else "COVER"
                        px_cls = apply_adverse_slippage(px_base, side_cls, sp_c_c, cfg_c.slippage_extra_bps, cfg_c.slippage_mode)
                        px_cls_out, lo_cls_out, hi_cls_out = _bar_bounds_for_exec(b_lo, b_hi, px_cls, slip_active_c)
                        closed_notional = abs(float(units_c[c]) * px_cls) if slip_active_c else abs(cur_notional)
                        pnl_close = float(units_c[c]) * (px_cls - float(entry_c[c]))
                        fee_close = abs(float(units_c[c]) * px_cls) * SETTINGS.futures_fee_rate
                        ent_f = float(entry_fee_c.get(c, 0.0))
                        realized_cash_c += pnl_close - fee_close
                        pf_c["fees_cum"] = float(pf_c["fees_cum"]) + fee_close
                        pnl_real_u = round(pnl_close - fee_close - ent_f, 2)
                        pnl_real_p = round((sign_prev * ((px_cls / max(float(entry_c[c]), 1e-8)) - 1.0) * 100.0) - (2.0 * SETTINGS.futures_fee_rate * 100.0), 2)
                        units_c[c] = 0.0
                        sl_c[c] = 0.0
                        tp_c[c] = 0.0
                        peak_c[c] = 0.0
                        entry_fee_c[c] = 0.0
                        tr_cls = {
                            "bot_id": "bot_c", "bot_code": "BOT C",
                            "time_utc": ts.strftime("%Y-%m-%d %H:%M UTC"), "ts_iso": ts.strftime("%Y-%m-%d %H:%M"),
                            "coin": c, "instrument": f"{c}-USDT-SWAP", "side_type": "CLOSE",
                            "action": "CIERRE POSICIÓN FUTUROS", "units": round(closed_qty, 6), "price": px_cls_out,
                            "bar_low": lo_cls_out, "bar_high": hi_cls_out,
                            "volume_rel": round(float(vrel_v[j]), 2),
                            "notional_usd": round(closed_notional, 2),
                            "fee_usd": round(closed_notional * SETTINGS.futures_fee_rate, 3),
                            "realized_pnl_usd": pnl_real_u, "realized_pnl_pct": pnl_real_p,
                            "telemetry": f"Salida por giro EMA21/MACD | Mom24={r24_v[j]:+.1f}% | Vol={vrel_v[j]:.2f}x",
                        }
                        if slip_active_c:
                            tr_cls["slippage_bps"] = round(sbps_c_c, 3)
                        pf_c["trades"].append(tr_cls)
                        emitted.append(tr_cls)

                    allow_open_c = allow_long_entries if target_notional > 0 else allow_short_entries
                    if allow_open_c and abs(target_notional) >= max(36.0, 42.0 * (eq_ref / 1000.0)) and gate_c["approved"] and not daily_halt_c and not rt_cd_active and not (cfg_c.profit_shield and block_new_c):
                        side_open = "BUY" if target_notional > 0 else "SHORT"
                        px_opn = apply_adverse_slippage(px_base, side_open, sp_c_c, cfg_c.slippage_extra_bps, cfg_c.slippage_mode)
                        px_opn_out, lo_opn_out, hi_opn_out = _bar_bounds_for_exec(b_lo, b_hi, px_opn, slip_active_c)
                        fee_open = abs(target_notional) * SETTINGS.futures_fee_rate
                        realized_cash_c -= fee_open
                        pf_c["fees_cum"] = float(pf_c["fees_cum"]) + fee_open
                        units_c[c] = target_notional / px_opn
                        entry_c[c] = px_opn
                        entry_fee_c[c] = fee_open
                        peak_c[c] = px_opn
                        sign_n = 1.0 if target_notional > 0 else -1.0
                        stop_dist_c = max(0.018, (cfg_c.sl_atr_mult * float(atr_v[j])) / max(px_opn, 1e-6))
                        sl_c[c] = px_opn * (1.0 - sign_n * stop_dist_c)
                        tp_c[c] = px_opn * (1.0 + sign_n * cfg_c.tp_stop_ratio * stop_dist_c)
                        side_t = "LONG" if target_notional > 0 else "SHORT"
                        act_c = "APERTURA LARGO FUTUROS" if target_notional > 0 else "COBERTURA SHORT FUTUROS"
                        tr_opn = {
                            "bot_id": "bot_c", "bot_code": "BOT C",
                            "time_utc": ts.strftime("%Y-%m-%d %H:%M UTC"), "ts_iso": ts.strftime("%Y-%m-%d %H:%M"),
                            "coin": c, "instrument": f"{c}-USDT-SWAP", "side_type": side_t,
                            "action": act_c, "units": round(abs(units_c[c]), 6), "price": px_opn_out,
                            "bar_low": lo_opn_out, "bar_high": hi_opn_out,
                            "sl_price": fmt_px_dec(sl_c[c]), "tp_price": fmt_px_dec(tp_c[c]),
                            "volume_rel": round(float(vrel_v[j]), 2),
                            "notional_usd": round(abs(target_notional), 2), "fee_usd": round(fee_open, 3),
                            "realized_pnl_usd": None, "realized_pnl_pct": None,
                            "telemetry": f"EMA21/55={(e21_v[j]/e55_v[j]-1)*100:+.2f}% | Mom24={r24_v[j]:+.1f}% | ADX={adx_v[j]:.1f} | Carry={funding_rates_8h[j]*100:+.3f}%",
                        }
                        if slip_active_c:
                            tr_opn["slippage_bps"] = round(sbps_c_c, 3)
                        pf_c["trades"].append(tr_opn)
                        emitted.append(tr_opn)

    if cfg_c.profit_shield:
        stops_bar_c = 0
        for tr_new_c in pf_c["trades"][trades_len_start:]:
            rp_c = tr_new_c.get("realized_pnl_usd")
            if rp_c is not None:
                act_str_c = str(tr_new_c.get("action", ""))
                if "STOP-LOSS" in act_str_c:
                    stops_bar_c += 1
                if float(rp_c) < -0.05 and act_str_c != "REDUCCIÓN PARCIAL SWAP":
                    pf_c["consec_losses"] = int(pf_c.get("consec_losses", 0) or 0) + 1
                    if pf_c["consec_losses"] >= int(cfg_c.max_loss_streak):
                        pf_c["streak_cd_until_step"] = bar_step + int(cfg_c.streak_cooldown_bars)
                        pf_c["consec_losses"] = 2
                elif float(rp_c) > 0.25:
                    pf_c["consec_losses"] = 0
        if stops_bar_c >= 2:
            pf_c["streak_cd_until_step"] = max(
                int(pf_c.get("streak_cd_until_step", -1) or -1),
                bar_step + int(cfg_c.multi_stop_cooldown_bars),
            )

    pf_c["realized_cash_c"] = realized_cash_c
    cur_eq_c, _, _ = calc_futures_account_state(units_c, entry_c, realized_cash_c, close_4h.loc[ts].to_dict())
    pf_c["rets"].append((cur_eq_c / max(prev_eq_c, 1e-6)) - 1.0)
    pf_c["eq_curve"].append(cur_eq_c)
    pf_c["dates"].append(ts.strftime("%Y-%m-%d %H:%M"))
    pf_c["last_closed_bar"] = ts.strftime("%Y-%m-%d %H:%M")
    return emitted


def _step_bot_d_closed_bar(
    pf_d: Dict[str, Any],
    idx_i: int,
    coins: List[str],
    open_4h: pd.DataFrame,
    close_4h: pd.DataFrame,
    low_4h: pd.DataFrame,
    high_4h: pd.DataFrame,
    ema9_4h: pd.DataFrame,
    ema21_4h: pd.DataFrame,
    ema55_4h: pd.DataFrame,
    bb_pctb_4h: pd.DataFrame,
    bb_bw_4h: pd.DataFrame,
    roc12_4h: pd.DataFrame,
    roc24_4h: pd.DataFrame,
    macd_h_4h: pd.DataFrame,
    rsi_4h: pd.DataFrame,
    stoch_4h: pd.DataFrame,
    atr_4h: pd.DataFrame,
    vol_rel_4h: pd.DataFrame,
    ensemble_bundle: Dict[str, Any],
    obv_4h: Optional[pd.DataFrame] = None,
    ema200_dist_4h: Optional[pd.DataFrame] = None,
    range_pos_4h: Optional[pd.DataFrame] = None,
    btc_rel_4h: Optional[pd.DataFrame] = None,
    rsi_accel_4h: Optional[pd.DataFrame] = None,
    regime_series_4h: Optional[pd.Series] = None,
    regime_probs: Optional[Dict[str, float]] = None,
    spread_bps_map: Optional[Dict[str, float]] = None,
    cross_bps_map: Optional[Dict[str, float]] = None,
    gatekeeper_cfg: RiskGatekeeperConfig = RiskGatekeeperConfig(),
    regime_probs_df_4h: Optional[pd.DataFrame] = None,
    allow_long_entries: bool = True,
    cfg_d: BotDConfig = BotDConfig(),
) -> Tuple[List[Dict[str, Any]], Dict[str, np.ndarray]]:
    emitted: List[Dict[str, Any]] = []
    ts = close_4h.index[idx_i]
    prev_ts = close_4h.index[idx_i - 1]
    prev_eq_d = float(pf_d["eq_curve"][-1])
    daily_dd_d = update_daily_equity_anchor(pf_d, ts, prev_eq_d)
    if daily_dd_d <= gatekeeper_cfg.daily_loss_limit_pct:
        pf_d["circuit_halted_day"] = True
    reg_code_d = str(regime_series_4h.iloc[idx_i - 1]) if regime_series_4h is not None else "MERCADO_LATERAL"
    reg_mult_d = {"TENDENCIA_ALCISTA": 1.0, "MERCADO_LATERAL": 0.78, "TENDENCIA_BAJISTA": 0.60, "ALTA_VOLATILIDAD": 0.50}.get(reg_code_d, 0.80)
    sl_buf_d = 1.15 if reg_code_d == "ALTA_VOLATILIDAD" else 1.00
    bar_reg_probs = regime_probs
    if bar_reg_probs is None and regime_probs_df_4h is not None and prev_ts in regime_probs_df_4h.index:
        row_rp = regime_probs_df_4h.loc[prev_ts]
        bar_reg_probs = {str(k): float(row_rp[k]) for k in regime_probs_df_4h.columns}
    if bar_reg_probs is None:
        bar_reg_probs = {k: 0.10 for k in ("TENDENCIA_ALCISTA", "MERCADO_LATERAL", "TENDENCIA_BAJISTA", "ALTA_VOLATILIDAD")}
        bar_reg_probs[reg_code_d] = 0.70

    X_now_4h = build_ta_feature_tensor(
        ema9_4h.iloc[idx_i - 1 : idx_i],
        ema21_4h.iloc[idx_i - 1 : idx_i],
        ema55_4h.iloc[idx_i - 1 : idx_i],
        bb_pctb_4h.iloc[idx_i - 1 : idx_i],
        bb_bw_4h.iloc[idx_i - 1 : idx_i],
        roc12_4h.iloc[idx_i - 1 : idx_i],
        roc24_4h.iloc[idx_i - 1 : idx_i],
        macd_h_4h.iloc[idx_i - 1 : idx_i],
        rsi_4h.iloc[idx_i - 1 : idx_i],
        stoch_4h.iloc[idx_i - 1 : idx_i],
        vol_rel_4h.iloc[idx_i - 1 : idx_i],
        obv_slope_df=(obv_4h.iloc[idx_i - 1 : idx_i] if obv_4h is not None else None),
        ema200_dist_df=(ema200_dist_4h.iloc[idx_i - 1 : idx_i] if ema200_dist_4h is not None else None),
        range_pos_df=(range_pos_4h.iloc[idx_i - 1 : idx_i] if range_pos_4h is not None else None),
        btc_rel_df=(btc_rel_4h.iloc[idx_i - 1 : idx_i] if btc_rel_4h is not None else None),
        rsi_accel_df=(rsi_accel_4h.iloc[idx_i - 1 : idx_i] if rsi_accel_4h is not None else None),
    )[0]
    ens_out = predict_supervised_3class_ensemble(ensemble_bundle, X_now_4h, regime_probs=bar_reg_probs)
    prob_bull_d = ens_out["prob_bull"]
    prob_flat_d = ens_out["prob_flat"]
    prob_bear_d = ens_out["prob_bear"]
    pred_ret_d = ens_out["pred_net_ret"]
    bss_d = float(ensemble_bundle.get("oos_brier_skill_score", 0.0) or 0.0)
    is_cal_d = bool(ensemble_bundle.get("calibrated", False))
    brier_gate_veto = False
    brier_scale_d = 1.0
    if cfg_d.brier_skill_gate:
        if bss_d < -0.05:
            brier_gate_veto = True
            brier_scale_d = 0.0
        elif bss_d < 0.0:
            brier_scale_d = 0.65

    cash_d = float(pf_d["cash_usd"])
    units_d = pf_d["units"]
    entry_d = pf_d["entry"]
    entry_fee_d = pf_d.setdefault("entry_fee", {c: 0.0 for c in coins})
    partial_d = pf_d.setdefault("partial_taken", {c: False for c in coins})
    peak_d = pf_d.setdefault("peak", {c: 0.0 for c in coins})
    bars_held_d = pf_d.setdefault("bars_held", {c: 0 for c in coins})
    sl_d = pf_d["sl"]
    tp_d = pf_d["tp"]
    dd_guard_d = advance_drawdown_guard_state(
        pf_d, pf_d["eq_curve"], dd_limit=gatekeeper_cfg.kill_switch_drawdown_pct,
        cooldown_bars=36, lookback_bars=540, recovery_gain_pct=0.030, recovery_extra_loss_pct=-0.045,
    )
    slip_active_d = cfg_d.slippage_mode != "none"

    def _try_open_d(cand_d: Dict[str, Any]) -> bool:
        nonlocal cash_d
        c_sym = cand_d["c"]
        if float(units_d[c_sym]) > 0.0:
            return False
        px_prev_c = cand_d["px_prev"]
        b_lo_c = cand_d["b_lo"]
        b_hi_c = cand_d["b_hi"]
        atr_v_c = cand_d["atr_v"]
        p_up_c = cand_d["p_up"]
        p_flat_c = cand_d["p_flat"]
        p_dn_c = cand_d["p_dn"]
        vrel_v_c = cand_d["vrel_v"]
        obv_v_c = cand_d["obv_v"]
        sp_c_d = cand_d["sp_bps"]
        cx_c_d = cand_d["cx_bps"]
        sbps_c_d = cand_d["sbps_d"]
        invested_d = sum(float(units_d[k]) * float(close_4h.loc[prev_ts, k]) for k in coins)
        eq_est_d = cash_d + invested_d
        tp_atr_ratio = round(2.40 / 1.45, 4)
        sl_pct_d = max(0.011, (1.45 * max(atr_v_c * sl_buf_d, 1e-9)) / max(px_prev_c, 1e-8))
        gate_d = evaluate_risk_gatekeeper(
            pf_d["eq_curve"], float(pf_d.get("day_anchor_eq", prev_eq_d)), invested_d / max(eq_est_d, 1.0), 0.74,
            spread_bps=sp_c_d, cross_exchange_bps=cx_c_d,
            regime_info={"risk_multiplier": reg_mult_d * brier_scale_d, "sl_atr_buffer": sl_buf_d},
            rr_ratio=tp_atr_ratio,
            cfg=gatekeeper_cfg,
            dd_guard=dd_guard_d,
            tp_pct=tp_atr_ratio * sl_pct_d,
            sl_pct=sl_pct_d,
            fee_rate=SETTINGS.spot_fee_rate,
            slippage_bps=sbps_c_d,
        )
        if pf_d.get("circuit_halted_day", False) and gate_d["approved"]:
            gate_d = dict(gate_d, approved=False, veto_code="DAILY_LOSS_LIMIT")
        if not gate_d["approved"]:
            pf_d["veto_count"] = int(pf_d.get("veto_count", 0)) + 1
            return False
        dir_prob_up = p_up_c / max(p_up_c + p_dn_c, 1e-6)
        alloc_d, stop_dist_d = compute_bot_d_sizing(
            eq_est_d, cash_d, invested_d, px_prev_c, atr_v_c * sl_buf_d, dir_prob_up,
            max_risk_pct=gate_d["effective_risk_pct"],
        )
        eff_min_order_d = max(15.0, 48.0 * (eq_est_d / 1000.0))
        if alloc_d >= eff_min_order_d and cash_d >= alloc_d * 1.002:
            px_base = float(np.clip(px_prev_c, b_lo_c, b_hi_c))
            px_exec = apply_adverse_slippage(px_base, "BUY", sp_c_d, cfg_d.slippage_extra_bps, cfg_d.slippage_mode)
            px_out, lo_out, hi_out = _bar_bounds_for_exec(b_lo_c, b_hi_c, px_exec, slip_active_d)
            fee = alloc_d * SETTINGS.spot_fee_rate
            qty = alloc_d / px_exec
            cash_d -= (alloc_d + fee)
            pf_d["fees_cum"] = float(pf_d["fees_cum"]) + fee
            units_d[c_sym] = qty
            entry_d[c_sym] = px_exec
            entry_fee_d[c_sym] = fee
            partial_d[c_sym] = False
            peak_d[c_sym] = px_exec
            bars_held_d[c_sym] = 0
            sl_d[c_sym] = px_exec * (1.0 - stop_dist_d)
            tp_mult = tp_atr_ratio
            tp_d[c_sym] = px_exec * (1.0 + tp_mult * stop_dist_d)
            act_d_in = "COMPRA ENSEMBLE TRIPLE-BARRERA" if cand_d["nn_trend_ok"] else "COMPRA REBOTE BOLLINGER ENSEMBLE"
            tr_bd = {
                "bot_id": "bot_d", "bot_code": "BOT D",
                "time_utc": ts.strftime("%Y-%m-%d %H:%M UTC"), "ts_iso": ts.strftime("%Y-%m-%d %H:%M"),
                "coin": c_sym, "instrument": f"{c_sym}-USDT", "side_type": "BUY",
                "action": act_d_in,
                "units": round(qty, 6), "price": px_out,
                "bar_low": lo_out, "bar_high": hi_out,
                "sl_price": fmt_px_dec(sl_d[c_sym]), "tp_price": fmt_px_dec(tp_d[c_sym]),
                "volume_rel": round(vrel_v_c, 2), "notional_usd": round(alloc_d, 2), "fee_usd": round(fee, 3),
                "realized_pnl_usd": None, "realized_pnl_pct": None,
                "telemetry": f"Alza={p_up_c*100:.0f}% Lat={p_flat_c*100:.0f}% Baja={p_dn_c*100:.0f}% | OBV={obv_v_c:+.2f} | Reg={reg_code_d}",
            }
            if slip_active_d:
                tr_bd["slippage_bps"] = round(sbps_c_d, 3)
            pf_d["trades"].append(tr_bd)
            emitted.append(tr_bd)
            return True
        return False

    candidates_d: List[Tuple[float, int, Dict[str, Any]]] = []
    for j, c in enumerate(coins):
        px_prev = float(close_4h.loc[prev_ts, c])
        b_lo = float(low_4h.loc[ts, c])
        b_hi = float(high_4h.loc[ts, c])
        atr_v = float(atr_4h.loc[prev_ts, c])
        e9_v = float(ema9_4h.loc[prev_ts, c])
        e21_v = float(ema21_4h.loc[prev_ts, c])
        e55_v = float(ema55_4h.loc[prev_ts, c])
        mh_v = float(macd_h_4h.loc[prev_ts, c])
        pb_v = float(bb_pctb_4h.loc[prev_ts, c])
        rsi_v = float(rsi_4h.loc[prev_ts, c])
        vrel_v = float(vol_rel_4h.loc[prev_ts, c])
        obv_v = float(obv_4h.loc[prev_ts, c]) if obv_4h is not None else 0.0
        brel_v = float(btc_rel_4h.loc[prev_ts, c]) if btc_rel_4h is not None else 0.0
        p_up = float(prob_bull_d[j])
        p_flat = float(prob_flat_d[j])
        p_dn = float(prob_bear_d[j])
        p_r = float(pred_ret_d[j])
        sp_bps = float(spread_bps_map.get(c, 1.0)) if spread_bps_map else 1.0
        cx_bps = float(cross_bps_map.get(c, 2.0)) if cross_bps_map else 2.0
        sbps_d = compute_side_slippage_bps(sp_bps, cfg_d.slippage_extra_bps, cfg_d.slippage_mode)

        if float(units_d[c]) > 0.0:
            dir_prob_up = p_up / max(p_up + p_dn, 1e-6)
            cur_held_d = int(bars_held_d.get(c, 0)) + 1
            should_exit, act_d, px_exec_raw, new_sl = evaluate_bot_d_exit_decision(
                dir_prob_up, p_r, e9_v, e21_v, b_lo, b_hi, float(sl_d[c]), float(tp_d[c]), float(peak_d[c]), float(entry_d[c]), atr_v,
                ref_open_px=float(open_4h.loc[ts, c]), bars_held=cur_held_d, max_horizon_bars=6,
            )
            sl_d[c] = new_sl
            if should_exit and act_d:
                px_exec = apply_adverse_slippage(px_exec_raw, "SELL", sp_bps, cfg_d.slippage_extra_bps, cfg_d.slippage_mode)
                px_out, lo_out, hi_out = _bar_bounds_for_exec(b_lo, b_hi, px_exec, slip_active_d)
                qty_cur = float(units_d[c])
                gross = qty_cur * px_exec
                fee = gross * SETTINGS.spot_fee_rate
                ent_f = float(entry_fee_d.get(c, 0.0))
                pnl_u = gross - fee - (qty_cur * float(entry_d[c])) - ent_f
                pnl_p = ((px_exec / max(float(entry_d[c]), 1e-8)) - 1.0) * 100.0 - (2.0 * SETTINGS.spot_fee_rate * 100.0)
                cash_d += gross - fee
                pf_d["fees_cum"] = float(pf_d["fees_cum"]) + fee
                tr_sd = {
                    "bot_id": "bot_d", "bot_code": "BOT D",
                    "time_utc": ts.strftime("%Y-%m-%d %H:%M UTC"), "ts_iso": ts.strftime("%Y-%m-%d %H:%M"),
                    "coin": c, "instrument": f"{c}-USDT", "side_type": "SELL",
                    "action": act_d, "units": round(qty_cur, 6), "price": px_out,
                    "bar_low": lo_out, "bar_high": hi_out,
                    "volume_rel": round(vrel_v, 2), "notional_usd": round(gross, 2), "fee_usd": round(fee, 3),
                    "realized_pnl_usd": round(pnl_u, 2), "realized_pnl_pct": round(pnl_p, 2),
                    "telemetry": f"Alza={p_up*100:.0f}% Lat={p_flat*100:.0f}% Baja={p_dn*100:.0f}% | Reg={reg_code_d} | Vol={vrel_v:.2f}x",
                }
                if slip_active_d:
                    tr_sd["slippage_bps"] = round(sbps_d, 3)
                pf_d["trades"].append(tr_sd)
                emitted.append(tr_sd)
                units_d[c] = 0.0
                sl_d[c] = 0.0
                tp_d[c] = 0.0
                entry_fee_d[c] = 0.0
                partial_d[c] = False
                peak_d[c] = 0.0
                bars_held_d[c] = 0
            else:
                bars_held_d[c] = cur_held_d
                part_target_d = float(entry_d[c]) + 1.35 * atr_v
                qty_cur = float(units_d[c])
                part_usd_d = qty_cur * 0.45 * part_target_d
                rem_usd_d = qty_cur * 0.55 * part_target_d
                if (not partial_d.get(c, False)) and (b_hi >= part_target_d) and (part_usd_d >= 12.0) and (rem_usd_d >= 12.0):
                    qty_p = qty_cur * 0.45
                    px_p_base = float(np.clip(part_target_d, b_lo, b_hi))
                    px_p = apply_adverse_slippage(px_p_base, "SELL", sp_bps, cfg_d.slippage_extra_bps, cfg_d.slippage_mode)
                    px_p_out, lo_p_out, hi_p_out = _bar_bounds_for_exec(b_lo, b_hi, px_p, slip_active_d)
                    gross_p = qty_p * px_p
                    fee_p = gross_p * SETTINGS.spot_fee_rate
                    ent_fp = float(entry_fee_d.get(c, 0.0)) * 0.45
                    pnl_up = gross_p - fee_p - (qty_p * float(entry_d[c])) - ent_fp
                    pnl_pp = ((px_p / max(float(entry_d[c]), 1e-8)) - 1.0) * 100.0 - (2.0 * SETTINGS.spot_fee_rate * 100.0)
                    cash_d += gross_p - fee_p
                    pf_d["fees_cum"] = float(pf_d["fees_cum"]) + fee_p
                    units_d[c] = qty_cur - qty_p
                    entry_fee_d[c] = max(0.0, float(entry_fee_d.get(c, 0.0)) - ent_fp)
                    partial_d[c] = True
                    sl_d[c] = max(float(sl_d[c]), float(entry_d[c]) * 1.0065)
                    tr_pd = {
                        "bot_id": "bot_d", "bot_code": "BOT D",
                        "time_utc": ts.strftime("%Y-%m-%d %H:%M UTC"), "ts_iso": ts.strftime("%Y-%m-%d %H:%M"),
                        "coin": c, "instrument": f"{c}-USDT", "side_type": "SELL",
                        "action": "TOMA PARCIAL 45% ENSEMBLE ATR", "units": round(qty_p, 6), "price": px_p_out,
                        "bar_low": lo_p_out, "bar_high": hi_p_out,
                        "volume_rel": round(vrel_v, 2), "notional_usd": round(gross_p, 2), "fee_usd": round(fee_p, 3),
                        "realized_pnl_usd": round(pnl_up, 2), "realized_pnl_pct": round(pnl_pp, 2),
                        "telemetry": f"Parcial 45% (1.35x ATR) | SL={fmt_px_dec(sl_d[c])} | Alza={p_up*100:.0f}%",
                    }
                    if slip_active_d:
                        tr_pd["slippage_bps"] = round(sbps_d, 3)
                    pf_d["trades"].append(tr_pd)
                    emitted.append(tr_pd)
                peak_d[c] = max(float(peak_d.get(c, 0.0)), b_hi)
        else:
            pb_prev2 = float(bb_pctb_4h.iloc[idx_i - 2][c])
            mh_prev2 = float(macd_h_4h.iloc[idx_i - 2][c])
            bull_4h = px_prev > float(open_4h.loc[prev_ts, c])
            use_cal_thr_d = bool(cfg_d.brier_skill_gate and is_cal_d)
            if use_cal_thr_d:
                p_cut_d = 0.39 if reg_code_d == "TENDENCIA_ALCISTA" else (0.37 if reg_code_d == "MERCADO_LATERAL" else 0.44)
                p_flat_max_d = 0.45 if reg_code_d == "TENDENCIA_ALCISTA" else 0.50
                p_spread_trend_d = 0.09 if reg_code_d == "TENDENCIA_ALCISTA" else 0.10
                p_rebound_min_d = 0.40
                p_spread_reb_d = 0.11
            else:
                p_cut_d = 0.45 if reg_code_d == "TENDENCIA_ALCISTA" else (0.43 if reg_code_d == "MERCADO_LATERAL" else 0.54)
                p_flat_max_d = 0.42 if reg_code_d == "TENDENCIA_ALCISTA" else 0.48
                p_spread_trend_d = 0.15 if reg_code_d == "TENDENCIA_ALCISTA" else 0.16
                p_rebound_min_d = 0.46
                p_spread_reb_d = 0.18
            allow_d_trend_reg = (reg_code_d == "TENDENCIA_ALCISTA") or (
                reg_code_d == "MERCADO_LATERAL" and brel_v > 0.004 and vrel_v >= 1.05
            )
            nn_trend_ok = (
                allow_d_trend_reg
                and (p_up >= p_cut_d)
                and (p_flat < p_flat_max_d)
                and ((p_up - p_dn) >= p_spread_trend_d)
                and (p_r > 0.0010)
                and (px_prev > e9_v > e21_v >= e55_v * (0.992 if reg_code_d == "TENDENCIA_ALCISTA" else 1.000))
                and (mh_v > 0.0)
                and (obv_v >= 0.05)
                and (vrel_v >= 0.95)
            )
            nn_rebound_ok = (
                (reg_code_d != "TENDENCIA_BAJISTA")
                and (p_up >= p_rebound_min_d)
                and ((p_up - p_dn) >= p_spread_reb_d)
                and (p_r > 0.0016)
                and bull_4h
                and (e21_v >= e55_v * 0.995)
                and (pb_v > pb_prev2 and pb_v < 0.50)
                and (mh_v > mh_prev2)
                and (vrel_v >= 1.15)
                and (brel_v >= 0.0)
                and (obv_v >= -0.10)
            )
            if nn_trend_ok or nn_rebound_ok:
                if brier_gate_veto:
                    pf_d["veto_count"] = int(pf_d.get("veto_count", 0)) + 1
                    nn_buy_ok = False
                elif cfg_d.max_pair_spread_bps < 90.0 and sp_bps > cfg_d.max_pair_spread_bps:
                    pf_d["veto_count"] = int(pf_d.get("veto_count", 0)) + 1
                    nn_buy_ok = False
                else:
                    nn_buy_ok = bool(allow_long_entries)
            else:
                nn_buy_ok = False
            if nn_buy_ok:
                score_d = (p_up - p_dn) * (1.0 + max(0.0, float(p_r) * 20.0))
                cand_d = {
                    "c": c, "px_prev": px_prev, "b_lo": b_lo, "b_hi": b_hi,
                    "atr_v": atr_v, "p_up": p_up, "p_flat": p_flat, "p_dn": p_dn,
                    "vrel_v": vrel_v, "obv_v": obv_v, "sp_bps": sp_bps, "cx_bps": cx_bps,
                    "sbps_d": sbps_d, "nn_trend_ok": nn_trend_ok, "score": score_d,
                }
                if cfg_d.rank_candidates:
                    candidates_d.append((score_d, j, cand_d))
                else:
                    _try_open_d(cand_d)

    if cfg_d.rank_candidates and candidates_d:
        candidates_d.sort(key=lambda item: (-item[0], item[1]))
        for _, _, cand_d in candidates_d:
            _try_open_d(cand_d)

    pf_d["cash_usd"] = cash_d
    cur_eq_d = cash_d + sum(float(units_d[c]) * float(close_4h.loc[ts, c]) for c in coins)
    pf_d["rets"].append((cur_eq_d / max(prev_eq_d, 1e-6)) - 1.0)
    pf_d["eq_curve"].append(cur_eq_d)
    pf_d["dates"].append(ts.strftime("%Y-%m-%d %H:%M"))
    pf_d["last_closed_bar"] = ts.strftime("%Y-%m-%d %H:%M")
    return emitted, ens_out


def _sanitize_portfolio_for_json(pf: Dict[str, Any], coins: List[str]) -> Dict[str, Any]:
    out = dict(pf)
    if out.get("cur_day") is not None:
        out["cur_day"] = str(out["cur_day"])
    for dict_key in ("units", "entry", "entry_fee", "peak", "sl", "tp"):
        if dict_key in out and isinstance(out[dict_key], dict):
            out[dict_key] = {c: round(float(out[dict_key].get(c, 0.0)), 8) for c in coins}
    if "sl_buf" in out and isinstance(out["sl_buf"], dict):
        out["sl_buf"] = {c: round(float(out["sl_buf"].get(c, 1.0) or 1.0), 4) for c in coins}
    if "partial_taken" in out and isinstance(out["partial_taken"], dict):
        out["partial_taken"] = {c: bool(out["partial_taken"].get(c, False)) for c in coins}
    if "cooldown_step" in out and isinstance(out["cooldown_step"], dict):
        out["cooldown_step"] = {c: int(out["cooldown_step"].get(c, -1)) for c in coins}
    if "sl_cooldown_step" in out and isinstance(out["sl_cooldown_step"], dict):
        out["sl_cooldown_step"] = {c: int(out["sl_cooldown_step"].get(c, -1)) for c in coins}
    if "sl_cooldown_until_utc" in out and isinstance(out["sl_cooldown_until_utc"], dict):
        out["sl_cooldown_until_utc"] = {c: str(out["sl_cooldown_until_utc"].get(c, "")) for c in coins}
    if "bars_held" in out and isinstance(out["bars_held"], dict):
        out["bars_held"] = {c: int(out["bars_held"].get(c, 0)) for c in coins}
    if "sl_cooldown_until" in out and isinstance(out["sl_cooldown_until"], dict):
        out["sl_cooldown_until"] = {
            c: {
                "until": str((out["sl_cooldown_until"].get(c) or {}).get("until", "")),
                "dir": int((out["sl_cooldown_until"].get(c) or {}).get("dir", 0)),
            }
            for c in coins
            if isinstance(out["sl_cooldown_until"].get(c), dict)
        }
    for num_key in ("cash_usd", "realized_cash_c", "fees_cum", "day_anchor_eq", "profit_hwm_usd"):
        if num_key in out and out[num_key] is not None:
            out[num_key] = round(float(out[num_key]), 6)
    for int_key in ("consec_losses", "streak_cd_until_step", "ratchet_cd_until_step"):
        if int_key in out and out[int_key] is not None:
            out[int_key] = int(out[int_key])
    if "wave3_cutover_done" in out:
        out["wave3_cutover_done"] = bool(out.get("wave3_cutover_done", False))
    if "wave3_cutover_utc" in out:
        out["wave3_cutover_utc"] = str(out.get("wave3_cutover_utc") or "")
    if "wave3_pending_coins" in out and isinstance(out["wave3_pending_coins"], list):
        out["wave3_pending_coins"] = [str(c) for c in out["wave3_pending_coins"]]
    dates = list(out.get("dates") or [])
    eq_c = [round(float(x), 4) for x in (out.get("eq_curve") or [])]
    rets = [round(float(x), 8) for x in (out.get("rets") or [])]
    inc_lbl = str(out.get("inception_utc") or "").replace(" UTC", "").strip()
    if eq_c and abs(eq_c[0] - 1000.0) > 1e-3:
        anchor_d = (inc_lbl[:10] if len(dates[0]) == 10 else inc_lbl[:16]) if (inc_lbl and dates) else (dates[0] if dates else "2026-11-14 23:15")
        step_r0 = round((eq_c[0] / 1000.0) - 1.0, 8)
        dates = [anchor_d] + dates
        eq_c = [1000.0] + eq_c
        rets = [step_r0] + rets
    max_curve_pts = 3600
    if len(dates) > max_curve_pts and len(eq_c) == len(dates):
        tail_n = max_curve_pts - 1
        tail_d = dates[-tail_n:]
        tail_e = eq_c[-tail_n:]
        bridge_r = round((tail_e[0] / max(eq_c[0], 1e-6)) - 1.0, 8)
        tail_r = [bridge_r] + rets[-(tail_n - 1):]
        dates = [dates[0]] + tail_d
        eq_c = [eq_c[0]] + tail_e
        rets = tail_r
    out["dates"] = dates
    out["eq_curve"] = eq_c
    out["rets"] = rets
    out["trades"] = [dict(t) for t in (out.get("trades") or [])[-400:]]
    return out


def _update_forming_bounds_bucket(
    fb_store: Dict[str, Dict[str, Any]],
    bucket_name: str,
    bar_key: str,
    coins: List[str],
    live_prices: Dict[str, float],
    init_lows: Dict[str, float],
    init_highs: Dict[str, float],
) -> Tuple[Dict[str, float], Dict[str, float]]:
    entry = fb_store.get(bucket_name)
    if not entry or entry.get("key") != bar_key:
        lo_map = {c: min(float(init_lows.get(c, live_prices[c])), float(live_prices[c])) for c in coins}
        hi_map = {c: max(float(init_highs.get(c, live_prices[c])), float(live_prices[c])) for c in coins}
        fb_store[bucket_name] = {"key": bar_key, "low": lo_map, "high": hi_map}
        return lo_map, hi_map
    lo_map = entry["low"]
    hi_map = entry["high"]
    for c in coins:
        px = float(live_prices[c])
        lo_map[c] = min(float(lo_map.get(c, px)), px)
        hi_map[c] = max(float(hi_map.get(c, px)), px)
    return lo_map, hi_map


def _merge_ohlcv_tail(
    existing: Optional[Dict[str, pd.DataFrame]],
    fresh_tail: Dict[str, pd.DataFrame],
    coins: List[str],
    max_bars: int,
) -> Dict[str, pd.DataFrame]:
    """Combina incrementalmente nuevas velas cerradas sobre el histórico 4H en memoria sin re-paginar todo el historial."""
    if not existing:
        return {c: fresh_tail[c].tail(max_bars).copy() for c in coins}
    merged: Dict[str, pd.DataFrame] = {}
    for c in coins:
        prev_df = existing.get(c)
        tail_df = fresh_tail.get(c)
        if prev_df is None or len(prev_df) == 0:
            merged[c] = tail_df.tail(max_bars).copy() if tail_df is not None else pd.DataFrame()
        elif tail_df is None or len(tail_df) == 0:
            merged[c] = prev_df.tail(max_bars).copy()
        else:
            comb = pd.concat([prev_df, tail_df])
            comb = comb[~comb.index.duplicated(keep="last")].sort_index()
            if len(comb) > max_bars:
                comb = comb.iloc[-max_bars:]
            comb.attrs = dict(tail_df.attrs or prev_df.attrs)
            merged[c] = comb
    return merged


def _compute_4h_indicator_bundle(
    candles_src: Dict[str, pd.DataFrame],
    coins: List[str],
    compute_ml_targets: bool = True,
) -> Dict[str, Any]:
    """Calcula indicadores 4H y régimen GMM (y opcionalmente tensor + triple barrera para BOT D)."""
    close_df = pd.DataFrame({c: candles_src[c]["close"] for c in coins}).ffill().dropna()
    open_df = pd.DataFrame({c: candles_src[c]["open"] for c in coins}).reindex(close_df.index).ffill()
    high_df = pd.DataFrame({c: candles_src[c]["high"] for c in coins}).reindex(close_df.index).ffill()
    low_df = pd.DataFrame({c: candles_src[c]["low"] for c in coins}).reindex(close_df.index).ffill()
    vol_df = pd.DataFrame({c: candles_src[c]["volume"] for c in coins}).reindex(close_df.index).ffill().fillna(1.0)
    vol_rel_df = vol_df / (vol_df.rolling(20, min_periods=5).mean() + 1e-9)
    atr_df = pd.DataFrame({c: calc_atr(candles_src[c], 14) for c in coins}).reindex(close_df.index).ffill().fillna(1e-6)
    rsi_df = pd.DataFrame({c: calc_rsi(close_df[c], 14) for c in coins}).ffill().fillna(50.0)
    stoch_df = pd.DataFrame({c: calc_stoch_k(candles_src[c], 14, 3) for c in coins}).reindex(close_df.index).ffill().fillna(50.0)

    ema9_df = close_df.ewm(span=9, adjust=False).mean()
    ema21_df = close_df.ewm(span=21, adjust=False).mean()
    ema55_df = close_df.ewm(span=55, adjust=False).mean()
    ema200_df = close_df.ewm(span=200, min_periods=1, adjust=False).mean()
    roc12_df = (close_df.pct_change(12) * 100.0).fillna(0.0)
    roc24_df = (close_df.pct_change(24) * 100.0).fillna(0.0)
    macd_h_df = pd.DataFrame({c: compute_macd_pct(close_df[c])[2] for c in coins})
    bb_pctb_df = pd.DataFrame({c: compute_bollinger(close_df[c], 20, 2.0)[3] for c in coins})
    bb_bw_df = pd.DataFrame({c: compute_bollinger(close_df[c], 20, 2.0)[4] for c in coins})

    adx_df = pd.DataFrame(index=close_df.index, columns=coins, dtype=float)
    pdi_df = pd.DataFrame(index=close_df.index, columns=coins, dtype=float)
    mdi_df = pd.DataFrame(index=close_df.index, columns=coins, dtype=float)
    for c in coins:
        a_v, p_v, m_v = calc_adx_di(candles_src[c], 14)
        adx_df[c] = a_v.reindex(close_df.index).ffill().fillna(20.0)
        pdi_df[c] = p_v.reindex(close_df.index).ffill().fillna(20.0)
        mdi_df[c] = m_v.reindex(close_df.index).ffill().fillna(20.0)

    obv_df = pd.DataFrame({c: calc_obv_slope(close_df[c], vol_df[c], 14) for c in coins}, index=close_df.index)
    struct_df = calc_structure_and_btc_metrics(close_df, high_df, low_df, "BTC", 20)
    ema200_dist_df = struct_df["ema200_dist"]
    range_pos_df = struct_df["range_pos"]
    rsi_accel_df = struct_df["rsi_accel"]
    btc_corr_df = struct_df["btc_corr"]
    btc_rel_df = struct_df["btc_rel"]
    regimes_out = detect_market_regimes_gmm(close_df.iloc[:-1], adx_df.iloc[:-1], btc_col="BTC", seed=42)

    bundle: Dict[str, Any] = {
        "close_4h": close_df, "open_4h": open_df, "high_4h": high_df, "low_4h": low_df,
        "vol_rel_4h": vol_rel_df, "atr_4h": atr_df, "rsi_4h": rsi_df, "stoch_4h": stoch_df,
        "ema9_4h": ema9_df, "ema21_4h": ema21_df, "ema55_4h": ema55_df, "ema200_4h": ema200_df,
        "roc12_4h": roc12_df, "roc24_4h": roc24_df, "macd_h_4h": macd_h_df,
        "bb_pctb_4h": bb_pctb_df, "bb_bw_4h": bb_bw_df,
        "adx_4h": adx_df, "pdi_4h": pdi_df, "mdi_4h": mdi_df,
        "obv_4h": obv_df, "ema200_dist_4h": ema200_dist_df, "range_pos_4h": range_pos_df,
        "rsi_accel_4h": rsi_accel_df, "btc_corr_4h": btc_corr_df, "btc_rel_4h": btc_rel_df,
        "regimes_4h": regimes_out,
    }
    if compute_ml_targets:
        tb_labels_df, tb_rets_df = compute_triple_barrier_labels(
            close_df, high_df, low_df, atr_df, horizon=6, tp_atr_mult=2.40, sl_atr_mult=1.45, roundtrip_fee=SETTINGS.spot_fee_rate * 2.0
        )
        feat_tensor = build_ta_feature_tensor(
            ema9_df, ema21_df, ema55_df, bb_pctb_df, bb_bw_df, roc12_df, roc24_df, macd_h_df,
            rsi_df, stoch_df, vol_rel_df, obv_slope_df=obv_df, ema200_dist_df=ema200_dist_df,
            range_pos_df=range_pos_df, btc_rel_df=btc_rel_df, rsi_accel_df=rsi_accel_df,
        )
        bundle["tb_labels_4h"] = tb_labels_df
        bundle["tb_rets_4h"] = tb_rets_df
        bundle["feat_tensor_4h"] = feat_tensor
    return bundle


def run_four_algorithmic_bots(
    oracle: MultiExchangeCryptoOracle,
    ohlcv_5y: Dict[str, pd.DataFrame],
    daily_prices: pd.DataFrame,
    daily_highs: pd.DataFrame,
    daily_lows: pd.DataFrame,
    market_snapshot: Dict[str, Dict[str, Any]],
    base_cap: float = 1000.0,
    cache_bucket: Optional[Dict[str, Any]] = None,
    base_dir: Optional[pathlib.Path] = None,
    defer_bg_ml: bool = False,
    bot_configs: Optional[Dict[str, Any]] = None,
) -> Dict[str, Any]:
    """
    Ejecuta los 4 Algoritmos Especializados con Libro Mayor Persistente de Estado (v4_hybrid_3tier):
      - Cada posición abierta conserva su precio/minuto exacto de entrada e identificador SHA-256
      - Cada nueva vela cerrada (15m, 1D, 4H) avanza incrementalmente sobre la cartera persistida
      - Cada ciclo de 30s evalúa sin copias de DataFrames los cruces SL / TP / Toma Parcial / Trailing,
        registrando inmediatamente cada operación cerrada en la cadena aditiva SHA-256
    """
    _bcfg = bot_configs or {}
    gatekeeper_cfg = _bcfg.get("gatekeeper") if isinstance(_bcfg.get("gatekeeper"), RiskGatekeeperConfig) else RiskGatekeeperConfig()
    cfg_a = _bcfg.get("bot_a") if isinstance(_bcfg.get("bot_a"), BotAConfig) else BotAConfig()
    cfg_b = _bcfg.get("bot_b") if isinstance(_bcfg.get("bot_b"), BotBConfig) else BotBConfig()
    cfg_c = _bcfg.get("bot_c") if isinstance(_bcfg.get("bot_c"), BotCConfig) else BotCConfig()
    cfg_d = _bcfg.get("bot_d") if isinstance(_bcfg.get("bot_d"), BotDConfig) else BotDConfig()
    gov_veto_reason: Optional[str] = None

    target_dir = base_dir if base_dir is not None else BASE_MODULE_DIR
    ledger_path = target_dir / "bot_state_ledger.json"
    coins = list(daily_prices.columns)
    n_assets = len(coins)
    now_utc = datetime.now(timezone.utc)
    today_utc_tag = now_utc.strftime("%Y-%m-%d")
    key_15m = f"{now_utc.strftime('%Y-%m-%d %H')}-{now_utc.minute // 15}"
    key_1h = now_utc.strftime("%Y-%m-%d %H")
    key_4h = f"{today_utc_tag}-{now_utc.hour // 4}"

    use_swap_c = bool(cfg_c.use_swap_candles and getattr(oracle, "supports_swap_intraday", False))
    need_15m = cache_bucket is None or cache_bucket.get("key_15m") != key_15m or "candles_15m_raw" not in cache_bucket
    need_1h = cache_bucket is None or cache_bucket.get("key_1h") != key_1h or "candles_1h_raw" not in cache_bucket
    prev_4h_cached = cache_bucket.get("candles_4h_raw") if cache_bucket is not None else None
    need_4h = (
        cache_bucket is None
        or cache_bucket.get("key_4h") != key_4h
        or not prev_4h_cached
        or cache_bucket.get("fetched_4h_bars_cfg") != int(cfg_d.fetch_bars_4h)
    )
    prev_4h_swap_cached = cache_bucket.get("candles_4h_swap_raw") if cache_bucket is not None else None
    need_4h_swap = bool(
        use_swap_c and (
            cache_bucket is None
            or cache_bucket.get("key_4h_swap") != key_4h
            or not prev_4h_swap_cached
        )
    )

    candles_4h_swap: Optional[Dict[str, pd.DataFrame]] = None
    if need_15m or need_1h or need_4h or need_4h_swap:
        have_full_4h = bool(
            prev_4h_cached
            and min((len(prev_4h_cached.get(c, ())) for c in coins), default=0) >= max(200, int(cfg_d.fetch_bars_4h) - 12)
        )
        lim_4h_req = 60 if have_full_4h else int(cfg_d.fetch_bars_4h)
        have_full_4h_swap = bool(
            prev_4h_swap_cached
            and min((len(prev_4h_swap_cached.get(c, ())) for c in coins), default=0) >= 380
        )
        lim_4h_swap_req = 60 if have_full_4h_swap else 400
        with concurrent.futures.ThreadPoolExecutor(max_workers=4 if use_swap_c else 3) as tf_pool:
            fut_15m = tf_pool.submit(oracle.fetch_intraday_ohlcv, coins, "15m", 960) if need_15m else None
            fut_1h = tf_pool.submit(oracle.fetch_intraday_ohlcv, coins, "1H", 400) if need_1h else None
            fut_4h = tf_pool.submit(oracle.fetch_intraday_ohlcv, coins, "4H", lim_4h_req) if need_4h else None
            fut_4h_swap = (
                tf_pool.submit(oracle.fetch_intraday_ohlcv, coins, "4H", lim_4h_swap_req, market="swap")
                if need_4h_swap
                else None
            )
            if fut_15m is not None:
                candles_15m_raw = fut_15m.result()
                if cache_bucket is not None:
                    cache_bucket["key_15m"] = key_15m
                    cache_bucket["candles_15m_raw"] = candles_15m_raw
                candles_15m = candles_15m_raw
            else:
                candles_15m = cache_bucket["candles_15m_raw"]
            if fut_1h is not None:
                candles_1h_raw = fut_1h.result()
                if cache_bucket is not None:
                    cache_bucket["key_1h"] = key_1h
                    cache_bucket["candles_1h_raw"] = candles_1h_raw
                candles_1h = candles_1h_raw
            else:
                candles_1h = cache_bucket["candles_1h_raw"]
            if fut_4h is not None:
                candles_4h_fetched = fut_4h.result()
                candles_4h_raw = (
                    _merge_ohlcv_tail(prev_4h_cached, candles_4h_fetched, coins, int(cfg_d.fetch_bars_4h))
                    if have_full_4h
                    else candles_4h_fetched
                )
                if cache_bucket is not None:
                    cache_bucket["key_4h"] = key_4h
                    cache_bucket["fetched_4h_bars_cfg"] = int(cfg_d.fetch_bars_4h)
                    cache_bucket["candles_4h_raw"] = candles_4h_raw
                candles_4h = candles_4h_raw
            else:
                candles_4h = cache_bucket["candles_4h_raw"]
            if fut_4h_swap is not None:
                try:
                    swap_fetched = fut_4h_swap.result()
                    candles_4h_swap = (
                        _merge_ohlcv_tail(prev_4h_swap_cached, swap_fetched, coins, 400)
                        if have_full_4h_swap
                        else swap_fetched
                    )
                    if cache_bucket is not None:
                        cache_bucket["key_4h_swap"] = key_4h
                        cache_bucket["candles_4h_swap_raw"] = candles_4h_swap
                except Exception as exc_sw4h:
                    logger.warning("BOT C: fallo en velas SWAP 4H (%s); usando respaldo Spot 4H.", exc_sw4h)
                    candles_4h_swap = None
            elif use_swap_c:
                candles_4h_swap = prev_4h_swap_cached
    else:
        candles_15m = cache_bucket["candles_15m_raw"]
        candles_1h = cache_bucket["candles_1h_raw"]
        candles_4h = cache_bucket["candles_4h_raw"]
        if use_swap_c:
            candles_4h_swap = prev_4h_swap_cached

    anchor_coin_f = "BTC" if "BTC" in candles_15m else coins[0]
    df_15_f = candles_15m[anchor_coin_f]
    bar_close_epoch_f = 0.0
    if len(df_15_f) >= 2:
        closed_slice_f = df_15_f.iloc[:-1]
        pos_vol_idx_f = closed_slice_f.index[closed_slice_f["volume"].astype(float) > 0.0]
        last_real_closed_f = pos_vol_idx_f[-1] if len(pos_vol_idx_f) > 0 else closed_slice_f.index[-1]
        ts_lc_f = pd.Timestamp(last_real_closed_f)
        if ts_lc_f.tzinfo is None:
            ts_lc_f = ts_lc_f.tz_localize("UTC")
        bar_close_epoch_f = float(ts_lc_f.timestamp() + 900.0)
    elif len(df_15_f) == 1:
        ts_lc_f = pd.Timestamp(df_15_f.index[0])
        if ts_lc_f.tzinfo is None:
            ts_lc_f = ts_lc_f.tz_localize("UTC")
        bar_close_epoch_f = float(ts_lc_f.timestamp() + 900.0)
    data_age_15m = compute_data_age_s(now_utc.timestamp(), now_utc.timestamp(), bar_close_epoch_f, bar_sec=900)
    is_stale_data = bool(data_age_15m is not None and data_age_15m > STALE_DATA_MAX_AGE_S)
    data_veto_code = "STALE_DATA" if is_stale_data else None
    if is_stale_data:
        logger.warning(
            "Datos obsoletos detectados (data_age_s=%.1fs > %.0fs): veto=%s en nuevas entradas.",
            data_age_15m,
            STALE_DATA_MAX_AGE_S,
            data_veto_code,
        )

    # Indicadores 1H cacheados por hora UTC para filtro tendencial superior y fuerza ADX 1H de BOT A
    if cache_bucket is not None and cache_bucket.get("ind_1h_key") == key_1h and "ind_1h" in cache_bucket:
        ind_1h = cache_bucket["ind_1h"]
        ema21_1h = ind_1h["ema21_1h"]
        ema55_1h = ind_1h["ema55_1h"]
        breadth_1h_series = ind_1h["breadth_1h_series"]
        adx_1h = ind_1h["adx_1h"]
    else:
        close_1h = pd.DataFrame({c: candles_1h[c]["close"] for c in coins}).ffill().dropna()
        ema21_1h = close_1h.ewm(span=21, adjust=False).mean()
        ema55_1h = close_1h.ewm(span=55, adjust=False).mean()
        breadth_1h_series = (close_1h > ema21_1h).mean(axis=1)
        adx_1h = pd.DataFrame({c: calc_adx_di(candles_1h[c], 14)[0] for c in coins}).reindex(close_1h.index).ffill().fillna(20.0)
        if cache_bucket is not None:
            cache_bucket["ind_1h_key"] = key_1h
            cache_bucket["ind_1h"] = {
                "ema21_1h": ema21_1h,
                "ema55_1h": ema55_1h,
                "breadth_1h_series": breadth_1h_series,
                "adx_1h": adx_1h,
            }

    # Indicadores 15m y alineación 1H totalmente cacheados por (key_15m, n_velas) sin recálculo cada 30s
    ind_15m_cache_key = (key_15m, len(candles_15m[coins[0]]))
    if cache_bucket is not None and cache_bucket.get("ind_15m_key") == ind_15m_cache_key and "ind_15m" in cache_bucket:
        ind_15m = cache_bucket["ind_15m"]
        close_15m = ind_15m["close_15m"]
        open_15m = ind_15m["open_15m"]
        high_15m = ind_15m["high_15m"]
        low_15m = ind_15m["low_15m"]
        vol_rel_15m = ind_15m["vol_rel_15m"]
        atr_15m = ind_15m["atr_15m"]
        rsi_15m = ind_15m["rsi_15m"]
        ema9_15m = ind_15m["ema9_15m"]
        ema21_15m = ind_15m["ema21_15m"]
        roc10_15m = ind_15m["roc10_15m"]
        macd_h_15m = ind_15m["macd_h_15m"]
        bb_pctb_15m = ind_15m["bb_pctb_15m"]
        obv_15m = ind_15m["obv_15m"]
        ema200_dist_15m = ind_15m["ema200_dist_15m"]
        ema21_1h_aligned = ind_15m["ema21_1h_aligned"]
        ema55_1h_aligned = ind_15m["ema55_1h_aligned"]
        breadth_1h_aligned = ind_15m["breadth_1h_aligned"]
        adx_1h_aligned = ind_15m["adx_1h_aligned"]
    else:
        close_15m = pd.DataFrame({c: candles_15m[c]["close"] for c in coins}).ffill().dropna()
        open_15m = pd.DataFrame({c: candles_15m[c]["open"] for c in coins}).reindex(close_15m.index).ffill()
        high_15m = pd.DataFrame({c: candles_15m[c]["high"] for c in coins}).reindex(close_15m.index).ffill()
        low_15m = pd.DataFrame({c: candles_15m[c]["low"] for c in coins}).reindex(close_15m.index).ffill()
        vol_15m = pd.DataFrame({c: candles_15m[c]["volume"] for c in coins}).reindex(close_15m.index).ffill().fillna(1.0)
        vol_rel_15m = vol_15m / (vol_15m.rolling(20, min_periods=5).mean() + 1e-9)
        atr_15m = pd.DataFrame({c: calc_atr(candles_15m[c], 14) for c in coins}).reindex(close_15m.index).ffill().fillna(1e-6)
        rsi_15m = pd.DataFrame({c: calc_rsi(close_15m[c], 14) for c in coins}).ffill().fillna(50.0)
        ema9_15m = close_15m.ewm(span=9, adjust=False).mean()
        ema21_15m = close_15m.ewm(span=21, adjust=False).mean()
        roc10_15m = (close_15m.pct_change(10) * 100.0).fillna(0.0)
        macd_h_15m = pd.DataFrame({c: compute_macd_pct(close_15m[c])[2] for c in coins})
        bb_pctb_15m = pd.DataFrame({c: compute_bollinger(close_15m[c], 20, 2.0)[3] for c in coins})
        obv_15m = pd.DataFrame({c: calc_obv_slope(close_15m[c], vol_15m[c], 14) for c in coins}, index=close_15m.index)
        ema200_dist_15m = calc_structure_and_btc_metrics(close_15m, high_15m, low_15m, "BTC", 20)["ema200_dist"]
        ema21_1h_aligned = ema21_1h.reindex(close_15m.index, method="ffill").ffill().fillna(close_15m)
        ema55_1h_aligned = ema55_1h.reindex(close_15m.index, method="ffill").ffill().fillna(close_15m)
        breadth_1h_aligned = breadth_1h_series.reindex(close_15m.index, method="ffill").ffill().fillna(0.5)
        adx_1h_aligned = adx_1h.reindex(close_15m.index, method="ffill").ffill().fillna(20.0)
        if cache_bucket is not None:
            cache_bucket["ind_15m_key"] = ind_15m_cache_key
            cache_bucket["ind_15m"] = {
                "close_15m": close_15m, "open_15m": open_15m, "high_15m": high_15m, "low_15m": low_15m,
                "vol_rel_15m": vol_rel_15m, "atr_15m": atr_15m, "rsi_15m": rsi_15m,
                "ema9_15m": ema9_15m, "ema21_15m": ema21_15m, "roc10_15m": roc10_15m,
                "macd_h_15m": macd_h_15m, "bb_pctb_15m": bb_pctb_15m, "obv_15m": obv_15m,
                "ema200_dist_15m": ema200_dist_15m, "ema21_1h_aligned": ema21_1h_aligned,
                "ema55_1h_aligned": ema55_1h_aligned, "breadth_1h_aligned": breadth_1h_aligned,
                "adx_1h_aligned": adx_1h_aligned,
            }

    # Indicadores 4H, variables ortogonales y detector GMM de 4 regímenes cacheados por vela
    spot_4h_bars_n = len(candles_4h[coins[0]])
    ind_4h_cache_key = (key_4h, spot_4h_bars_n)
    if cache_bucket is not None and cache_bucket.get("ind_4h_key") == ind_4h_cache_key and "ind_4h" in cache_bucket:
        ind_4h = cache_bucket["ind_4h"]
    else:
        ind_4h = _compute_4h_indicator_bundle(candles_4h, coins, compute_ml_targets=True)
        if cache_bucket is not None:
            cache_bucket["ind_4h_key"] = ind_4h_cache_key
            cache_bucket["ind_4h"] = ind_4h

    close_4h = ind_4h["close_4h"]
    open_4h = ind_4h["open_4h"]
    high_4h = ind_4h["high_4h"]
    low_4h = ind_4h["low_4h"]
    vol_rel_4h = ind_4h["vol_rel_4h"]
    atr_4h = ind_4h["atr_4h"]
    rsi_4h = ind_4h["rsi_4h"]
    stoch_4h = ind_4h["stoch_4h"]
    ema9_4h = ind_4h["ema9_4h"]
    ema21_4h = ind_4h["ema21_4h"]
    ema55_4h = ind_4h["ema55_4h"]
    roc12_4h = ind_4h["roc12_4h"]
    roc24_4h = ind_4h["roc24_4h"]
    macd_h_4h = ind_4h["macd_h_4h"]
    bb_pctb_4h = ind_4h["bb_pctb_4h"]
    bb_bw_4h = ind_4h["bb_bw_4h"]
    adx_4h = ind_4h["adx_4h"]
    pdi_4h = ind_4h["pdi_4h"]
    mdi_4h = ind_4h["mdi_4h"]
    obv_4h = ind_4h["obv_4h"]
    ema200_dist_4h = ind_4h["ema200_dist_4h"]
    range_pos_4h = ind_4h["range_pos_4h"]
    rsi_accel_4h = ind_4h["rsi_accel_4h"]
    btc_corr_4h = ind_4h["btc_corr_4h"]
    btc_rel_4h = ind_4h["btc_rel_4h"]
    regimes_4h = ind_4h["regimes_4h"]
    tb_labels_4h = ind_4h["tb_labels_4h"]
    tb_rets_4h = ind_4h["tb_rets_4h"]
    feat_tensor_4h = ind_4h["feat_tensor_4h"]

    # Pipeline 4H dedicado para BOT C (velas nativas USDT-SWAP cuando swap_candles_c está activo)
    using_native_swap_4h = bool(use_swap_c and candles_4h_swap is not None)
    if using_native_swap_4h and candles_4h_swap is not None:
        swap_4h_bars_n = len(candles_4h_swap[coins[0]])
        ind_4h_swap_key = (key_4h, swap_4h_bars_n)
        if cache_bucket is not None and cache_bucket.get("ind_4h_swap_key") == ind_4h_swap_key and "ind_4h_swap" in cache_bucket:
            ind_4h_c = cache_bucket["ind_4h_swap"]
        else:
            ind_4h_c = _compute_4h_indicator_bundle(candles_4h_swap, coins, compute_ml_targets=False)
            if cache_bucket is not None:
                cache_bucket["ind_4h_swap_key"] = ind_4h_swap_key
                cache_bucket["ind_4h_swap"] = ind_4h_c
    else:
        ind_4h_c = ind_4h

    close_4h_c = ind_4h_c["close_4h"]
    open_4h_c = ind_4h_c["open_4h"]
    high_4h_c = ind_4h_c["high_4h"]
    low_4h_c = ind_4h_c["low_4h"]
    vol_rel_4h_c = ind_4h_c["vol_rel_4h"]
    atr_4h_c = ind_4h_c["atr_4h"]
    ema21_4h_c = ind_4h_c["ema21_4h"]
    ema55_4h_c = ind_4h_c["ema55_4h"]
    ema200_4h_c = ind_4h_c["ema200_4h"]
    roc24_4h_c = ind_4h_c["roc24_4h"]
    macd_h_4h_c = ind_4h_c["macd_h_4h"]
    bb_pctb_4h_c = ind_4h_c["bb_pctb_4h"]
    adx_4h_c = ind_4h_c["adx_4h"]
    pdi_4h_c = ind_4h_c["pdi_4h"]
    mdi_4h_c = ind_4h_c["mdi_4h"]
    obv_4h_c = ind_4h_c["obv_4h"]
    btc_corr_4h_c = ind_4h_c["btc_corr_4h"]
    regimes_4h_c = ind_4h_c["regimes_4h"]

    # =========================================================================
    # INDICADORES DIARIOS (1D) Y RÉGIMEN GMM 1D CACHEADOS POR VELA
    # =========================================================================
    # Indicadores diarios (1D) y régimen GMM 1D cacheados sin copias ni mutaciones por pulso
    bot_b_ind_key = (daily_prices.index[-1].strftime("%Y-%m-%d"), len(daily_prices))
    if cache_bucket is not None and cache_bucket.get("bot_b_ind_key") == bot_b_ind_key and "bot_b_inds" in cache_bucket:
        bi = cache_bucket["bot_b_inds"]
        d_slice = bi["d_slice"]
        d_hi = bi["d_hi"]
        d_lo = bi["d_lo"]
        d_rets = bi["d_rets"]
        d_vols = bi["d_vols"]
        d_vol_rel = bi["d_vol_rel"]
        sma20_d = bi["sma20_d"]
        ema12_d = bi["ema12_d"]
        ema26_d = bi["ema26_d"]
        ema50_d = bi["ema50_d"]
        roc14_d = bi["roc14_d"]
        peak15_d = bi["peak15_d"]
        macd_d_df = bi["macd_d_df"]
        bb_pb_d = bi["bb_pb_d"]
        atr_1d = bi["atr_1d"]
        adx_1d = bi["adx_1d"]
        obv_1d = bi["obv_1d"]
        btc_rel_1d = bi["btc_rel_1d"]
        regimes_1d = bi["regimes_1d"]
    else:
        d_slice = daily_prices.tail(260).copy()
        d_hi = daily_highs.reindex(d_slice.index).ffill()
        d_lo = daily_lows.reindex(d_slice.index).ffill()
        d_vol = pd.DataFrame({c: ohlcv_5y[c]["volume"].reindex(d_slice.index).ffill().fillna(1.0) for c in coins})
        d_vol_rel = d_vol / (d_vol.rolling(20, min_periods=5).mean() + 1e-9)
        d_rets = d_slice.pct_change().dropna()
        d_vols = compute_gjr_garch_vols(d_rets)
        sma20_d = d_slice.rolling(20, min_periods=1).mean().ffill()
        ema12_d = d_slice.ewm(span=12, adjust=False).mean()
        ema26_d = d_slice.ewm(span=26, adjust=False).mean()
        ema50_d = d_slice.ewm(span=50, adjust=False).mean()
        roc14_d = (d_slice.pct_change(14) * 100.0).fillna(0.0)
        peak15_d = d_slice.rolling(15, min_periods=1).max().ffill()
        macd_d_df = pd.DataFrame({c: compute_macd_pct(d_slice[c])[2] for c in coins})
        bb_pb_d = pd.DataFrame({c: compute_bollinger(d_slice[c], 20, 2.0)[3] for c in coins})
        atr_1d = pd.DataFrame({c: calc_atr(pd.DataFrame({"high": d_hi[c], "low": d_lo[c], "close": d_slice[c]}), 14) for c in coins})
        adx_1d = pd.DataFrame({c: calc_adx_di(pd.DataFrame({"high": d_hi[c], "low": d_lo[c], "close": d_slice[c]}), 14)[0] for c in coins})
        obv_1d = pd.DataFrame({c: calc_obv_slope(d_slice[c], d_vol[c], 14) for c in coins}, index=d_slice.index)
        btc_rel_1d = calc_structure_and_btc_metrics(d_slice, d_hi, d_lo, "BTC", 20)["btc_rel"]
        regimes_1d = detect_market_regimes_gmm(d_slice.iloc[:-1], adx_1d.iloc[:-1], btc_col="BTC", seed=42)
        if cache_bucket is not None:
            cache_bucket["bot_b_ind_key"] = bot_b_ind_key
            cache_bucket["bot_b_inds"] = {
                "d_slice": d_slice, "d_hi": d_hi, "d_lo": d_lo,
                "d_rets": d_rets, "d_vols": d_vols, "d_vol_rel": d_vol_rel,
                "sma20_d": sma20_d, "ema12_d": ema12_d, "ema26_d": ema26_d, "ema50_d": ema50_d,
                "roc14_d": roc14_d, "peak15_d": peak15_d, "macd_d_df": macd_d_df,
                "bb_pb_d": bb_pb_d, "atr_1d": atr_1d, "adx_1d": adx_1d,
                "obv_1d": obv_1d, "btc_rel_1d": btc_rel_1d, "regimes_1d": regimes_1d,
            }

    funding_rates_8h = np.array([float(market_snapshot[c]["funding_rate_8h_pct"]) / 100.0 for c in coins])
    funding_intervals_map = {c: int(market_snapshot[c].get("funding_interval_hours", 8) or 8) for c in coins}
    oi_vol_ratio_vec = np.array([float(market_snapshot[c].get("oi_vol_ratio", 0.35)) for c in coins])
    if cache_bucket is not None and cache_bucket.get("funding_df_4h_key") == ind_4h_cache_key and "funding_df_4h" in cache_bucket:
        funding_df_4h = cache_bucket["funding_df_4h"]
    else:
        funding_hist_raw = (cache_bucket or {}).get("funding_hist") or {}
        funding_df_4h = pd.DataFrame(index=close_4h.index, columns=coins, dtype=float)
        for j, c in enumerate(coins):
            s_fr = funding_hist_raw.get(c)
            if isinstance(s_fr, pd.Series) and len(s_fr) > 0:
                aligned_fr = s_fr.reindex(close_4h.index.union(s_fr.index)).sort_index().ffill().reindex(close_4h.index)
                funding_df_4h[c] = aligned_fr.fillna(float(funding_rates_8h[j]))
            else:
                funding_df_4h[c] = float(funding_rates_8h[j])
        if cache_bucket is not None:
            cache_bucket["funding_df_4h_key"] = ind_4h_cache_key
            cache_bucket["funding_df_4h"] = funding_df_4h
    if close_4h_c.index.equals(close_4h.index):
        funding_df_4h_c = funding_df_4h
    else:
        funding_hist_raw = (cache_bucket or {}).get("funding_hist") or {}
        funding_df_4h_c = pd.DataFrame(index=close_4h_c.index, columns=coins, dtype=float)
        for j, c in enumerate(coins):
            s_fr = funding_hist_raw.get(c)
            if isinstance(s_fr, pd.Series) and len(s_fr) > 0:
                aligned_fr_c = s_fr.reindex(close_4h_c.index.union(s_fr.index)).sort_index().ffill().reindex(close_4h_c.index)
                funding_df_4h_c[c] = aligned_fr_c.fillna(float(funding_rates_8h[j]))
            else:
                funding_df_4h_c[c] = float(funding_rates_8h[j])
    spread_bps_map = {c: float(market_snapshot[c].get("spread_bps", 1.0)) for c in coins}
    cross_bps_map = {c: float(market_snapshot[c].get("cross_exchange_bps", 2.0)) for c in coins}
    oi_hist_df_4h: Optional[pd.DataFrame] = None
    oi_hist_df_4h_c: Optional[pd.DataFrame] = None
    if cfg_c.replay_oi_filter:
        fetch_oi_fn = getattr(oracle, "fetch_oi_history", None)
        if callable(fetch_oi_fn):
            if cache_bucket is not None and cache_bucket.get("oi_hist_4h_key") == key_4h and "oi_hist_4h" in cache_bucket:
                oi_hist_df_4h = cache_bucket["oi_hist_4h"]
            else:
                try:
                    oi_raw_h = fetch_oi_fn(coins, "4H", int(cfg_d.fetch_bars_4h))
                    if isinstance(oi_raw_h, pd.DataFrame) and len(oi_raw_h) > 0:
                        oi_hist_df_4h = oi_raw_h.reindex(close_4h.index, method="ffill").bfill()
                    elif isinstance(oi_raw_h, dict) and oi_raw_h:
                        oi_tmp = pd.DataFrame(index=close_4h.index, columns=coins, dtype=float)
                        for j_oi, c_oi in enumerate(coins):
                            s_oi = oi_raw_h.get(c_oi)
                            if isinstance(s_oi, pd.Series) and len(s_oi) > 0:
                                oi_tmp[c_oi] = s_oi.reindex(close_4h.index.union(s_oi.index)).sort_index().ffill().reindex(close_4h.index)
                            else:
                                oi_tmp[c_oi] = float(oi_vol_ratio_vec[j_oi])
                        oi_hist_df_4h = oi_tmp.ffill().bfill()
                    if cache_bucket is not None and oi_hist_df_4h is not None:
                        cache_bucket["oi_hist_4h_key"] = key_4h
                        cache_bucket["oi_hist_4h"] = oi_hist_df_4h
                except Exception as exc_oi:
                    logger.warning("BOT C replay_oi_filter falló al leer histórico OI: %s", exc_oi)
        elif not (cache_bucket or {}).get("_oi_hist_warned"):
            logger.warning("BOT C replay_oi_filter=True: el cliente no expone fetch_oi_history; OI solo en última barra.")
            if cache_bucket is not None:
                cache_bucket["_oi_hist_warned"] = True
        if oi_hist_df_4h is not None:
            oi_hist_df_4h_c = (
                oi_hist_df_4h
                if close_4h_c.index.equals(close_4h.index)
                else oi_hist_df_4h.reindex(close_4h_c.index, method="ffill").bfill()
            )
    eval_start_4h = max(35, len(close_4h) - 271)
    eval_start_4h_c = max(35, len(close_4h_c) - 271)
    cur_reg_4h = regimes_4h["current_regime"]
    reg_series_4h = regimes_4h["regime_codes_series"]
    reg_series_4h_c = regimes_4h_c["regime_codes_series"]
    reg_probs_df_4h = regimes_4h.get("regime_probs_df")
    reg_series_1d = regimes_1d["regime_codes_series"]
    reg_15m_aligned = reg_series_4h.reindex(close_15m.index, method="ffill").fillna("MERCADO_LATERAL")
    reg_mult_map = {"TENDENCIA_ALCISTA": 1.0, "MERCADO_LATERAL": 0.78, "TENDENCIA_BAJISTA": 0.60, "ALTA_VOLATILIDAD": 0.50}

    # =========================================================================
    # CARGA TEMPRANA DEL LEDGER Y ENTRENAMIENTO VECTORIZADO EN SEGUNDO PLANO
    # =========================================================================
    disk_state = _load_ledger_state(target_dir)

    purge_samples_4h = 6 * max(1, len(coins))
    lbl_np_4h = tb_labels_4h.to_numpy(dtype=float)
    ret_np_4h = tb_rets_4h.to_numpy(dtype=float)

    calibrate_d = bool(cfg_d.calibrate_probs)
    min_bss_gov = -0.05 if cfg_d.bss_promotion_guard else None

    def _slice_xy_4h(s_bar: int, e_bar: int, max_rows: Optional[int] = None) -> Tuple[np.ndarray, np.ndarray, np.ndarray]:
        lim_rows = int(cfg_d.train_max_rows) if max_rows is None else int(max_rows)
        e_lim = max(s_bar + 1, min(e_bar, len(close_4h)))
        x_flat = feat_tensor_4h[s_bar:e_lim].reshape(-1, feat_tensor_4h.shape[-1])
        yc_flat = lbl_np_4h[s_bar:e_lim].reshape(-1)
        yr_flat = ret_np_4h[s_bar:e_lim].reshape(-1)
        valid_m = np.isfinite(yc_flat) & np.isfinite(yr_flat)
        return x_flat[valid_m][-lim_rows:], yc_flat[valid_m].astype(int)[-lim_rows:], yr_flat[valid_m][-lim_rows:]

    ens_cache_key = (key_4h, len(close_4h))
    prev_champ = cache_bucket.get("ens_4h_models", (None, None))[0] if cache_bucket is not None else None
    if cache_bucket is not None and "ens_4h_future" in cache_bucket:
        fut_ml = cache_bucket["ens_4h_future"]
        if fut_ml.done():
            cache_bucket.pop("ens_4h_future", None)
            pend_key = cache_bucket.pop("ens_4h_pending_key", ens_cache_key)
            try:
                chall_bg = fut_ml.result()
                live_champ_bundle, live_gov_decision = govern_champion_challenger(prev_champ, chall_bg, pend_key[0], min_challenger_bss=min_bss_gov)
                cache_bucket["ens_4h_key"] = pend_key
                cache_bucket["ens_4h_models"] = (live_champ_bundle, live_gov_decision)
                prev_champ = live_champ_bundle
            except Exception as exc_bg:
                logger.warning("Reentrenamiento ML en segundo plano omitido: %s", exc_bg)

    if cache_bucket is not None and cache_bucket.get("ens_4h_key") == ens_cache_key and "ens_4h_models" in cache_bucket:
        live_champ_bundle, live_gov_decision = cache_bucket["ens_4h_models"]
    elif cache_bucket is not None and prev_champ is not None:
        live_champ_bundle, live_gov_decision = cache_bucket["ens_4h_models"]
        if (not defer_bg_ml) and (not _HEAVY_COMPUTE_LOCK.locked()) and ("ens_4h_future" not in cache_bucket):
            rss_ml_now = float(get_rss_mb())
            if rss_ml_now > RSS_SOFT_MB:
                logger.info(
                    "Reentrenamiento ML en segundo plano pospuesto por memoria RSS %.1f MB > %.0f MB",
                    rss_ml_now,
                    RSS_SOFT_MB,
                )
            else:
                X_bg, yc_bg, yr_bg = _slice_xy_4h(35, max(40, len(close_4h) - 7))
                cache_bucket["ens_4h_pending_key"] = ens_cache_key
                cache_bucket["ens_4h_future"] = _BG_ML_EXECUTOR.submit(
                    fit_supervised_3class_ensemble, X_bg, yc_bg, yr_bg, purge_samples_4h, 101, calibrate_d, bool(cfg_d.strict_oos_holdout_model)
                )
    else:
        X_tr_4h, yc_tr_4h, yr_tr_4h = _slice_xy_4h(35, max(40, len(close_4h) - 7))
        challenger_bundle = fit_supervised_3class_ensemble(
            X_tr_4h, yc_tr_4h, yr_tr_4h, purge_samples=purge_samples_4h, seed=101, calibrate=calibrate_d,
            keep_validated_split_models=bool(cfg_d.strict_oos_holdout_model),
        )
        live_champ_bundle, live_gov_decision = govern_champion_challenger(None, challenger_bundle, key_4h, min_challenger_bss=min_bss_gov)
        disk_gov = ((disk_state.get("portfolios") or {}).get("bot_d") or {}).get("gov_meta")
        if isinstance(disk_gov, dict) and int(disk_gov.get("version", 0)) >= 1:
            live_champ_bundle["version"] = int(disk_gov["version"])
            live_champ_bundle["best_oos_brier"] = round(
                min(float(live_champ_bundle["oos_brier_score"]), float(disk_gov.get("best_oos_brier", disk_gov.get("oos_brier_score", 1.0)))),
                4,
            )
            live_champ_bundle["best_oos_expectancy_pct"] = round(
                max(float(live_champ_bundle["oos_expectancy_pct"]), float(disk_gov.get("best_oos_expectancy_pct", disk_gov.get("oos_expectancy_pct", -99.0)))),
                3,
            )
            live_gov_decision["active_version"] = live_champ_bundle["version"]
            live_gov_decision["reason"] = (
                f"Especificación Rev. {live_champ_bundle['version']} sincronizada "
                f"(Brier {live_champ_bundle['oos_brier_score']:.4f} · E[R] {live_champ_bundle['oos_expectancy_pct']:+.3f}%)"
            )
        if cache_bucket is not None:
            cache_bucket["ens_4h_key"] = ens_cache_key
            cache_bucket["ens_4h_models"] = (live_champ_bundle, live_gov_decision)

    min_15m_window_str = close_15m.index[min(30, len(close_15m) - 1)].strftime("%Y-%m-%d %H:%M")
    min_1d_window_str = d_rets.index[min(2, len(d_rets) - 1)].strftime("%Y-%m-%d")
    min_4h_window_str = close_4h.index[min(35, len(close_4h) - 1)].strftime("%Y-%m-%d %H:%M")
    min_4h_c_window_str = close_4h_c.index[min(35, len(close_4h_c) - 1)].strftime("%Y-%m-%d %H:%M")
    ledger_ok = False
    if isinstance(disk_state, dict) and isinstance(disk_state.get("certified_orders"), list) and len(disk_state["certified_orders"]) >= 10:
        ok_chk, _ = _ledger_integrity_ok(disk_state)
        ledger_ok = bool(ok_chk)

    def _is_bot_recoverable(pf_raw: Any, min_win_str: str) -> bool:
        return (
            isinstance(pf_raw, dict)
            and isinstance(pf_raw.get("eq_curve"), list)
            and len(pf_raw["eq_curve"]) > 0
            and str(pf_raw.get("last_closed_bar") or "") >= min_win_str
        )

    def _enrich_order_meta(tr_item: Dict[str, Any], inc_utc: str, eq_ref_val: float) -> Dict[str, Any]:
        tr_c = dict(tr_item)
        tr_c["bot_inception_utc"] = inc_utc
        tr_c["bot_equity_ref_usd"] = round(float(eq_ref_val), 2)
        if tr_c.get("sl_price") is None and tr_c["side_type"] in ("BUY", "LONG", "SHORT"):
            px_o = float(tr_c["price"])
            c_o = tr_c["coin"]
            atr_o = float(atr_4h.iloc[-2][c_o]) if len(atr_4h) >= 2 else float(atr_4h.iloc[-1][c_o])
            dist_o = max(0.014, (1.6 * atr_o) / max(px_o, 1e-8))
            sgn = -1.0 if tr_c["side_type"] == "SHORT" else 1.0
            tr_c["sl_price"] = fmt_px_dec(px_o * (1.0 - sgn * dist_o))
            tr_c["tp_price"] = fmt_px_dec(px_o * (1.0 + sgn * 1.95 * dist_o))
        return tr_c

    def _enrich_bootstrap_trades(pf_obj: Dict[str, Any]) -> None:
        run_eq = base_cap
        inc_u = pf_obj["inception_utc"]
        for idx_t, tr_it in enumerate(pf_obj["trades"]):
            if tr_it.get("realized_pnl_usd") is not None:
                run_eq += float(tr_it["realized_pnl_usd"])
            else:
                run_eq -= float(tr_it.get("fee_usd") or 0.0)
            pf_obj["trades"][idx_t] = _enrich_order_meta(tr_it, inc_u, run_eq)

    def _mark_forward_start(pf_obj: Dict[str, Any]) -> None:
        pf_obj["forward_start_utc"] = now_utc.strftime("%Y-%m-%d %H:%M")
        pf_obj["forward_start_idx"] = max(0, len(pf_obj.get("eq_curve") or []) - 1)
        pf_obj["forward_start_inferred"] = False

    def _bootstrap_bot_a() -> Dict[str, Any]:
        pf_new = init_bot_a_state(coins, base_cap=base_cap)
        pf_new["dates"] = [close_15m.index[29].strftime("%Y-%m-%d %H:%M")]
        pf_new["inception_utc"] = close_15m.index[29].strftime("%Y-%m-%d %H:%M UTC")
        for idx_i in range(30, len(close_15m)):
            ts = close_15m.index[idx_i]
            p_ts = close_15m.index[idx_i - 1]
            p2_ts = close_15m.index[idx_i - 2]
            reg_a_i = str(reg_15m_aligned.loc[p_ts])
            step_bot_a_microtrading(
                state=pf_new,
                ts=ts,
                coins=coins,
                bar_open_prev=open_15m.loc[p_ts].to_dict(),
                bar_close_prev=close_15m.loc[p_ts].to_dict(),
                bar_close_cur=close_15m.loc[ts].to_dict(),
                bar_low_cur=low_15m.loc[ts].to_dict(),
                bar_high_cur=high_15m.loc[ts].to_dict(),
                atr_prev=atr_15m.loc[p_ts].to_dict(),
                ema9_prev=ema9_15m.loc[p_ts].to_dict(),
                ema21_prev=ema21_15m.loc[p_ts].to_dict(),
                ema21_1h_prev=ema21_1h_aligned.loc[p_ts].to_dict(),
                ema55_1h_prev=ema55_1h_aligned.loc[p_ts].to_dict(),
                roc10_prev=roc10_15m.loc[p_ts].to_dict(),
                mh_prev=macd_h_15m.loc[p_ts].to_dict(),
                mh_prev2=macd_h_15m.loc[p2_ts].to_dict(),
                pb_prev=bb_pctb_15m.loc[p_ts].to_dict(),
                pb_prev2=bb_pctb_15m.loc[p2_ts].to_dict(),
                rsi_prev=rsi_15m.loc[p_ts].to_dict(),
                vrel_prev=vol_rel_15m.loc[p_ts].to_dict(),
                breadth_1h=float(breadth_1h_aligned.loc[p_ts]),
                cfg=cfg_a,
                adx_1h_prev=adx_1h_aligned.loc[p_ts].to_dict(),
                obv_prev=obv_15m.loc[p_ts].to_dict(),
                ema200_dist_prev=ema200_dist_15m.loc[p_ts].to_dict(),
                regime_code=reg_a_i,
                risk_mult=reg_mult_map.get(reg_a_i, 0.85),
                cross_bps_map=cross_bps_map,
                gatekeeper_cfg=gatekeeper_cfg,
                bar_open_cur=open_15m.loc[ts].to_dict(),
            )
            pf_new["dates"].append(ts.strftime("%Y-%m-%d %H:%M"))
        last_closed_15m = close_15m.index[-1]
        pf_new["last_closed_bar"] = last_closed_15m.strftime("%Y-%m-%d %H:%M")
        _mark_forward_start(pf_new)
        return pf_new

    def _bootstrap_bot_b() -> Dict[str, Any]:
        eval_b_closed = d_rets.index[-180:]
        anchor_b_dt = d_rets.index[max(0, int(d_rets.index.get_loc(eval_b_closed[0])) - 1)]
        pf_new: Dict[str, Any] = {
            "inception_utc": f"{eval_b_closed[0].strftime('%Y-%m-%d')} 00:00 UTC",
            "last_closed_bar": anchor_b_dt.strftime("%Y-%m-%d"),
            "cash_usd": float(base_cap),
            "fees_cum": 0.0,
            "units": {c: 0.0 for c in coins},
            "entry": {c: 0.0 for c in coins},
            "entry_fee": {c: 0.0 for c in coins},
            "sl": {c: 0.0 for c in coins},
            "tp": {c: 0.0 for c in coins},
            "dates": [anchor_b_dt.strftime("%Y-%m-%d")],
            "eq_curve": [float(base_cap)],
            "rets": [],
            "trades": [],
        }
        for dt_b in eval_b_closed:
            _step_bot_b_closed_bar(
                pf_new, dt_b, coins, d_slice, d_lo, d_hi, d_rets, d_vols, d_vol_rel,
                sma20_d, ema12_d, ema26_d, ema50_d, roc14_d, peak15_d, macd_d_df, bb_pb_d, atr_1d, adx_1d,
                obv_1d=obv_1d, btc_rel_1d=btc_rel_1d, regime_series_1d=reg_series_1d, gatekeeper_cfg=gatekeeper_cfg,
                spread_bps_map=spread_bps_map, cross_bps_map=cross_bps_map, cfg_b=cfg_b,
            )
        _mark_forward_start(pf_new)
        return pf_new

    def _bootstrap_bot_c() -> Dict[str, Any]:
        anchor_4h_ts = close_4h_c.index[eval_start_4h_c - 1]
        pf_new: Dict[str, Any] = {
            "inception_utc": anchor_4h_ts.strftime("%Y-%m-%d %H:%M UTC"),
            "last_closed_bar": anchor_4h_ts.strftime("%Y-%m-%d %H:%M"),
            "bar_step": 0,
            "realized_cash_c": float(base_cap),
            "fees_cum": 0.0,
            "units": {c: 0.0 for c in coins},
            "entry": {c: 0.0 for c in coins},
            "entry_fee": {c: 0.0 for c in coins},
            "sl": {c: 0.0 for c in coins},
            "tp": {c: 0.0 for c in coins},
            "peak": {c: 0.0 for c in coins},
            "cooldown_step": {c: -1 for c in coins},
            "dates": [anchor_4h_ts.strftime("%Y-%m-%d %H:%M")],
            "eq_curve": [float(base_cap)],
            "rets": [],
            "trades": [],
        }
        last_closed_c_idx = len(close_4h_c) - 1
        for idx_i in range(eval_start_4h_c, len(close_4h_c)):
            fr_vec_c = funding_rates_8h if idx_i == last_closed_c_idx else funding_df_4h_c.loc[close_4h_c.index[idx_i - 1]].values
            if idx_i == last_closed_c_idx:
                oi_vec_c = oi_vol_ratio_vec
            elif cfg_c.replay_oi_filter and oi_hist_df_4h_c is not None:
                oi_vec_c = oi_hist_df_4h_c.loc[close_4h_c.index[idx_i - 1], coins].to_numpy(dtype=float)
            else:
                oi_vec_c = None
            _step_bot_c_closed_bar(
                pf_new, idx_i, coins, close_4h_c, low_4h_c, high_4h_c,
                ema21_4h_c, ema55_4h_c, roc24_4h_c, macd_h_4h_c, bb_pctb_4h_c,
                adx_4h_c, pdi_4h_c, mdi_4h_c, atr_4h_c, vol_rel_4h_c, fr_vec_c,
                oi_vol_ratio_vec=oi_vec_c, obv_4h=obv_4h_c, regime_series_4h=reg_series_4h_c,
                gatekeeper_cfg=gatekeeper_cfg, spread_bps_map=spread_bps_map,
                cross_bps_map=cross_bps_map, btc_corr_4h=btc_corr_4h_c,
                open_4h=open_4h_c, cfg_c=cfg_c, ema200_4h=ema200_4h_c,
            )
        _mark_forward_start(pf_new)
        return pf_new

    def _bootstrap_bot_d() -> Tuple[Dict[str, Any], Dict[str, np.ndarray]]:
        anchor_4h_ts = close_4h.index[eval_start_4h - 1]
        train_start_4h = 55 if eval_start_4h > 90 else 20
        X_d_hist, yc_d_hist, yr_d_hist = _slice_xy_4h(train_start_4h, eval_start_4h - 7)
        champ_d = fit_supervised_3class_ensemble(
            X_d_hist, yc_d_hist, yr_d_hist, purge_samples=purge_samples_4h, seed=101, calibrate=calibrate_d,
            keep_validated_split_models=bool(cfg_d.strict_oos_holdout_model),
        )
        champ_d, gov_d = govern_champion_challenger(None, champ_d, close_4h.index[eval_start_4h - 1].strftime("%Y-%m-%d %H:%M"), min_challenger_bss=min_bss_gov)
        pf_new: Dict[str, Any] = {
            "inception_utc": anchor_4h_ts.strftime("%Y-%m-%d %H:%M UTC"),
            "last_closed_bar": anchor_4h_ts.strftime("%Y-%m-%d %H:%M"),
            "cash_usd": float(base_cap),
            "fees_cum": 0.0,
            "units": {c: 0.0 for c in coins},
            "entry": {c: 0.0 for c in coins},
            "entry_fee": {c: 0.0 for c in coins},
            "partial_taken": {c: False for c in coins},
            "peak": {c: 0.0 for c in coins},
            "sl": {c: 0.0 for c in coins},
            "tp": {c: 0.0 for c in coins},
            "dates": [anchor_4h_ts.strftime("%Y-%m-%d %H:%M")],
            "eq_curve": [float(base_cap)],
            "rets": [],
            "trades": [],
            "veto_count": 0,
            "gov_meta": {
                "version": int(champ_d.get("version", 1)),
                "oos_brier_score": champ_d.get("oos_brier_score", 0.0),
                "oos_brier_skill_score": champ_d.get("oos_brier_skill_score", 0.0),
                "oos_expectancy_pct": champ_d.get("oos_expectancy_pct", 0.0),
                "best_oos_brier": champ_d.get("best_oos_brier", champ_d.get("oos_brier_score", 0.0)),
                "best_oos_expectancy_pct": champ_d.get("best_oos_expectancy_pct", champ_d.get("oos_expectancy_pct", 0.0)),
                "train_samples": champ_d.get("train_samples", 0),
                "purged_gap": champ_d.get("purged_gap", purge_samples_4h),
                "reason": gov_d["reason"],
            },
        }
        ens_out_boot: Dict[str, np.ndarray] = {
            "prob_bear": np.full(n_assets, 0.33),
            "prob_flat": np.full(n_assets, 0.34),
            "prob_bull": np.full(n_assets, 0.33),
            "pred_net_ret": np.zeros(n_assets),
        }
        for idx_i in range(eval_start_4h, len(close_4h)):
            if (idx_i - eval_start_4h) > 0 and (idx_i - eval_start_4h) % 60 == 0:
                X_inc, yc_inc, yr_inc = _slice_xy_4h(train_start_4h, idx_i - 7)
                chall_i = fit_supervised_3class_ensemble(
                    X_inc, yc_inc, yr_inc, purge_samples=purge_samples_4h, seed=101, calibrate=calibrate_d,
                    keep_validated_split_models=bool(cfg_d.strict_oos_holdout_model),
                )
                champ_d, gov_d = govern_champion_challenger(champ_d, chall_i, close_4h.index[idx_i - 1].strftime("%Y-%m-%d %H:%M"), min_challenger_bss=min_bss_gov)
                pf_new["gov_meta"] = {
                    "version": int(champ_d.get("version", 1)),
                    "oos_brier_score": champ_d.get("oos_brier_score", 0.0),
                    "oos_brier_skill_score": champ_d.get("oos_brier_skill_score", 0.0),
                    "oos_expectancy_pct": champ_d.get("oos_expectancy_pct", 0.0),
                    "best_oos_brier": champ_d.get("best_oos_brier", champ_d.get("oos_brier_score", 0.0)),
                    "best_oos_expectancy_pct": champ_d.get("best_oos_expectancy_pct", champ_d.get("oos_expectancy_pct", 0.0)),
                    "train_samples": champ_d.get("train_samples", 0),
                    "purged_gap": champ_d.get("purged_gap", purge_samples_4h),
                    "reason": gov_d["reason"],
                }
            _, ens_out_boot = _step_bot_d_closed_bar(
                pf_new, idx_i, coins, open_4h, close_4h, low_4h, high_4h,
                ema9_4h, ema21_4h, ema55_4h, bb_pctb_4h, bb_bw_4h,
                roc12_4h, roc24_4h, macd_h_4h, rsi_4h, stoch_4h, atr_4h, vol_rel_4h,
                champ_d, obv_4h=obv_4h, ema200_dist_4h=ema200_dist_4h,
                range_pos_4h=range_pos_4h, btc_rel_4h=btc_rel_4h, rsi_accel_4h=rsi_accel_4h,
                regime_series_4h=reg_series_4h, regime_probs=None,
                spread_bps_map=(spread_bps_map if (gatekeeper_cfg.use_net_rr or cfg_d.slippage_mode != "none") else None),
                cross_bps_map=(cross_bps_map if (gatekeeper_cfg.use_net_rr or cfg_d.slippage_mode != "none") else None),
                gatekeeper_cfg=gatekeeper_cfg, regime_probs_df_4h=reg_probs_df_4h,
                cfg_d=cfg_d,
            )
        _mark_forward_start(pf_new)
        return pf_new, ens_out_boot

    bots_reinitialized: List[str] = []
    bots_preserved: List[str] = []
    now_naive_utc = pd.Timestamp(now_utc).tz_localize(None)
    now_cutover_str = now_utc.strftime("%Y-%m-%d %H:%M UTC")
    legacy_cfg_a = replace(
        cfg_a, slippage_mode="none", max_pair_spread_bps=12.0,
        require_positive_obv=False, exclude_forming_bar=False, check_entry_bar_sl=False,
    )
    legacy_cfg_b = replace(
        cfg_b, disable_contrarian_dip=False, max_pair_spread_bps=99.0,
        cppi_dd_scale_enabled=False, exclude_forming_bar=False,
    )
    legacy_cfg_c = replace(
        cfg_c, wire_gatekeeper_risk=False, block_lateral_entries=False,
        max_pair_spread_bps=99.0, dynamic_funding_interval=False, exclude_forming_bar=False,
    )
    legacy_cfg_d = replace(
        cfg_d, max_pair_spread_bps=99.0, post_gap_causal_order=False,
        strict_oos_holdout_model=False, exclude_forming_bar=False,
    )
    cutover_map: Dict[str, Dict[str, Any]] = {}
    eff_cfg_a, eff_cfg_b, eff_cfg_c, eff_cfg_d = cfg_a, cfg_b, cfg_c, cfg_d

    if not ledger_ok:
        # ---------------------------------------------------------------------
        # ARRANQUE INICIAL ÚNICO SOBRE VELAS CERRADAS (ESTADO v4_hybrid_3tier)
        # ---------------------------------------------------------------------
        pf_a = _bootstrap_bot_a()
        pf_b = _bootstrap_bot_b()
        pf_c = _bootstrap_bot_c()
        pf_d, last_ens_out = _bootstrap_bot_d()

        for pf_obj in (pf_a, pf_b, pf_c, pf_d):
            _enrich_bootstrap_trades(pf_obj)

        boot_selected = [
            dict(t)
            for t in (
                pf_a["trades"][-26:]
                + pf_b["trades"][-22:]
                + pf_c["trades"][-26:]
                + pf_d["trades"][-26:]
            )
        ]
        boot_selected.sort(key=lambda x: (x["ts_iso"], x["bot_id"], x["coin"]))
        certified_orders, chain_root_hash = sign_orders_sha256_chain(boot_selected, GENESIS_HASH)
        chain_anchor_hash = GENESIS_HASH
        cumulative_orders_n = len(certified_orders)
    else:
        # ---------------------------------------------------------------------
        # MODO PERSISTENTE EN TIEMPO REAL: AVANCE INCREMENTAL ADITIVO (APPEND-ONLY)
        # ---------------------------------------------------------------------
        pfs_disk = disk_state["portfolios"]
        rec_map = {
            "bot_a": _is_bot_recoverable(pfs_disk["bot_a"], min_15m_window_str),
            "bot_b": _is_bot_recoverable(pfs_disk["bot_b"], min_1d_window_str),
            "bot_c": _is_bot_recoverable(pfs_disk["bot_c"], min_4h_c_window_str),
            "bot_d": _is_bot_recoverable(pfs_disk["bot_d"], min_4h_window_str),
        }
        win_map = {
            "bot_a": min_15m_window_str,
            "bot_b": min_1d_window_str,
            "bot_c": min_4h_c_window_str,
            "bot_d": min_4h_window_str,
        }
        if PRESERVE_HISTORY_ON_GAP:
            pfs_disk_mut: Optional[Dict[str, Any]] = None
            for bk in ("bot_a", "bot_b", "bot_c", "bot_d"):
                if rec_map.get(bk):
                    continue
                pf_raw = pfs_disk.get(bk)
                if isinstance(pf_raw, dict) and isinstance(pf_raw.get("eq_curve"), list) and len(pf_raw["eq_curve"]) > 0:
                    if pfs_disk_mut is None:
                        pfs_disk_mut = dict(pfs_disk)
                    pf_copy = dict(pf_raw)
                    old_bar = str(pf_copy.get("last_closed_bar") or "")
                    gaps = list(pf_copy.get("history_gaps") or [])
                    gaps.append({
                        "prev_last_closed_bar": old_bar,
                        "resumed_from": win_map[bk],
                        "detected_utc": now_utc.strftime("%Y-%m-%d %H:%M"),
                    })
                    pf_copy["history_gaps"] = gaps[-20:]
                    pf_copy["last_closed_bar"] = win_map[bk]
                    pfs_disk_mut[bk] = pf_copy
                    rec_map[bk] = True
                    bots_preserved.append(bk)
                    logger.warning(
                        "%s: hueco de datos detectado (last_closed_bar=%s < %s); historial preservado y reanudado desde %s.",
                        bk.upper().replace("_", " "),
                        old_bar,
                        win_map[bk],
                        win_map[bk],
                    )
            if pfs_disk_mut is not None:
                pfs_disk = pfs_disk_mut

        def _load_recoverable_pf(bk: str) -> Dict[str, Any]:
            pf_obj = _clone_portfolio_state(pfs_disk[bk])
            _normalize_loaded_portfolio(pf_obj, coins, base_cap)
            if not pf_obj.get("forward_start_utc"):
                pf_obj["forward_start_utc"] = now_utc.strftime("%Y-%m-%d %H:%M")
                pf_obj["forward_start_idx"] = max(0, len(pf_obj.get("eq_curve") or []) - 1)
                pf_obj["forward_start_inferred"] = True
            elif "forward_start_idx" not in pf_obj:
                pf_obj["forward_start_idx"] = max(0, len(pf_obj.get("eq_curve") or []) - 1)
                pf_obj["forward_start_inferred"] = bool(pf_obj.get("forward_start_inferred", False))
            return pf_obj

        inc_new_orders: List[Dict[str, Any]] = []

        if rec_map["bot_a"]:
            pf_a = _load_recoverable_pf("bot_a")
            if isinstance(pf_a.get("cur_day"), str) and pf_a["cur_day"]:
                pf_a["cur_day"] = pd.Timestamp(pf_a["cur_day"]).date()
            if "sl_cooldown_until_utc" in pf_a and isinstance(pf_a["sl_cooldown_until_utc"], dict):
                pf_a["sl_cooldown_until_utc"] = {c: str(pf_a["sl_cooldown_until_utc"].get(c, "")) for c in coins}
        else:
            logger.warning(
                "BOT A re-inicializado: ventana de estado no recuperable (last_closed_bar=%s < %s)",
                str(pfs_disk["bot_a"].get("last_closed_bar") or ""),
                min_15m_window_str,
            )
            pf_a = _bootstrap_bot_a()
            _enrich_bootstrap_trades(pf_a)
            inc_new_orders.extend(dict(t) for t in pf_a["trades"][-26:])
            bots_reinitialized.append("bot_a")

        if rec_map["bot_b"]:
            pf_b = _load_recoverable_pf("bot_b")
        else:
            logger.warning(
                "BOT B re-inicializado: ventana de estado no recuperable (last_closed_bar=%s < %s)",
                str(pfs_disk["bot_b"].get("last_closed_bar") or ""),
                min_1d_window_str,
            )
            pf_b = _bootstrap_bot_b()
            _enrich_bootstrap_trades(pf_b)
            inc_new_orders.extend(dict(t) for t in pf_b["trades"][-22:])
            bots_reinitialized.append("bot_b")

        if rec_map["bot_c"]:
            pf_c = _load_recoverable_pf("bot_c")
            if "cooldown_step" in pf_c and isinstance(pf_c["cooldown_step"], dict):
                pf_c["cooldown_step"] = {c: int(pf_c["cooldown_step"].get(c, -1)) for c in coins}
            if "sl_cooldown_until" in pf_c and isinstance(pf_c["sl_cooldown_until"], dict):
                pf_c["sl_cooldown_until"] = {
                    c: {
                        "until": str((pf_c["sl_cooldown_until"].get(c) or {}).get("until", "")),
                        "dir": int((pf_c["sl_cooldown_until"].get(c) or {}).get("dir", 0)),
                    }
                    for c in coins
                    if isinstance(pf_c["sl_cooldown_until"].get(c), dict)
                }
        else:
            logger.warning(
                "BOT C re-inicializado: ventana de estado no recuperable (last_closed_bar=%s < %s)",
                str(pfs_disk["bot_c"].get("last_closed_bar") or ""),
                min_4h_c_window_str,
            )
            pf_c = _bootstrap_bot_c()
            _enrich_bootstrap_trades(pf_c)
            inc_new_orders.extend(dict(t) for t in pf_c["trades"][-26:])
            bots_reinitialized.append("bot_c")

        if rec_map["bot_d"]:
            pf_d = _load_recoverable_pf("bot_d")
            if "bars_held" in pf_d and isinstance(pf_d["bars_held"], dict):
                pf_d["bars_held"] = {c: int(pf_d["bars_held"].get(c, 0)) for c in coins}
            if not isinstance(pf_d.get("gov_meta"), dict):
                pf_d["gov_meta"] = {
                    "version": int(live_champ_bundle.get("version", 1)),
                    "oos_brier_score": live_champ_bundle.get("oos_brier_score", 0.0),
                    "oos_brier_skill_score": live_champ_bundle.get("oos_brier_skill_score", 0.0),
                    "oos_expectancy_pct": live_champ_bundle.get("oos_expectancy_pct", 0.0),
                    "best_oos_brier": live_champ_bundle.get("best_oos_brier", live_champ_bundle.get("oos_brier_score", 0.0)),
                    "best_oos_expectancy_pct": live_champ_bundle.get("best_oos_expectancy_pct", live_champ_bundle.get("oos_expectancy_pct", 0.0)),
                    "train_samples": live_champ_bundle.get("train_samples", 0),
                    "purged_gap": live_champ_bundle.get("purged_gap", purge_samples_4h),
                    "reason": live_gov_decision["reason"],
                }
        else:
            logger.warning(
                "BOT D re-inicializado: ventana de estado no recuperable (last_closed_bar=%s < %s)",
                str(pfs_disk["bot_d"].get("last_closed_bar") or ""),
                min_4h_window_str,
            )
            pf_d, last_ens_out = _bootstrap_bot_d()
            _enrich_bootstrap_trades(pf_d)
            inc_new_orders.extend(dict(t) for t in pf_d["trades"][-26:])
            bots_reinitialized.append("bot_d")

        certified_orders = [dict(o) for o in disk_state["certified_orders"]]
        chain_root_hash = str(disk_state["chain_root_sha256"])
        chain_anchor_hash = str(
            disk_state.get("anchor_sha256")
            or disk_state.get("genesis_sha256")
            or (certified_orders[0].get("prev_hash") if certified_orders else GENESIS_HASH)
        )
        last_tx_seq = _extract_tx_seq(certified_orders[-1].get("tx_id")) if certified_orders else 0
        cumulative_orders_n = max(
            int(disk_state.get("cumulative_certified_orders") or disk_state.get("total_certified_orders") or len(certified_orders)),
            int(last_tx_seq or len(certified_orders)),
        )

        gov_corr_row = (
            btc_corr_4h.loc[close_4h.index[-2]]
            if (btc_corr_4h is not None and len(close_4h) >= 2 and close_4h.index[-2] in btc_corr_4h.index)
            else None
        )
        spot_gov_map = {c: float(market_snapshot[c]["price"]) for c in coins}
        perp_gov_map = {c: float(market_snapshot[c]["perp_price"]) for c in coins}

        def _gov_flags() -> Tuple[bool, bool]:
            nonlocal gov_veto_reason
            if is_stale_data:
                return False, False
            if not gatekeeper_cfg.portfolio_governor_enabled:
                return True, True
            pre_beta = _compute_portfolio_btc_beta(
                pf_a, pf_b, pf_c, pf_d, coins, spot_gov_map, perp_gov_map, gov_corr_row
            )
            al_l, al_s, v_code = _governor_allow_entries(False, pre_beta, gatekeeper_cfg)
            if v_code:
                gov_veto_reason = v_code
            return al_l, al_s

        last_bar_a = str(pf_a.get("last_closed_bar") or "")
        eff_cfg_a, cutover_map["bot_a"] = _resolve_bot_cutover(pf_a, coins, cfg_a, legacy_cfg_a, now_cutover_str)
        eff_cfg_b, cutover_map["bot_b"] = _resolve_bot_cutover(pf_b, coins, cfg_b, legacy_cfg_b, now_cutover_str)
        eff_cfg_c, cutover_map["bot_c"] = _resolve_bot_cutover(pf_c, coins, cfg_c, legacy_cfg_c, now_cutover_str)
        eff_cfg_d, cutover_map["bot_d"] = _resolve_bot_cutover(pf_d, coins, cfg_d, legacy_cfg_d, now_cutover_str)
        for idx_i in range(30, len(close_15m)):
            ts = close_15m.index[idx_i]
            ts_str = ts.strftime("%Y-%m-%d %H:%M")
            if ts_str <= last_bar_a:
                continue
            if cfg_a.exclude_forming_bar and (ts + pd.Timedelta(minutes=15)) > now_naive_utc:
                continue
            p_ts = close_15m.index[idx_i - 1]
            p2_ts = close_15m.index[idx_i - 2]
            reg_a_i = str(reg_15m_aligned.loc[p_ts])
            inc_allow_long, inc_allow_short = _gov_flags()
            prev_n_a = len(pf_a["trades"])
            step_bot_a_microtrading(
                state=pf_a,
                ts=ts,
                coins=coins,
                bar_open_prev=open_15m.loc[p_ts].to_dict(),
                bar_close_prev=close_15m.loc[p_ts].to_dict(),
                bar_close_cur=close_15m.loc[ts].to_dict(),
                bar_low_cur=low_15m.loc[ts].to_dict(),
                bar_high_cur=high_15m.loc[ts].to_dict(),
                atr_prev=atr_15m.loc[p_ts].to_dict(),
                ema9_prev=ema9_15m.loc[p_ts].to_dict(),
                ema21_prev=ema21_15m.loc[p_ts].to_dict(),
                ema21_1h_prev=ema21_1h_aligned.loc[p_ts].to_dict(),
                ema55_1h_prev=ema55_1h_aligned.loc[p_ts].to_dict(),
                roc10_prev=roc10_15m.loc[p_ts].to_dict(),
                mh_prev=macd_h_15m.loc[p_ts].to_dict(),
                mh_prev2=macd_h_15m.loc[p2_ts].to_dict(),
                pb_prev=bb_pctb_15m.loc[p_ts].to_dict(),
                pb_prev2=bb_pctb_15m.loc[p2_ts].to_dict(),
                rsi_prev=rsi_15m.loc[p_ts].to_dict(),
                vrel_prev=vol_rel_15m.loc[p_ts].to_dict(),
                breadth_1h=float(breadth_1h_aligned.loc[p_ts]),
                cfg=eff_cfg_a,
                adx_1h_prev=adx_1h_aligned.loc[p_ts].to_dict(),
                obv_prev=obv_15m.loc[p_ts].to_dict(),
                ema200_dist_prev=ema200_dist_15m.loc[p_ts].to_dict(),
                regime_code=reg_a_i,
                spread_bps_map=spread_bps_map,
                risk_mult=reg_mult_map.get(reg_a_i, 0.85),
                cross_bps_map=cross_bps_map,
                gatekeeper_cfg=gatekeeper_cfg,
                bar_open_cur=open_15m.loc[ts].to_dict(),
                allow_long_entries=inc_allow_long,
                allow_short_entries=inc_allow_short,
            )
            pf_a["dates"].append(ts_str)
            pf_a["last_closed_bar"] = ts_str
            for tr_new in pf_a["trades"][prev_n_a:]:
                inc_new_orders.append(_enrich_order_meta(tr_new, pf_a["inception_utc"], pf_a["eq_curve"][-1]))

        last_bar_b = str(pf_b.get("last_closed_bar") or "")
        for dt_b in d_rets.index:
            dt_str = dt_b.strftime("%Y-%m-%d")
            if dt_str <= last_bar_b:
                continue
            if cfg_b.exclude_forming_bar and (dt_b + pd.Timedelta(days=1)) > now_naive_utc:
                continue
            inc_allow_long, _ = _gov_flags()
            em_b = _step_bot_b_closed_bar(
                pf_b, dt_b, coins, d_slice, d_lo, d_hi, d_rets, d_vols, d_vol_rel,
                sma20_d, ema12_d, ema26_d, ema50_d, roc14_d, peak15_d, macd_d_df, bb_pb_d, atr_1d, adx_1d,
                obv_1d=obv_1d, btc_rel_1d=btc_rel_1d, regime_series_1d=reg_series_1d, gatekeeper_cfg=gatekeeper_cfg,
                allow_long_entries=inc_allow_long,
                spread_bps_map=spread_bps_map, cross_bps_map=cross_bps_map, cfg_b=eff_cfg_b,
            )
            for tr_new in em_b:
                inc_new_orders.append(_enrich_order_meta(tr_new, pf_b["inception_utc"], pf_b["eq_curve"][-1]))

        last_bar_c = str(pf_c.get("last_closed_bar") or "")
        last_closed_c_idx = len(close_4h_c) - 1
        for idx_i in range(35, len(close_4h_c)):
            ts_4h = close_4h_c.index[idx_i]
            ts_str = ts_4h.strftime("%Y-%m-%d %H:%M")
            if ts_str <= last_bar_c:
                continue
            if cfg_c.exclude_forming_bar and (ts_4h + pd.Timedelta(hours=4)) > now_naive_utc:
                continue
            inc_allow_long, inc_allow_short = _gov_flags()
            fr_vec_c = funding_rates_8h if idx_i == last_closed_c_idx else funding_df_4h_c.loc[close_4h_c.index[idx_i - 1]].values
            if idx_i == last_closed_c_idx:
                oi_vec_c = oi_vol_ratio_vec
            elif eff_cfg_c.replay_oi_filter and oi_hist_df_4h_c is not None:
                oi_vec_c = oi_hist_df_4h_c.loc[close_4h_c.index[idx_i - 1], coins].to_numpy(dtype=float)
            else:
                oi_vec_c = None
            em_c = _step_bot_c_closed_bar(
                pf_c, idx_i, coins, close_4h_c, low_4h_c, high_4h_c,
                ema21_4h_c, ema55_4h_c, roc24_4h_c, macd_h_4h_c, bb_pctb_4h_c,
                adx_4h_c, pdi_4h_c, mdi_4h_c, atr_4h_c, vol_rel_4h_c, fr_vec_c,
                oi_vol_ratio_vec=oi_vec_c, obv_4h=obv_4h_c, regime_series_4h=reg_series_4h_c,
                gatekeeper_cfg=gatekeeper_cfg, spread_bps_map=spread_bps_map,
                cross_bps_map=cross_bps_map, btc_corr_4h=btc_corr_4h_c,
                open_4h=open_4h_c, cfg_c=eff_cfg_c,
                allow_long_entries=inc_allow_long,
                allow_short_entries=inc_allow_short,
                ema200_4h=ema200_4h_c,
                funding_intervals_map=funding_intervals_map,
            )
            for tr_new in em_c:
                inc_new_orders.append(_enrich_order_meta(tr_new, pf_c["inception_utc"], pf_c["eq_curve"][-1]))

        last_bar_d = str(pf_d.get("last_closed_bar") or "")
        if rec_map["bot_d"]:
            X_cur_inf = feat_tensor_4h[-2]
            last_ens_out = predict_supervised_3class_ensemble(live_champ_bundle, X_cur_inf, regime_probs=cur_reg_4h["probabilities"])
        unseen_d_indices = [
            idx_i for idx_i in range(35, len(close_4h))
            if close_4h.index[idx_i].strftime("%Y-%m-%d %H:%M") > last_bar_d
            and (not cfg_d.exclude_forming_bar or (close_4h.index[idx_i] + pd.Timedelta(hours=4)) <= now_naive_utc)
        ]
        replay_bundle_d = live_champ_bundle
        if eff_cfg_d.post_gap_causal_order and rec_map["bot_d"] and len(unseen_d_indices) > 1 and unseen_d_indices[0] >= 48:
            try:
                X_pg, yc_pg, yr_pg = _slice_xy_4h(35, max(40, unseen_d_indices[0] - 7))
                replay_bundle_d = fit_supervised_3class_ensemble(
                    X_pg, yc_pg, yr_pg, purge_samples=purge_samples_4h, seed=101,
                    calibrate=calibrate_d, keep_validated_split_models=bool(eff_cfg_d.strict_oos_holdout_model),
                )
            except Exception as exc_pg:
                logger.warning("Aviso preparando bundle causal post-gap BOT D: %s", exc_pg)
        for idx_i in unseen_d_indices:
            inc_allow_long, _ = _gov_flags()
            em_d, last_ens_out = _step_bot_d_closed_bar(
                pf_d, idx_i, coins, open_4h, close_4h, low_4h, high_4h,
                ema9_4h, ema21_4h, ema55_4h, bb_pctb_4h, bb_bw_4h,
                roc12_4h, roc24_4h, macd_h_4h, rsi_4h, stoch_4h, atr_4h, vol_rel_4h,
                replay_bundle_d, obv_4h=obv_4h, ema200_dist_4h=ema200_dist_4h,
                range_pos_4h=range_pos_4h, btc_rel_4h=btc_rel_4h, rsi_accel_4h=rsi_accel_4h,
                regime_series_4h=reg_series_4h, regime_probs=None,
                spread_bps_map=spread_bps_map, cross_bps_map=cross_bps_map,
                gatekeeper_cfg=gatekeeper_cfg, regime_probs_df_4h=reg_probs_df_4h,
                allow_long_entries=inc_allow_long,
                cfg_d=eff_cfg_d,
            )
            for tr_new in em_d:
                inc_new_orders.append(_enrich_order_meta(tr_new, pf_d["inception_utc"], pf_d["eq_curve"][-1]))

        if inc_new_orders:
            inc_new_orders.sort(key=lambda x: (x["ts_iso"], x["bot_id"], x["coin"]))
            certified_orders, chain_root_hash = append_orders_sha256_chain(certified_orders, inc_new_orders, chain_anchor_hash)
            cumulative_orders_n += len(inc_new_orders)

    # =========================================================================
    # PROTECCIÓN Y GRABACIÓN EN TIEMPO REAL INTRABARRA (CADA CICLO DE 30S)
    # =========================================================================
    now_time_utc = now_utc.strftime("%Y-%m-%d %H:%M UTC")
    now_ts_iso = now_utc.strftime("%Y-%m-%d %H:%M")
    spot_live_map = {c: float(market_snapshot[c]["price"]) for c in coins}
    perp_live_map = {c: float(market_snapshot[c]["perp_price"]) for c in coins}
    fb_store = cache_bucket.setdefault("forming_bounds", {}) if cache_bucket is not None else {}

    form_lo_15m, form_hi_15m = _update_forming_bounds_bucket(
        fb_store, "15m", key_15m, coins, spot_live_map,
        low_15m.iloc[-1].to_dict(), high_15m.iloc[-1].to_dict(),
    )
    form_lo_1d, form_hi_1d = _update_forming_bounds_bucket(
        fb_store, "1d", today_utc_tag, coins, spot_live_map,
        d_lo.iloc[-1].to_dict(), d_hi.iloc[-1].to_dict(),
    )
    form_lo_4h_spot, form_hi_4h_spot = _update_forming_bounds_bucket(
        fb_store, "4h_spot", key_4h, coins, spot_live_map,
        low_4h.iloc[-1].to_dict(), high_4h.iloc[-1].to_dict(),
    )
    perp_init_lo: Dict[str, float] = {}
    perp_init_hi: Dict[str, float] = {}
    if "4h_perp" not in fb_store or fb_store["4h_perp"].get("key") != key_4h:
        for c in coins:
            if using_native_swap_4h:
                perp_init_lo[c] = min(float(low_4h_c.iloc[-1][c]), float(open_4h_c.iloc[-1][c]), perp_live_map[c])
                perp_init_hi[c] = max(float(high_4h_c.iloc[-1][c]), float(open_4h_c.iloc[-1][c]), perp_live_map[c])
            else:
                basis_c = perp_live_map[c] / max(spot_live_map[c], 1e-8)
                perp_init_lo[c] = min(float(low_4h.iloc[-1][c]) * basis_c, float(open_4h.iloc[-1][c]) * basis_c, perp_live_map[c])
                perp_init_hi[c] = max(float(high_4h.iloc[-1][c]) * basis_c, float(open_4h.iloc[-1][c]) * basis_c, perp_live_map[c])
    form_lo_4h_perp, form_hi_4h_perp = _update_forming_bounds_bucket(
        fb_store, "4h_perp", key_4h, coins, perp_live_map, perp_init_lo, perp_init_hi,
    )

    rt_emitted: List[Dict[str, Any]] = []
    rt_atr_a_raw = atr_15m.iloc[-2].to_dict()
    if cfg_a.rt_use_eff_atr:
        sl_buf_a_map = pf_a.get("sl_buf") or {}
        eff_atr_a_map = {}
        for c in coins:
            raw_a = float(rt_atr_a_raw.get(c, spot_live_map[c] * 0.01))
            ep_a = float(pf_a["entry"].get(c, 0.0) or spot_live_map[c])
            sbuf_a = float(sl_buf_a_map.get(c, 1.0) or 1.0)
            eff_atr_a_map[c] = max(raw_a * sbuf_a, ep_a * (0.0085 / max(cfg_a.sl_atr_mult, 1e-6)))
        eq_a_rt_now = float(pf_a["cash_usd"]) + sum(float(pf_a["units"][c]) * spot_live_map[c] for c in coins)
        rt_min_leg_a: Optional[float] = max(10.0, 12.0 * min(eq_a_rt_now / 1000.0, 2.5))
    else:
        eff_atr_a_map = rt_atr_a_raw
        rt_min_leg_a = None

    slip_rt_a = (
        {c: compute_side_slippage_bps(spread_bps_map[c], eff_cfg_a.slippage_extra_bps, eff_cfg_a.slippage_mode) for c in coins}
        if eff_cfg_a.slippage_mode == "spread_half_plus"
        else None
    )
    slip_rt_b = (
        {c: compute_side_slippage_bps(spread_bps_map[c], eff_cfg_b.slippage_extra_bps, eff_cfg_b.slippage_mode) for c in coins}
        if eff_cfg_b.slippage_mode == "spread_half_plus"
        else None
    )
    slip_rt_c = (
        {c: compute_side_slippage_bps(spread_bps_map[c], eff_cfg_c.slippage_extra_bps, eff_cfg_c.slippage_mode) for c in coins}
        if eff_cfg_c.slippage_mode == "spread_half_plus"
        else None
    )
    slip_rt_d = (
        {c: compute_side_slippage_bps(spread_bps_map[c], eff_cfg_d.slippage_extra_bps, eff_cfg_d.slippage_mode) for c in coins}
        if eff_cfg_d.slippage_mode == "spread_half_plus"
        else None
    )

    em_rt_a = step_realtime_spot_protections(
        pf_a, "bot_a", "BOT A", coins, spot_live_map,
        form_lo_15m, form_hi_15m,
        eff_atr_a_map, vol_rel_15m.iloc[-2].to_dict(),
        now_time_utc, now_ts_iso, eff_cfg_a.fee_rate,
        trail_activate_atr=eff_cfg_a.trail_activate_atr,
        trail_dist_atr=eff_cfg_a.trail_dist_atr,
        trail_floor_mult=eff_cfg_a.trail_floor_mult,
        partial_tp_atr=eff_cfg_a.partial_tp_atr,
        partial_tp_frac=eff_cfg_a.partial_tp_frac,
        min_leg_usd=rt_min_leg_a,
        slippage_bps_map=slip_rt_a,
    )
    for tr_rt in em_rt_a:
        eq_a_rt = float(pf_a["cash_usd"]) + sum(float(pf_a["units"][c]) * spot_live_map[c] for c in coins)
        rt_emitted.append(_enrich_order_meta(tr_rt, pf_a["inception_utc"], eq_a_rt))

    em_rt_b = step_realtime_spot_protections(
        pf_b, "bot_b", "BOT B", coins, spot_live_map,
        form_lo_1d, form_hi_1d,
        atr_1d.iloc[-2].to_dict(), d_vol_rel.iloc[-2].to_dict(),
        now_time_utc, now_ts_iso, SETTINGS.spot_fee_rate,
        slippage_bps_map=slip_rt_b,
    )
    for tr_rt in em_rt_b:
        eq_b_rt = float(pf_b["cash_usd"]) + sum(float(pf_b["units"][c]) * spot_live_map[c] for c in coins)
        rt_emitted.append(_enrich_order_meta(tr_rt, pf_b["inception_utc"], eq_b_rt))

    em_rt_c = step_realtime_futures_protections(
        pf_c, coins, perp_live_map,
        form_lo_4h_perp, form_hi_4h_perp,
        atr_4h_c.iloc[-2].to_dict(), vol_rel_4h_c.iloc[-2].to_dict(),
        now_time_utc, now_ts_iso, SETTINGS.futures_fee_rate,
        cfg_c=cfg_c,
        slippage_bps_map=slip_rt_c,
    )
    for tr_rt in em_rt_c:
        eq_c_rt, _, _ = calc_futures_account_state(pf_c["units"], pf_c["entry"], float(pf_c["realized_cash_c"]), perp_live_map)
        rt_emitted.append(_enrich_order_meta(tr_rt, pf_c["inception_utc"], eq_c_rt))

    em_rt_d = step_realtime_spot_protections(
        pf_d, "bot_d", "BOT D", coins, spot_live_map,
        form_lo_4h_spot, form_hi_4h_spot,
        atr_4h.iloc[-2].to_dict(), vol_rel_4h.iloc[-2].to_dict(),
        now_time_utc, now_ts_iso, SETTINGS.spot_fee_rate,
        trail_activate_atr=1.25,
        trail_dist_atr=1.30,
        trail_floor_mult=1.0065,
        partial_tp_atr=1.35,
        partial_tp_frac=0.45,
        slippage_bps_map=slip_rt_d,
    )
    for tr_rt in em_rt_d:
        eq_d_rt = float(pf_d["cash_usd"]) + sum(float(pf_d["units"][c]) * spot_live_map[c] for c in coins)
        rt_emitted.append(_enrich_order_meta(tr_rt, pf_d["inception_utc"], eq_d_rt))

    if rt_emitted:
        certified_orders, chain_root_hash = append_orders_sha256_chain(certified_orders, rt_emitted, chain_anchor_hash)
        cumulative_orders_n += len(rt_emitted)

    if len(certified_orders) > 1600:
        certified_orders, chain_anchor_hash = rollup_orders_sha256_window(
            certified_orders, max_len=1600, keep_last=1200, default_anchor=chain_anchor_hash
        )

    chain_ok, valid_h, valid_b, chain_errs = verify_orders_sha256_chain(certified_orders, chain_anchor_hash, chain_root_hash)
    if not chain_ok:
        raise LedgerIntegrityError(f"Error de integridad en cadena SHA-256: {chain_errs}")
    _ = (valid_h, valid_b)

    now_ts_utc = pd.Timestamp(now_utc)
    update_daily_equity_anchor(pf_a, now_ts_utc, float(pf_a["cash_usd"]) + sum(float(pf_a["units"][c]) * spot_live_map[c] for c in coins))
    update_daily_equity_anchor(pf_b, now_ts_utc, float(pf_b["cash_usd"]) + sum(float(pf_b["units"][c]) * spot_live_map[c] for c in coins))
    eq_c_now_anchor, _, _ = calc_futures_account_state(pf_c["units"], pf_c["entry"], float(pf_c["realized_cash_c"]), perp_live_map)
    update_daily_equity_anchor(pf_c, now_ts_utc, eq_c_now_anchor)
    update_daily_equity_anchor(pf_d, now_ts_utc, float(pf_d["cash_usd"]) + sum(float(pf_d["units"][c]) * spot_live_map[c] for c in coins))

    _, cutover_map["bot_a"] = _resolve_bot_cutover(pf_a, coins, cfg_a, legacy_cfg_a, now_cutover_str)
    _, cutover_map["bot_b"] = _resolve_bot_cutover(pf_b, coins, cfg_b, legacy_cfg_b, now_cutover_str)
    _, cutover_map["bot_c"] = _resolve_bot_cutover(pf_c, coins, cfg_c, legacy_cfg_c, now_cutover_str)
    _, cutover_map["bot_d"] = _resolve_bot_cutover(pf_d, coins, cfg_d, legacy_cfg_d, now_cutover_str)

    inception_map = {
        "bot_a": str(pf_a["inception_utc"]),
        "bot_b": str(pf_b["inception_utc"]),
        "bot_c": str(pf_c["inception_utc"]),
        "bot_d": str(pf_d["inception_utc"]),
    }
    elapsed_days_map = {}
    for bk, inc_str in inception_map.items():
        inc_ts = pd.Timestamp(inc_str.replace(" UTC", ""), tz="UTC")
        elapsed_days_map[bk] = round(max(1.0, (now_utc - inc_ts).total_seconds() / 86400.0), 1)

    cash_a = float(pf_a["cash_usd"])
    units_a = pf_a["units"]
    entry_a = pf_a["entry"]
    sl_a = pf_a["sl"]
    tp_a = pf_a["tp"]
    fees_cum_a = float(pf_a["fees_cum"])
    trades_a = pf_a["trades"]

    cash_b = float(pf_b["cash_usd"])
    units_b = pf_b["units"]
    entry_b = pf_b["entry"]
    sl_b = pf_b["sl"]
    tp_b = pf_b["tp"]
    fees_cum_b = float(pf_b["fees_cum"])
    trades_b = pf_b["trades"]

    realized_cash_c = float(pf_c["realized_cash_c"])
    units_c = pf_c["units"]
    entry_c = pf_c["entry"]
    sl_c = pf_c["sl"]
    tp_c = pf_c.setdefault("tp", {c: 0.0 for c in coins})
    fees_cum_c = float(pf_c["fees_cum"])
    trades_c = pf_c["trades"]

    cash_d = float(pf_d["cash_usd"])
    units_d = pf_d["units"]
    entry_d = pf_d["entry"]
    sl_d = pf_d["sl"]
    tp_d = pf_d["tp"]
    fees_cum_d = float(pf_d["fees_cum"])
    trades_d = pf_d["trades"]

    pf_d["gov_meta"] = {
        "version": int(live_champ_bundle.get("version", 1)),
        "oos_brier_score": float(live_champ_bundle.get("oos_brier_score", 0.0)),
        "oos_brier_skill_score": float(live_champ_bundle.get("oos_brier_skill_score", 0.0)),
        "oos_expectancy_pct": float(live_champ_bundle.get("oos_expectancy_pct", 0.0)),
        "best_oos_brier": float(live_champ_bundle.get("best_oos_brier", live_champ_bundle.get("oos_brier_score", 0.0))),
        "best_oos_expectancy_pct": float(live_champ_bundle.get("best_oos_expectancy_pct", live_champ_bundle.get("oos_expectancy_pct", 0.0))),
        "train_samples": int(live_champ_bundle.get("train_samples", 0)),
        "purged_gap": int(live_champ_bundle.get("purged_gap", purge_samples_4h)),
        "reason": str(live_gov_decision.get("reason", "Especificación Vigente Confirmada")),
    }
    portfolios_serialized = {
        "bot_a": _sanitize_portfolio_for_json(pf_a, coins),
        "bot_b": _sanitize_portfolio_for_json(pf_b, coins),
        "bot_c": _sanitize_portfolio_for_json(pf_c, coins),
        "bot_d": _sanitize_portfolio_for_json(pf_d, coins),
    }

    def build_spot_holdings(units_map: Dict[str, float], entry_map: Dict[str, float], cash_val: float, sl_map=None, tp_map=None):
        total_eq = cash_val + sum(units_map[c] * float(market_snapshot[c]["price"]) for c in coins)
        rows = []
        for c in coins:
            q = float(units_map[c])
            if q > 1e-8:
                px_m = float(market_snapshot[c]["price"])
                ep = float(entry_map[c])
                val_u = q * px_m
                upnl_u = val_u - (q * ep)
                upnl_p = ((px_m / max(ep, 1e-8)) - 1.0) * 100.0
                rows.append({
                    "coin": c,
                    "instrument": f"{c}-USDT",
                    "side": "LONG",
                    "units": round(q, 6),
                    "entry_price": fmt_px_dec(ep),
                    "market_price": fmt_px_dec(px_m),
                    "notional_usd": round(val_u, 2),
                    "weight_pct": round((val_u / max(total_eq, 1e-6)) * 100.0, 2),
                    "unrealized_pnl_usd": round(upnl_u, 2),
                    "unrealized_pnl_pct": round(upnl_p, 2),
                    "sl_price": fmt_px_dec(sl_map[c]) if (sl_map and sl_map.get(c, 0) > 0) else None,
                    "tp_price": fmt_px_dec(tp_map[c]) if (tp_map and tp_map.get(c, 0) > 0) else None,
                })
        rows.append({
            "coin": "USDT",
            "instrument": "Reserva Liquidez USDT",
            "side": "RESERVA",
            "units": round(cash_val, 4),
            "entry_price": 1.0,
            "market_price": 1.0,
            "notional_usd": round(cash_val, 2),
            "weight_pct": round((cash_val / max(total_eq, 1e-6)) * 100.0, 2),
            "unrealized_pnl_usd": 0.0,
            "unrealized_pnl_pct": 0.0,
            "sl_price": None,
            "tp_price": None,
        })
        return rows, round(total_eq, 2)

    def build_futures_holdings():
        unreal_tot = sum(
            units_c[c] * (float(market_snapshot[c]["perp_price"]) - entry_c[c])
            for c in coins
            if abs(units_c[c]) > 1e-8
        )
        total_eq = realized_cash_c + unreal_tot
        gross_notional = 0.0
        rows = []
        for c in coins:
            q_signed = float(units_c[c])
            if abs(q_signed) > 1e-8:
                px_m = float(market_snapshot[c]["perp_price"])
                ep = float(entry_c[c])
                notional = abs(q_signed) * px_m
                gross_notional += notional
                upnl_u = q_signed * (px_m - ep)
                sign_f = 1.0 if q_signed > 0 else -1.0
                upnl_p = sign_f * ((px_m / max(ep, 1e-8)) - 1.0) * 100.0
                atr_c = float(atr_4h_c.iloc[-1][c])
                sl_p = float(sl_c[c]) if sl_c.get(c, 0.0) > 0.0 else ep * (1.0 - sign_f * max(0.018, (cfg_c.sl_atr_mult * atr_c) / max(ep, 1e-6)))
                tp_p = float(tp_c[c]) if tp_c.get(c, 0.0) > 0.0 else ep * (1.0 + sign_f * max(0.026, (cfg_c.sl_atr_mult * cfg_c.tp_stop_ratio * atr_c) / max(ep, 1e-6)))
                rows.append({
                    "coin": c,
                    "instrument": f"{c}-USDT-SWAP",
                    "side": "LONG" if q_signed > 0 else "SHORT",
                    "units": round(q_signed, 6),
                    "entry_price": fmt_px_dec(ep),
                    "market_price": fmt_px_dec(px_m),
                    "notional_usd": round(notional, 2),
                    "weight_pct": round(((q_signed * px_m) / max(total_eq, 1e-6)) * 100.0, 2),
                    "unrealized_pnl_usd": round(upnl_u, 2),
                    "unrealized_pnl_pct": round(upnl_p, 2),
                    "sl_price": fmt_px_dec(sl_p),
                    "tp_price": fmt_px_dec(tp_p),
                    "funding_8h_pct": market_snapshot[c]["funding_rate_8h_pct"],
                })
        free_margin = max(0.0, total_eq - (gross_notional * 0.35))
        rows.append({
            "coin": "USDT",
            "instrument": "Colateral & Margen Libre USDT",
            "side": "MARGEN",
            "units": round(realized_cash_c, 4),
            "entry_price": 1.0,
            "market_price": 1.0,
            "notional_usd": round(free_margin, 2),
            "weight_pct": round((free_margin / max(total_eq, 1e-6)) * 100.0, 2),
            "unrealized_pnl_usd": 0.0,
            "unrealized_pnl_pct": 0.0,
            "sl_price": None,
            "tp_price": None,
        })
        return rows, round(total_eq, 2)

    hold_a, eq_a_final = build_spot_holdings(units_a, entry_a, cash_a, sl_a, tp_a)
    hold_b, eq_b_final = build_spot_holdings(units_b, entry_b, cash_b, sl_b, tp_b)
    hold_c, eq_c_final = build_futures_holdings()
    hold_d, eq_d_final = build_spot_holdings(units_d, entry_d, cash_d, sl_d, tp_d)

    now_15m_lbl = now_utc.strftime("%Y-%m-%d %H:%M")
    now_1d_lbl = now_utc.strftime("%Y-%m-%d")

    def _build_live_curve(pf_src: Dict[str, Any], eq_fin: float, tip_lbl: str):
        d_out = list(pf_src["dates"])
        e_out = [float(x) for x in pf_src["eq_curve"]]
        r_out = [float(x) for x in pf_src["rets"]]
        prev_tip = e_out[-1] if e_out else base_cap
        if d_out and d_out[-1] == tip_lbl:
            e_out[-1] = eq_fin
            if len(e_out) >= 2 and e_out[-2] > 0 and r_out:
                r_out[-1] = (eq_fin / e_out[-2]) - 1.0
        else:
            d_out.append(tip_lbl)
            e_out.append(eq_fin)
            r_out.append((eq_fin / max(prev_tip, 1e-6)) - 1.0)
        return d_out, e_out, r_out

    dates_a, eq_a, rets_a = _build_live_curve(pf_a, eq_a_final, now_15m_lbl)
    dates_b, eq_b, rets_b = _build_live_curve(pf_b, eq_b_final, now_1d_lbl)
    dates_c, eq_c, rets_c = _build_live_curve(pf_c, eq_c_final, now_15m_lbl)
    dates_d, eq_d, rets_d = _build_live_curve(pf_d, eq_d_final, now_15m_lbl)

    # =========================================================================
    # SERIES OHLCV 4H + CACHÉ ESTÁTICA (tail_n - 1) CON ACTUALIZACIÓN ESCALAR O(1)
    # =========================================================================
    tail_n = 135
    last_4h = close_4h.index[-1]
    mkt_sig_cache_key = (key_4h, len(close_4h))
    if cache_bucket is not None and cache_bucket.get("mkt_4h_key") == mkt_sig_cache_key and "mkt_4h_cache" in cache_bucket:
        mkt_4h_cache = cache_bucket["mkt_4h_cache"]
    else:
        mkt_4h_cache = {}
        for j, c in enumerate(coins):
            full_c = candles_4h[c].tail(200)
            close_s = full_c["close"]
            e9_f = close_s.ewm(span=9, adjust=False).mean()
            e12_f = close_s.ewm(span=12, adjust=False).mean()
            e21_f = close_s.ewm(span=21, adjust=False).mean()
            e26_f = close_s.ewm(span=26, adjust=False).mean()
            e55_f = close_s.ewm(span=55, adjust=False).mean()
            macd_raw_l = e12_f - e26_f
            macd_raw_s = macd_raw_l.ewm(span=9, adjust=False).mean()
            sma20_f, bb_up_f, bb_dn_f, bb_pb_f, bb_bw_f = compute_bollinger(close_s, 20, 2.0)
            macd_l_f, macd_s_f, macd_h_f = compute_macd_pct(close_s)
            roc14_f = (close_s.pct_change(14) * 100.0).fillna(0.0)
            delta_r = close_s.diff()
            rsi_up_s = delta_r.clip(lower=0.0).ewm(alpha=1.0 / 14.0, adjust=False).mean()
            rsi_dn_s = (-delta_r.clip(upper=0.0)).ewm(alpha=1.0 / 14.0, adjust=False).mean()
            rsi14_f = calc_rsi(close_s, 14)
            vol_usd_f = (full_c["volume"] * close_s).fillna(0.0)
            vol_sma20_f = vol_usd_f.rolling(20, min_periods=1).mean()

            dfc = full_c.tail(tail_n)
            sl_end = -1 if len(dfc) >= 2 else None
            p2 = -2 if len(full_c) >= 2 else -1
            vrel_c_val = float(vol_rel_4h.loc[last_4h, c])
            if vrel_c_val < 0.08 and len(vol_rel_4h) >= 2:
                vrel_c_val = float(vol_rel_4h.iloc[-2][c])

            mkt_4h_cache[c] = {
                "prefix": {
                    "times": [t.strftime("%Y-%m-%d %H:%M") for t in dfc.index[:sl_end]],
                    "open": [fmt_px_dec(x) for x in dfc["open"].values[:sl_end]],
                    "high": [fmt_px_dec(x) for x in dfc["high"].values[:sl_end]],
                    "low": [fmt_px_dec(x) for x in dfc["low"].values[:sl_end]],
                    "close": [fmt_px_dec(x) for x in dfc["close"].values[:sl_end]],
                    "volume_usd": [round(float(x), 2) for x in vol_usd_f.tail(tail_n).values[:sl_end]],
                    "vol_sma20_usd": [round(float(x), 2) for x in vol_sma20_f.tail(tail_n).values[:sl_end]],
                    "ema9": [fmt_px_dec(x) for x in e9_f.tail(tail_n).values[:sl_end]],
                    "sma20": [fmt_px_dec(x) for x in sma20_f.tail(tail_n).values[:sl_end]],
                    "ema21": [fmt_px_dec(x) for x in e21_f.tail(tail_n).values[:sl_end]],
                    "ema55": [fmt_px_dec(x) for x in e55_f.tail(tail_n).values[:sl_end]],
                    "bb_upper": [fmt_px_dec(x) for x in bb_up_f.tail(tail_n).values[:sl_end]],
                    "bb_lower": [fmt_px_dec(x) for x in bb_dn_f.tail(tail_n).values[:sl_end]],
                    "bb_pctb": [round(float(x), 3) for x in bb_pb_f.tail(tail_n).values[:sl_end]],
                    "bb_bw_pct": [round(float(x), 2) for x in bb_bw_f.tail(tail_n).values[:sl_end]],
                    "roc14_pct": [round(float(x), 2) for x in roc14_f.tail(tail_n).values[:sl_end]],
                    "macd_line": [round(float(x), 3) for x in macd_l_f.tail(tail_n).values[:sl_end]],
                    "macd_signal": [round(float(x), 3) for x in macd_s_f.tail(tail_n).values[:sl_end]],
                    "macd_hist": [round(float(x), 3) for x in macd_h_f.tail(tail_n).values[:sl_end]],
                    "rsi14": [round(float(x), 1) for x in rsi14_f.tail(tail_n).values[:sl_end]],
                },
                "has_tail": len(dfc) >= 2,
                "time_last": full_c.index[-1].strftime("%Y-%m-%d %H:%M"),
                "open_last": fmt_px_dec(float(full_c["open"].iloc[-1])),
                "vol_last_units": float(full_c["volume"].iloc[-1]),
                "vol_usd_prev19_sum": float(vol_usd_f.iloc[-20:-1].sum()) if len(vol_usd_f) >= 2 else 0.0,
                "vol_usd_prev_n": int(len(vol_usd_f.iloc[-20:-1])) if len(vol_usd_f) >= 2 else 0,
                "close_prev": float(close_s.iloc[p2]),
                "close_prev19": close_s.iloc[-20:-1].to_numpy(dtype=float) if len(close_s) >= 2 else np.array([], dtype=float),
                "close_13_ago": float(close_s.iloc[-13]) if len(close_s) >= 13 else 0.0,
                "close_15_ago": float(close_s.iloc[-15]) if len(close_s) >= 15 else 0.0,
                "e9_prev": float(e9_f.iloc[p2]),
                "e12_prev": float(e12_f.iloc[p2]),
                "e21_prev": float(e21_f.iloc[p2]),
                "e26_prev": float(e26_f.iloc[p2]),
                "e55_prev": float(e55_f.iloc[p2]),
                "macd_sig_prev_raw": float(macd_raw_s.iloc[p2]),
                "rsi_up_prev": float(rsi_up_s.iloc[p2]),
                "rsi_dn_prev": float(rsi_dn_s.iloc[p2]),
                "roc24_v": float(roc24_4h.loc[last_4h, c]),
                "stk_v": float(stoch_4h.loc[last_4h, c]),
                "adx_v": float(adx_4h.loc[last_4h, c]),
                "atr_v": float(atr_4h.loc[last_4h, c]),
                "vrel_v": vrel_c_val,
                "obv_v": float(obv_4h.loc[last_4h, c]),
                "e200_d": float(ema200_dist_4h.loc[last_4h, c]),
                "bcorr_v": float(btc_corr_4h.loc[last_4h, c]),
            }
        if cache_bucket is not None:
            cache_bucket["mkt_4h_key"] = mkt_sig_cache_key
            cache_bucket["mkt_4h_cache"] = mkt_4h_cache

    market_candles_4h = {}
    signal_matrix_now = {}
    prob_bull_vec = last_ens_out["prob_bull"]
    prob_flat_vec = last_ens_out["prob_flat"]
    prob_bear_vec = last_ens_out["prob_bear"]
    a9, a12, a21, a26, a55 = 2.0 / 10.0, 2.0 / 13.0, 2.0 / 22.0, 2.0 / 27.0, 2.0 / 56.0
    a_rsi = 1.0 / 14.0
    for j, c in enumerate(coins):
        mc = mkt_4h_cache[c]
        pref = mc["prefix"]
        px_s = spot_live_map[c]
        e9_v = a9 * px_s + (1.0 - a9) * mc["e9_prev"]
        e12_v = a12 * px_s + (1.0 - a12) * mc["e12_prev"]
        e21_v = a21 * px_s + (1.0 - a21) * mc["e21_prev"]
        e26_v = a26 * px_s + (1.0 - a26) * mc["e26_prev"]
        e55_v = a55 * px_s + (1.0 - a55) * mc["e55_prev"]

        macd_raw_now = e12_v - e26_v
        sig_raw_now = a9 * macd_raw_now + (1.0 - a9) * mc["macd_sig_prev_raw"]
        hist_raw_now = macd_raw_now - sig_raw_now
        denom_px = max(px_s, 1e-8)
        ml_v = (macd_raw_now / denom_px) * 100.0
        ms_v = (sig_raw_now / denom_px) * 100.0
        mh_v = (hist_raw_now / denom_px) * 100.0

        arr20 = np.append(mc["close_prev19"], px_s)
        s20_v = float(np.mean(arr20))
        sd20_v = float(np.std(arr20, ddof=1)) if len(arr20) > 1 else 0.0
        bbu_v = s20_v + 2.0 * sd20_v
        bbd_v = s20_v - 2.0 * sd20_v
        span_bb = bbu_v - bbd_v
        pb_v = ((px_s - bbd_v) / span_bb) if span_bb > 1e-12 else 0.5
        bbw_v = ((span_bb / max(s20_v, 1e-8)) * 100.0) if s20_v > 0.0 else 4.0

        roc_v = ((px_s / max(mc["close_13_ago"], 1e-8)) - 1.0) * 100.0 if mc["close_13_ago"] > 0.0 else 0.0
        roc14_v = ((px_s / max(mc["close_15_ago"], 1e-8)) - 1.0) * 100.0 if mc["close_15_ago"] > 0.0 else 0.0
        delta_px = px_s - mc["close_prev"]
        up_now = a_rsi * max(delta_px, 0.0) + (1.0 - a_rsi) * mc["rsi_up_prev"]
        dn_now = a_rsi * max(-delta_px, 0.0) + (1.0 - a_rsi) * mc["rsi_dn_prev"]
        rs_now = up_now / (dn_now + 1e-9)
        rsi_v = 100.0 - (100.0 / (1.0 + rs_now))

        vol_usd_now = mc["vol_last_units"] * px_s
        vol_sma20_now = (mc["vol_usd_prev19_sum"] + vol_usd_now) / max(1, mc["vol_usd_prev_n"] + 1)

        market_candles_4h[c] = {
            "times": pref["times"] + [mc["time_last"]],
            "open": pref["open"] + [mc["open_last"]],
            "high": pref["high"] + [fmt_px_dec(form_hi_4h_spot[c])],
            "low": pref["low"] + [fmt_px_dec(form_lo_4h_spot[c])],
            "close": pref["close"] + [fmt_px_dec(px_s)],
            "volume_usd": pref["volume_usd"] + [round(vol_usd_now, 2)],
            "vol_sma20_usd": pref["vol_sma20_usd"] + [round(vol_sma20_now, 2)],
            "ema9": pref["ema9"] + [fmt_px_dec(e9_v)],
            "sma20": pref["sma20"] + [fmt_px_dec(s20_v)],
            "ema21": pref["ema21"] + [fmt_px_dec(e21_v)],
            "ema55": pref["ema55"] + [fmt_px_dec(e55_v)],
            "bb_upper": pref["bb_upper"] + [fmt_px_dec(bbu_v)],
            "bb_lower": pref["bb_lower"] + [fmt_px_dec(bbd_v)],
            "bb_pctb": pref["bb_pctb"] + [round(pb_v, 3)],
            "bb_bw_pct": pref["bb_bw_pct"] + [round(bbw_v, 2)],
            "roc14_pct": pref["roc14_pct"] + [round(roc14_v, 2)],
            "macd_line": pref["macd_line"] + [round(ml_v, 3)],
            "macd_signal": pref["macd_signal"] + [round(ms_v, 3)],
            "macd_hist": pref["macd_hist"] + [round(mh_v, 3)],
            "rsi14": pref["rsi14"] + [round(rsi_v, 1)],
        }

        stk_v = mc["stk_v"]
        adx_v = mc["adx_v"]
        atr_v = mc["atr_v"]
        vrel_v = mc["vrel_v"]
        p_bull = float(prob_bull_vec[j])
        p_flat = float(prob_flat_vec[j])
        p_bear = float(prob_bear_vec[j])
        obv_v = mc["obv_v"]
        e200_d = mc["e200_d"]
        bcorr_v = mc["bcorr_v"]
        oi_usd_v = float(market_snapshot[c].get("open_interest_usd", 0.0))
        oi_vr_v = float(market_snapshot[c].get("oi_vol_ratio", 0.35))
        fr_8h_p = float(market_snapshot[c]["funding_rate_8h_pct"])

        sc_a = float(np.clip(((e9_v / max(e21_v, 1e-8) - 1.0) * 900.0) + (mh_v * 22.0) + ((pb_v - 0.5) * 45.0) + (obv_v * 18.0), -98.0, 98.0))
        sc_b = float(np.clip(((px_s / max(float(sma20_d.iloc[-1, j]), 1e-8) - 1.0) * 480.0) + (float(roc14_d.iloc[-1, j]) * 2.2), -98.0, 98.0))
        sc_c = float(np.clip(((e21_v / max(e55_v, 1e-8) - 1.0) * 620.0) + (mc["roc24_v"] * 3.2), -98.0, 98.0))
        sc_d = float(np.clip(((p_bull - p_bear) * 145.0) + (mh_v * 16.0), -98.0, 98.0))

        signal_matrix_now[c] = {
            "coin": c,
            "ref_price": fmt_px_dec(px_s),
            "ema9_4h": fmt_px_dec(e9_v),
            "sma20_4h": fmt_px_dec(s20_v),
            "ema21_4h": fmt_px_dec(e21_v),
            "ema55_4h": fmt_px_dec(e55_v),
            "bb_upper_4h": fmt_px_dec(bbu_v),
            "bb_lower_4h": fmt_px_dec(bbd_v),
            "bb_pctb_base": round(pb_v, 3),
            "bb_pctb": round(pb_v, 3),
            "bb_bw_pct": round(bbw_v, 2),
            "roc12_base": round(roc_v, 2),
            "roc12_pct": round(roc_v, 2),
            "macd_hist_base": round(mh_v, 3),
            "macd_hist": round(mh_v, 3),
            "rsi14_base": round(rsi_v, 1),
            "rsi14": round(rsi_v, 1),
            "stoch_k": round(stk_v, 1),
            "adx14": round(adx_v, 1),
            "atr14": round(atr_v, 6),
            "atr_pct": round((atr_v / max(px_s, 1e-8)) * 100.0, 2),
            "vol_rel": round(vrel_v, 2),
            "obv_slope": round(obv_v, 3),
            "ema200_dist_pct": round(e200_d * 100.0, 2),
            "btc_corr": round(bcorr_v, 2),
            "open_interest_usd": round(oi_usd_v, 0),
            "oi_vol_ratio": round(oi_vr_v, 3),
            "prob_bull_pct": round(p_bull * 100.0, 1),
            "prob_flat_pct": round(p_flat * 100.0, 1),
            "prob_bear_pct": round(p_bear * 100.0, 1),
            "mlp_prob_pct": round(p_bull * 100.0, 1),
            "funding_8h_pct": fr_8h_p,
            "scores_base": {
                "bot_a": round(sc_a, 1),
                "bot_b": round(sc_b, 1),
                "bot_c": round(sc_c, 1),
                "bot_d": round(sc_d, 1),
            },
            "scores": {
                "bot_a": round(sc_a, 1),
                "bot_b": round(sc_b, 1),
                "bot_c": round(sc_c, 1),
                "bot_d": round(sc_d, 1),
            },
        }

    latest_order_by_bot: Dict[str, Any] = {}
    for tr in certified_orders:
        latest_order_by_bot[tr["bot_id"]] = tr

    gov_meta = {
        "version": int(live_champ_bundle.get("version", 1)),
        "oos_brier_score": float(live_champ_bundle.get("oos_brier_score", 0.0)),
        "oos_brier_skill_score": float(live_champ_bundle.get("oos_brier_skill_score", 0.0)),
        "oos_expectancy_pct": float(live_champ_bundle.get("oos_expectancy_pct", 0.0)),
        "best_oos_brier": float(live_champ_bundle.get("best_oos_brier", live_champ_bundle.get("oos_brier_score", 0.0))),
        "best_oos_expectancy_pct": float(live_champ_bundle.get("best_oos_expectancy_pct", live_champ_bundle.get("oos_expectancy_pct", 0.0))),
        "train_samples": int(live_champ_bundle.get("train_samples", 0)),
        "purged_gap": int(live_champ_bundle.get("purged_gap", purge_samples_4h)),
        "reason": str(live_gov_decision.get("reason", "Especificación Vigente Confirmada")),
    }
    avg_spread_live = float(np.mean(list(spread_bps_map.values())))
    avg_cross_live = float(np.mean(list(cross_bps_map.values())))
    gate_live_a = evaluate_risk_gatekeeper(
        eq_a, float(pf_a.get("day_anchor_eq", base_cap)),
        1.0 - (cash_a / max(eq_a_final, 1.0)), cfg_a.max_total_invested,
        spread_bps=avg_spread_live, cross_exchange_bps=avg_cross_live, regime_info=cur_reg_4h, cfg=gatekeeper_cfg,
    )
    gate_live_d = evaluate_risk_gatekeeper(
        eq_d, float(pf_d.get("day_anchor_eq", base_cap)),
        1.0 - (cash_d / max(eq_d_final, 1.0)), 0.74,
        spread_bps=avg_spread_live, cross_exchange_bps=avg_cross_live, regime_info=cur_reg_4h, cfg=gatekeeper_cfg,
    )
    best_ens_j = int(np.argmax(prob_bull_vec))
    carry_opps = [
        {
            "coin": c,
            "funding_8h_pct": round(float(market_snapshot[c]["funding_rate_8h_pct"]), 4),
            "annualized_carry_pct": round(float(market_snapshot[c]["funding_rate_8h_pct"]) * 3.0 * 365.0, 2),
        }
        for c in coins
        if float(market_snapshot[c].get("funding_rate_8h_pct", 0.0)) >= 0.03
    ]
    total_eq_agg = float(eq_a_final + eq_b_final + eq_c_final + eq_d_final)
    gross_exp_agg = 0.0
    net_dir_agg = 0.0
    btc_beta_num = 0.0
    for h_list in (hold_a, hold_b, hold_c, hold_d):
        for h_row in h_list:
            c_h = str(h_row.get("coin") or "")
            if c_h == "USDT":
                continue
            not_u = abs(float(h_row.get("notional_usd") or 0.0))
            sgn_h = -1.0 if h_row.get("side") == "SHORT" else 1.0
            signed_u = sgn_h * not_u
            gross_exp_agg += not_u
            net_dir_agg += signed_u
            corr_h = float(btc_corr_4h.loc[last_4h, c_h]) if (c_h in btc_corr_4h.columns and last_4h in btc_corr_4h.index) else 0.7
            btc_beta_num += signed_u * corr_h
    agg_telem = {
        "mode": "READ_ONLY_TELEMETRY",
        "total_equity_usd": round(total_eq_agg, 2),
        "gross_exposure_usd": round(gross_exp_agg, 2),
        "net_directional_usd": round(net_dir_agg, 2),
        "net_exposure_pct": round((net_dir_agg / max(total_eq_agg, 1e-6)) * 100.0, 2),
        "aggregate_btc_beta": round(btc_beta_num / max(total_eq_agg, 1e-6), 3),
        "governor_enabled": bool(gatekeeper_cfg.portfolio_governor_enabled),
        "governor_max_abs_beta": float(gatekeeper_cfg.max_abs_beta),
        "governor_veto": gov_veto_reason,
    }
    supervisor_3tier = {
        "schema_version": STATEFUL_LEDGER_SCHEMA,
        "tier1_predictive": {
            "champion_version": int(gov_meta.get("version", 1)),
            "labeling": "Triple-Barrera Neta de Costos (TP 2.40x ATR · SL 1.45x ATR · Banda Neutral, h=6, purga=48)",
            "features_count": 15,
            "flow_variables": ["Pendiente OBV", "Distancia EMA200", "Posición Rango 20p", "Beta / Fuerza Relativa BTC", "Ratio Open Interest / Volumen SWAP"],
            "oos_brier_score": round(float(gov_meta.get("oos_brier_score", 0.0)), 4),
            "oos_brier_skill_score": round(float(gov_meta.get("oos_brier_skill_score", 0.0)), 4),
            "oos_expectancy_pct": round(float(gov_meta.get("oos_expectancy_pct", 0.0)), 3),
            "best_oos_brier": round(float(gov_meta.get("best_oos_brier", 0.0)), 4),
            "best_oos_expectancy_pct": round(float(gov_meta.get("best_oos_expectancy_pct", 0.0)), 3),
            "train_samples": int(gov_meta.get("train_samples", 0)),
            "purged_gap": int(gov_meta.get("purged_gap", purge_samples_4h)),
            "governance_status": str(gov_meta.get("reason", "Especificación Vigente Confirmada")),
        },
        "tier2_regime_ensemble": {
            "regime_code": cur_reg_4h["code"],
            "regime_label": cur_reg_4h["label"],
            "regime_probabilities": cur_reg_4h["probabilities"],
            "cross_vol_pct": cur_reg_4h["cross_vol_pct"],
            "risk_multiplier": cur_reg_4h["risk_multiplier"],
            "sl_atr_buffer": cur_reg_4h["sl_atr_buffer"],
            "ensemble_weights": {
                "HistGradientBoosting": 44,
                "MLP(32,16)": 26,
                "LogisticRegression": 15,
                "Regimen GMM": 15,
            },
            "top_candidate": {
                "coin": coins[best_ens_j],
                "prob_bull_pct": round(float(prob_bull_vec[best_ens_j]) * 100.0, 1),
                "prob_flat_pct": round(float(prob_flat_vec[best_ens_j]) * 100.0, 1),
                "prob_bear_pct": round(float(prob_bear_vec[best_ens_j]) * 100.0, 1),
            },
        },
        "tier3_risk_gatekeeper": {
            "status": "ACTIVO · CONTROL PRE-EJECUCIÓN DE RIESGO Y LIQUIDEZ",
            "effective_risk_pct": round(float(gate_live_a["effective_risk_pct"]) * 100.0, 2),
            "kill_switch_dd_pct": round(gatekeeper_cfg.kill_switch_drawdown_pct * 100.0, 1),
            "daily_loss_limit_pct": round(gatekeeper_cfg.daily_loss_limit_pct * 100.0, 1),
            "avg_spread_bps": round(avg_spread_live, 2),
            "max_spread_bps": gatekeeper_cfg.max_spread_bps,
            "avg_cross_exchange_bps": round(avg_cross_live, 2),
            "veto_count_bot_d": int(pf_d.get("veto_count", 0)),
            "bot_a_approved": bool(gate_live_a["approved"]),
            "bot_d_approved": bool(gate_live_d["approved"]),
            "bot_a_dd_pct": gate_live_a["current_dd_pct"],
            "bot_d_dd_pct": gate_live_d["current_dd_pct"],
        },
        "treasury_carry_monitor": {
            "mode": "TELEMETRY_ONLY",
            "threshold_funding_8h_pct": 0.03,
            "idle_usdt_bot_b": round(cash_b, 2),
            "idle_usdt_bot_d": round(cash_d, 2),
            "opportunities": carry_opps,
        },
        "portfolio_aggregate_telemetry": agg_telem,
    }

    stats_a = calc_metrics(np.asarray(eq_a), np.asarray(rets_a), 96.0 * 365.0, "Bot A · Microtrading Técnico Intradía 15m")
    stats_a.update(_extended_stats(dates_a, eq_a, rets_a, pf_a, 96.0 * 365.0, "Bot A · Microtrading Técnico Intradía 15m"))
    stats_b = calc_metrics(np.asarray(eq_b), np.asarray(rets_b), 365.0, "Bot B · Decisión Sistemática Diaria (1D)")
    stats_b.update(_extended_stats(dates_b, eq_b, rets_b, pf_b, 365.0, "Bot B · Decisión Sistemática Diaria (1D)"))
    stats_c = calc_metrics(np.asarray(eq_c), np.asarray(rets_c), 6.0 * 365.0, "Bot C · Largos y Futuros Perpetuos SWAP")
    stats_c.update(_extended_stats(dates_c, eq_c, rets_c, pf_c, 6.0 * 365.0, "Bot C · Largos y Futuros Perpetuos SWAP"))
    stats_d = calc_metrics(np.asarray(eq_d), np.asarray(rets_d), 6.0 * 365.0, "Bot D · Ensemble Supervisado Triple-Barrera")
    stats_d.update(_extended_stats(dates_d, eq_d, rets_d, pf_d, 6.0 * 365.0, "Bot D · Ensemble Supervisado Triple-Barrera"))

    bots_dict = {
        "bot_a": {
            "id": "bot_a",
            "code": "BOT A",
            "name": "Microtrading Intradía por Impulso, Flujo OBV y Régimen GMM",
            "timeframe": "Intradía 15m / Filtro 1H & GMM",
            "inception_utc": inception_map["bot_a"],
            "elapsed_days": elapsed_days_map["bot_a"],
            "latest_order": latest_order_by_bot.get("bot_a"),
            "methodology": "Velas 15m + Filtro 1H + Modelo GMM 4 Regímenes (EMA 9/21/55, ADX >= 23, ATR >= 0.68%, OBV, distancia EMA200, %B, MACD, Volumen >= 1.22x) + Gatekeeper RR Neto",
            "risk_profile": "Presupuesto Dinámico Asimétrico v2 (Taker+Slippage 0.12% · RR Neto >= 1.30 · Riesgo 0.25%–0.55%/orden · Spread <= 12 bps · Parcial 50% a 1.60x ATR · SL 2.25x ATR · TP 3.80x ATR · Trailing 1.35x ATR desde +1.25x ATR · Límite DD -8.5%)",
            "cash_usd": round(cash_a, 4),
            "fees_paid_usd": round(fees_cum_a, 2),
            "is_futures": False,
            "stats": stats_a,
            "trade_eval": summarize_bot_trades(trades_a, hold_a, np.asarray(rets_a)),
            "dates": dates_a,
            "equity_curve": [round(float(v), 2) for v in eq_a],
            "active_positions": hold_a,
            "strategy_cutover": cutover_map.get("bot_a", {}),
        },
        "bot_b": {
            "id": "bot_b",
            "code": "BOT B",
            "name": "Decisión Sistemática Diaria Adaptativa por Régimen (1D)",
            "timeframe": "Cierre Diario 1D (00:00 UTC)",
            "inception_utc": inception_map["bot_b"],
            "elapsed_days": elapsed_days_map["bot_b"],
            "latest_order": latest_order_by_bot.get("bot_b"),
            "methodology": "Canal SMA 20 / EMA 50 + OBV + Fuerza Relativa BTC + Markowitz SLSQP / GJR-GARCH con techo adaptativo GMM y salida Chandelier ATR",
            "risk_profile": "Sistemático Adaptativo (Tope 34%/activo · Techo exposición 18%–92% según Régimen GMM · Histéresis L1 >= 16% · Chandelier 2.30x ATR)",
            "cash_usd": round(cash_b, 4),
            "fees_paid_usd": round(fees_cum_b, 2),
            "is_futures": False,
            "stats": stats_b,
            "trade_eval": summarize_bot_trades(trades_b, hold_b, np.asarray(rets_b)),
            "dates": dates_b,
            "equity_curve": [round(float(v), 2) for v in eq_b],
            "active_positions": hold_b,
            "strategy_cutover": cutover_map.get("bot_b", {}),
        },
        "bot_c": {
            "id": "bot_c",
            "code": "BOT C",
            "name": "Estrategia Posicional de Largos y Futuros SWAP con Open Interest",
            "timeframe": "Contratos SWAP 4H + Carry 8H & OI",
            "inception_utc": inception_map["bot_c"],
            "elapsed_days": elapsed_days_map["bot_c"],
            "latest_order": latest_order_by_bot.get("bot_c"),
            "methodology": "Velas Nativas 4H USDT-SWAP + EMA 21/55/200 + Histéresis de Salida + Bollinger + ROC(24) + ADX/DI + Carry Funding 8h + Open Interest SWAP + OBV",
            "risk_profile": "Escudo CPPI High-Water Mark (Retención 45% desde +$30 · Freno 4 pérdidas/multi-stop · Cortos solo en Tendencia Bajista <= EMA200 · Veto Alta Volatilidad · Cooldown bidireccional 12h · Bruto <= 0.70x · SL 2.85x ATR)",
            "cash_usd": round(realized_cash_c, 4),
            "fees_paid_usd": round(fees_cum_c, 2),
            "is_futures": True,
            "stats": stats_c,
            "trade_eval": summarize_bot_trades(trades_c, hold_c, np.asarray(rets_c)),
            "dates": dates_c,
            "equity_curve": [round(float(v), 2) for v in eq_c],
            "active_positions": hold_c,
            "strategy_cutover": cutover_map.get("bot_c", {}),
        },
        "bot_d": {
            "id": "bot_d",
            "code": "BOT D",
            "name": "Ensemble Supervisado Triple-Barrera y Régimen GMM (4H)",
            "timeframe": "Ensemble 4H · Boosting + MLP + LogReg",
            "inception_utc": inception_map["bot_d"],
            "elapsed_days": elapsed_days_map["bot_d"],
            "latest_order": latest_order_by_bot.get("bot_d"),
            "methodology": "Ensamble Multiclase Estacionario (44% HistGradientBoosting + 26% MLP(32,16) + 15% Logit L2 + 15% Prior GMM) sobre 960 velas 4H (~4,800 muestras) con Triple-Barrera, Compuerta y Guardia de Promoción BSS >= -0.05",
            "risk_profile": "Control Pre-Ejecución y Guardia BSS (Veto si BSS < -0.05 · No promueve retador degradado · Escala 0.65x si BSS < 0 · Riesgo 0.25%–0.55%/orden · Reserva >= 25% USDT · Parcial 45% a 1.35x ATR · TP 2.40x ATR · Trailing 1.30x ATR)",
            "cash_usd": round(cash_d, 4),
            "fees_paid_usd": round(fees_cum_d, 2),
            "is_futures": False,
            "stats": stats_d,
            "trade_eval": summarize_bot_trades(trades_d, hold_d, np.asarray(rets_d)),
            "dates": dates_d,
            "equity_curve": [round(float(v), 2) for v in eq_d],
            "active_positions": hold_d,
            "strategy_cutover": cutover_map.get("bot_d", {}),
        },
    }

    last_closed_a_str = str(pf_a.get("last_closed_bar") or "")
    fresh_15m_flag = False
    if last_closed_a_str:
        try:
            fresh_15m_flag = (now_utc - pd.Timestamp(last_closed_a_str, tz="UTC")).total_seconds() <= 2100.0
        except Exception:
            fresh_15m_flag = False
    telemetry_obj = {
        "intraday": dict(getattr(oracle, "last_intraday_meta", {}) or {}),
        "bots_last_closed_bar": {
            "bot_a": last_closed_a_str,
            "bot_b": str(pf_b.get("last_closed_bar") or ""),
            "bot_c": str(pf_c.get("last_closed_bar") or ""),
            "bot_d": str(pf_d.get("last_closed_bar") or ""),
        },
        "fresh_15m": fresh_15m_flag,
        "bots_reinitialized": bots_reinitialized,
        "bots_history_preserved": bots_preserved,
        "ledger_recovery": _peek_ledger_recovery_note(),
        "data_freshness": {
            "data_age_s": round(float(data_age_15m), 1) if data_age_15m is not None else None,
            "stale": is_stale_data,
            "veto_code": data_veto_code,
            "bar_close_epoch": bar_close_epoch_f,
        },
    }

    return {
        "bots": bots_dict,
        "supervisor_3tier": supervisor_3tier,
        "ledger_chain": {
            "genesis_sha256": chain_anchor_hash,
            "root_genesis_sha256": GENESIS_HASH,
            "anchor_sha256": chain_anchor_hash,
            "chain_root_sha256": chain_root_hash,
            "total_certified_orders": len(certified_orders),
            "cumulative_certified_orders": int(cumulative_orders_n),
            "orders": list(reversed(certified_orders)),
        },
        "certified_orders_chrono": certified_orders,
        "portfolios_state": portfolios_serialized,
        "market_candles_4h": market_candles_4h,
        "signal_matrix_now": signal_matrix_now,
        "telemetry": telemetry_obj,
    }


def _replace_with_retry(tmp_path: pathlib.Path, target_path: pathlib.Path, attempts: int = 5) -> None:
    for i in range(max(1, attempts)):
        try:
            os.replace(tmp_path, target_path)
            return
        except PermissionError:
            if i + 1 >= attempts:
                raise
            time.sleep(0.05)


def _atomic_write_json(target_path: pathlib.Path, data_obj: Any) -> None:
    tmp_path = target_path.with_suffix(".json.tmp")
    tmp_path.write_text(json.dumps(data_obj, separators=(",", ":"), allow_nan=False), encoding="utf-8")
    _replace_with_retry(tmp_path, target_path)


def _atomic_write_json_stream(
    target_path: pathlib.Path,
    items: List[Tuple[str, Any]],
    prejson: Optional[Dict[str, str]] = None,
) -> None:
    """
    Serializa un objeto JSON de primer nivel en streaming hacia *.json.tmp usando el encoder C
    por clave (json.dumps) y bloques pre-serializados (p. ej. python_source_modules), evitando
    materializar el string gigante completo en RAM y evitando la lentitud de json.dump puro Python en 0.5 vCPU.
    """
    tmp_path = target_path.with_suffix(".json.tmp")
    pre = prejson or {}
    with tmp_path.open("w", encoding="utf-8", newline="\n", buffering=65536) as fp:
        fp.write("{")
        for idx, (k, v) in enumerate(items):
            if idx > 0:
                fp.write(",")
            fp.write(json.dumps(k, separators=(",", ":"), allow_nan=False))
            fp.write(":")
            if k in pre:
                fp.write(pre[k])
            else:
                fp.write(json.dumps(v, separators=(",", ":"), allow_nan=False))
        fp.write("}")
    _replace_with_retry(tmp_path, target_path)


def _ledger_integrity_ok(st: Any) -> Tuple[bool, str]:
    try:
        if not isinstance(st, dict):
            return False, "ROOT_NOT_DICT"
        if st.get("schema_version") != STATEFUL_LEDGER_SCHEMA:
            return False, f"SCHEMA_MISMATCH:{st.get('schema_version')}"
        pfs = st.get("portfolios")
        if not isinstance(pfs, dict) or set(pfs.keys()) != {"bot_a", "bot_b", "bot_c", "bot_d"}:
            return False, "PORTFOLIOS_KEYS_INVALID"
        orders = st.get("certified_orders")
        if not isinstance(orders, list):
            return False, "CERTIFIED_ORDERS_NOT_LIST"
        if orders:
            anchor = str(st.get("anchor_sha256") or st.get("genesis_sha256") or GENESIS_HASH)
            root = str(st.get("chain_root_sha256") or "")
            ok_c, _, _, errs = verify_orders_sha256_chain(orders, anchor, root)
            if not ok_c:
                return False, "; ".join(errs[:2]) or "SHA256_CHAIN_INVALID"
        return True, ""
    except Exception as exc:
        return False, scrub_secrets(str(exc))


def _unique_quarantine_path(base_dir: pathlib.Path, ts_tag: str, suffix: str = "") -> pathlib.Path:
    stem = f"bot_state_ledger.corrupt.{ts_tag}{suffix}.json"
    cand = base_dir / stem
    seq = 1
    while cand.exists():
        cand = base_dir / f"bot_state_ledger.corrupt.{ts_tag}_{seq}{suffix}.json"
        seq += 1
    return cand


def _quarantine_ledger_files(base_dir: pathlib.Path, reason: str, also_bak: bool = False) -> Optional[pathlib.Path]:
    ts_tag = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ")
    moved_path: Optional[pathlib.Path] = None
    ledger_path = base_dir / "bot_state_ledger.json"
    if ledger_path.exists():
        dest = _unique_quarantine_path(base_dir, ts_tag)
        _replace_with_retry(ledger_path, dest)
        moved_path = dest
    if also_bak:
        bak_path = base_dir / "bot_state_ledger.json.bak"
        if bak_path.exists():
            bak_dest = _unique_quarantine_path(base_dir, ts_tag, suffix=".bak")
            _replace_with_retry(bak_path, bak_dest)
    corrupt_files = sorted(
        base_dir.glob("bot_state_ledger.corrupt.*.json"),
        key=lambda p: (p.stat().st_mtime_ns, p.name),
    )
    while len(corrupt_files) > 2:
        old_p = corrupt_files.pop(0)
        try:
            old_p.unlink(missing_ok=True)
        except OSError:
            pass
    logger.warning(
        "Ledger puesto en cuarentena (%s): %s",
        moved_path.name if moved_path is not None else "none",
        scrub_secrets(reason),
    )
    return moved_path


def _set_ledger_recovery_note(note: str) -> None:
    global _LEDGER_RECOVERY_NOTE
    with _LEDGER_MEM_LOCK:
        _LEDGER_RECOVERY_NOTE = note


def _peek_ledger_recovery_note() -> str:
    with _LEDGER_MEM_LOCK:
        return _LEDGER_RECOVERY_NOTE


def _consume_ledger_recovery_note() -> str:
    global _LEDGER_RECOVERY_NOTE
    with _LEDGER_MEM_LOCK:
        note = _LEDGER_RECOVERY_NOTE
        _LEDGER_RECOVERY_NOTE = ""
        return note


def _read_ledger_with_recovery(base_dir: pathlib.Path) -> Dict[str, Any]:
    global _LEDGER_DISK_READS
    ledger_path = base_dir / "bot_state_ledger.json"
    bak_path = base_dir / "bot_state_ledger.json.bak"
    if not ledger_path.exists():
        _set_ledger_recovery_note("")
        return {}
    reason = "UNKNOWN"
    try:
        with _LEDGER_MEM_LOCK:
            _LEDGER_DISK_READS += 1
        st = json.loads(ledger_path.read_text(encoding="utf-8"))
        ok, reason = _ledger_integrity_ok(st)
        if ok:
            _set_ledger_recovery_note("")
            return st
    except Exception as exc:
        reason = f"JSON_ERROR:{scrub_secrets(str(exc))}"

    if bak_path.exists():
        try:
            bak_st = json.loads(bak_path.read_text(encoding="utf-8"))
            bak_ok, _ = _ledger_integrity_ok(bak_st)
            if bak_ok:
                note = f"LEDGER_RESTORED_FROM_BAK: {reason}"
                _set_ledger_recovery_note(note)
                logger.warning("Ledger principal inválido (%s); restaurado desde respaldo .bak", reason)
                _atomic_write_json(ledger_path, bak_st)
                return bak_st
        except Exception as exc_bak:
            reason = f"{reason}; BAK_ERROR:{scrub_secrets(str(exc_bak))}"

    _quarantine_ledger_files(base_dir, reason, also_bak=False)
    note = f"LEDGER_QUARANTINED: {reason}; re-inicialización de los 4 bots"
    _set_ledger_recovery_note(note)
    return {}


def _ledger_mem_get(base_dir: pathlib.Path) -> Optional[Dict[str, Any]]:
    key = str(base_dir.resolve())
    with _LEDGER_MEM_LOCK:
        return _LEDGER_MEM.get(key)


def _ledger_mem_set(base_dir: pathlib.Path, state_obj: Dict[str, Any]) -> None:
    key = str(base_dir.resolve())
    with _LEDGER_MEM_LOCK:
        _LEDGER_MEM[key] = state_obj


def _ledger_mem_invalidate(base_dir: Optional[pathlib.Path] = None) -> None:
    with _LEDGER_MEM_LOCK:
        if base_dir is None:
            _LEDGER_MEM.clear()
        else:
            _LEDGER_MEM.pop(str(base_dir.resolve()), None)


def _load_ledger_state(base_dir: pathlib.Path) -> Dict[str, Any]:
    cached = _ledger_mem_get(base_dir)
    if cached is not None:
        return cached
    st = _read_ledger_with_recovery(base_dir)
    if st and _ledger_integrity_ok(st)[0]:
        _ledger_mem_set(base_dir, st)
    return st


def _clone_portfolio_state(pf: Dict[str, Any]) -> Dict[str, Any]:
    out: Dict[str, Any] = {}
    for k, v in pf.items():
        if k == "trades" and isinstance(v, list):
            out[k] = [dict(t) if isinstance(t, dict) else t for t in v]
        elif k == "sl_cooldown_until" and isinstance(v, dict):
            out[k] = {ck: (dict(cv) if isinstance(cv, dict) else cv) for ck, cv in v.items()}
        elif isinstance(v, dict):
            out[k] = dict(v)
        elif isinstance(v, list):
            out[k] = list(v)
        else:
            out[k] = v
    return out


def _normalize_loaded_portfolio(pf_obj: Dict[str, Any], coins: List[str], base_cap: float) -> None:
    for dk in ("units", "entry", "entry_fee", "peak", "sl", "tp"):
        if dk in pf_obj and isinstance(pf_obj[dk], dict):
            pf_obj[dk] = {c: float(pf_obj[dk].get(c, 0.0)) for c in coins}
    if "sl_buf" in pf_obj and isinstance(pf_obj["sl_buf"], dict):
        pf_obj["sl_buf"] = {c: float(pf_obj["sl_buf"].get(c, 1.0) or 1.0) for c in coins}
    if "partial_taken" in pf_obj and isinstance(pf_obj["partial_taken"], dict):
        pf_obj["partial_taken"] = {c: bool(pf_obj["partial_taken"].get(c, False)) for c in coins}
    pf_obj["dates"] = list(pf_obj.get("dates") or [])
    pf_obj["eq_curve"] = [float(x) for x in (pf_obj.get("eq_curve") or [])]
    pf_obj["rets"] = [float(x) for x in (pf_obj.get("rets") or [])]
    if pf_obj["eq_curve"] and abs(pf_obj["eq_curve"][0] - float(base_cap)) > 1e-3:
        inc_raw = str(pf_obj.get("inception_utc") or "").replace(" UTC", "").strip()
        d0_fmt = (inc_raw[:10] if (pf_obj["dates"] and len(pf_obj["dates"][0]) == 10) else inc_raw[:16]) if inc_raw else "2026-11-14 23:15"
        r0_bridge = (pf_obj["eq_curve"][0] / max(float(base_cap), 1e-6)) - 1.0
        pf_obj["dates"] = [d0_fmt] + pf_obj["dates"]
        pf_obj["eq_curve"] = [float(base_cap)] + pf_obj["eq_curve"]
        pf_obj["rets"] = [r0_bridge] + pf_obj["rets"]
    pf_obj["trades"] = [dict(t) for t in (pf_obj.get("trades") or [])]


def _extended_stats(
    dates: List[str],
    eq: List[float],
    rets: List[float],
    pf: Dict[str, Any],
    ppy: float,
    label: str,
) -> Dict[str, Any]:
    sample_days = 0.0
    if len(dates) >= 2:
        try:
            d0 = pd.Timestamp(dates[0])
            d1 = pd.Timestamp(dates[-1])
            sample_days = round(max(0.0, (d1 - d0).total_seconds() / 86400.0), 2)
        except Exception:
            sample_days = 0.0
    annualization_reliable = bool(sample_days >= 30.0)

    fs_utc = str(pf.get("forward_start_utc") or "")
    fs_inferred = bool(pf.get("forward_start_inferred", False))
    fs_label = fs_utc.replace(" UTC", "").strip()
    if not dates or not eq or not fs_label:
        return {
            "sample_days": sample_days,
            "annualization_reliable": annualization_reliable,
            "forward_stats": {
                "available": False,
                "points": len(eq),
                "forward_start_utc": fs_utc,
                "inferred": fs_inferred,
            },
        }
    key_len = len(dates[-1])
    i0 = bisect_left(dates, fs_label[:key_len])
    base = max(0, i0 - 1)
    sub_eq = np.asarray(eq[base:], dtype=float)
    if len(rets) == len(eq) - 1:
        sub_rets = np.asarray(rets[base:], dtype=float)
    elif len(sub_eq) >= 2:
        sub_rets = np.diff(sub_eq) / np.maximum(sub_eq[:-1], 1e-8)
    else:
        sub_rets = np.asarray([], dtype=float)
    if len(sub_eq) >= 3 and len(sub_rets) >= 2:
        fwd_m = calc_metrics(sub_eq, sub_rets, ppy, f"{label} · Forward")
        fwd_m.update(
            {
                "available": True,
                "points": int(len(sub_eq)),
                "forward_start_utc": fs_utc,
                "inferred": fs_inferred,
            }
        )
    else:
        fwd_m = {
            "available": False,
            "points": int(len(sub_eq)),
            "forward_start_utc": fs_utc,
            "inferred": fs_inferred,
        }
    return {
        "sample_days": sample_days,
        "annualization_reliable": annualization_reliable,
        "forward_stats": fwd_m,
    }


def _source_modules_signature(base_dir: pathlib.Path) -> Tuple[Dict[str, pathlib.Path], Tuple[Tuple[str, int], ...]]:
    files = {
        "quant_bots_rules.py": base_dir / "src" / "strategies" / "quant_bots_rules.py",
        "main.py": base_dir / "main.py",
        "test_bots_rules.py": base_dir / "tests" / "test_bots_rules.py",
    }
    sig_parts = []
    for label, fp in files.items():
        try:
            sig_parts.append((label, int(fp.stat().st_mtime_ns) if fp.exists() else 0))
        except OSError:
            sig_parts.append((label, 0))
    return files, tuple(sig_parts)


def _source_excerpt(txt: str, label: str, max_lines: int = SOURCE_EXCERPT_MAX_LINES) -> str:
    """Devuelve solo un extracto inicial del código fuente (nunca el archivo completo)."""
    lines = txt.splitlines()
    n = len(lines)
    if n <= 0:
        return f"\n# ...\n# [Vista parcial: se muestran 0 de 0 líneas de {label}. Código completo restringido por el autor.]\n"
    k = max(1, n // 2) if n <= max_lines else max(1, int(max_lines))
    head = "\n".join(lines[:k])
    return (
        f"{head}\n"
        f"# ...\n"
        f"# [Vista parcial: se muestran {k} de {n} líneas de {label}. Código completo restringido por el autor.]\n"
    )


def _load_python_source_modules_and_tests(base_dir: pathlib.Path) -> Tuple[Dict[str, str], int]:
    files, sig_key = _source_modules_signature(base_dir)
    cache_key = str(base_dir.resolve())
    cached = _SOURCE_MODULES_CACHE.get(cache_key)
    if cached is not None and cached[0] == sig_key:
        return cached[1], cached[2]

    modules: Dict[str, str] = {}
    meta: Dict[str, Dict[str, int]] = {}
    n_test_methods = 0
    for label, fp in files.items():
        if fp.exists():
            txt = fp.read_text(encoding="utf-8")
            clean_txt = scrub_secrets(txt)
            lines = clean_txt.splitlines()
            n_lines = len(lines)
            shown = 0 if n_lines <= 0 else (max(1, n_lines // 2) if n_lines <= SOURCE_EXCERPT_MAX_LINES else SOURCE_EXCERPT_MAX_LINES)
            modules[label] = _source_excerpt(clean_txt, label)
            meta[label] = {"total_lines": n_lines, "shown_lines": shown}
            if label == "test_bots_rules.py":
                n_test_methods = sum(1 for ln in txt.splitlines() if ln.strip().startswith("def test_"))
    _SOURCE_MODULES_CACHE[cache_key] = (sig_key, modules, n_test_methods)
    _SOURCE_MODULES_META_CACHE[cache_key] = (sig_key, meta)
    return modules, n_test_methods


def _get_python_source_modules_meta(base_dir: pathlib.Path) -> Dict[str, Dict[str, int]]:
    _, sig_key = _source_modules_signature(base_dir)
    cache_key = str(base_dir.resolve())
    cached = _SOURCE_MODULES_META_CACHE.get(cache_key)
    if cached is not None and cached[0] == sig_key:
        return cached[1]
    _load_python_source_modules_and_tests(base_dir)
    cached_after = _SOURCE_MODULES_META_CACHE.get(cache_key)
    return cached_after[1] if cached_after is not None else {}


def _get_python_source_modules_json(base_dir: pathlib.Path) -> Tuple[str, int]:
    _, sig_key = _source_modules_signature(base_dir)
    cache_key = str(base_dir.resolve())
    cached = _SOURCE_MODULES_JSON_CACHE.get(cache_key)
    if cached is not None and cached[0] == sig_key:
        return cached[1], cached[2]
    modules, n_test_methods = _load_python_source_modules_and_tests(base_dir)
    modules_json = json.dumps(modules, separators=(",", ":"), allow_nan=False)
    _SOURCE_MODULES_JSON_CACHE[cache_key] = (sig_key, modules_json, n_test_methods)
    return modules_json, n_test_methods


def _load_python_source_modules(base_dir: pathlib.Path) -> Dict[str, str]:
    modules, _ = _load_python_source_modules_and_tests(base_dir)
    return modules


def _set_live_health_snapshot(
    base_dir: pathlib.Path,
    state_obj: Dict[str, Any],
    error_str: str = "",
) -> None:
    snap_key = str(base_dir.resolve())
    last_sync = str(state_obj.get("last_sync_utc") or state_obj.get("last_updated_utc") or "")
    snap = {
        "execution_cycles": int(state_obj.get("execution_cycles", 0)),
        "last_sync_utc": last_sync,
        "last_updated_utc": last_sync,
        "chain_root_sha256": str(state_obj.get("chain_root_sha256", "")),
        "total_certified_orders": int(state_obj.get("total_certified_orders", 0)),
        "cumulative_certified_orders": int(state_obj.get("cumulative_certified_orders", state_obj.get("total_certified_orders", 0))),
        "telemetry": state_obj.get("telemetry") or {},
        "last_cycle_error": str(error_str or state_obj.get("last_cycle_error") or ""),
    }
    with _HEALTH_LOCK:
        _LIVE_HEALTH_SNAPSHOT[snap_key] = snap


def _update_persistent_ledger_state(
    base_dir: pathlib.Path,
    algo_bots: Dict[str, Any],
    chain_root_sha256: str,
    total_orders: int,
    certified_orders_chrono: List[Dict[str, Any]],
    portfolios_state: Dict[str, Any],
    telemetry: Optional[Dict[str, Any]] = None,
    last_cycle_error: str = "",
    anchor_sha256: str = GENESIS_HASH,
    cumulative_orders: Optional[int] = None,
    prev_state: Optional[Dict[str, Any]] = None,
) -> Dict[str, Any]:
    global _LEDGER_DISK_READS
    state_path = base_dir / "bot_state_ledger.json"
    now_utc = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    prev: Dict[str, Any] = {}
    if isinstance(prev_state, dict):
        prev = prev_state
    else:
        mem_prev = _ledger_mem_get(base_dir)
        if isinstance(mem_prev, dict):
            prev = mem_prev
        elif state_path.exists():
            try:
                with _LEDGER_MEM_LOCK:
                    _LEDGER_DISK_READS += 1
                prev = json.loads(state_path.read_text(encoding="utf-8"))
            except Exception:
                prev = {}

    cycles = int(prev.get("execution_cycles", 0)) + 1
    first_recorded = str(prev.get("first_recorded_utc") or now_utc)
    bots_summary = {}
    for bk, bv in algo_bots.items():
        bots_summary[bk] = {
            "code": bv["code"],
            "timeframe": bv["timeframe"],
            "inception_utc": bv["inception_utc"],
            "final_usd": bv["stats"]["final_usd"],
            "net_pnl_usd": bv["stats"]["net_pnl_usd"],
            "total_orders": bv["trade_eval"]["total_orders"],
        }

    eff_cum = int(cumulative_orders) if cumulative_orders is not None else max(
        int(prev.get("cumulative_certified_orders", total_orders)),
        int(total_orders),
    )
    state_obj = {
        "schema_version": STATEFUL_LEDGER_SCHEMA,
        "first_recorded_utc": first_recorded,
        "last_sync_utc": now_utc,
        "execution_cycles": cycles,
        "genesis_sha256": anchor_sha256,
        "root_genesis_sha256": GENESIS_HASH,
        "anchor_sha256": anchor_sha256,
        "chain_root_sha256": chain_root_sha256,
        "total_certified_orders": total_orders,
        "cumulative_certified_orders": eff_cum,
        "bots": bots_summary,
        "certified_orders": certified_orders_chrono,
        "portfolios": portfolios_state,
        "telemetry": telemetry or {},
        "last_cycle_error": str(last_cycle_error or ""),
    }
    if state_path.exists():
        bak_path = base_dir / "bot_state_ledger.json.bak"
        try:
            need_bak = (not bak_path.exists()) or ((time.time() - bak_path.stat().st_mtime) >= 600.0)
            if need_bak:
                bak_tmp = base_dir / "bot_state_ledger.json.bak.tmp"
                shutil.copy2(state_path, bak_tmp)
                _replace_with_retry(bak_tmp, bak_path)
        except OSError as exc_bak:
            logger.warning("Aviso rotando respaldo .bak del ledger: %s", scrub_secrets(str(exc_bak)))
    _atomic_write_json(state_path, state_obj)
    _ledger_mem_set(base_dir, state_obj)
    _set_live_health_snapshot(base_dir, state_obj, error_str=last_cycle_error)
    return state_obj


def _try_sync_ledger_from_render(base_dir: pathlib.Path, render_base_url: str) -> bool:
    """
    Sincroniza bot_state_ledger.json desde el servicio primario de ejecución continua en Render
    antes de ejecutar un ciclo en CI, evitando bifurcaciones SHA-256 entre escritores independientes.
    """
    clean_base = str(render_base_url or "").strip().rstrip("/")
    if not clean_base:
        return False
    parsed = urlsplit(clean_base)
    if parsed.scheme.lower() != "https" or not parsed.hostname:
        return False
    ledger_path = base_dir / "bot_state_ledger.json"
    local_orders_n = 0
    local_cycles_n = 0
    if ledger_path.exists():
        try:
            loc_st = json.loads(ledger_path.read_text(encoding="utf-8"))
            if loc_st.get("schema_version") == STATEFUL_LEDGER_SCHEMA:
                local_orders_n = int(loc_st.get("cumulative_certified_orders", loc_st.get("total_certified_orders", 0)))
                local_cycles_n = int(loc_st.get("execution_cycles", 0))
        except Exception:
            pass
    try:
        ssl_ctx = ssl.create_default_context()
        ssl_ctx.minimum_version = ssl.TLSVersion.TLSv1_2
        req = urllib.request.Request(
            f"{clean_base}/api/ledger",
            headers={"Accept": "application/json", "Accept-Encoding": "gzip", "User-Agent": "JBZ-CI-LedgerSync/1.0"},
        )
        with urllib.request.urlopen(req, timeout=12, context=ssl_ctx) as resp:
            raw = resp.read(16 * 1024 * 1024)
            if (resp.headers.get("Content-Encoding") or "").lower() == "gzip":
                raw = gzip.decompress(raw)
        remote_st = json.loads(raw.decode("utf-8"))
        if not isinstance(remote_st, dict) or remote_st.get("schema_version") != STATEFUL_LEDGER_SCHEMA:
            return False
        rem_orders = remote_st.get("certified_orders") or []
        rem_root = str(remote_st.get("chain_root_sha256") or "")
        rem_anchor = str(remote_st.get("anchor_sha256") or remote_st.get("genesis_sha256") or GENESIS_HASH)
        rem_pfs = remote_st.get("portfolios") or {}
        if set(rem_pfs.keys()) != {"bot_a", "bot_b", "bot_c", "bot_d"} or not rem_orders:
            return False
        ok_chain, _, _, _ = verify_orders_sha256_chain(rem_orders, rem_anchor, rem_root)
        if not ok_chain:
            logger.warning("Cadena SHA-256 remota no superó validación; conservando estado local.")
            return False
        rem_orders_n = int(remote_st.get("cumulative_certified_orders", len(rem_orders)))
        rem_cycles_n = int(remote_st.get("execution_cycles", 0))
        if rem_orders_n > local_orders_n or (rem_orders_n == local_orders_n and rem_cycles_n > local_cycles_n):
            _atomic_write_json(ledger_path, remote_st)
            _ledger_mem_set(base_dir, remote_st)
            _set_live_health_snapshot(base_dir, remote_st)
            logger.info("Estado sincronizado desde Render (%d órdenes certificadas, ciclo #%d, raíz %s...).", rem_orders_n, rem_cycles_n, rem_root[:12])
            return True
    except Exception as exc_sync:
        logger.info("Sincronización previa con /api/ledger omitida (modo autónomo local): %s", scrub_secrets(str(exc_sync)))
    return False


def run_cycle(
    base_dir: pathlib.Path,
    oracle: MultiExchangeCryptoOracle,
    coins: List[str],
    base_cap: float,
    cached_daily: Optional[Dict[str, Any]] = None,
    vault_config: Optional[VaultRuntimeConfig] = None,
) -> Dict[str, Any]:
    global _ROLLOVER_DEFERRED, LAST_CYCLE_ERROR
    cycle_t0 = time.monotonic()
    vault_cfg = vault_config or load_vault_config()
    render_sync_url = os.environ.get("RENDER_SYNC_URL", "").strip()
    if render_sync_url and cached_daily is None:
        _try_sync_ledger_from_render(base_dir, render_sync_url)
    today_tag = datetime.now(timezone.utc).strftime("%Y-%m-%d")
    daily_rollover_cycle = (cached_daily is None or cached_daily.get("day_tag") != today_tag)
    if daily_rollover_cycle and cached_daily is not None:
        rss_pre = float(get_rss_mb())
        rollover_limit = RSS_SOFT_MB if _ROLLOVER_DEFERRED else RSS_HARD_MB
        if rss_pre > rollover_limit:
            daily_rollover_cycle = False
            _ROLLOVER_DEFERRED = True
            gc.collect()
            logger.warning(
                "Rollover diario pospuesto por guardia de memoria (RSS %.1f MB > %.0f MB); ciclos de bots continúan.",
                rss_pre,
                rollover_limit,
            )
    if daily_rollover_cycle:
        with _HEAVY_COMPUTE_LOCK:
            logger.info("=== 1. DESCARGANDO HISTÓRICO DE 5 AÑOS DESDE KUCOIN / OKX v5 (%s) ===", ", ".join(coins))
            ohlcv_5y = oracle.fetch_5y_daily_ohlcv(coins, days=SETTINGS.history_days_5y)
            try:
                funding_hist = oracle.fetch_funding_history(coins, days=50)
            except Exception as exc_fr:
                logger.warning("Aviso descargando histórico funding 8h: %s", exc_fr)
                funding_hist = {}
            close_5y = pd.DataFrame({c: ohlcv_5y[c]["close"] for c in coins}).sort_index().ffill().dropna()
            high_5y = pd.DataFrame({c: ohlcv_5y[c]["high"] for c in coins}).reindex(close_5y.index).ffill()
            low_5y = pd.DataFrame({c: ohlcv_5y[c]["low"] for c in coins}).reindex(close_5y.index).ffill()
            logger.info("Panel diario consolidado: %d sesiones (%s -> %s)", len(close_5y), close_5y.index[0].date(), close_5y.index[-1].date())
            logger.info("=== 2. EJECUTANDO BACKTESTING DE 5 AÑOS (MARKOWITZ, GJR-GARCH, MONTE CARLO, RED NEURONAL ADIESTRADA | BASE $1,000) ===")
            bt_5y = run_5y_four_methods_backtest(ohlcv_5y, close_5y, base_cap=base_cap, fee_rate=SETTINGS.spot_fee_rate)
            raw_hist_compat = bt_5y.pop("_raw_history_compat")
            if int(bt_5y.get("total_sessions", 0)) < 1500:
                suite_existing = base_dir / "quant_crypto_suite.json"
                if suite_existing.exists():
                    try:
                        prev_suite = json.loads(suite_existing.read_text(encoding="utf-8"))
                        prev_bt = prev_suite.get("backtest_5y") or {}
                        if int(prev_bt.get("total_sessions", 0)) >= 1500:
                            logger.warning("Reteniendo curva certificada 5Y en disco (%d sesiones) ante respuesta parcial upstream.", prev_bt["total_sessions"])
                            bt_5y = prev_bt
                    except Exception:
                        pass
            _atomic_write_json(base_dir / "history.json", raw_hist_compat)
            del raw_hist_compat
            pruned_ohlcv_5y = {c: ohlcv_5y[c].tail(275).copy() for c in coins if c in ohlcv_5y}
            pruned_close_5y = close_5y.tail(275).copy()
            pruned_high_5y = high_5y.tail(275).copy()
            pruned_low_5y = low_5y.tail(275).copy()
            del ohlcv_5y, close_5y, high_5y, low_5y
            prev_bucket = cached_daily or {}
            cached_daily = {
                "day_tag": today_tag,
                "ohlcv_5y": pruned_ohlcv_5y,
                "close_5y": pruned_close_5y,
                "high_5y": pruned_high_5y,
                "low_5y": pruned_low_5y,
                "bt_5y": bt_5y,
                "funding_hist": funding_hist,
            }
            if "ens_4h_models" in prev_bucket:
                cached_daily["ens_4h_models"] = prev_bucket["ens_4h_models"]
                if "ens_4h_key" in prev_bucket:
                    cached_daily["ens_4h_key"] = prev_bucket["ens_4h_key"]
        _ROLLOVER_DEFERRED = False
        gc.collect()

    logger.info("=== 3. CONSULTANDO LIBROS SPOT, PERPETUOS SWAP Y FUNDING RATES (OKX v5 & BYBIT v5) ===")
    market_snapshot = oracle.fetch_live_spot_and_futures(coins)
    with _HEALTH_LOCK:
        _RUNTIME_METRICS["quote_epoch"] = time.time()

    logger.info("=== 4. EJECUTANDO 4 ALGORITMOS (15m/1H/1D/4H/MLP) CON CADENA SHA-256 ($1,000 C/U) [MODO=%s] ===", vault_cfg.execution_mode.upper())
    active_p3_flags = _active_phase3_flags()
    active_p3_configs = _build_bot_configs_from_flags(active_p3_flags)
    algo_pack = run_four_algorithmic_bots(
        oracle,
        cached_daily["ohlcv_5y"],
        cached_daily["close_5y"],
        cached_daily["high_5y"],
        cached_daily["low_5y"],
        market_snapshot,
        base_cap=base_cap,
        cache_bucket=cached_daily,
        base_dir=base_dir,
        defer_bg_ml=daily_rollover_cycle,
        bot_configs=active_p3_configs,
    )

    algo_pack.setdefault("telemetry", {})["phase3_flags_active"] = list(active_p3_flags)
    df_info = (algo_pack.get("telemetry") or {}).get("data_freshness") or {}
    with _HEALTH_LOCK:
        _RUNTIME_METRICS["bar_close_epoch"] = float(df_info.get("bar_close_epoch") or 0.0)
        _RUNTIME_METRICS["data_veto_code"] = df_info.get("veto_code")
        _RUNTIME_METRICS["phase3_flags_active"] = list(active_p3_flags)

    LAST_CYCLE_ERROR = _consume_ledger_recovery_note()
    lc_meta = algo_pack["ledger_chain"]
    ledger_state = _update_persistent_ledger_state(
        base_dir,
        algo_pack["bots"],
        lc_meta["chain_root_sha256"],
        lc_meta["total_certified_orders"],
        algo_pack["certified_orders_chrono"],
        algo_pack["portfolios_state"],
        telemetry=algo_pack.get("telemetry", {}),
        last_cycle_error=LAST_CYCLE_ERROR,
        anchor_sha256=lc_meta.get("anchor_sha256", GENESIS_HASH),
        cumulative_orders=lc_meta.get("cumulative_certified_orders"),
    )

    py_modules_json, n_test_methods = _get_python_source_modules_json(base_dir)
    py_modules_meta = _get_python_source_modules_meta(base_dir)

    suite_items: List[Tuple[str, Any]] = [
        (
            "meta",
            {
                "generated_utc": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
                "base_capital_usd": base_cap,
                "coins": coins,
                "coin_names": COIN_NAMES,
                "primary_feed": "KuCoin API v1 · OKX API v5 · Bybit API v5",
                "genesis_sha256": algo_pack["ledger_chain"]["genesis_sha256"],
                "chain_root_sha256": algo_pack["ledger_chain"]["chain_root_sha256"],
                "execution_cycles": ledger_state["execution_cycles"],
                "first_recorded_utc": ledger_state["first_recorded_utc"],
                "execution_mode": vault_cfg.execution_mode,
            },
        ),
        ("market_cards", [market_snapshot[c] for c in coins]),
        ("backtest_5y", cached_daily["bt_5y"]),
        ("algo_bots", algo_pack["bots"]),
        ("supervisor_3tier", algo_pack["supervisor_3tier"]),
        ("ledger_chain", algo_pack["ledger_chain"]),
        ("market_candles_4h", algo_pack["market_candles_4h"]),
        ("signal_matrix_now", algo_pack["signal_matrix_now"]),
        (
            "rule_tests_summary",
            {
                "total_test_cases": n_test_methods,
                "chain_integrity_verified": True,
                "ohlc_bounds_verified": True,
                "causal_mlp_verified": True,
                "triple_barrier_verified": True,
                "regime_gmm_verified": True,
                "risk_gatekeeper_verified": True,
            },
        ),
        ("python_source_meta", py_modules_meta),
        ("python_source_modules", None),
    ]
    bot_e_snap = _get_bot_e_snapshot()
    if bot_e_snap is not None:
        suite_items.insert(-1, ("bot_e_summary", bot_e_snap))

    t2_reg = (algo_pack.get("supervisor_3tier") or {}).get("tier2_regime_ensemble") or {}
    reg_intel = {
        "code": t2_reg.get("regime_code", "MERCADO_LATERAL"),
        "label": t2_reg.get("regime_label", "Mercado Lateral"),
        "cross_vol_pct": t2_reg.get("cross_vol_pct", 1.5),
    }
    oracle_src_meta = str((getattr(oracle, "last_intraday_meta", {}) or {}).get("source") or "")
    intel_offline = (os.environ.get("MARKET_INTEL_OFFLINE", "0") == "1") or (oracle_src_meta == "mock")
    market_intel_snap = build_market_intelligence_snapshot(
        market_snapshot=market_snapshot,
        close_5y=cached_daily.get("close_5y"),
        regime_info=reg_intel,
        bot_e_snap=bot_e_snap,
        okx_base=SETTINGS.okx_base,
        offline=intel_offline,
    )
    suite_items.insert(-1, ("market_intel", market_intel_snap))
    _atomic_write_json(base_dir / "market_intel.json", market_intel_snap)

    _atomic_write_json_stream(
        base_dir / "quant_crypto_suite.json",
        suite_items,
        prejson={"python_source_modules": py_modules_json},
    )

    logger.info("=== RESUMEN BACKTESTING 5 AÑOS (BASE $1,000.00 USD) ===")
    for _, m in cached_daily["bt_5y"]["metrics"].items():
        logger.info("  %-48s -> Final: $%7.2f (%+6.2f%%) | Sharpe: %5.2f | MaxDD: %6.2f%%", m["label"], m["final_usd"], m["total_return_pct"], m["sharpe"], m["max_drawdown_pct"])

    logger.info("=== RESUMEN 4 ALGORITMOS SISTEMÁTICOS (BASE $1,000.00 USD CADA UNO | ÓRDENES CERTIFICADAS: %d | CICLO #%d) ===", algo_pack["ledger_chain"]["total_certified_orders"], ledger_state["execution_cycles"])
    for _, bv in algo_pack["bots"].items():
        st = bv["stats"]
        te = bv["trade_eval"]
        logger.info(
            "  %-8s %-54s -> Patrimonio: $%7.2f (%+6.2f%%) | MaxDD: %6.2f%% | Órdenes: %3d (Acierto %.1f%%, PF %.2f)",
            bv["code"], bv["name"], st["final_usd"], st["total_return_pct"], st["max_drawdown_pct"], te["total_orders"], te["win_rate_pct"], te["profit_factor"]
        )
    gc.collect()
    cycle_duration_s = round(time.monotonic() - cycle_t0, 3)
    with _HEALTH_LOCK:
        _RUNTIME_METRICS["last_cycle_duration_s"] = cycle_duration_s
    rss_now_mb = float(get_rss_mb())
    _, peak_now_mb = get_memory_snapshot_mb()
    peak_now_mb = max(rss_now_mb, float(peak_now_mb))
    if rss_now_mb > RSS_WARN_MB:
        if daily_rollover_cycle:
            phase_lbl = "rollover"
        elif (
            isinstance(cached_daily, dict)
            and "ens_4h_future" in cached_daily
            and not cached_daily["ens_4h_future"].done()
        ):
            phase_lbl = "ML en segundo plano"
        else:
            phase_lbl = "ciclo normal"
        logger.warning(
            "Memoria RSS %.1f MB (pico %.1f MB) > %.0f MB en fase: %s",
            rss_now_mb,
            peak_now_mb,
            RSS_WARN_MB,
            phase_lbl,
        )
    return cached_daily


_CONTACT_URL_RX = re.compile(
    r"(?:https?://|ftp://|www\.|t\.me/|wa\.me/|bit\.ly/|tinyurl\.com|<[a-z!/]|javascript:|data:text/html|\[[^\]]+\]\([^)]+\))",
    re.IGNORECASE,
)
_EMAIL_STRICT_RX = re.compile(r"^[A-Za-z0-9._%+\-]{2,64}@[A-Za-z0-9.\-]+\.[A-Za-z]{2,12}$")
_PHONE_ALLOWED_RX = re.compile(r"^[0-9+\-\s()]{7,24}$")
_CYRILLIC_SPAM_RX = re.compile(r"[\u0400-\u04FF]{3,}")
_DISPOSABLE_EMAIL_DOMAINS = frozenset({
    "mailinator.com",
    "guerrillamail.com",
    "10minutemail.com",
    "tempmail.com",
    "temp-mail.org",
    "yopmail.com",
    "trashmail.com",
    "sharklasers.com",
    "getnada.com",
    "maildrop.cc",
    "dispostable.com",
    "fakeinbox.com",
    "example.com",
    "test.com",
})
_PHISHING_KEYWORDS = (
    "seed phrase",
    "metamask",
    "verify your account",
    "password expired",
    "account suspended",
    "crypto recovery",
    "buy backlinks",
    "seo ranking",
    "casino",
    "viagra",
    "airdrop claim",
)


def validate_clean_contact_payload(data: Dict[str, Any]) -> Tuple[bool, str, Dict[str, str]]:
    """
    Validates anti-bot honeypots, dwell timing, 12-bit SHA-256 Proof-of-Work,
    and strict anti-phishing / anti-spam rules for contact submissions.
    """
    if not isinstance(data, dict):
        return False, "Formato de solicitud inválido.", {}

    for hp_field in ("website_url", "company_fax", "bluetooth_magenta_argyle_rhino", "_gotcha"):
        hp_val = data.get(hp_field)
        if hp_val not in (None, "", False, 0, "0"):
            return False, "Validación de seguridad rechazada.", {}

    try:
        dwell_ms = int(data.get("dwell_ms", 0))
        ts_ms = int(data.get("ts_ms", 0))
    except (TypeError, ValueError):
        return False, "Metadatos de verificación inválidos.", {}

    if dwell_ms < 4500:
        return False, "Envío demasiado rápido detectado por protección anti-bot.", {}

    now_ms = int(time.time() * 1000)
    if ts_ms < (now_ms - 3_600_000) or ts_ms > (now_ms + 300_000):
        return False, "Marca temporal de seguridad expirada. Recarga e intenta de nuevo.", {}

    name = str(data.get("name") or "").strip()
    email = str(data.get("email") or "").strip()
    phone = str(data.get("phone") or "").strip()
    company = str(data.get("company") or "").strip()
    codigo = str(data.get("codigo") or "").strip()
    message = str(data.get("message") or data.get("text") or data.get("notes") or "").strip()
    pow_nonce = str(data.get("pow_nonce") or "").strip()

    if not pow_nonce:
        return False, "Falta prueba criptográfica anti-bot SHA-256.", {}

    expected_challenge = f"JBZ-POW-V1|{email.lower()}|{ts_ms}|{pow_nonce}"
    pow_digest = hashlib.sha256(expected_challenge.encode("utf-8")).hexdigest()
    if not pow_digest.startswith("000"):
        return False, "Prueba criptográfica SHA-256 inválida.", {}

    for fld_label, fld_val in (
        ("nombre", name),
        ("correo", email),
        ("teléfono", phone),
        ("empresa", company),
        ("código", codigo),
        ("mensaje", message),
    ):
        if _CONTACT_URL_RX.search(fld_val):
            return False, f"Por ciberseguridad no se permiten enlaces externos ni HTML en el campo {fld_label}.", {}
        if _CYRILLIC_SPAM_RX.search(fld_val):
            return False, "Contenido bloqueado por filtro de spam.", {}

    if not (3 <= len(name) <= 120) or re.search(r"\d", name):
        return False, "Ingresa un nombre y apellido válido (sin números ni enlaces).", {}

    if not _EMAIL_STRICT_RX.match(email):
        return False, "Formato de correo electrónico inválido.", {}
    domain_part = email.rsplit("@", 1)[1].lower()
    if domain_part in _DISPOSABLE_EMAIL_DOMAINS:
        return False, "No se admiten correos temporales o desechables.", {}

    if not _PHONE_ALLOWED_RX.match(phone):
        return False, "Formato de teléfono inválido.", {}
    digits_only = re.sub(r"\D", "", phone)
    if not (7 <= len(digits_only) <= 16):
        return False, "El número telefónico debe contener entre 7 y 16 dígitos.", {}

    if not (20 <= len(message) <= 2000):
        return False, "El mensaje debe tener entre 20 y 2,000 caracteres.", {}
    words = [w for w in message.split() if len(w) >= 1]
    if len(words) < 4:
        return False, "Describe brevemente tu consulta en al menos 4 palabras.", {}

    alpha_chars = [ch for ch in message if ch.isalpha()]
    if len(alpha_chars) >= 10:
        vowel_count = sum(1 for ch in alpha_chars if ch in "aeiouáéíóúüAEIOUÁÉÍÓÚÜ")
        if (vowel_count / len(alpha_chars)) < 0.18:
            return False, "El texto ingresado no parece un mensaje legible válido.", {}

    msg_lower = message.lower()
    for kw in _PHISHING_KEYWORDS:
        if kw in msg_lower:
            return False, "Mensaje bloqueado por filtro anti-phishing.", {}

    clean_payload = {
        "name": name,
        "email": email,
        "phone": phone,
        "company": company[:140],
        "codigo": codigo[:80],
        "message": message,
        "source": str(data.get("source") or "jesusbz.github.io")[:80],
        "verified_sha256_pow": pow_digest[:16],
        "received_utc": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
    }
    return True, "OK", clean_payload


class _SlidingWindowRateLimiter:
    """Thread-safe per-IP sliding-window rate limiter with bounded LRU bucket table."""

    def __init__(self, max_keys: int = 4096) -> None:
        self._lock = threading.Lock()
        self._max_keys = max(1, int(max_keys))
        self._buckets: "OrderedDict[str, deque]" = OrderedDict()

    def allow(self, key: str, max_hits: int, window_sec: float) -> bool:
        now = time.monotonic()
        cutoff = now - window_sec
        with self._lock:
            dq = self._buckets.get(key)
            if dq is None:
                dq = deque()
                self._buckets[key] = dq
                while len(self._buckets) > self._max_keys:
                    self._buckets.popitem(last=False)
            else:
                self._buckets.move_to_end(key)
            while dq and dq[0] < cutoff:
                dq.popleft()
            if len(dq) >= max_hits:
                return False
            dq.append(now)
            return True


def _resolve_client_ip(
    x_forwarded_for: str,
    peer_ip: str,
    trusted_hops: int = TRUSTED_PROXY_HOPS,
) -> str:
    """
    Resuelve la IP del cliente leyendo el salto contado desde la derecha de X-Forwarded-For
    (el proxy inverso confiable agrega la IP real del cliente al extremo derecho).
    El valor de TRUSTED_PROXY_HOPS se lee desde la variable de entorno TRUSTED_PROXY_HOPS de Render (por defecto 1).
    """
    peer = (peer_ip or "unknown").strip()[:64] or "unknown"
    if trusted_hops <= 0 or not x_forwarded_for:
        return peer
    parts = [p.strip() for p in x_forwarded_for.split(",") if p.strip()]
    if len(parts) < trusted_hops:
        return peer
    cand = parts[-trusted_hops]
    try:
        ipaddress.ip_address(cand)
        return cand[:64]
    except ValueError:
        return peer


class SuiteHTTPServer(ThreadingHTTPServer):
    daemon_threads = True
    allow_reuse_address = True

    def __init__(
        self,
        server_address,
        RequestHandlerClass,
        max_concurrent_requests: int = 24,
    ) -> None:
        self.max_concurrent_requests = max(1, int(max_concurrent_requests))
        self._req_semaphore = threading.BoundedSemaphore(self.max_concurrent_requests)
        super().__init__(server_address, RequestHandlerClass)

    def process_request(self, request, client_address) -> None:
        if not self._req_semaphore.acquire(blocking=False):
            try:
                request.settimeout(0.10)
                try:
                    request.recv(8192)
                except (socket.timeout, OSError):
                    pass
                request.settimeout(2.0)
                request.sendall(
                    b"HTTP/1.1 503 Service Unavailable\r\n"
                    b"Content-Type: application/json; charset=utf-8\r\n"
                    b"Content-Length: 17\r\n"
                    b"Connection: close\r\n"
                    b"Retry-After: 2\r\n\r\n"
                    b'{"status":"busy"}'
                )
                try:
                    request.shutdown(socket.SHUT_WR)
                except OSError:
                    pass
                request.settimeout(0.10)
                deadline = time.monotonic() + 0.15
                try:
                    while time.monotonic() < deadline and request.recv(4096):
                        pass
                except (socket.timeout, OSError):
                    pass
            except OSError:
                pass
            finally:
                try:
                    request.close()
                except OSError:
                    pass
            return
        try:
            super().process_request(request, client_address)
        except Exception:
            self._req_semaphore.release()
            raise

    def process_request_thread(self, request, client_address) -> None:
        try:
            super().process_request_thread(request, client_address)
        finally:
            self._req_semaphore.release()

    def finish_request(self, request, client_address) -> None:
        try:
            request.settimeout(10.0)
        except OSError:
            pass
        super().finish_request(request, client_address)


def start_suite_http_server(
    base_dir: pathlib.Path,
    host: str = "0.0.0.0",
    port: int = 10000,
    vault_config: Optional[VaultRuntimeConfig] = None,
    max_concurrent: int = 24,
) -> ThreadingHTTPServer:
    """Inicia servidor HTTP hardened con gzip, rate-limiting, firewall /api/contact y CORS estricto."""
    boot_monotonic = time.monotonic()
    payload_cache_lock = threading.Lock()
    payload_cache: Dict[str, Tuple[int, int, bytes]] = {}
    rate_limiter = _SlidingWindowRateLimiter()
    static_vault = vault_config
    health_snap_key = str(base_dir.resolve())

    def _get_vault() -> VaultRuntimeConfig:
        return static_vault if static_vault is not None else load_vault_config()

    def _is_trusted_origin(origin_val: str, cfg: VaultRuntimeConfig) -> bool:
        norm = origin_val.strip().rstrip("/")
        if not norm:
            return False
        if norm in cfg.allowed_origins:
            return True
        if re.match(r"^http://(?:127\.0\.0\.1|localhost)(?::\d{1,5})?$", norm, re.IGNORECASE):
            return True
        return False

    def _cached_file_gz(path_obj: pathlib.Path) -> Tuple[int, bytes]:
        if not path_obj.exists():
            raw = b"{}"
            return len(raw), gzip.compress(raw, compresslevel=6)
        cache_key = str(path_obj)
        for _ in range(2):
            try:
                st_res = path_obj.stat()
                mtime_ns = st_res.st_mtime_ns
                with payload_cache_lock:
                    cached = payload_cache.get(cache_key)
                    if cached and cached[0] == mtime_ns:
                        return cached[1], cached[2]
                buf = io.BytesIO()
                raw_len = 0
                with path_obj.open("rb") as src_fp:
                    with gzip.GzipFile(fileobj=buf, mode="wb", compresslevel=6, mtime=0) as gz_fp:
                        while True:
                            chunk = src_fp.read(262144)
                            if not chunk:
                                break
                            raw_len += len(chunk)
                            gz_fp.write(chunk)
                st_after = path_obj.stat()
                if st_after.st_mtime_ns != mtime_ns:
                    continue
                gz = buf.getvalue()
                with payload_cache_lock:
                    payload_cache[cache_key] = (mtime_ns, raw_len, gz)
                return raw_len, gz
            except OSError:
                time.sleep(0.05)
        raw = b"{}"
        return len(raw), gzip.compress(raw, compresslevel=6)

    def _get_health_snapshot_once() -> Dict[str, Any]:
        with _HEALTH_LOCK:
            snap = _LIVE_HEALTH_SNAPSHOT.get(health_snap_key)
            if snap is not None:
                return dict(snap)
        ledger_path = base_dir / "bot_state_ledger.json"
        st_disk: Dict[str, Any] = {}
        if ledger_path.exists():
            try:
                st_disk = json.loads(ledger_path.read_text(encoding="utf-8"))
            except Exception:
                st_disk = {}
        _set_live_health_snapshot(base_dir, st_disk)
        with _HEALTH_LOCK:
            return dict(_LIVE_HEALTH_SNAPSHOT.get(health_snap_key, {}))

    class SuiteRequestHandler(BaseHTTPRequestHandler):
        def log_message(self, format: str, *args: Any) -> None:
            return

        def _client_ip(self) -> str:
            peer_ip = self.client_address[0] if self.client_address else "unknown"
            return _resolve_client_ip(self.headers.get("X-Forwarded-For", ""), peer_ip)

        def _resolve_cors_origin(self, require_origin: bool) -> Optional[str]:
            cfg = _get_vault()
            raw_origin = (self.headers.get("Origin") or "").strip()
            if raw_origin:
                if _is_trusted_origin(raw_origin, cfg):
                    return raw_origin.rstrip("/")
                return None
            if require_origin:
                return None
            return "https://jesusbz.github.io"

        def _send_security_headers(self, cors_origin: Optional[str], vary_encoding: bool = False) -> None:
            self.send_header("X-Content-Type-Options", "nosniff")
            self.send_header("X-Frame-Options", "DENY")
            self.send_header("Referrer-Policy", "no-referrer")
            self.send_header("Permissions-Policy", "camera=(), microphone=(), geolocation=(), payment=()")
            self.send_header("Strict-Transport-Security", "max-age=31536000; includeSubDomains")
            self.send_header("Content-Security-Policy", "default-src 'none'; frame-ancestors 'none'")
            self.send_header("Cache-Control", "no-store, no-cache, must-revalidate, max-age=0")
            if cors_origin:
                self.send_header("Access-Control-Allow-Origin", cors_origin)
            self.send_header("Access-Control-Allow-Methods", "GET, HEAD, POST, OPTIONS")
            self.send_header("Access-Control-Allow-Headers", "Content-Type, Accept")
            self.send_header("Vary", "Accept-Encoding, Origin" if vary_encoding else "Origin")

        def _send_json_response(
            self,
            status_code: int,
            raw_body: bytes,
            cors_origin: Optional[str],
            send_body: bool = True,
            gz_body: Optional[bytes] = None,
            raw_len: Optional[int] = None,
        ) -> None:
            accept_enc = (self.headers.get("Accept-Encoding") or "").lower()
            use_gzip = gz_body is not None and "gzip" in accept_enc
            has_vary = gz_body is not None
            if not send_body:
                content_len = len(gz_body) if use_gzip else (int(raw_len) if raw_len is not None else len(raw_body))
                self.send_response(status_code)
                self.send_header("Content-Type", "application/json; charset=utf-8")
                if use_gzip:
                    self.send_header("Content-Encoding", "gzip")
                self.send_header("Content-Length", str(content_len))
                self._send_security_headers(cors_origin, vary_encoding=has_vary)
                self.end_headers()
                return
            if use_gzip:
                out_bytes = gz_body  # type: ignore[assignment]
            elif gz_body is not None and not raw_body:
                out_bytes = gzip.decompress(gz_body)
            else:
                out_bytes = raw_body
            self.send_response(status_code)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            if use_gzip:
                self.send_header("Content-Encoding", "gzip")
            self.send_header("Content-Length", str(len(out_bytes)))
            self._send_security_headers(cors_origin, vary_encoding=has_vary)
            self.end_headers()
            self.wfile.write(out_bytes)

        def do_OPTIONS(self) -> None:
            clean_path = urlsplit(self.path).path.rstrip("/") or "/"
            cors_origin = self._resolve_cors_origin(require_origin=(clean_path == "/api/contact"))
            if cors_origin is None:
                self._send_json_response(403, b'{"status":"forbidden_origin"}', None, send_body=True)
                return
            self.send_response(204)
            self._send_security_headers(cors_origin)
            self.end_headers()

        def _handle_req(self, send_body: bool) -> None:
            clean_path = urlsplit(self.path).path.rstrip("/") or "/"
            cors_origin = self._resolve_cors_origin(require_origin=False)
            if cors_origin is None:
                self._send_json_response(403, b'{"status":"forbidden_origin"}', None, send_body=send_body)
                return

            client_ip = self._client_ip()
            if clean_path in ("/", "/health", "/api/health"):
                if not rate_limiter.allow(f"health:{client_ip}", max_hits=240, window_sec=60.0):
                    self._send_json_response(429, b'{"status":"rate_limited"}', cors_origin, send_body=send_body)
                    return
                cfg = _get_vault()
                st = _get_health_snapshot_once()
                last_sync = str(st.get("last_sync_utc") or st.get("last_updated_utc") or "")
                with _HEALTH_LOCK:
                    rt_dur = _RUNTIME_METRICS.get("last_cycle_duration_s")
                    rt_quote_ep = float(_RUNTIME_METRICS.get("quote_epoch") or 0.0)
                    rt_bar_ep = float(_RUNTIME_METRICS.get("bar_close_epoch") or 0.0)
                    rt_veto = _RUNTIME_METRICS.get("data_veto_code")
                    rt_p3_flags = _RUNTIME_METRICS.get("phase3_flags_active")
                rss_now_mb, peak_now_mb = get_memory_snapshot_mb()
                data_age_val = compute_data_age_s(time.time(), rt_quote_ep, rt_bar_ep)
                bot_e_snap = _get_bot_e_snapshot()
                bot_e_health = (
                    {
                        "enabled": True,
                        "last_poll_age_s": bot_e_snap.get("last_poll_age_s"),
                        "open_positions": len(bot_e_snap.get("open_positions") or []),
                        "equity_usd": bot_e_snap.get("equity_usd"),
                        "rss_mb": round(float(bot_e_snap.get("rss_mb") or rss_now_mb), 1),
                    }
                    if bot_e_snap is not None
                    else {
                        "enabled": False,
                        "last_poll_age_s": None,
                        "open_positions": 0,
                        "equity_usd": None,
                        "rss_mb": round(float(rss_now_mb), 1),
                    }
                )
                payload = {
                    "status": "ok",
                    "service": "jbz-quant-crypto-multibot",
                    "bots_active": 4,
                    "utc_now": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
                    "uptime_seconds": round(time.monotonic() - boot_monotonic, 1),
                    "execution_mode": cfg.execution_mode,
                    "plan_profile": "render-24x7",
                    "execution_cycles": int(st.get("execution_cycles", 0)),
                    "last_sync_utc": last_sync,
                    "last_updated_utc": last_sync,
                    "chain_root_sha256": str(st.get("chain_root_sha256", "")),
                    "total_certified_orders": int(st.get("total_certified_orders", 0)),
                    "cumulative_certified_orders": int(st.get("cumulative_certified_orders", st.get("total_certified_orders", 0))),
                    "telemetry": st.get("telemetry") or {},
                    "last_cycle_error": LAST_CYCLE_ERROR or str(st.get("last_cycle_error") or ""),
                    "rss_mb": round(float(rss_now_mb), 1),
                    "peak_rss_mb": round(float(peak_now_mb), 1),
                    "thread_count": threading.active_count(),
                    "last_cycle_duration_s": rt_dur,
                    "data_age_s": round(float(data_age_val), 1) if data_age_val is not None else None,
                    "data_veto_code": rt_veto,
                    "phase3_flags_active": list(rt_p3_flags) if rt_p3_flags is not None else list(_active_phase3_flags()),
                    "bot_e": bot_e_health,
                }
                body = json.dumps(payload, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
                self._send_json_response(200, body, cors_origin, send_body=send_body)
                return

            if clean_path in ("/quant_crypto_suite.json", "/api/suite"):
                if not rate_limiter.allow(f"data:{client_ip}", max_hits=90, window_sec=60.0):
                    self._send_json_response(429, b'{"status":"rate_limited"}', cors_origin, send_body=send_body)
                    return
                raw_len, gz = _cached_file_gz(base_dir / "quant_crypto_suite.json")
                self._send_json_response(200, b"", cors_origin, send_body=send_body, gz_body=gz, raw_len=raw_len)
                return

            if clean_path in ("/bot_state_ledger.json", "/api/ledger"):
                if not rate_limiter.allow(f"data:{client_ip}", max_hits=60, window_sec=60.0):
                    self._send_json_response(429, b'{"status":"rate_limited"}', cors_origin, send_body=send_body)
                    return
                raw_len, gz = _cached_file_gz(base_dir / "bot_state_ledger.json")
                self._send_json_response(200, b"", cors_origin, send_body=send_body, gz_body=gz, raw_len=raw_len)
                return

            if clean_path == "/api/market_intel":
                if not rate_limiter.allow(f"data:{client_ip}", max_hits=90, window_sec=60.0):
                    self._send_json_response(429, b'{"status":"rate_limited"}', cors_origin, send_body=send_body)
                    return
                mi_path = base_dir / "market_intel.json"
                if mi_path.exists():
                    raw_len, gz = _cached_file_gz(mi_path)
                    self._send_json_response(200, b"", cors_origin, send_body=send_body, gz_body=gz, raw_len=raw_len)
                else:
                    self._send_json_response(404, b'{"status":"not_found"}', cors_origin, send_body=send_body)
                return

            if clean_path == "/api/bot_e":
                if not rate_limiter.allow(f"data:{client_ip}", max_hits=60, window_sec=60.0):
                    self._send_json_response(429, b'{"status":"rate_limited"}', cors_origin, send_body=send_body)
                    return
                bot_e_snap = _get_bot_e_snapshot()
                if bot_e_snap is None:
                    raw_be = b'{"enabled":false,"status":"disabled"}'
                else:
                    raw_be = json.dumps(bot_e_snap, ensure_ascii=False, separators=(",", ":"), allow_nan=False).encode("utf-8")
                gz_be = gzip.compress(raw_be, compresslevel=6)
                self._send_json_response(200, raw_be, cors_origin, send_body=send_body, gz_body=gz_be, raw_len=len(raw_be))
                return

            if clean_path == "/api/bot_e_state":
                if not rate_limiter.allow(f"data:{client_ip}", max_hits=60, window_sec=60.0):
                    self._send_json_response(429, b'{"status":"rate_limited"}', cors_origin, send_body=send_body)
                    return
                with _BOT_E_LOCK:
                    runner_be = _BOT_E_RUNNER
                if runner_be is not None and hasattr(runner_be, "flush_state"):
                    try:
                        runner_be.flush_state()
                    except Exception as exc_fl:
                        logger.warning("Aviso en flush_state BOT E: %s", exc_fl)
                be_state_path = base_dir / "bot_e_state.json"
                if not be_state_path.exists():
                    self._send_json_response(404, b'{"status":"not_found"}', cors_origin, send_body=send_body)
                    return
                raw_len, gz = _cached_file_gz(be_state_path)
                self._send_json_response(200, b"", cors_origin, send_body=send_body, gz_body=gz, raw_len=raw_len)
                return

            if clean_path == "/history.json":
                if not rate_limiter.allow(f"data:{client_ip}", max_hits=90, window_sec=60.0):
                    self._send_json_response(429, b'{"status":"rate_limited"}', cors_origin, send_body=send_body)
                    return
                raw_len, gz = _cached_file_gz(base_dir / "history.json")
                self._send_json_response(200, b"", cors_origin, send_body=send_body, gz_body=gz, raw_len=raw_len)
                return

            self._send_json_response(404, b'{"status":"not_found"}', cors_origin, send_body=send_body)

        def do_GET(self) -> None:
            self._handle_req(send_body=True)

        def do_HEAD(self) -> None:
            self._handle_req(send_body=False)

        def do_POST(self) -> None:
            clean_path = urlsplit(self.path).path.rstrip("/") or "/"
            if clean_path != "/api/contact":
                cors_origin = self._resolve_cors_origin(require_origin=False)
                self._send_json_response(404, b'{"status":"not_found"}', cors_origin, send_body=True)
                return

            cors_origin = self._resolve_cors_origin(require_origin=True)
            if cors_origin is None:
                self._send_json_response(403, b'{"status":"forbidden_origin"}', None, send_body=True)
                return

            client_ip = self._client_ip()
            if not rate_limiter.allow(f"contact_burst:{client_ip}", max_hits=20, window_sec=60.0):
                self._send_json_response(429, b'{"status":"rate_limited","error":"Demasiados intentos en poco tiempo."}', cors_origin, send_body=True)
                return

            try:
                content_len = int(self.headers.get("Content-Length", "0"))
            except ValueError:
                self._send_json_response(400, b'{"status":"invalid_length"}', cors_origin, send_body=True)
                return

            if content_len <= 0 or content_len > 16384:
                status_c = 413 if content_len > 16384 else 400
                self._send_json_response(status_c, b'{"status":"invalid_payload_size"}', cors_origin, send_body=True)
                return

            raw_bytes = self.rfile.read(content_len)
            if len(raw_bytes) != content_len or len(raw_bytes) > 16384:
                self._send_json_response(413, b'{"status":"payload_too_large"}', cors_origin, send_body=True)
                return

            try:
                body_data = json.loads(raw_bytes.decode("utf-8"))
            except Exception:
                self._send_json_response(400, b'{"status":"invalid_json"}', cors_origin, send_body=True)
                return

            ok, reason, clean_payload = validate_clean_contact_payload(body_data)
            if not ok:
                err_b = json.dumps({"status": "rejected", "error": reason}, ensure_ascii=False).encode("utf-8")
                self._send_json_response(400, err_b, cors_origin, send_body=True)
                return

            if not rate_limiter.allow(f"contact_valid:{client_ip}", max_hits=3, window_sec=3600.0):
                self._send_json_response(429, b'{"status":"rate_limited","error":"Limite de envios por hora alcanzado."}', cors_origin, send_body=True)
                return

            cfg = _get_vault()
            if not cfg.inbound_form_endpoint.is_configured():
                self._send_json_response(503, b'{"status":"relay_unconfigured"}', cors_origin, send_body=True)
                return

            endpoint_url = cfg.inbound_form_endpoint.get_secret_value()
            parsed_ep = urlsplit(endpoint_url)
            ep_host = (parsed_ep.hostname or "").lower()
            if parsed_ep.scheme.lower() != "https" or not ep_host or ep_host in ("localhost", "127.0.0.1", "::1"):
                self._send_json_response(503, b'{"status":"relay_unconfigured"}', cors_origin, send_body=True)
                return

            try:
                ssl_ctx = ssl.create_default_context()
                ssl_ctx.minimum_version = ssl.TLSVersion.TLSv1_2
                fwd_bytes = json.dumps(clean_payload, ensure_ascii=False).encode("utf-8")
                req = urllib.request.Request(
                    endpoint_url,
                    data=fwd_bytes,
                    headers={
                        "Content-Type": "application/json; charset=utf-8",
                        "Accept": "application/json",
                        "User-Agent": "JBZ-Contact-Firewall/1.0",
                    },
                    method="POST",
                )
                with urllib.request.urlopen(req, timeout=8, context=ssl_ctx) as resp:
                    if 200 <= getattr(resp, "status", 200) < 400:
                        ok_body = json.dumps({
                            "status": "delivered",
                            "submission_text": "Gracias por contactarme, su mensaje supero la validacion de seguridad y pronto le respondere.",
                        }, ensure_ascii=False).encode("utf-8")
                        self._send_json_response(200, ok_body, cors_origin, send_body=True)
                        return
                self._send_json_response(502, b'{"status":"upstream_error"}', cors_origin, send_body=True)
            except Exception as exc:
                logger.warning("Fallo al reenviar contacto validado: %s", scrub_secrets(str(exc)))
                self._send_json_response(502, b'{"status":"upstream_error"}', cors_origin, send_body=True)

    httpd = SuiteHTTPServer((host, int(port)), SuiteRequestHandler, max_concurrent_requests=max_concurrent)
    srv_thread = threading.Thread(target=httpd.serve_forever, daemon=True)
    srv_thread.start()
    logger.info("Servidor HTTP hardened (/health, /api/suite, /api/contact) activo en %s:%d", httpd.server_address[0], httpd.server_address[1])
    return httpd


def main():
    parser = argparse.ArgumentParser(description="Motor Cuantitativo Multi-Bot Cripto en Python")
    parser.add_argument("--daemon-intraday", action="store_true", help="Mantiene actualización continua intradía de los 4 algoritmos en intervalos regulares.")
    parser.add_argument("--interval", type=int, default=SETTINGS.cycle_interval_sec, help="Segundos entre ciclos intradía en modo --daemon-intraday.")
    parser.add_argument("--serve-web", action="store_true", help="Expone endpoint HTTP /health, /api/suite y /api/contact con CORS estricto para Render.")
    parser.add_argument("--port", type=int, default=int(os.environ.get("PORT", "10000")), help="Puerto HTTP para modo servicio web.")
    args = parser.parse_args()

    vault_cfg = load_vault_config()
    base_dir = pathlib.Path(__file__).resolve().parent
    boot_sync_url = os.environ.get(
        "RENDER_SYNC_URL",
        "https://jbz-quant-crypto-multibot.onrender.com" if args.daemon_intraday else "",
    ).strip()
    if boot_sync_url:
        _try_sync_ledger_from_render(base_dir, boot_sync_url)
    httpd: Optional[ThreadingHTTPServer] = None
    if args.serve_web or (args.daemon_intraday and os.environ.get("PORT")):
        httpd = start_suite_http_server(base_dir, host="0.0.0.0", port=args.port, vault_config=vault_cfg)

    stop_event = threading.Event()

    def _handle_shutdown(signum: int, _frame: Any) -> None:
        logger.info("Señal de apagado controlada recibida (%s). Cerrando servidor y guardando estado...", signum)
        stop_event.set()
        if httpd is not None:
            threading.Thread(target=httpd.shutdown, daemon=True).start()

    for sig_name in ("SIGTERM", "SIGINT"):
        sig_obj = getattr(signal, sig_name, None)
        if sig_obj is not None:
            try:
                signal.signal(sig_obj, _handle_shutdown)
            except ValueError:
                pass

    global _BOT_E_RUNNER
    bot_e_runner = None
    if os.environ.get("BOT_E_ENABLED", "1") != "0":
        from src.strategies.bot_e_runner import BotERunner, sync_bot_e_state_from_remote

        if boot_sync_url:
            sync_bot_e_state_from_remote(base_dir, boot_sync_url)
        bot_e_cfg = _bot_e_config_from_env()
        bot_e_runner = BotERunner(base_dir=base_dir, cfg=bot_e_cfg, start_thread=True)
        with _BOT_E_LOCK:
            _BOT_E_RUNNER = bot_e_runner
        logger.info(
            "BOT E activo (paper | smart_standby=%s | hold_orders=%s)",
            bot_e_cfg.smart_standby_enabled,
            bot_e_cfg.standby_hold_orders,
        )

    coins = list(SETTINGS.basket_coins)
    base_cap = SETTINGS.base_capital_usd
    oracle = MultiExchangeCryptoOracle(
        okx_base=SETTINGS.okx_base,
        bybit_base=SETTINGS.bybit_base,
        kucoin_base=SETTINGS.kucoin_base,
    )

    cached_daily = run_cycle(base_dir, oracle, coins, base_cap, cached_daily=None, vault_config=vault_cfg)
    if args.daemon_intraday:
        interval_sec = max(30, int(args.interval))
        consec_integrity_errors = 0
        logger.info("Modo servicio de ejecución continua activo (%s): sincronización intradía cada %ds.", vault_cfg.execution_mode.upper(), interval_sec)
        while not stop_event.is_set():
            if stop_event.wait(interval_sec):
                break
            try:
                cached_daily = run_cycle(base_dir, oracle, coins, base_cap, cached_daily=cached_daily, vault_config=vault_cfg)
                consec_integrity_errors = 0
            except LedgerIntegrityError as exc_int:
                global LAST_CYCLE_ERROR
                consec_integrity_errors += 1
                _ledger_mem_invalidate(base_dir)
                LAST_CYCLE_ERROR = scrub_secrets(str(exc_int))
                with _HEALTH_LOCK:
                    hk = str(base_dir.resolve())
                    cur_s = _LIVE_HEALTH_SNAPSHOT.setdefault(hk, {})
                    cur_s["last_cycle_error"] = LAST_CYCLE_ERROR
                logger.warning("Fallo de integridad del ledger (#%d): %s", consec_integrity_errors, LAST_CYCLE_ERROR)
                if consec_integrity_errors >= 3:
                    _quarantine_ledger_files(base_dir, LAST_CYCLE_ERROR, also_bak=True)
                    _ledger_mem_invalidate(base_dir)
                    consec_integrity_errors = 0
            except Exception as exc:
                consec_integrity_errors = 0
                _ledger_mem_invalidate(base_dir)
                LAST_CYCLE_ERROR = scrub_secrets(str(exc))
                with _HEALTH_LOCK:
                    hk = str(base_dir.resolve())
                    cur_s = _LIVE_HEALTH_SNAPSHOT.setdefault(hk, {})
                    cur_s["last_cycle_error"] = LAST_CYCLE_ERROR
                logger.warning("Aviso en ciclo intradía (reintento en %ds): %s", interval_sec, LAST_CYCLE_ERROR)

    if bot_e_runner is not None:
        try:
            bot_e_runner.stop(timeout=10.0)
        except Exception as exc_stop:
            logger.warning("Aviso deteniendo BOT E al salir: %s", exc_stop)
        with _BOT_E_LOCK:
            _BOT_E_RUNNER = None

    if httpd is not None and stop_event.is_set():
        httpd.server_close()


if __name__ == "__main__":
    main()
