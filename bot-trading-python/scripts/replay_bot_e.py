"""
Herramienta offline de validación y compuerta de aceptación para BOT E (§7.9).

Descarga (opcional) o carga desde `--cache-dir` >= 60 días de velas 5m (12 USDT-SWAP),
ejecuta exactamente `BotEEngine.on_bar_close` cronológicamente y reporta métricas,
estabilidad por mitades, robustez ±20% (14 variantes), estrés taker×2 y tuning único.
"""
from __future__ import annotations

import argparse
from dataclasses import replace
from datetime import datetime, timezone
import gzip
import json
import math
import pathlib
import sys
import time
import tracemalloc
from typing import Any, Dict, List, Optional, Tuple

import numpy as np
import pandas as pd

ROOT_DIR = pathlib.Path(__file__).resolve().parent.parent
if str(ROOT_DIR) not in sys.path:
    sys.path.insert(0, str(ROOT_DIR))

from src.strategies.bot_e_runner import OkxPublicClient
from src.strategies.bot_e_scalper import BotEConfig, BotEEngine, MarketInfo

DEFAULT_CACHE_DIR = pathlib.Path(
    r"C:\Users\jesus\.gemini\antigravity\brain\74cada49-6b8f-48de-b46c-06e01bbbc191\scratch\bot_e_5m"
)


def _clip_spread(raw_sp: float) -> float:
    return max(0.5, min(3.0, float(raw_sp if raw_sp > 0.0 else 1.2)))


def fetch_bot_e_dataset(cache_dir: pathlib.Path, days: int = 60) -> Dict[str, Any]:
    """Descarga pública OKX 5m (`history-candles`, `instruments`, `funding-rate-history`) a `cache_dir`."""
    cache_dir.mkdir(parents=True, exist_ok=True)
    client = OkxPublicClient()
    tickers = client.get_swap_tickers()
    insts = client.get_instruments()

    cfg_def = BotEConfig()
    allow_set = {str(x).upper() for x in cfg_def.universe_allowlist} if cfg_def.universe_allowlist else None
    anchors_pool: List[str] = [
        anc for anc in cfg_def.anchor_symbols
        if anc in tickers and anc in insts and (allow_set is None or anc.upper() in allow_set)
    ]
    ranked = sorted(
        (
            float(tk["turnover_24h_usd"]),
            c,
        )
        for c, tk in tickers.items()
        if c not in anchors_pool
        and c in insts
        and (allow_set is None or str(c).upper() in allow_set)
        and float(tk.get("spread_bps", 99.0)) <= float(cfg_def.max_spread_bps)
        and float(tk.get("turnover_24h_usd", 0.0)) >= float(cfg_def.min_turnover_24h_usd)
    )
    candidate_pool = anchors_pool + [c for _, c in reversed(ranked)]

    if len(candidate_pool) < 4:
        raise RuntimeError(f"Universo OKX SWAP insuficiente para replay: {candidate_pool}")

    total_days = int(days) + 2
    now_sec = int(time.time())
    start_sec = now_sec - total_days * 86400
    min_accept_bars = int(round(float(days) * 288.0 * 0.95))

    selected: List[str] = []
    spreads: Dict[str, float] = {}
    funding_map: Dict[str, List[Tuple[int, float]]] = {}
    bar_counts: Dict[str, int] = {}

    for c in candidate_pool:
        if len(selected) >= int(cfg_def.max_symbols):
            break
        inst_id = f"{c}-USDT-SWAP"
        csv_fp = cache_dir / f"{c}_5m.csv.gz"
        rows_by_ts: Dict[int, Tuple[int, float, float, float, float, float]] = {}
        if csv_fp.exists():
            try:
                df_old = pd.read_csv(csv_fp, compression="gzip")
                for row_t in df_old.itertuples(index=False):
                    rows_by_ts[int(row_t.ts)] = (
                        int(row_t.ts), float(row_t.open), float(row_t.high),
                        float(row_t.low), float(row_t.close), float(row_t.volume),
                    )
            except Exception:
                rows_by_ts = {}

        if len(rows_by_ts) < min_accept_bars:
            after_ms: Optional[int] = None
            max_pages = int((total_days * 288) / 95) + 15
            for _ in range(max_pages):
                page = client.get_history_candles_5m(inst_id, after_ms=after_ms, limit=100)
                if not page:
                    break
                added = 0
                for row in page:
                    if row[0] not in rows_by_ts:
                        rows_by_ts[row[0]] = row
                        added += 1
                oldest_ts = page[0][0]
                if oldest_ts <= start_sec or added == 0:
                    break
                after_ms = oldest_ts * 1000

        ordered = [rows_by_ts[k] for k in sorted(rows_by_ts.keys()) if k >= start_sec]
        if len(ordered) < min_accept_bars:
            print(
                f"[SKIP] {c:<6}: solo {len(ordered)}/{int(days * 288)} velas 5m (<95%); probando siguiente del ranking.",
                flush=True,
            )
            continue

        selected.append(c)
        spreads[c] = _clip_spread(float(tickers[c].get("spread_bps", 1.2)))
        bar_counts[c] = len(ordered)
        df_out = pd.DataFrame(ordered, columns=["ts", "open", "high", "low", "close", "volume"])
        df_out.to_csv(csv_fp, index=False, compression="gzip")

        # Funding history (~200 registros de 8h = ~66 días)
        f_by_ts: Dict[int, float] = {}
        f_after: Optional[int] = None
        for _ in range(4):
            fpage = client.get_funding_history(inst_id, after_ms=f_after, limit=100)
            if not fpage:
                break
            f_added = 0
            for fts, fr in fpage:
                if fts not in f_by_ts:
                    f_by_ts[fts] = fr
                    f_added += 1
            if fpage[0][0] <= start_sec or f_added == 0:
                break
            f_after = fpage[0][0] * 1000
        funding_map[c] = [(k, f_by_ts[k]) for k in sorted(f_by_ts.keys())]
        print(f"[FETCH] {c:<6}: {bar_counts[c]} velas 5m (~{bar_counts[c]/288.0:.1f}d), {len(funding_map[c])} funding 8h, spr={spreads[c]:.2f}bps", flush=True)

    if len(selected) < 4:
        raise RuntimeError(f"Universo OKX SWAP válido (>=95% velas) insuficiente: {selected}")

    with gzip.open(cache_dir / "funding_8h.json.gz", "wt", encoding="utf-8") as fh:
        json.dump(funding_map, fh)

    meta = {
        "source": "okx_public",
        "universe": selected,
        "spreads_bps": spreads,
        "instruments": {c: insts[c] for c in selected},
        "bar_counts": bar_counts,
        "days_requested": int(days),
        "fetched_utc": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
    }
    (cache_dir / "meta.json").write_text(json.dumps(meta, indent=2), encoding="utf-8")
    return meta


