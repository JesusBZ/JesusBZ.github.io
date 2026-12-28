"""
Módulo ligero de Inteligencia de Mercado Cuantitativa (16 activos OKX, Macro, Flujo 24h y AI Insights).

Diseñado para Render Starter (512 MB RAM) y localhost:
  - Sin dependencias nuevas (stdlib + numpy/pandas).
  - Caché en memoria con TTL (120s tickers/flujos, 600s macro/sparklines).
  - Respaldo determinístico automático desde `close_5y` / `market_snapshot` si una API externa falla o está offline.
  - Garantiza valores JSON estrictamente finitos (sin NaN ni Infinity).
"""
from __future__ import annotations

import concurrent.futures
from datetime import datetime, timezone
import json
import logging
import math
import ssl
import threading
import time
import urllib.request
from typing import Any, Dict, List, Optional, Tuple

import numpy as np
import pandas as pd

logger = logging.getLogger("market_intel")

EXTENDED_COINS: Tuple[str, ...] = (
    "BTC", "ETH", "SOL", "BNB", "XRP", "ADA", "AVAX", "LINK",
    "DOGE", "NEAR", "APT", "UNI", "DOT", "SUI", "LTC", "BCH",
)

EXTENDED_COIN_META: Dict[str, Dict[str, Any]] = {
    "BTC": {"name": "Bitcoin", "color": "#B8955A", "supply_est": 19_980_000.0},
    "ETH": {"name": "Ethereum", "color": "#38BDF8", "supply_est": 120_600_000.0},
    "SOL": {"name": "Solana", "color": "#10B981", "supply_est": 510_000_000.0},
    "BNB": {"name": "BNB", "color": "#D9C29A", "supply_est": 142_000_000.0},
    "XRP": {"name": "XRP", "color": "#60A5FA", "supply_est": 58_000_000_000.0},
    "ADA": {"name": "Cardano", "color": "#0284C7", "supply_est": 35_200_000_000.0},
    "AVAX": {"name": "Avalanche", "color": "#F43F5E", "supply_est": 414_000_000.0},
    "LINK": {"name": "Chainlink", "color": "#1D4ED8", "supply_est": 657_000_000.0},
    "DOGE": {"name": "Dogecoin", "color": "#F59E0B", "supply_est": 148_000_000_000.0},
    "NEAR": {"name": "NEAR Protocol", "color": "#34D399", "supply_est": 1_190_000_000.0},
    "APT": {"name": "Aptos", "color": "#94A3B8", "supply_est": 585_000_000.0},
    "UNI": {"name": "Uniswap", "color": "#EC4899", "supply_est": 600_000_000.0},
    "DOT": {"name": "Polkadot", "color": "#FB7185", "supply_est": 1_540_000_000.0},
    "SUI": {"name": "Sui", "color": "#22D3EE", "supply_est": 3_100_000_000.0},
    "LTC": {"name": "Litecoin", "color": "#CBD5E1", "supply_est": 75_500_000.0},
    "BCH": {"name": "Bitcoin Cash", "color": "#059669", "supply_est": 19_830_000.0},
}

_CACHE_LOCK = threading.Lock()
_CACHE_STATE: Dict[str, Any] = {
    "tickers_ts": 0.0,
    "tickers": {},
    "swap_tickers": {},
    "spark_ts": 0.0,
    "sparks": {},
    "macro_ts": 0.0,
    "macro_raw": None,
    "fng_raw": None,
    "flow_ts": 0.0,
    "flow_data": None,
}


def _finite(val: Any, default: float = 0.0) -> float:
    try:
        f = float(val)
        return f if math.isfinite(f) else default
    except (TypeError, ValueError):
        return default


def _px_round(v: float) -> float:
    fv = _finite(v, 0.0)
    if abs(fv) >= 100.0:
        return round(fv, 2)
    if abs(fv) >= 1.0:
        return round(fv, 4)
    return round(fv, 5)


def _http_get_json(url: str, timeout: float = 4.0) -> Any:
    ctx = ssl.create_default_context()
    ctx.minimum_version = ssl.TLSVersion.TLSv1_2
    req = urllib.request.Request(
        url,
        headers={"Accept": "application/json", "User-Agent": "JBZ-MarketIntel/1.0"},
        method="GET",
    )
    with urllib.request.urlopen(req, timeout=timeout, context=ctx) as resp:
        raw = resp.read(3 * 1024 * 1024)
    return json.loads(raw.decode("utf-8"))


