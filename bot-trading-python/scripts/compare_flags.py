"""
Herramienta offline de comparación de flags de Fase 3 (S1–S7) sobre BOT A–D.
Ejecuta datos sintéticos deterministas y (si existe `.cache_history/`) datos históricos reales,
comparando métricas clave (nº de operaciones, Profit Factor, Expectancy neta, MaxDD y fees).
NO se importa ni se ejecuta dentro del servicio HTTP/ciclo de producción.
"""
from __future__ import annotations

import argparse
from dataclasses import asdict
import gzip
import json
import pathlib
import sys
import tempfile
import time
from typing import Any, Dict, List, Optional, Tuple

import numpy as np
import pandas as pd

ROOT_DIR = pathlib.Path(__file__).resolve().parent.parent
if str(ROOT_DIR) not in sys.path:
    sys.path.insert(0, str(ROOT_DIR))

import backtest_bots as bt
from config.settings import SETTINGS
from src.strategies.quant_bots_rules import (
    BotAConfig,
    BotBConfig,
    BotCConfig,
    BotDConfig,
    RiskGatekeeperConfig,
    calc_metrics,
)
from tests._replay_harness import run_synthetic_replay


def _summarize_bot_trades(pf: Dict[str, Any], eq_curve: List[float], periods_per_year: float) -> Dict[str, Any]:
    trades = list(pf.get("trades") or [])
    closed_pnls = [
        float(t["realized_pnl_pct"])
        for t in trades
        if t.get("realized_pnl_pct") is not None
    ]
    closed_usd = [
        float(t["realized_pnl_usd"])
        for t in trades
        if t.get("realized_pnl_usd") is not None
    ]
    eq = np.asarray(eq_curve or [1000.0], dtype=float)
    peak = np.maximum.accumulate(eq)
    dd = (eq - peak) / np.maximum(peak, 1e-9)
    max_dd_pct = float(np.min(dd) * 100.0) if len(dd) > 0 else 0.0
    wins_usd = sum(x for x in closed_usd if x > 0.0)
    losses_usd = abs(sum(x for x in closed_usd if x < 0.0))
    pf_val = float(wins_usd / losses_usd) if losses_usd > 1e-9 else (99.0 if wins_usd > 0 else 0.0)
    exp_pct = float(np.mean(closed_pnls)) if closed_pnls else 0.0
    rets = np.asarray(pf.get("rets") or [0.0], dtype=float)
    base_m = calc_metrics(eq, rets, periods_per_year, "compare")
    return {
        "n_ops": int(len(trades)),
        "n_closed": int(len(closed_pnls)),
        "pf": round(pf_val, 3),
        "expectancy_pct": round(exp_pct, 4),
        "max_dd_pct": round(float(base_m.get("max_drawdown_pct", max_dd_pct)), 3),
        "fees_usd": round(float(pf.get("fees_cum", 0.0)), 3),
        "return_pct": round(float(base_m.get("total_return_pct", 0.0)), 3),
    }


def _flags_on_configs() -> Dict[str, Any]:
    return {
        "bot_a": BotAConfig(rank_candidates=True, rt_use_eff_atr=True),
        "bot_b": BotBConfig(slippage_mode="spread_half_plus"),
        "bot_c": BotCConfig(slippage_mode="spread_half_plus", replay_oi_filter=True),
        "bot_d": BotDConfig(rank_candidates=True, slippage_mode="spread_half_plus", calibrate_probs=True),
        "gatekeeper": RiskGatekeeperConfig(use_net_rr=True, net_rr_min=1.30, portfolio_governor_enabled=True, max_abs_beta=0.60),
    }


def run_synthetic_comparison() -> Dict[str, Any]:
    pp_yr = {"bot_a": 96.0 * 365.0, "bot_b": 365.0, "bot_c": 6.0 * 365.0, "bot_d": 6.0 * 365.0}
    out: Dict[str, Any] = {}
    for label, bcfg in [("off", None), ("on", _flags_on_configs())]:
        with tempfile.TemporaryDirectory() as tmp:
            rep = run_synthetic_replay(pathlib.Path(tmp), bot_configs=bcfg)
        pfs = rep["run1"]["portfolios_state"]
        out[label] = {
            bk: _summarize_bot_trades(pfs[bk], pfs[bk]["eq_curve"], pp_yr[bk])
            for bk in ("bot_a", "bot_b", "bot_c", "bot_d")
        }
    return out