def load_cached_dataset(cache_dir: pathlib.Path) -> Dict[str, Any]:
    meta_fp = cache_dir / "meta.json"
    if not meta_fp.exists():
        raise FileNotFoundError(f"No existe {meta_fp}; ejecute con --fetch primero o use --synthetic.")
    meta = json.loads(meta_fp.read_text(encoding="utf-8"))
    coins: List[str] = list(meta["universe"])
    series: Dict[str, pd.DataFrame] = {}
    for c in coins:
        fp = cache_dir / f"{c}_5m.csv.gz"
        df = pd.read_csv(fp, compression="gzip")
        df["ts"] = df["ts"].astype(int)
        df = df.drop_duplicates(subset=["ts"]).sort_values("ts").set_index("ts")
        series[c] = df

    common_idx = series[coins[0]].index
    for c in coins[1:]:
        common_idx = common_idx.intersection(series[c].index)
    common_ts = [int(t) for t in sorted(common_idx)]

    aligned: Dict[str, Tuple[np.ndarray, np.ndarray, np.ndarray, np.ndarray, np.ndarray]] = {}
    for c in coins:
        sub = series[c].loc[common_ts]
        aligned[c] = (
            sub["open"].to_numpy(dtype=np.float64),
            sub["high"].to_numpy(dtype=np.float64),
            sub["low"].to_numpy(dtype=np.float64),
            sub["close"].to_numpy(dtype=np.float64),
            sub["volume"].to_numpy(dtype=np.float64),
        )

    f_raw: Dict[str, List[List[float]]] = {}
    f_fp = cache_dir / "funding_8h.json.gz"
    if f_fp.exists():
        with gzip.open(f_fp, "rt", encoding="utf-8") as fh:
            f_raw = json.load(fh)
    funding_aligned: Dict[str, List[Tuple[int, float]]] = {
        c: [(int(x[0]), float(x[1])) for x in f_raw.get(c, [])] for c in coins
    }

    return {
        "source": str(meta.get("source", "okx_public")),
        "coins": coins,
        "ts": common_ts,
        "aligned": aligned,
        "spreads": {c: _clip_spread(float(meta["spreads_bps"].get(c, 1.2))) for c in coins},
        "instruments": meta["instruments"],
        "funding": funding_aligned,
        "days_covered": round(len(common_ts) / 288.0, 2),
    }