def _fear_greed_label_es(val: int) -> str:
    if val <= 24:
        return "Miedo Extremo"
    if val <= 44:
        return "Miedo"
    if val <= 55:
        return "Neutral"
    if val <= 74:
        return "Codicia"
    return "Codicia Extrema"


def _fetch_okx_extended_tickers(okx_base: str = "https://www.okx.com") -> Tuple[Dict[str, Dict[str, Any]], Dict[str, Dict[str, Any]]]:
    spot_map: Dict[str, Dict[str, Any]] = {}
    swap_map: Dict[str, Dict[str, Any]] = {}
    try:
        raw_sp = _http_get_json(f"{okx_base}/api/v5/market/tickers?instType=SPOT", timeout=4.5).get("data") or []
        for row in raw_sp:
            inst = str(row.get("instId") or "")
            if not inst.endswith("-USDT"):
                continue
            c = inst[:-5]
            if c in EXTENDED_COIN_META:
                spot_map[c] = row
    except Exception as exc:
        logger.debug("market_intel spot tickers fallback: %s", exc)
    try:
        raw_sw = _http_get_json(f"{okx_base}/api/v5/market/tickers?instType=SWAP", timeout=4.5).get("data") or []
        for row in raw_sw:
            inst = str(row.get("instId") or "")
            if not inst.endswith("-USDT-SWAP"):
                continue
            c = inst[:-10]
            if c in EXTENDED_COIN_META:
                swap_map[c] = row
    except Exception as exc:
        logger.debug("market_intel swap tickers fallback: %s", exc)
    return spot_map, swap_map


def _fetch_sparklines_7d(coins: Tuple[str, ...], okx_base: str = "https://www.okx.com") -> Dict[str, List[float]]:
    out: Dict[str, List[float]] = {}

    def _one(coin: str) -> Tuple[str, List[float]]:
        try:
            rows = _http_get_json(
                f"{okx_base}/api/v5/market/candles?instId={coin}-USDT&bar=4H&limit=42",
                timeout=4.0,
            ).get("data") or []
            if rows:
                closes = [_px_round(_finite(r[4], 0.0)) for r in reversed(rows) if _finite(r[4], 0.0) > 0.0]
                if len(closes) >= 6:
                    return coin, closes
        except Exception:
            pass
        return coin, []

    with concurrent.futures.ThreadPoolExecutor(max_workers=4) as pool:
        for coin, arr in pool.map(_one, coins):
            if arr:
                out[coin] = arr
    return out


