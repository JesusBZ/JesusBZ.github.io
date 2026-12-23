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
from main import _build_bot_configs_from_flags as build_configs_for_flags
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
        "bot_a": BotAConfig(
            rank_candidates=True,
            rt_use_eff_atr=True,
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
        ),
        "bot_b": BotBConfig(slippage_mode="spread_half_plus"),
        "bot_c": BotCConfig(
            slippage_mode="spread_half_plus",
            replay_oi_filter=True,
            exit_hysteresis=True,
            use_swap_candles=True,
            profit_shield=True,
            universal_sl_cooldown=True,
            sl_cooldown_hours=12,
        ),
        "bot_d": BotDConfig(
            rank_candidates=True,
            slippage_mode="spread_half_plus",
            fetch_bars_4h=960,
            train_max_rows=4800,
            calibrate_probs=False,
            brier_skill_gate=True,
            bss_promotion_guard=True,
        ),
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


_PER_FLAG_SPECS: List[Tuple[str, Tuple[str, ...], str]] = [
    ("use_net_rr", ("bot_a", "bot_b", "bot_c", "bot_d"), "signal"),
    ("rank_candidates_a", ("bot_a",), "signal"),
    ("rank_candidates_d", ("bot_d",), "signal"),
    ("rt_use_eff_atr", ("bot_a",), "parity_no_offline"),
    ("tune_bot_a", ("bot_a",), "signal"),
    ("tune_bot_a_v2", ("bot_a",), "signal"),
    ("slippage_b", ("bot_b",), "slippage"),
    ("slippage_c", ("bot_c",), "slippage"),
    ("slippage_d", ("bot_d",), "slippage"),
    ("exit_hysteresis_c", ("bot_c",), "signal"),
    ("profit_shield_c", ("bot_c",), "signal"),
    ("swap_candles_c", ("bot_c",), "no_offline_swap"),
    ("option_a_4h", ("bot_d",), "signal"),
    ("calibrate_probs", ("bot_d",), "signal"),
    ("brier_skill_gate", ("bot_d",), "signal"),
    ("tune_bot_d_v2", ("bot_d",), "signal"),
    ("portfolio_governor", (), "no_offline_model"),
    ("replay_oi_filter", (), "no_oi_history"),
]


def _decide_signal_flag(
    off_map: Dict[str, Dict[str, Any]],
    on_map: Dict[str, Dict[str, Any]],
    affected: Tuple[str, ...],
) -> Tuple[bool, str]:
    reasons: List[str] = []
    for bk in affected:
        m_off = off_map[bk]
        m_on = on_map[bk]
        if float(m_on["pf"]) < float(m_off["pf"]):
            reasons.append(f"{bk}: PF {m_on['pf']:.3f} < {m_off['pf']:.3f}")
        if float(m_on["expectancy_pct"]) < float(m_off["expectancy_pct"]):
            reasons.append(f"{bk}: Exp {m_on['expectancy_pct']:+.4f}% < {m_off['expectancy_pct']:+.4f}%")
        if abs(float(m_on["max_dd_pct"])) > abs(float(m_off["max_dd_pct"])) * 1.10:
            reasons.append(f"{bk}: |MaxDD| {abs(m_on['max_dd_pct']):.3f}% > {abs(m_off['max_dd_pct']) * 1.10:.3f}%")
        min_closed = max(20, int(0.5 * int(m_off["n_closed"])))
        if int(m_on["n_closed"]) < min_closed:
            reasons.append(f"{bk}: n_closed {m_on['n_closed']} < {min_closed}")
    if not reasons:
        return True, "ACTIVAR"
    return False, f"NO ACTIVAR ({'; '.join(reasons)})"