def build_synthetic_dataset(days: int = 60, seed: int = 404) -> Dict[str, Any]:
    """Genera dataset sintético de respaldo (62 días × 12 símbolos 5m) cuando no hay red."""
    coins = ["BTC", "ETH", "SOL", "BNB", "XRP", "ADA", "AVAX", "LINK", "DOGE", "DOT", "LTC", "SUI"]
    base_pxs = [50000.0, 2500.0, 140.0, 580.0, 1.4, 0.75, 32.0, 18.0, 0.22, 7.5, 85.0, 2.8]
    n_bars = (int(days) + 2) * 288
    t0 = 1791000000
    ts_list = [t0 + 300 * i for i in range(n_bars)]
    rng = np.random.default_rng(seed)
    aligned = {}
    mkt_factor = rng.normal(0.0, 0.0014, size=n_bars)
    for j, c in enumerate(coins):
        idio = rng.normal(0.0, 0.0016, size=n_bars)
        close = base_pxs[j] * np.cumprod(1.0 + mkt_factor + idio)
        open_p = np.roll(close, 1)
        open_p[0] = close[0] * 0.999
        w = rng.uniform(0.0005, 0.0025, size=n_bars)
        hi = np.maximum(open_p, close) * (1.0 + w)
        lo = np.minimum(open_p, close) * (1.0 - w)
        vol = rng.uniform(1000.0, 5000.0, size=n_bars)
        # Picos periódicos de volumen para ejercitar setups en modo mecánico
        spike_mask = rng.random(n_bars) < 0.03
        vol[spike_mask] *= 4.0
        aligned[c] = (open_p, hi, lo, close, vol)

    insts = {
        c: {"lotSz": 0.001 if c == "BTC" else 0.01, "minSz": 0.001 if c == "BTC" else 0.01, "ctVal": 0.001 if c == "BTC" else 0.1, "tickSz": 0.1 if c == "BTC" else 0.001}
        for c in coins
    }
    return {
        "source": "synthetic_fallback",
        "coins": coins,
        "ts": ts_list,
        "aligned": aligned,
        "spreads": {c: 1.2 for c in coins},
        "instruments": insts,
        "funding": {c: [] for c in coins},
        "days_covered": round(n_bars / 288.0, 2),
    }