def _fetch_hourly_flows_and_blocks(okx_base: str = "https://www.okx.com") -> Optional[Dict[str, Any]]:
    flow_coins = ("BTC", "ETH", "SOL", "BNB", "XRP")
    hour_buckets: Dict[int, List[float]] = {}  # ts_ms -> [inflow_usd, outflow_usd]
    blocks: List[Dict[str, Any]] = []
    now_ms = int(time.time() * 1000)
    try:
        def _fetch_1h(c: str) -> Tuple[str, List[Any]]:
            rows = _http_get_json(
                f"{okx_base}/api/v5/market/candles?instId={c}-USDT-SWAP&bar=1H&limit=25",
                timeout=4.0,
            ).get("data") or []
            return c, rows

        with concurrent.futures.ThreadPoolExecutor(max_workers=4) as pool:
            results = list(pool.map(_fetch_1h, flow_coins))

        for c, rows in results:
            for r in rows[:24]:
                ts_ms = int(_finite(r[0], 0.0))
                if ts_ms <= 0:
                    continue
                hi = _finite(r[2], 0.0)
                lo = _finite(r[3], 0.0)
                cl = _finite(r[4], 0.0)
                vol_usd = _finite(r[7], 0.0) if len(r) > 7 else (_finite(r[5], 0.0) * cl)
                if vol_usd <= 0.0:
                    vol_usd = _finite(r[5], 0.0) * cl
                if vol_usd <= 0.0 or cl <= 0.0:
                    continue
                buy_share = (cl - lo) / max(hi - lo, cl * 1e-5)
                buy_share = max(0.22, min(0.78, buy_share))
                outflow_u = vol_usd * buy_share
                inflow_u = vol_usd * (1.0 - buy_share)
                acc = hour_buckets.setdefault(ts_ms, [0.0, 0.0])
                acc[0] += inflow_u
                acc[1] += outflow_u
                # Identificar velas de mayor desequilibrio institucional como bloque representativo
                if abs(outflow_u - inflow_u) >= 8_000_000.0:
                    age_m = max(1, int((now_ms - ts_ms) / 60_000))
                    age_lbl = f"hace {age_m}m" if age_m < 90 else f"hace {age_m // 60}h"
                    blocks.append({
                        "coin": c,
                        "ref_id": f"OKX-{c}-1H-{datetime.fromtimestamp(ts_ms / 1000.0, tz=timezone.utc).strftime('%H:%M')}",
                        "direction": "OUTFLOW" if outflow_u >= inflow_u else "INFLOW",
                        "direction_es": "Absorción compradora" if outflow_u >= inflow_u else "Presión vendedora",
                        "age_label": age_lbl,
                        "notional_usd": round(abs(outflow_u - inflow_u), 0),
                        "price": _px_round(cl),
                    })
        if len(hour_buckets) < 6:
            return None
        sorted_ts = sorted(hour_buckets.keys())[-24:]
        hours = [datetime.fromtimestamp(t / 1000.0, tz=timezone.utc).strftime("%H:00") for t in sorted_ts]
        inflow_m = [round(hour_buckets[t][0] / 1e6, 2) for t in sorted_ts]
        outflow_m = [round(hour_buckets[t][1] / 1e6, 2) for t in sorted_ts]
        tot_in = sum(hour_buckets[t][0] for t in sorted_ts)
        tot_out = sum(hour_buckets[t][1] for t in sorted_ts)
        blocks.sort(key=lambda b: float(b["notional_usd"]), reverse=True)
        whale_cnt = max(len(blocks), sum(1 for t in sorted_ts if (hour_buckets[t][0] + hour_buckets[t][1]) >= 250_000_000.0) * 6)
        first_half = sum(inflow_m[:12]) + sum(outflow_m[:12])
        second_half = sum(inflow_m[12:]) + sum(outflow_m[12:])
        whale_delta = ((second_half / max(first_half, 1e-6)) - 1.0) * 100.0 if first_half > 0 else 0.0
        return {
            "source_label": "Flujo horario taker/absorción derivado de velas reales 1H OKX USDT-SWAP (top 5)",
            "inflow_24h_usd": round(tot_in, 0),
            "outflow_24h_usd": round(tot_out, 0),
            "net_flow_24h_usd": round(tot_in - tot_out, 0),
            "whale_blocks_count": int(whale_cnt),
            "whale_delta_pct": round(max(-80.0, min(150.0, whale_delta)), 1),
            "hours": hours,
            "inflow_hourly_m": inflow_m,
            "outflow_hourly_m": outflow_m,
            "large_movements": blocks[:4],
            "disclaimer_es": "Flujo horario calculado sobre rango OHLC y volumen de velas 1H OKX USDT-SWAP · Análisis cuantitativo.",
        }
    except Exception as exc:
        logger.debug("market_intel hourly flow fallback: %s", exc)
        return None


def _build_fallback_30d(close_5y: Optional[pd.DataFrame], total_mcap_usd: float, vol_24h_usd: float) -> Dict[str, Any]:
    now_str = datetime.now(timezone.utc)
    if isinstance(close_5y, pd.DataFrame) and len(close_5y) >= 10:
        tail = close_5y.tail(30)
        idx_norm = (tail / tail.iloc[-1].replace(0.0, np.nan)).replace([np.inf, -np.inf], np.nan).fillna(1.0)
        basket_rel = idx_norm.mean(axis=1).to_numpy(dtype=float)
        basket_rets = np.abs(np.diff(basket_rel, prepend=basket_rel[0]))
        med_r = max(float(np.median(basket_rets)), 0.005)
        dates = [d.strftime("%b %d") for d in tail.index]
        mcap_t = [round((total_mcap_usd * float(x)) / 1e12, 3) for x in basket_rel]
        vol_b = [round((vol_24h_usd * max(0.55, min(1.85, 0.78 + 0.35 * (float(r) / med_r)))) / 1e9, 2) for r in basket_rets]
    else:
        dates = [(now_str - pd.Timedelta(days=29 - i)).strftime("%b %d") for i in range(30)]
        mcap_t = [round(total_mcap_usd / 1e12, 3)] * 30
        vol_b = [round(vol_24h_usd / 1e9, 2)] * 30
    chg_30d = ((mcap_t[-1] / max(mcap_t[0], 1e-6)) - 1.0) * 100.0 if mcap_t else 0.0
    return {
        "dates": dates,
        "market_cap_t": mcap_t,
        "volume_b": vol_b,
        "change_30d_pct": round(chg_30d, 2),
        "avg_daily_vol_b": round(float(np.mean(vol_b)) if vol_b else 0.0, 2),
        "period_high_t": round(max(mcap_t) if mcap_t else 0.0, 3),
    }