def run_per_flag_evaluation(
    days_15m: int = 60,
    days_4h: int = 365,
    with_historical: bool = True,
    with_synthetic: bool = False,
) -> Dict[str, Any]:
    pp_yr = {"bot_a": 96.0 * 365.0, "bot_b": 365.0, "bot_c": 6.0 * 365.0, "bot_d": 6.0 * 365.0}
    hist_data = _load_local_cache(days_15m=days_15m, days_4h=days_4h) if with_historical else None
    hist_off: Dict[str, Dict[str, Any]] = {}
    bars_meta: Dict[str, int] = {}
    panel_a_off = None
    reg4h_off = None
    spread_ref: Dict[str, float] = {}
    if hist_data is not None:
        coins = hist_data["coins"]
        c15, c1h, c4h, c1d, fh = hist_data["c15"], hist_data["c1h"], hist_data["c4h"], hist_data["c1d"], hist_data["funding_hist"]
        bars_meta = {"15m": len(c15["BTC"]), "1H": len(c1h["BTC"]), "4H": len(c4h["BTC"]), "1D": len(c1d["BTC"])}
        spread_ref = {c: 1.5 for c in coins}
        res_c_off, res_d_off, reg4h_off = bt._run_bots_c_d(coins, c4h, fh, RiskGatekeeperConfig())
        res_b_off = bt._run_bot_b(coins, c1d, RiskGatekeeperConfig())
        panel_a_off = bt._prepare_bot_a_panel(coins, c15, c1h, reg4h_off)
        res_a_off = bt._run_bot_a(panel_a_off, coins, BotAConfig(), collect_diag=False, gatekeeper_cfg=RiskGatekeeperConfig())
        hist_off = {
            "bot_a": _extract_bt_summary(res_a_off),
            "bot_b": _extract_bt_summary(res_b_off),
            "bot_c": _extract_bt_summary(res_c_off),
            "bot_d": _extract_bt_summary(res_d_off),
        }

    syn_off: Dict[str, Dict[str, Any]] = {}
    if with_synthetic:
        with tempfile.TemporaryDirectory() as tmp0:
            rep0 = run_synthetic_replay(pathlib.Path(tmp0), bot_configs=None)
        pfs0 = rep0["run1"]["portfolios_state"]
        syn_off = {
            bk: _summarize_bot_trades(pfs0[bk], pfs0[bk]["eq_curve"], pp_yr[bk])
            for bk in ("bot_a", "bot_b", "bot_c", "bot_d")
        }

    flags_out: List[Dict[str, Any]] = []
    for fname, affected, kind in _PER_FLAG_SPECS:
        cfgs = build_configs_for_flags([fname])
        hist_on: Dict[str, Dict[str, Any]] = {}
        if hist_data is not None:
            coins = hist_data["coins"]
            c15, c1h, c4h, c1d, fh = hist_data["c15"], hist_data["c1h"], hist_data["c4h"], hist_data["c1d"], hist_data["funding_hist"]
            if kind in ("parity_no_offline", "no_offline_model", "no_oi_history", "no_offline_swap"):
                hist_on = {bk: dict(hist_off[bk]) for bk in affected}
            elif affected == ("bot_a",):
                ra = bt._run_bot_a(panel_a_off, coins, cfgs["bot_a"], collect_diag=False, gatekeeper_cfg=cfgs["gatekeeper"])
                hist_on["bot_a"] = _extract_bt_summary(ra)
            elif affected == ("bot_b",):
                rb = bt._run_bot_b(coins, c1d, cfgs["gatekeeper"], cfg_b=cfgs["bot_b"], spread_bps_map=spread_ref)
                hist_on["bot_b"] = _extract_bt_summary(rb)
            elif set(affected).issubset({"bot_c", "bot_d"}):
                rc, rd, _ = bt._run_bots_c_d(
                    coins, c4h, fh, cfgs["gatekeeper"], cfg_c=cfgs["bot_c"], cfg_d=cfgs["bot_d"], spread_bps_map=spread_ref,
                )
                if "bot_c" in affected:
                    hist_on["bot_c"] = _extract_bt_summary(rc)
                if "bot_d" in affected:
                    hist_on["bot_d"] = _extract_bt_summary(rd)
            else:
                rc, rd, reg4h_on = bt._run_bots_c_d(
                    coins, c4h, fh, cfgs["gatekeeper"], cfg_c=cfgs["bot_c"], cfg_d=cfgs["bot_d"], spread_bps_map=spread_ref,
                )
                rb = bt._run_bot_b(coins, c1d, cfgs["gatekeeper"], cfg_b=cfgs["bot_b"], spread_bps_map=spread_ref)
                pa = panel_a_off if len(reg4h_on) == len(reg4h_off) else bt._prepare_bot_a_panel(coins, c15, c1h, reg4h_on)
                ra = bt._run_bot_a(pa, coins, cfgs["bot_a"], collect_diag=False, gatekeeper_cfg=cfgs["gatekeeper"])
                hist_on = {
                    "bot_a": _extract_bt_summary(ra),
                    "bot_b": _extract_bt_summary(rb),
                    "bot_c": _extract_bt_summary(rc),
                    "bot_d": _extract_bt_summary(rd),
                }

        syn_on: Dict[str, Dict[str, Any]] = {}
        if with_synthetic:
            if kind in ("parity_no_offline", "no_offline_model", "no_oi_history", "no_offline_swap"):
                syn_on = {bk: dict(syn_off[bk]) for bk in affected}
            else:
                with tempfile.TemporaryDirectory() as tmp1:
                    rep1 = run_synthetic_replay(pathlib.Path(tmp1), bot_configs=cfgs)
                pfs1 = rep1["run1"]["portfolios_state"]
                syn_on = {
                    bk: _summarize_bot_trades(pfs1[bk], pfs1[bk]["eq_curve"], pp_yr[bk])
                    for bk in affected
                }

        if kind == "slippage":
            activate, decision = True, "ACTIVAR (realismo de costos)"
        elif kind == "parity_no_offline":
            activate, decision = True, "ACTIVAR (paridad vivo↔replay; sin efecto medible offline)"
        elif kind == "no_oi_history":
            activate, decision = False, "NO ACTIVAR (sin histórico OI en el cliente)"
        elif kind == "no_offline_swap":
            activate, decision = True, "ACTIVAR (paridad SWAP 4H en vivo; requiere feed SWAP online)"
        elif kind == "no_offline_model":
            activate, decision = False, "NO ACTIVAR (sin evidencia offline)"
        elif hist_data is not None:
            activate, decision = _decide_signal_flag(hist_off, hist_on, affected)
        else:
            activate, decision = False, "NO ACTIVAR (sin datos históricos locales)"

        flags_out.append({
            "flag": fname,
            "affected_bots": list(affected),
            "kind": kind,
            "activate": bool(activate),
            "decision": decision,
            "historical_off": {bk: hist_off[bk] for bk in affected if bk in hist_off},
            "historical_on": hist_on,
            "synthetic_off": {bk: syn_off[bk] for bk in affected if bk in syn_off},
            "synthetic_on": syn_on,
        })

    return {
        "bars": bars_meta,
        "historical_off_all": hist_off,
        "synthetic_off_all": syn_off,
        "flags": flags_out,
        "wave1_flags": [row["flag"] for row in flags_out if row["activate"]],
    }