def _compute_run_metrics(eng: BotEEngine, all_closed: List[Dict[str, Any]], eq_hist: List[float]) -> Dict[str, Any]:
    n_tr = len(all_closed)
    wins = [float(t["realized_pnl_usd"]) for t in all_closed if float(t["realized_pnl_usd"]) > 0.0]
    losses = [abs(float(t["realized_pnl_usd"])) for t in all_closed if float(t["realized_pnl_usd"]) < 0.0]
    gross_pnl = sum(float(t.get("gross_pnl_usd", 0.0)) for t in all_closed)
    fees_tot = eng.fees_cum_usd
    net_pnl = eng.net_pnl_cum_usd
    total_cost = max(0.0, gross_pnl - net_pnl)  # fees + impacto neto sobre bruto realizado + funding aparte
    pf = float(sum(wins) / sum(losses)) if sum(losses) > 1e-9 else (99.0 if sum(wins) > 0 else 0.0)
    exp_pct = float(sum(float(t["realized_pnl_pct"]) for t in all_closed) / n_tr) if n_tr > 0 else 0.0
    eq_arr = np.asarray(eq_hist or [eng.cfg.base_capital_usd], dtype=float)
    peaks = np.maximum.accumulate(eq_arr)
    max_dd = float(np.min((eq_arr - peaks) / np.maximum(peaks, 1e-9)) * 100.0)
    ret_pct = ((eq_arr[-1] / max(eq_arr[0], 1e-9)) - 1.0) * 100.0
    avg_dur = (sum(int(t["duration_sec"]) for t in all_closed) / n_tr) / 60.0 if n_tr > 0 else 0.0

    by_setup: Dict[str, Any] = {}
    for sk in ("S1", "S2"):
        sub = [t for t in all_closed if t["setup"] == sk]
        wn = [float(t["realized_pnl_usd"]) for t in sub if float(t["realized_pnl_usd"]) > 0.0]
        ls = [abs(float(t["realized_pnl_usd"])) for t in sub if float(t["realized_pnl_usd"]) < 0.0]
        by_setup[sk] = {
            "n_trades": len(sub),
            "win_rate_pct": round((len(wn) / len(sub)) * 100.0, 1) if sub else 0.0,
            "pf": round(sum(wn) / sum(ls), 3) if sum(ls) > 1e-9 else (99.0 if sum(wn) > 0 else 0.0),
            "net_expectancy_pct": round(sum(float(t["realized_pnl_pct"]) for t in sub) / len(sub), 4) if sub else 0.0,
            "net_pnl_usd": round(sum(float(t["realized_pnl_usd"]) for t in sub), 2),
        }

    return {
        "n_trades": int(n_tr),
        "win_rate_pct": round((len(wins) / n_tr) * 100.0, 1) if n_tr > 0 else 0.0,
        "net_expectancy_pct": round(exp_pct, 4),
        "pf": round(pf, 3),
        "max_dd_pct": round(max_dd, 3),
        "return_pct": round(ret_pct, 3),
        "maker_fill_rate_pct": round((eng.maker_fills / eng.maker_attempts) * 100.0, 1) if eng.maker_attempts > 0 else 0.0,
        "maker_attempts": int(eng.maker_attempts),
        "maker_fills": int(eng.maker_fills),
        "fees_usd": round(fees_tot, 2),
        "funding_usd": round(eng.funding_cum_usd, 2),
        "gross_pnl_usd": round(gross_pnl, 2),
        "net_pnl_usd": round(net_pnl, 2),
        "cost_over_gross_pnl": round(total_cost / abs(gross_pnl), 4) if abs(gross_pnl) > 1e-6 else None,
        "avg_duration_min": round(avg_dur, 2),
        "by_setup": by_setup,
    }