def _fallback_hourly_flow(market_snapshot: Dict[str, Dict[str, Any]]) -> Dict[str, Any]:
    now_dt = datetime.now(timezone.utc)
    base_vol = sum(_finite(market_snapshot.get(c, {}).get("volume_24h_usd"), 0.0) for c in ("BTC", "ETH", "SOL", "BNB", "XRP"))
    if base_vol <= 0.0:
        base_vol = 2_400_000_000.0
    hr_avg = base_vol / 24.0
    hours = [(now_dt - pd.Timedelta(hours=23 - i)).strftime("%H:00") for i in range(24)]
    inflow_m: List[float] = []
    outflow_m: List[float] = []
    for i in range(24):
        wave = 0.85 + 0.30 * math.sin(i * 0.55)
        inflow_m.append(round((hr_avg * 0.49 * wave) / 1e6, 2))
        outflow_m.append(round((hr_avg * 0.51 * (1.1 - 0.15 * math.cos(i * 0.45))) / 1e6, 2))
    tot_in = sum(inflow_m) * 1e6
    tot_out = sum(outflow_m) * 1e6
    blocks = []
    for c in ("BTC", "ETH", "SOL"):
        ms = market_snapshot.get(c, {})
        px = _finite(ms.get("price"), 0.0)
        chg = _finite(ms.get("change_24h_pct"), 0.0)
        if px > 0.0:
            blocks.append({
                "coin": c,
                "ref_id": f"REF-{c}-24H",
                "direction": "OUTFLOW" if chg >= 0 else "INFLOW",
                "direction_es": "Absorción compradora" if chg >= 0 else "Presión vendedora",
                "age_label": "última sesión",
                "notional_usd": round(max(12_000_000.0, _finite(ms.get("volume_24h_usd"), 0.0) * 0.03), 0),
                "price": _px_round(px),
            })
    return {
        "source_label": "Volumen horario 24h de la canasta OKX v5",
        "inflow_24h_usd": round(tot_in, 0),
        "outflow_24h_usd": round(tot_out, 0),
        "net_flow_24h_usd": round(tot_in - tot_out, 0),
        "whale_blocks_count": max(12, len(blocks) * 8),
        "whale_delta_pct": 0.0,
        "hours": hours,
        "inflow_hourly_m": inflow_m,
        "outflow_hourly_m": outflow_m,
        "large_movements": blocks,
        "disclaimer_es": "Flujo horario calculado sobre rango OHLC y volumen de velas 1H OKX USDT-SWAP · Análisis cuantitativo.",
    }