def _print_per_flag_table(rep: Dict[str, Any]) -> None:
    print(f"\n=== EVALUACIÓN INDIVIDUAL POR FLAG (bars={rep.get('bars')}) ===")
    for row in rep["flags"]:
        print(f"- {row['flag']:<20} -> {row['decision']}")
        for bk in row["affected_bots"]:
            m0 = (row.get("historical_off") or {}).get(bk)
            m1 = (row.get("historical_on") or {}).get(bk)
            if m0 and m1:
                print(
                    f"    {bk.upper()} | OFF: n_cl={m0['n_closed']} PF={m0['pf']:.3f} Exp={m0['expectancy_pct']:+.4f}% MaxDD={m0['max_dd_pct']:.3f}% "
                    f"-> ON: n_cl={m1['n_closed']} PF={m1['pf']:.3f} Exp={m1['expectancy_pct']:+.4f}% MaxDD={m1['max_dd_pct']:.3f}%"
                )
    print(f"WAVE 1 RECOMENDADA: {rep['wave1_flags']}")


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
    parser.add_argument("--per-flag", action="store_true", help="Evalúa cada flag canónico de forma individual y emite decisión.")
    parser.add_argument("--with-synthetic", action="store_true", help="Con --per-flag, incluye referencia sintética además del histórico.")
    parser.add_argument("--days-15m", type=int, default=0, help="Recortar N días finales de 15m/1H (0 = todo).")
    parser.add_argument("--days-4h", type=int, default=0, help="Recortar N días finales de 4H (0 = todo).")
    parser.add_argument("--out", type=str, default="", help="Ruta JSON opcional para guardar resultados.")
    args = parser.parse_args()

    t0 = time.monotonic()
    if args.per_flag:
        rep = run_per_flag_evaluation(
            days_15m=args.days_15m,
            days_4h=args.days_4h,
            with_historical=(not args.synthetic_only),
            with_synthetic=(bool(args.with_synthetic) or bool(args.synthetic_only)),
        )
        payload = rep
        _print_per_flag_table(rep)
    else:
        payload = {"configs_on": {k: asdict(v) for k, v in _flags_on_configs().items()}}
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