def _load_local_cache(days_15m: int = 0, days_4h: int = 0) -> Optional[Dict[str, Any]]:
    cache_dir = ROOT_DIR / ".cache_history"
    if not cache_dir.exists():
        return None
    coins = list(SETTINGS.basket_coins)
    c15: Dict[str, pd.DataFrame] = {}
    c1h: Dict[str, pd.DataFrame] = {}
    c4h: Dict[str, pd.DataFrame] = {}
    c1d: Dict[str, pd.DataFrame] = {}
    for c in coins:
        for bar, suffix, dst in [
            ("15m", "365d", c15),
            ("1H", "365d", c1h),
            ("4H", "1095d", c4h),
            ("1D", "1940d", c1d),
        ]:
            fp = cache_dir / f"{bar}_{c}_{suffix}.csv.gz"
            if not fp.exists():
                return None
            df = pd.read_csv(fp, compression="gzip", index_col=0, parse_dates=True).sort_index()
            dst[c] = df

    if days_15m > 0:
        n15 = max(400, int(days_15m * 96))
        n1h = max(200, int(days_15m * 24))
        c15 = {c: df.iloc[-n15:] for c, df in c15.items()}
        c1h = {c: df.iloc[-n1h:] for c, df in c1h.items()}
    if days_4h > 0:
        n4h = max(500, int(days_4h * 6))
        c4h = {c: df.iloc[-n4h:] for c, df in c4h.items()}

    funding_fp = cache_dir / "funding_okx_50d.json.gz"
    funding_hist: Dict[str, pd.Series] = {c: pd.Series(dtype=float) for c in coins}
    if funding_fp.exists():
        with gzip.open(funding_fp, "rt", encoding="utf-8") as fh:
            raw = json.load(fh)
        funding_hist = {
            c: pd.Series({pd.Timestamp(k): float(v) for k, v in raw.get(c, {}).items()}).sort_index()
            for c in coins
        }
    return {"coins": coins, "c15": c15, "c1h": c1h, "c4h": c4h, "c1d": c1d, "funding_hist": funding_hist}


def _extract_bt_summary(res: Dict[str, Any]) -> Dict[str, Any]:
    m = res["metrics"]
    return {
        "n_ops": int(m.get("total_orders", 0)),
        "n_closed": int(m.get("closed_exits", 0)),
        "pf": round(float(m.get("profit_factor", 0.0)), 3),
        "expectancy_pct": round(float(m.get("expectancy_pct", 0.0)), 4),
        "max_dd_pct": round(float(m.get("max_drawdown_pct", 0.0)), 3),
        "fees_usd": round(float(m.get("fees_paid_usd", 0.0)), 3),
        "return_pct": round(float(m.get("total_return_pct", 0.0)), 3),
    }