def run_replay_slice(
    ds: Dict[str, Any],
    cfg: BotEConfig,
    start_bar_idx: Optional[int] = None,
    end_bar_idx: Optional[int] = None,
    warmup_bars: int = 576,
) -> Dict[str, Any]:
    """Ejecuta `BotEEngine.on_bar_close` cronológicamente sobre `[start_bar_idx, end_bar_idx)` tras `warmup_bars`."""
    coins: List[str] = ds["coins"]
    ts_all: List[int] = ds["ts"]
    n_tot = len(ts_all)
    eval_start = max(160, warmup_bars) if start_bar_idx is None else max(160, int(start_bar_idx))
    eval_end = n_tot if end_bar_idx is None else min(n_tot, int(end_bar_idx))
    warm_begin = max(0, eval_start - warmup_bars)

    eng = BotEEngine(cfg=cfg, symbols=coins)
    aligned = ds["aligned"]
    spreads = ds["spreads"]
    insts = ds["instruments"]
    f_lists = ds["funding"]
    f_ptr = {c: 0 for c in coins}
    cur_funding: Dict[str, Optional[float]] = {c: 0.0001 for c in coins}

    static_mkt_base = {
        c: {
            "spread_bps": spreads[c],
            "tick": float(insts[c]["tickSz"]),
            "lot": float(insts[c]["lotSz"]),
            "min_sz": float(insts[c]["minSz"]),
            "ct_val": float(insts[c]["ctVal"]),
        }
        for c in coins
    }

    eq_eval: List[float] = []
    all_closed: List[Dict[str, Any]] = []
    seen_closed = 0

    for i in range(warm_begin, eval_end):
        t_open = ts_all[i]
        t_close = t_open + int(cfg.bar_sec)
        in_eval = i >= eval_start

        bars: Dict[str, Tuple[int, float, float, float, float, float]] = {}
        mkt: Dict[str, MarketInfo] = {}
        for c in coins:
            fl = f_lists[c]
            ptr = f_ptr[c]
            while ptr < len(fl) and fl[ptr][0] <= t_close:
                cur_funding[c] = fl[ptr][1]
                ptr += 1
            f_ptr[c] = ptr

            o_a, h_a, l_a, c_a, v_a = aligned[c]
            cl_v = float(c_a[i])
            sp_bps = static_mkt_base[c]["spread_bps"]
            half_f = sp_bps / 20000.0
            bars[c] = (t_open, float(o_a[i]), float(h_a[i]), float(l_a[i]), cl_v, float(v_a[i]))
            if in_eval:
                bm = static_mkt_base[c]
                mkt[c] = MarketInfo(
                    spread_bps=sp_bps,
                    bid=cl_v * (1.0 - half_f),
                    ask=cl_v * (1.0 + half_f),
                    bid_sz=None,
                    ask_sz=None,
                    funding_8h=cur_funding[c],
                    tick=bm["tick"],
                    lot=bm["lot"],
                    min_sz=bm["min_sz"],
                    ct_val=bm["ct_val"],
                )

        if not in_eval:
            # Calentamiento causal de indicadores sin operar
            for c, row in bars.items():
                st = eng._ensure_sym(c)
                if st.push_bar(*row):
                    eng.marks[c] = float(row[4])
                    st.commit_post_signal_history()
            eng.last_bar_close_ts = t_close
            continue

        evs = eng.on_bar_close(t_close, bars, mkt, allow_entries=True)
        cur_closed_list = list(eng.closed_trades)
        if len(eng.closed_trades) > seen_closed:
            # Nota: closed_trades tiene deque(maxlen=300); leemos cierres nuevos desde evs
            pass
        for ev in evs:
            if ev["side_type"] == "CLOSE":
                # Usar los últimos registros añadidos si coincide ts/coin
                pass
        # Rastreo exacto sin tope de deque usando conteo de eventos CLOSE del último step
        n_closes_ev = sum(1 for ev in evs if ev["side_type"] == "CLOSE")
        if n_closes_ev > 0:
            all_closed.extend(cur_closed_list[-n_closes_ev:])
        eq_eval.append(eng.current_equity())

    return _compute_run_metrics(eng, all_closed, eq_eval)


