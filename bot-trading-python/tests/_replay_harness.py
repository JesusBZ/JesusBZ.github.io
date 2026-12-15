"""Arnés determinista sintético reutilizando la configuración de test_53."""
from datetime import datetime, timezone
import hashlib
import json
import pathlib
from typing import Any, Dict, Iterable, Optional
from unittest.mock import patch

import numpy as np
import pandas as pd


def sample_ohlcv(n: int = 80, drift: float = 0.002, seed: int = 42) -> pd.DataFrame:
    rng = np.random.default_rng(seed)
    rets = drift + rng.normal(0.0, 0.008, size=n)
    close = 100.0 * np.cumprod(1.0 + rets)
    high = close * (1.0 + rng.uniform(0.002, 0.010, size=n))
    low = close * (1.0 - rng.uniform(0.002, 0.010, size=n))
    open_p = np.roll(close, 1)
    open_p[0] = close[0] * 0.998
    high = np.maximum(high, np.maximum(open_p, close))
    low = np.minimum(low, np.minimum(open_p, close))
    vol = rng.uniform(1000.0, 2500.0, size=n)
    idx = pd.date_range("2026-11-10 00:00", periods=n, freq="15min")
    return pd.DataFrame(
        {"open": open_p, "high": high, "low": low, "close": close, "volume": vol},
        index=idx,
    )


def build_synthetic_market_inputs():
    coins = ["BTC", "ETH", "SOL", "BNB"]
    fixed_now = datetime(2026, 12, 10, 14, 22, 0, tzinfo=timezone.utc)

    def _make_ohlcv_grid(n_rows: int, freq: str, seed_off: int) -> Dict[str, pd.DataFrame]:
        idx = pd.date_range(end=pd.Timestamp("2026-12-10 14:15"), periods=n_rows, freq=freq)
        out: Dict[str, pd.DataFrame] = {}
        for k, c in enumerate(coins):
            df = sample_ohlcv(n=n_rows, drift=0.0005, seed=90 + k + seed_off).copy()
            df.index = idx
            out[c] = df
        return out

    candles_15m = _make_ohlcv_grid(260, "15min", 0)
    candles_1h = _make_ohlcv_grid(240, "1h", 10)
    candles_4h = _make_ohlcv_grid(320, "4h", 20)
    candles_1d = _make_ohlcv_grid(275, "1D", 30)

    close_5y = pd.DataFrame({c: candles_1d[c]["close"] for c in coins})
    high_5y = pd.DataFrame({c: candles_1d[c]["high"] for c in coins})
    low_5y = pd.DataFrame({c: candles_1d[c]["low"] for c in coins})

    snap = {
        c: {
            "coin": c,
            "price": float(candles_15m[c]["close"].iloc[-1]),
            "perp_price": float(candles_15m[c]["close"].iloc[-1]) * 1.0002,
            "funding_rate_8h_pct": 0.01,
            "oi_vol_ratio": 0.35,
            "spread_bps": 1.2,
            "cross_exchange_bps": 2.5,
            "open_interest_usd": 10_000_000.0,
        }
        for c in coins
    }
    return {
        "coins": coins,
        "fixed_now": fixed_now,
        "candles_15m": candles_15m,
        "candles_1h": candles_1h,
        "candles_4h": candles_4h,
        "candles_1d": candles_1d,
        "close_5y": close_5y,
        "high_5y": high_5y,
        "low_5y": low_5y,
        "snap": snap,
    }