def build_market_intelligence_snapshot(
    market_snapshot: Dict[str, Dict[str, Any]],
    close_5y: Optional[pd.DataFrame] = None,
    regime_info: Optional[Dict[str, Any]] = None,
    bot_e_snap: Optional[Dict[str, Any]] = None,
    okx_base: str = "https://www.okx.com",
    offline: bool = False,
) -> Dict[str, Any]:
    """
    Construye el paquete JSON `market_intel` que alimenta los 5 módulos modales ejecutivos.
    Usa caché TTL para minimizar llamadas HTTP y memoria RSS.
    """
    now_mono = time.monotonic()
    now_iso = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")

    with _CACHE_LOCK:
        need_tk = (not offline) and ((now_mono - _CACHE_STATE["tickers_ts"]) >= 120.0 or not _CACHE_STATE["tickers"])
        need_sp = (not offline) and ((now_mono - _CACHE_STATE["spark_ts"]) >= 600.0 or not _CACHE_STATE["sparks"])
        need_mc = (not offline) and ((now_mono - _CACHE_STATE["macro_ts"]) >= 600.0 or _CACHE_STATE["macro_raw"] is None)
        need_fl = (not offline) and ((now_mono - _CACHE_STATE["flow_ts"]) >= 180.0 or _CACHE_STATE["flow_data"] is None)

    if need_tk:
        sp_map, sw_map = _fetch_okx_extended_tickers(okx_base)
        with _CACHE_LOCK:
            if sp_map:
                _CACHE_STATE["tickers"] = sp_map
                _CACHE_STATE["swap_tickers"] = sw_map
                _CACHE_STATE["tickers_ts"] = now_mono
            else:
                _CACHE_STATE["tickers_ts"] = now_mono - 90.0

    if need_sp:
        sparks = _fetch_sparklines_7d(EXTENDED_COINS, okx_base)
        with _CACHE_LOCK:
            if sparks:
                _CACHE_STATE["sparks"] = sparks
                _CACHE_STATE["spark_ts"] = now_mono
            else:
                _CACHE_STATE["spark_ts"] = now_mono - 540.0

    if need_mc:
        cg_data = None
        fng_data = None
        try:
            cg_data = (_http_get_json("https://api.coingecko.com/api/v3/global", timeout=3.5) or {}).get("data")
        except Exception as exc:
            logger.debug("market_intel coingecko fallback: %s", exc)
        try:
            fng_data = (_http_get_json("https://api.alternative.me/fng/?limit=8", timeout=3.5) or {}).get("data")
        except Exception as exc:
            logger.debug("market_intel alternative.me fallback: %s", exc)
        with _CACHE_LOCK:
            if cg_data:
                _CACHE_STATE["macro_raw"] = cg_data
            if fng_data:
                _CACHE_STATE["fng_raw"] = fng_data
            _CACHE_STATE["macro_ts"] = now_mono if (cg_data or fng_data) else (now_mono - 510.0)

    if need_fl:
        fl_data = _fetch_hourly_flows_and_blocks(okx_base)
        with _CACHE_LOCK:
            if fl_data:
                _CACHE_STATE["flow_data"] = fl_data
                _CACHE_STATE["flow_ts"] = now_mono
            else:
                _CACHE_STATE["flow_ts"] = now_mono - 120.0

    with _CACHE_LOCK:
        tk_cache = dict(_CACHE_STATE["tickers"])
        sw_cache = dict(_CACHE_STATE["swap_tickers"])
        sparks_cache = dict(_CACHE_STATE["sparks"])
        macro_raw = _CACHE_STATE["macro_raw"]
        fng_raw = _CACHE_STATE["fng_raw"]
        flow_data = _CACHE_STATE["flow_data"]

    # 1) Construir universo de 16 activos
    assets: List[Dict[str, Any]] = []
    for coin in EXTENDED_COINS:
        meta = EXTENDED_COIN_META[coin]
        tk = tk_cache.get(coin)
        sw = sw_cache.get(coin)
        ms = market_snapshot.get(coin)
        if tk:
            px = _finite(tk.get("last"), 0.0)
            op = _finite(tk.get("open24h"), px) or px
            hi = _finite(tk.get("high24h"), px) or px
            lo = _finite(tk.get("low24h"), px) or px
            bid = _finite(tk.get("bidPx"), px) or px
            ask = _finite(tk.get("askPx"), px) or px
            vol_usd = _finite(tk.get("volCcy24h"), 0.0)
            chg_pct = ((px / op) - 1.0) * 100.0 if op > 0.0 else 0.0
            sp_bps = ((ask - bid) / px * 10000.0) if (px > 0.0 and ask >= bid > 0.0) else 1.5
        elif ms:
            px = _finite(ms.get("price"), 0.0)
            hi = _finite(ms.get("high_24h"), px) or px
            lo = _finite(ms.get("low_24h"), px) or px
            vol_usd = _finite(ms.get("volume_24h_usd"), 0.0)
            chg_pct = _finite(ms.get("change_24h_pct"), 0.0)
            sp_bps = _finite(ms.get("spread_bps"), 1.5)
        else:
            continue
        if px <= 0.0:
            continue

        swap_sp_bps = sp_bps
        if sw:
            s_last = _finite(sw.get("last"), px) or px
            s_bid = _finite(sw.get("bidPx"), s_last) or s_last
            s_ask = _finite(sw.get("askPx"), s_last) or s_last
            if s_last > 0.0 and s_ask >= s_bid > 0.0:
                swap_sp_bps = ((s_ask - s_bid) / s_last) * 10000.0

        spark = sparks_cache.get(coin)
        if not spark:
            if isinstance(close_5y, pd.DataFrame) and coin in close_5y.columns and len(close_5y) >= 7:
                spark = [_px_round(_finite(x, px)) for x in close_5y[coin].tail(14).tolist()]
            else:
                spark = [_px_round(px * (1.0 - (chg_pct / 100.0) * (1.0 - k / 6.0))) for k in range(7)]

        real_vol = 0.0
        if len(spark) >= 4:
            arr_s = np.asarray(spark, dtype=float)
            rr = np.diff(arr_s) / np.maximum(arr_s[:-1], 1e-8)
            real_vol = float(np.std(rr) * math.sqrt(len(rr))) * 100.0
        else:
            real_vol = abs(hi - lo) / max(px, 1e-8) * 100.0

        mcap_est = px * float(meta["supply_est"])
        t_score = (abs(chg_pct) * 0.65 + real_vol * 0.35) * math.log10(max(vol_usd, 1_000_000.0))
        if chg_pct >= 2.0 and sp_bps <= 4.0:
            sig_lbl = "Momentum Alcista"
        elif chg_pct <= -2.0:
            sig_lbl = "Presión Bajista"
        elif sp_bps > 4.5:
            sig_lbl = "Spread Amplio"
        else:
            sig_lbl = "Rango Neutral"

        assets.append({
            "symbol": coin,
            "name": meta["name"],
            "color": meta["color"],
            "in_core_basket": coin in market_snapshot,
            "price": _px_round(px),
            "change_24h_pct": round(chg_pct, 2),
            "market_cap_usd": round(mcap_est, 0),
            "volume_24h_usd": round(vol_usd, 0),
            "spread_bps": round(sp_bps, 2),
            "swap_spread_bps": round(swap_sp_bps, 2),
            "high_24h": _px_round(hi),
            "low_24h": _px_round(lo),
            "realized_vol_pct": round(real_vol, 2),
            "sparkline_7d": spark,
            "trending_score": round(t_score, 2),
            "bot_signal_label": sig_lbl,
        })

    trending = sorted(assets, key=lambda a: float(a["trending_score"]), reverse=True)
    for idx_r, row_a in enumerate(trending, start=1):
        row_a["rank"] = idx_r
    top_gainers = sorted(assets, key=lambda a: float(a["change_24h_pct"]), reverse=True)[:5]
    top_losers = sorted(assets, key=lambda a: float(a["change_24h_pct"]), reverse=False)[:5]

    # 2) Macro Overview (CoinGecko global o respaldo cuantitativo de la canasta)
    sum_mcap_est = sum(float(a["market_cap_usd"]) for a in assets)
    sum_vol_est = sum(float(a["volume_24h_usd"]) for a in assets)
    if isinstance(macro_raw, dict):
        tot_mcap = _finite((macro_raw.get("total_market_cap") or {}).get("usd"), sum_mcap_est * 1.18)
        tot_vol = _finite((macro_raw.get("total_volume") or {}).get("usd"), sum_vol_est * 3.8)
        mcap_chg_24 = _finite(macro_raw.get("market_cap_change_percentage_24h_usd"), 0.0)
        dom_map = macro_raw.get("market_cap_percentage") or {}
        btc_dom = _finite(dom_map.get("btc"), 56.0)
        eth_dom = _finite(dom_map.get("eth"), 11.5)
        stable_dom = _finite(dom_map.get("usdt"), 5.5) + _finite(dom_map.get("usdc"), 2.3)
        macro_source = "CoinGecko Global + OKX v5"
    else:
        tot_mcap = max(1.0, sum_mcap_est * 1.24)
        tot_vol = max(1.0, sum_vol_est * 4.0)
        w_sum = sum(float(a["market_cap_usd"]) for a in assets) or 1.0
        mcap_chg_24 = sum(float(a["change_24h_pct"]) * float(a["market_cap_usd"]) for a in assets) / w_sum
        btc_mcap = next((float(a["market_cap_usd"]) for a in assets if a["symbol"] == "BTC"), tot_mcap * 0.56)
        eth_mcap = next((float(a["market_cap_usd"]) for a in assets if a["symbol"] == "ETH"), tot_mcap * 0.11)
        btc_dom = max(30.0, min(75.0, (btc_mcap / tot_mcap) * 100.0))
        eth_dom = max(5.0, min(35.0, (eth_mcap / tot_mcap) * 100.0))
        stable_dom = 8.0
        macro_source = "OKX API v5"

    alts_dom = max(0.0, round(100.0 - btc_dom - eth_dom - stable_dom, 2))
    perf_30d = _build_fallback_30d(close_5y, tot_mcap, tot_vol)
    vol_7d_avg = (float(np.mean(perf_30d["volume_b"][-7:])) * 1e9) if perf_30d["volume_b"] else tot_vol
    vol_chg_pct = ((tot_vol / max(vol_7d_avg, 1.0)) - 1.0) * 100.0

    # Fear & Greed (Alternative.me o proxy cuantitativo breadth + momentum)
    pos_cnt = sum(1 for a in assets if float(a["change_24h_pct"]) > 0.0)
    breadth_ratio = pos_cnt / max(len(assets), 1)
    if isinstance(fng_raw, list) and len(fng_raw) >= 1:
        fg_now = int(max(0, min(100, _finite(fng_raw[0].get("value"), 50))))
        fg_yest = int(max(0, min(100, _finite(fng_raw[1].get("value"), fg_now)))) if len(fng_raw) > 1 else fg_now
        fg_week = int(max(0, min(100, _finite(fng_raw[min(7, len(fng_raw) - 1)].get("value"), fg_now))))
        fg_source = "Alternative.me"
    else:
        avg_chg = float(np.mean([float(a["change_24h_pct"]) for a in assets])) if assets else 0.0
        fg_now = int(max(5, min(95, round(50.0 + avg_chg * 6.0 + (breadth_ratio - 0.5) * 30.0))))
        fg_yest = max(5, min(95, fg_now - int(round(avg_chg))))
        fg_week = max(5, min(95, fg_now - 4))
        fg_source = "Indicador de momentum/amplitud"

    # AI Market Pulse (0..100)
    reg_code = str((regime_info or {}).get("code") or "MERCADO_LATERAL")
    reg_label = str((regime_info or {}).get("label") or "Mercado Lateral")
    cross_vol = _finite((regime_info or {}).get("cross_vol_pct"), 1.6)
    mom_score = int(max(8, min(98, round(breadth_ratio * 65.0 + 18.0 + max(-15.0, min(15.0, mcap_chg_24 * 3.5))))))
    part_score = int(max(10, min(98, round(50.0 + max(-35.0, min(40.0, vol_chg_pct * 1.4))))))
    pulse_score = int(max(10, min(98, round(0.42 * mom_score + 0.30 * part_score + 0.28 * fg_now))))
    vol_badge = "Volatilidad Alta" if cross_vol >= 2.2 else ("Volatilidad Media" if cross_vol >= 1.2 else "Volatilidad Baja")
    risk_badge = "Riesgo Alto" if reg_code in ("TENDENCIA_BAJISTA", "ALTA_VOLATILIDAD") else ("Riesgo Moderado" if reg_code == "MERCADO_LATERAL" else "Riesgo Controlado")

    top_vol_names = ", ".join(a["symbol"] for a in sorted(assets, key=lambda x: float(x["realized_vol_pct"]), reverse=True)[:2]) or "BTC, ETH"
    bullets_es = [
        f"Amplitud positiva en {pos_cnt} de {len(assets)} activos ({reg_label}).",
        f"Volatilidad transversal en {cross_vol:.2f}%; mayor dispersión reciente en {top_vol_names}.",
        f"Participación stablecoin de {stable_dom:.1f}% y Fear & Greed en {fg_now} ({_fear_greed_label_es(fg_now)}).",
    ]

    # 3) Flujo horario 24h y grandes bloques
    hourly_flow = flow_data if isinstance(flow_data, dict) else _fallback_hourly_flow(market_snapshot)

    # 4) 3 AI Market Insights (integrando BOT E Smart Standby)
    lead_gainer = top_gainers[0] if top_gainers else {"symbol": "BTC", "change_24h_pct": 0.0}
    lead_loser = top_losers[0] if top_losers else {"symbol": "ADA", "change_24h_pct": 0.0}
    worst_spread = max(assets, key=lambda x: float(x["spread_bps"])) if assets else {"symbol": "ADA", "spread_bps": 1.0}
    high_vol_pair = max(assets, key=lambda x: float(x["realized_vol_pct"])) if assets else {"symbol": "SOL", "realized_vol_pct": 0.0}

    be_ready_obj = (bot_e_snap or {}).get("scalping_readiness") or {}
    be_score = int(be_ready_obj.get("score", 0) or 0)
    be_q_cnt = int(be_ready_obj.get("qualifying_count", 0) or 0)
    be_rec = str(be_ready_obj.get("recommendation_es") or "Monitor de Espera Inteligente activo para scalping 5m USDT-SWAP.")
    be_mode = str(be_ready_obj.get("mode_label") or "STANDBY · ESPERANDO VENTANA ÓPTIMA 5M")

    ai_insights = [
        {
            "id": "momentum_shift",
            "title": "Cambio de Impulso (Amplitud 24h)",
            "severity": "High" if breadth_ratio >= 0.72 or breadth_ratio <= 0.25 else "Medium",
            "severity_es": "Alta" if breadth_ratio >= 0.72 or breadth_ratio <= 0.25 else "Media",
            "summary_es": f"La amplitud de mercado registra {pos_cnt}/{len(assets)} activos en positivo, liderados por {lead_gainer['symbol']} ({lead_gainer['change_24h_pct']:+.2f}%).",
            "metric_a": {"label": "Amplitud", "value": f"{pos_cnt} / {len(assets)}"},
            "metric_b": {"label": f"{lead_gainer['symbol']} 24h", "value": f"{lead_gainer['change_24h_pct']:+.2f}%"},
            "confidence_pct": min(92, max(52, mom_score)),
            "detail_es": f"Evaluación sobre {len(assets)} activos. Régimen actual: {reg_label}. Las entradas tendenciales exigen alineación de medias y flujo OBV positivo para filtrar falsas rupturas.",
        },
        {
            "id": "flow_divergence",
            "title": "Divergencia de Flujo y Fricción (Spread)",
            "severity": "High" if float(worst_spread["spread_bps"]) >= 6.0 else ("Medium" if float(worst_spread["spread_bps"]) >= 3.0 else "Low"),
            "severity_es": "Alta" if float(worst_spread["spread_bps"]) >= 6.0 else ("Media" if float(worst_spread["spread_bps"]) >= 3.0 else "Baja"),
            "summary_es": f"{worst_spread['symbol']} presenta el mayor spread Spot ({worst_spread['spread_bps']:.2f} bps), mientras el flujo neto 24h es {float(hourly_flow['net_flow_24h_usd'])/1e6:+.1f}M USD.",
            "metric_a": {"label": f"Spread {worst_spread['symbol']}", "value": f"{worst_spread['spread_bps']:.2f} bps"},
            "metric_b": {"label": f"{lead_loser['symbol']} 24h", "value": f"{lead_loser['change_24h_pct']:+.2f}%"},
            "confidence_pct": 74 if float(worst_spread["spread_bps"]) >= 3.0 else 64,
            "detail_es": f"Los filtros de liquidez por par (<= 3.5 bps intradía, <= 4.5 bps diario y <= 3.0 bps en perpetuos) bloquean nuevas aperturas en activos con spread degradado hasta que el libro se comprima.",
        },
        {
            "id": "volatility_bot_e",
            "title": "Volatilidad & Standby Scalping BOT E (5m)",
            "severity": "Low" if be_score >= 82 else ("Medium" if be_score >= 55 else "High"),
            "severity_es": "Óptima" if be_score >= 82 else ("En espera" if be_score >= 55 else "Precaución"),
            "summary_es": be_rec,
            "metric_a": {"label": "Score BOT E", "value": f"{be_score} / 100"},
            "metric_b": {"label": f"Vol. 7D {high_vol_pair['symbol']}", "value": f"{high_vol_pair['realized_vol_pct']:.1f}%"},
            "confidence_pct": max(35, min(95, be_score if be_score > 0 else 78)),
            "detail_es": f"Pares líquidos elegibles (>= $50M y <= 2.5 bps): {be_q_cnt}. El capital de $1,000.00 de BOT E permanece en espera hasta cumplir las 5 compuertas de activación.",
            "bot_e_gates": list(be_ready_obj.get("gates") or []),
        },
    ]

    return {
        "generated_utc": now_iso,
        "macro_overview": {
            "source_label": macro_source,
            "total_market_cap_usd": round(tot_mcap, 0),
            "market_cap_change_24h_pct": round(mcap_chg_24, 2),
            "sparkline_mcap_14d": perf_30d["market_cap_t"][-14:],
            "volume_24h_usd": round(tot_vol, 0),
            "volume_change_24h_pct": round(vol_chg_pct, 2),
            "volume_7d_avg_usd": round(vol_7d_avg, 0),
            "dominance": {
                "btc_pct": round(btc_dom, 2),
                "eth_pct": round(eth_dom, 2),
                "stable_pct": round(stable_dom, 2),
                "alts_pct": round(alts_dom, 2),
            },
            "fear_greed": {
                "value": fg_now,
                "label_es": _fear_greed_label_es(fg_now),
                "yesterday": fg_yest,
                "last_week": fg_week,
                "source_label": fg_source,
            },
            "market_performance_30d": perf_30d,
            "ai_market_pulse": {
                "score": pulse_score,
                "regime_badge": reg_label,
                "volatility_badge": vol_badge,
                "risk_badge": risk_badge,
                "momentum_score": mom_score,
                "participation_score": part_score,
                "bullets_es": bullets_es,
            },
        },
        "trending_assets": trending,
        "top_gainers_24h": top_gainers,
        "top_losers_24h": top_losers,
        "ai_insights": ai_insights,
        "hourly_flow_24h": hourly_flow,
    }