def evaluate_gate(ds: Dict[str, Any], cfg: BotEConfig) -> Dict[str, Any]:
    """Evalúa compuerta completa §7.9 sobre el dataset cargado."""
    n_tot = len(ds["ts"])
    warmup = min(576, max(160, n_tot // 10))
    mid = warmup + (n_tot - warmup) // 2

    full_m = run_replay_slice(ds, cfg, start_bar_idx=warmup, end_bar_idx=n_tot, warmup_bars=warmup)
    half1 = run_replay_slice(ds, cfg, start_bar_idx=warmup, end_bar_idx=mid, warmup_bars=warmup)
    half2 = run_replay_slice(ds, cfg, start_bar_idx=mid, end_bar_idx=n_tot, warmup_bars=warmup)

    # Robustez: +-20% en 7 parámetros clave (14 combinaciones)
    grid_params = [
        ("s1_z_entry", cfg.s1_z_entry * 0.8), ("s1_z_entry", cfg.s1_z_entry * 1.2),
        ("s1_vol_rel_min", cfg.s1_vol_rel_min * 0.8), ("s1_vol_rel_min", cfg.s1_vol_rel_min * 1.2),
        ("s2_vol_rel_min", cfg.s2_vol_rel_min * 0.8), ("s2_vol_rel_min", cfg.s2_vol_rel_min * 1.2),
        ("s2_tp_atr", cfg.s2_tp_atr * 0.8), ("s2_tp_atr", cfg.s2_tp_atr * 1.2),
        ("s2_sl_atr", cfg.s2_sl_atr * 0.8), ("s2_sl_atr", cfg.s2_sl_atr * 1.2),
        ("s1_sl_atr", cfg.s1_sl_atr * 0.8), ("s1_sl_atr", cfg.s1_sl_atr * 1.2),
        ("maker_fill_haircut", max(0.0, cfg.maker_fill_haircut * 0.8)),
        ("maker_fill_haircut", min(0.95, cfg.maker_fill_haircut * 1.2)),
    ]
    rob_rows = []
    for p_name, p_val in grid_params:
        cfg_r = replace(cfg, **{p_name: p_val})
        mr = run_replay_slice(ds, cfg_r, start_bar_idx=warmup, end_bar_idx=n_tot, warmup_bars=warmup)
        rob_rows.append({
            "param": p_name,
            "val": round(float(p_val), 4),
            "n_trades": mr["n_trades"],
            "pf": mr["pf"],
            "net_expectancy_pct": mr["net_expectancy_pct"],
            "pass_pf_110": bool(mr["pf"] >= 1.10),
        })
    rob_share = sum(1 for r in rob_rows if r["pass_pf_110"]) / max(1, len(rob_rows))

    # Estrés de costos: entrada taker y slippage ×2
    cfg_stress = replace(cfg, entry_mode="taker", slip_mult=2.0)
    stress_m = run_replay_slice(ds, cfg_stress, start_bar_idx=warmup, end_bar_idx=n_tot, warmup_bars=warmup)
    taker_label = "robusto a ejecución taker" if stress_m["net_expectancy_pct"] >= 0.0 else "no robusto a ejecución taker"

    criteria = {
        "n_trades>=300": full_m["n_trades"] >= 300,
        "net_exp>=+0.04%": full_m["net_expectancy_pct"] >= 0.04,
        "pf>=1.25": full_m["pf"] >= 1.25,
        "max_dd<=6.0%": abs(full_m["max_dd_pct"]) <= 6.0,
        "halves_exp>0": (half1["net_expectancy_pct"] > 0.0) and (half2["net_expectancy_pct"] > 0.0),
        "robustness>=70%": rob_share >= 0.70,
        "taker_stress_exp>=0": stress_m["net_expectancy_pct"] >= 0.0,
    }
    overall_pass = all(criteria.values())

    return {
        "source": ds["source"],
        "days_covered": ds["days_covered"],
        "full": full_m,
        "half1": half1,
        "half2": half2,
        "robustness_share": round(rob_share, 3),
        "robustness_rows": rob_rows,
        "stress_taker_2x": stress_m,
        "taker_status": taker_label,
        "criteria": criteria,
        "gate_pass": overall_pass,
    }


def tune_once_first_half(ds: Dict[str, Any], base_cfg: BotEConfig) -> Dict[str, Any]:
    """Única ronda de ajuste permitida sobre la 1.ª mitad y validación estricta en la 2.ª mitad."""
    n_tot = len(ds["ts"])
    warmup = min(576, max(160, n_tot // 10))
    mid = warmup + (n_tot - warmup) // 2

    grid = [(z, vr) for z in (2.0, 2.3, 2.6) for vr in (2.0, 2.5, 3.0)]
    trials = []
    for z_val, vr_val in grid:
        c_try = replace(base_cfg, s1_z_entry=z_val, s2_vol_rel_min=vr_val)
        m1 = run_replay_slice(ds, c_try, start_bar_idx=warmup, end_bar_idx=mid, warmup_bars=warmup)
        trials.append({"s1_z_entry": z_val, "s2_vol_rel_min": vr_val, "half1": m1})

    eligible = [t for t in trials if t["half1"]["n_trades"] >= 100]
    pool = eligible if eligible else trials
    best = max(pool, key=lambda t: (t["half1"]["pf"], t["half1"]["net_expectancy_pct"]))
    best_cfg = replace(base_cfg, s1_z_entry=best["s1_z_entry"], s2_vol_rel_min=best["s2_vol_rel_min"])
    h2_eval = run_replay_slice(ds, best_cfg, start_bar_idx=mid, end_bar_idx=n_tot, warmup_bars=warmup)
    return {
        "eligible_n100_count": len(eligible),
        "chosen": {"s1_z_entry": best["s1_z_entry"], "s2_vol_rel_min": best["s2_vol_rel_min"]},
        "half1": best["half1"],
        "half2_oos": h2_eval,
        "all_trials": trials,
        "gate_oos_half2_pass": (
            h2_eval["n_trades"] >= 150
            and h2_eval["net_expectancy_pct"] >= 0.04
            and h2_eval["pf"] >= 1.25
            and abs(h2_eval["max_dd_pct"]) <= 6.0
        ),
    }


def measure_engine_memory_profile() -> Dict[str, Any]:
    """Mide pico tracemalloc con 12 símbolos × 300 velas sembradas + 1,000 velas procesadas."""
    coins = ["BTC", "ETH", "SOL", "BNB", "XRP", "ADA", "AVAX", "LINK", "DOGE", "DOT", "LTC", "SUI"]
    eng = BotEEngine(cfg=BotEConfig(max_symbols=12), symbols=coins)
    mkt = {c: MarketInfo(spread_bps=1.0, tick=0.01, lot=0.01, min_sz=0.01, ct_val=1.0) for c in coins}
    rng = np.random.default_rng(77)
    px = np.array([50000.0, 2500.0, 140.0, 580.0, 1.4, 0.75, 32.0, 18.0, 0.22, 7.5, 85.0, 2.8], dtype=float)
    t0 = 1796000400

    for i in range(300):
        px = px * (1.0 + rng.normal(0.0, 0.002, size=12))
        for j, c in enumerate(coins):
            st = eng._ensure_sym(c)
            if st.push_bar(t0 + i * 300, float(px[j]), float(px[j]) * 1.002, float(px[j]) * 0.998, float(px[j]), 2000.0):
                eng.marks[c] = float(px[j])
                st.commit_post_signal_history()

    tracemalloc.start()
    s0 = tracemalloc.take_snapshot()
    for i in range(300, 1300):
        px_prev = px.copy()
        px = px * (1.0 + rng.normal(0.0, 0.002, size=12))
        bars = {
            c: (t0 + i * 300, float(px_prev[j]), max(float(px_prev[j]), float(px[j])) * 1.002,
                min(float(px_prev[j]), float(px[j])) * 0.998, float(px[j]), float(rng.uniform(1000.0, 4000.0)))
            for j, c in enumerate(coins)
        }
        eng.on_bar_close(t0 + (i + 1) * 300, bars, mkt, allow_entries=True)
    cur_b, peak_b = tracemalloc.get_traced_memory()
    s1 = tracemalloc.take_snapshot()
    tracemalloc.stop()
    diff_b = sum(st.size_diff for st in s1.compare_to(s0, "lineno"))
    return {
        "seeded_bars_per_sym": 300,
        "processed_bars_per_sym": 1000,
        "n_symbols": 12,
        "tracemalloc_current_mb": round(cur_b / (1024 * 1024), 4),
        "tracemalloc_peak_mb": round(peak_b / (1024 * 1024), 4),
        "snapshot_diff_mb": round(max(0.0, diff_b) / (1024 * 1024), 4),
    }


def _print_gate_report(rep: Dict[str, Any], tune: Optional[Dict[str, Any]] = None) -> None:
    fm = rep["full"]
    lbl = "SOLO MECÁNICA, COMPUERTA NO EVALUABLE" if rep["source"] != "okx_public" else "COMPUERTA OFFLINE BOT E (§7.9)"
    print(f"\n=== {lbl} ({rep['source']} · {rep['days_covered']}d) ===")
    print(
        f"Trades={fm['n_trades']} | Win={fm['win_rate_pct']:.1f}% | ExpNet={fm['net_expectancy_pct']:+.4f}% | "
        f"PF={fm['pf']:.3f} | MaxDD={fm['max_dd_pct']:.3f}% | Ret={fm['return_pct']:+.3f}%"
    )
    print(
        f"MakerFill={fm['maker_fill_rate_pct']:.1f}% ({fm['maker_fills']}/{fm['maker_attempts']}) | "
        f"Fees=${fm['fees_usd']:.2f} | Funding=${fm['funding_usd']:+.2f} | GrossPnL=${fm['gross_pnl_usd']:+.2f} | "
        f"Cost/Gross={fm['cost_over_gross_pnl']} | AvgDur={fm['avg_duration_min']:.1f}m"
    )
    for sk in ("S1", "S2"):
        s = fm["by_setup"][sk]
        print(f"  Setup {sk}: n={s['n_trades']} | Win={s['win_rate_pct']:.1f}% | PF={s['pf']:.3f} | Exp={s['net_expectancy_pct']:+.4f}% | Net=${s['net_pnl_usd']:+.2f}")
    print(f"Mitad 1: n={rep['half1']['n_trades']} PF={rep['half1']['pf']:.3f} Exp={rep['half1']['net_expectancy_pct']:+.4f}% | "
          f"Mitad 2: n={rep['half2']['n_trades']} PF={rep['half2']['pf']:.3f} Exp={rep['half2']['net_expectancy_pct']:+.4f}%")
    print(f"Robustez (±20%, PF>=1.10): {rep['robustness_share']*100:.1f}%")
    st = rep["stress_taker_2x"]
    print(f"Estrés Taker + Slip x2: n={st['n_trades']} PF={st['pf']:.3f} Exp={st['net_expectancy_pct']:+.4f}% -> {rep['taker_status'].upper()}")
    print("Criterios §7.9:")
    for k, ok in rep["criteria"].items():
        print(f"  - {k:<24}: {'PASS' if ok else 'FAIL'}")
    print(f"VEREDICTO BASE: {'PASS' if rep['gate_pass'] else 'FAIL'}")

    if tune is not None:
        print(f"\n--- Tuning Único 1.ª Mitad (elegibles n>=100: {tune['eligible_n100_count']}) ---")
        print(f"Elegido: {tune['chosen']}")
        print(f"  Half-1 (in-sample): n={tune['half1']['n_trades']} PF={tune['half1']['pf']:.3f} Exp={tune['half1']['net_expectancy_pct']:+.4f}%")
        print(f"  Half-2 (OOS):       n={tune['half2_oos']['n_trades']} PF={tune['half2_oos']['pf']:.3f} Exp={tune['half2_oos']['net_expectancy_pct']:+.4f}% MaxDD={tune['half2_oos']['max_dd_pct']:.3f}%")
        print(f"  OOS Validación:     {'PASS' if tune['gate_oos_half2_pass'] else 'FAIL'}")


def main() -> None:
    parser = argparse.ArgumentParser(description="Replay offline y compuerta de aceptación de BOT E (§7.9).")
    parser.add_argument("--fetch", action="store_true", help="Descarga históricos públicos 5m de OKX a --cache-dir.")
    parser.add_argument("--days", type=int, default=60, help="Días de historia 5m (default 60).")
    parser.add_argument("--cache-dir", type=str, default=str(DEFAULT_CACHE_DIR), help="Directorio de caché fuera del repo.")
    parser.add_argument("--synthetic", action="store_true", help="Fuerza modo sintético (solo mecánica).")
    parser.add_argument("--tune-first-half", action="store_true", help="Ejecuta la única ronda de ajuste en 1.ª mitad y valida en 2.ª.")
    parser.add_argument("--out", type=str, default="", help="Ruta JSON opcional para guardar el reporte.")
    args = parser.parse_args()

    cache_p = pathlib.Path(args.cache_dir)
    ds: Optional[Dict[str, Any]] = None
    fetch_err: Optional[str] = None
    if args.synthetic:
        ds = build_synthetic_dataset(days=args.days)
    else:
        if args.fetch:
            try:
                fetch_bot_e_dataset(cache_p, days=args.days)
            except Exception as exc:
                fetch_err = str(exc)
                print(f"[AVISO] Fallo descarga OKX ({exc}); conmutando a fallback sintético ('solo mecánica, compuerta no evaluable').")
        if ds is None:
            try:
                ds = load_cached_dataset(cache_p)
            except Exception as exc_ld:
                if fetch_err is None:
                    print(f"[AVISO] Caché no disponible ({exc_ld}); usando fallback sintético ('solo mecánica, compuerta no evaluable').")
                ds = build_synthetic_dataset(days=args.days)

    t0 = time.monotonic()
    rep = evaluate_gate(ds, BotEConfig())
    if fetch_err:
        rep["fetch_error"] = fetch_err
    tune_res = tune_once_first_half(ds, BotEConfig()) if args.tune_first_half else None
    mem_prof = measure_engine_memory_profile()
    rep["memory_profile_300_plus_1k"] = mem_prof
    if tune_res is not None:
        rep["tuning_round"] = tune_res
    rep["elapsed_s"] = round(time.monotonic() - t0, 2)

    _print_gate_report(rep, tune_res)
    print(f"\nMemoria motor (300 seed + 1,000 barras × 12): peak={mem_prof['tracemalloc_peak_mb']:.4f} MB, diff={mem_prof['snapshot_diff_mb']:.4f} MB | Tiempo={rep['elapsed_s']:.2f}s")
    if args.out:
        out_p = pathlib.Path(args.out)
        out_p.parent.mkdir(parents=True, exist_ok=True)
        out_p.write_text(json.dumps(rep, indent=2, allow_nan=False), encoding="utf-8")


if __name__ == "__main__":
    main()