def run_synthetic_replay(
    tmp_path: pathlib.Path,
    bot_configs: Optional[Dict[str, Any]] = None,
) -> Dict[str, Any]:
    import main as bot_main

    inputs = build_synthetic_market_inputs()
    candles_15m = inputs["candles_15m"]
    candles_1h = inputs["candles_1h"]
    candles_4h = inputs["candles_4h"]
    candles_1d = inputs["candles_1d"]
    close_5y = inputs["close_5y"]
    high_5y = inputs["high_5y"]
    low_5y = inputs["low_5y"]
    snap = inputs["snap"]
    fixed_now = inputs["fixed_now"]

    class _MockOracle:
        last_intraday_meta = {"source": "mock"}

        def fetch_intraday_ohlcv(self, _coins, timeframe, limit):
            return {"15m": candles_15m, "1H": candles_1h, "4H": candles_4h}[timeframe]

        def fetch_live_spot_and_futures(self, _coins):
            return {k: dict(v) for k, v in snap.items()}

    class _FrozenDatetime(datetime):
        @classmethod
        def now(cls, tz=None):
            return fixed_now if tz is not None else fixed_now.replace(tzinfo=None)

    cache_bucket: Dict[str, Any] = {}
    oracle = _MockOracle()

    kwargs0: Dict[str, Any] = {
        "base_cap": 1000.0,
        "cache_bucket": cache_bucket,
        "base_dir": tmp_path,
    }
    if bot_configs is not None:
        kwargs0["bot_configs"] = bot_configs

    with patch.object(bot_main, "datetime", _FrozenDatetime):
        res0 = bot_main.run_four_algorithmic_bots(
            oracle, candles_1d, close_5y, high_5y, low_5y, snap, **kwargs0
        )
        bot_main._update_persistent_ledger_state(
            tmp_path,
            res0["bots"],
            res0["ledger_chain"]["chain_root_sha256"],
            res0["ledger_chain"]["total_certified_orders"],
            res0["certified_orders_chrono"],
            res0["portfolios_state"],
            anchor_sha256=res0["ledger_chain"]["anchor_sha256"],
            cumulative_orders=res0["ledger_chain"]["cumulative_certified_orders"],
        )

        snap_next = {k: dict(v) for k, v in snap.items()}
        snap_next["BTC"]["price"] = float(candles_15m["BTC"]["close"].iloc[-1]) * 1.001

        kwargs1: Dict[str, Any] = {
            "base_cap": 1000.0,
            "cache_bucket": cache_bucket,
            "base_dir": tmp_path,
        }
        if bot_configs is not None:
            kwargs1["bot_configs"] = bot_configs

        res1 = bot_main.run_four_algorithmic_bots(
            oracle, candles_1d, close_5y, high_5y, low_5y, snap_next, **kwargs1
        )
        bot_main._update_persistent_ledger_state(
            tmp_path,
            res1["bots"],
            res1["ledger_chain"]["chain_root_sha256"],
            res1["ledger_chain"]["total_certified_orders"],
            res1["certified_orders_chrono"],
            res1["portfolios_state"],
            anchor_sha256=res1["ledger_chain"]["anchor_sha256"],
            cumulative_orders=res1["ledger_chain"]["cumulative_certified_orders"],
        )

    return {"run0": res0, "run1": res1}


def _canon(obj: Any) -> Any:
    if isinstance(obj, float):
        return f"float:{repr(float(obj))}"
    if isinstance(obj, (np.floating,)):
        return f"float:{repr(float(obj))}"
    if isinstance(obj, (np.integer,)):
        return int(obj)
    if isinstance(obj, dict):
        return {str(k): _canon(obj[k]) for k in sorted(obj.keys(), key=lambda x: str(x))}
    if isinstance(obj, (list, tuple)):
        return [_canon(x) for x in obj]
    return obj


def fingerprint(res: Dict[str, Any], exclude_bots: Iterable[str] = ()) -> str:
    excluded = set(exclude_bots)
    pfs = res.get("portfolios_state") or {}
    pfs_canon: Dict[str, Any] = {}
    for bk in sorted(pfs.keys()):
        if bk in excluded:
            continue
        pf = pfs[bk]
        trades_canon = [
            {
                "ts_iso": t.get("ts_iso"),
                "coin": t.get("coin"),
                "side_type": t.get("side_type"),
                "units": t.get("units"),
                "price": t.get("price"),
                "fee_usd": t.get("fee_usd"),
                "realized_pnl_usd": t.get("realized_pnl_usd"),
            }
            for t in (pf.get("trades") or [])
        ]
        pfs_canon[bk] = {
            "cash_usd": pf.get("cash_usd"),
            "realized_cash_c": pf.get("realized_cash_c"),
            "units": pf.get("units"),
            "entry": pf.get("entry"),
            "sl": pf.get("sl"),
            "tp": pf.get("tp"),
            "eq_curve": pf.get("eq_curve"),
            "dates": pf.get("dates"),
            "trades": trades_canon,
        }

    lc = res.get("ledger_chain") or {}
    payload: Dict[str, Any] = {
        "portfolios": pfs_canon,
    }
    if not excluded:
        payload["chain_root_sha256"] = lc.get("chain_root_sha256")
        payload["cumulative_certified_orders"] = lc.get("cumulative_certified_orders")

    encoded = json.dumps(_canon(payload), sort_keys=True, separators=(",", ":")).encode("utf-8")
    return hashlib.sha256(encoded).hexdigest()


def current_library_versions() -> Dict[str, str]:
    """Devuelve las versiones de librerías numéricas/ML que afectan ULP flotantes multi-OS."""
    import arch
    import scipy
    import sklearn

    return {
        "numpy": str(np.__version__),
        "pandas": str(pd.__version__),
        "scipy": str(scipy.__version__),
        "sklearn": str(sklearn.__version__),
        "arch": str(arch.__version__),
    }