def run_historical_comparison(days_15m: int = 0, days_4h: int = 0) -> Optional[Dict[str, Any]]:
    data = _load_local_cache(days_15m=days_15m, days_4h=days_4h)
    if data is None:
        return None
    coins = data["coins"]
    c15, c1h, c4h, c1d, fh = data["c15"], data["c1h"], data["c4h"], data["c1d"], data["funding_hist"]
    spread_ref = {c: 1.5 for c in coins}
    out: Dict[str, Any] = {
        "bars": {"15m": len(c15["BTC"]), "1H": len(c1h["BTC"]), "4H": len(c4h["BTC"]), "1D": len(c1d["BTC"])},
    }
    cfgs_on = _flags_on_configs()

    res_c_off, res_d_off, reg4h_off = bt._run_bots_c_d(coins, c4h, fh, RiskGatekeeperConfig())
    res_b_off = bt._run_bot_b(coins, c1d, RiskGatekeeperConfig())
    panel_a = bt._prepare_bot_a_panel(coins, c15, c1h, reg4h_off)
    res_a_off = bt._run_bot_a(panel_a, coins, BotAConfig(), collect_diag=False, gatekeeper_cfg=RiskGatekeeperConfig())
    out["off"] = {
        "bot_a": _extract_bt_summary(res_a_off),
        "bot_b": _extract_bt_summary(res_b_off),
        "bot_c": _extract_bt_summary(res_c_off),
        "bot_d": _extract_bt_summary(res_d_off),
    }

    res_c_on, res_d_on, reg4h_on = bt._run_bots_c_d(
        coins, c4h, fh, cfgs_on["gatekeeper"],
        cfg_c=cfgs_on["bot_c"], cfg_d=cfgs_on["bot_d"], spread_bps_map=spread_ref,
    )
    res_b_on = bt._run_bot_b(coins, c1d, cfgs_on["gatekeeper"], cfg_b=cfgs_on["bot_b"], spread_bps_map=spread_ref)
    if len(reg4h_on) != len(reg4h_off):
        panel_a = bt._prepare_bot_a_panel(coins, c15, c1h, reg4h_on)
    res_a_on = bt._run_bot_a(panel_a, coins, cfgs_on["bot_a"], collect_diag=False, gatekeeper_cfg=cfgs_on["gatekeeper"])
    out["on"] = {
        "bot_a": _extract_bt_summary(res_a_on),
        "bot_b": _extract_bt_summary(res_b_on),
        "bot_c": _extract_bt_summary(res_c_on),
        "bot_d": _extract_bt_summary(res_d_on),
    }
    return out


def _print_table(title: str, comp: Dict[str, Any]) -> None:
    print(f"\n=== {title} ===")
    print(f"{'Bot':<7} | {'Mode':<4} | {'Ops':>6} | {'PF':>6} | {'Exp/Tr%':>9} | {'MaxDD%':>8} | {'Fees$':>8} | {'Ret%':>8}")
    print("-" * 74)
    for bk in ("bot_a", "bot_b", "bot_c", "bot_d"):
        for mode in ("off", "on"):
            m = comp[mode][bk]
            print(
                f"{bk.upper():<7} | {mode.upper():<4} | {m['n_ops']:>6d} | {m['pf']:>6.3f} | "
                f"{m['expectancy_pct']:>+8.4f}% | {m['max_dd_pct']:>7.3f}% | {m['fees_usd']:>8.3f} | {m['return_pct']:>+7.3f}%"
            )


def main() -> None:
    parser = argparse.ArgumentParser(description="Comparación offline de flags de Fase 3 (OFF vs ON).")
    parser.add_argument("--synthetic-only", action="store_true", help="Ejecuta solo el escenario sintético determinista.")
    parser.add_argument("--historical-only", action="store_true", help="Ejecuta solo datos históricos de .cache_history/.")
    parser.add_argument("--days-15m", type=int, default=0, help="Recortar N días finales de 15m/1H (0 = todo).")
    parser.add_argument("--days-4h", type=int, default=0, help="Recortar N días finales de 4H (0 = todo).")
    parser.add_argument("--out", type=str, default="", help="Ruta JSON opcional para guardar resultados.")
    args = parser.parse_args()

    t0 = time.monotonic()
    payload: Dict[str, Any] = {"configs_on": {k: asdict(v) for k, v in _flags_on_configs().items()}}
    if not args.historical_only:
        syn = run_synthetic_comparison()
        payload["synthetic"] = syn
        _print_table("COMPARACIÓN SINTÉTICA DETERMINISTA (FLAGS OFF vs ON)", syn)

    if not args.synthetic_only:
        hist = run_historical_comparison(days_15m=args.days_15m, days_4h=args.days_4h)
        if hist is not None:
            payload["historical"] = hist
            _print_table(f"COMPARACIÓN HISTÓRICA (.cache_history {hist['bars']})", hist)
        else:
            print("\n[AVISO] .cache_history/ no encontrado o incompleto; se omite comparación histórica.")

    payload["elapsed_s"] = round(time.monotonic() - t0, 2)
    print(f"\nCompletado en {payload['elapsed_s']:.2f}s")
    if args.out:
        out_p = pathlib.Path(args.out)
        out_p.parent.mkdir(parents=True, exist_ok=True)
        out_p.write_text(json.dumps(payload, indent=2, allow_nan=False), encoding="utf-8")


if __name__ == "__main__":
    main()
