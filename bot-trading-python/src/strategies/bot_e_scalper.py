"""
BOT E — Scalper Algorítmico "Maker-First" sobre USDT-SWAP (5m).

Módulo 100% puro en Python estándar + NumPy (sin I/O, sin pandas/sklearn/arch en el hot path).
Implementa:
  - Indicadores incrementales O(1) con paridad exacta frente a pandas ewm(adjust=False)
  - Ring buffers de tamaño fijo numpy float32 (<= 300 velas × N símbolos)
  - Filtros globales de régimen, amplitud, cascada BTC, spread, imbalance (solo veto) y funding
  - Setups S1 (Reversión VWAP-σ) y S2 (Ruptura tras compresión Bollinger + Donchian)
  - Compuerta obligatoria de edge de costos y simulador conservador de ejecución maker/taker
"""
from __future__ import annotations

from collections import deque
from dataclasses import asdict, dataclass
from datetime import datetime, timezone
import hashlib
import math
import random
import statistics
from typing import Any, Deque, Dict, List, Optional, Tuple

import numpy as np

GENESIS_HASH_E = hashlib.sha256(b"JBZ-QUANT-ALGO-LEDGER-V5-BOT-E-SCALPER").hexdigest()


def fmt_px_e(val: float) -> float:
    """Formatea precio con la misma precisión decimal que fmt_px_dec de quant_bots_rules (y 6 cifras sig. sub-centavo)."""
    v = float(val)
    if v >= 100.0:
        return round(v, 2)
    if v >= 1.0:
        return round(v, 4)
    if 0.0 < abs(v) < 0.01:
        return float(f"{v:.6g}")
    return round(v, 5)


def iso_utc(ts_sec: float) -> str:
    """Convierte epoch en segundos a '%Y-%m-%d %H:%M UTC'."""
    return datetime.fromtimestamp(float(ts_sec), tz=timezone.utc).strftime("%Y-%m-%d %H:%M UTC")


def iso_min(ts_sec: float) -> str:
    """Convierte epoch en segundos a '%Y-%m-%d %H:%M'."""
    return datetime.fromtimestamp(float(ts_sec), tz=timezone.utc).strftime("%Y-%m-%d %H:%M")


@dataclass(frozen=True)
class BotEConfig:
    """
    Configuración determinista de BOT E (USDT-SWAP 5m Maker-First).
    Verificado por el dueño 2026-12-12: OKX tier Regular SWAP maker 0.02% / taker 0.05%.
    IMPORTANTE: Verifique `fee_maker` y `fee_taker` contra el tier real de su cuenta OKX antes de habilitar.
    """

    # Comisiones y costos de ejecución (tier regular OKX SWAP por defecto; verificar tier real)
    fee_maker: float = 0.0002
    fee_taker: float = 0.0005
    slip_stop_base_bps: float = 1.5

    # Universo y datos
    max_symbols: int = 12
    max_spread_bps: float = 3.0
    min_turnover_24h_usd: float = 50_000_000.0
    anchor_symbols: Tuple[str, ...] = ("BTC", "ETH")
    universe_allowlist: Tuple[str, ...] = (
        "BTC", "ETH", "SOL", "XRP", "DOGE", "ADA", "LINK", "AVAX",
        "LTC", "BCH", "DOT", "TON", "SUI", "TRX", "NEAR", "APT",
        "ARB", "OP", "UNI", "AAVE", "ETC", "FIL", "ATOM", "PEPE",
        "SHIB", "WIF", "ZEC", "BNB", "HYPE", "ONDO", "ENA", "TIA",
        "INJ", "SEI", "FET", "XLM", "HBAR", "ICP", "CRV", "LDO",
        "WLD", "JUP", "BONK", "TAO", "RENDER",
    )
    buffer_bars: int = 300
    bar_sec: int = 300
    poll_sec: float = 5.0
    universe_refresh_sec: int = 3600
    instruments_ttl_sec: int = 86400
    data_stale_sec: float = 60.0

    # Filtros globales de régimen y seguridad (§7.4)
    btc_atr_pct_min: float = 0.0006
    btc_atr_pct_max: float = 0.0045
    breadth_long_min: float = 0.55
    breadth_short_max: float = 0.45
    cascade_atr_mult: float = 1.5
    imbalance_veto: float = 0.6
    funding_block: float = 0.0003
    funding_pre_window_min: int = 30
    funding_post_block_min: int = 3

    # Setup S1 · Reversión VWAP-σ
    s1_adx_max: float = 22.0
    s1_z_entry: float = 2.0
    s1_rsi_long_max: float = 12.0
    s1_rsi_short_min: float = 88.0
    s1_vol_rel_min: float = 1.8
    s1_wick_min: float = 0.40
    s1_tp_vwap_frac: float = 0.60
    s1_sl_atr: float = 1.0
    s1_time_stop_bars: int = 6

    # Setup S2 · Ruptura tras compresión Bollinger + Donchian
    s2_bb_pct_max: float = 20.0
    s2_bb_lookback: int = 120
    s2_donchian: int = 12
    s2_vol_rel_min: float = 2.0
    s2_entry_offset_atr: float = 0.15
    s2_tp_atr: float = 1.3
    s2_sl_atr: float = 0.8
    s2_be_trigger_atr: float = 0.7
    s2_time_stop_bars: int = 8

    # Reglas comunes de ejecución y compuerta de edge (§7.5–7.6)
    min_stop_pct: float = 0.0018
    maker_expiry_bars: int = 2
    maker_fill_haircut: float = 0.25
    rng_seed: int = 20261212
    cost_edge_mult: float = 3.0
    min_net_rr: float = 1.25
    prior_success: float = 0.55
    success_min_trades: int = 60

    # Riesgo y sizing (§7.7)
    base_capital_usd: float = 1000.0
    risk_per_trade_pct: float = 0.0025
    max_pos_weight: float = 0.22
    max_gross: float = 0.65
    max_open: int = 3
    max_same_dir: int = 2
    daily_loss_limit: float = -0.015
    consec_loss_pause: int = 4
    consec_pause_sec: int = 3600
    kill_dd: float = -0.05
    kill_window_sec: int = 86400
    kill_pause_sec: int = 86400
    kill_reentry_risk_mult: float = 0.5
    symbol_cooldown_bars: int = 6
    edge_window: int = 60
    edge_pause_sec: int = 86400
    edge_min_new_trades: int = 10

    # Modo estrés y límites de memoria (§7.8–7.9)
    entry_mode: str = "maker"  # "maker" | "taker"
    slip_mult: float = 1.0
    reduced_universe: int = 6
    max_closed_trades: int = 300

    # Monitor de Espera Inteligente (Smart Standby): defaults retrocompatibles
    smart_standby_enabled: bool = False
    standby_hold_orders: bool = False
    standby_min_score: int = 82
    standby_min_liquid_pairs: int = 10

    def __post_init__(self) -> None:
        if self.entry_mode not in ("maker", "taker"):
            raise ValueError(f"entry_mode inválido: {self.entry_mode!r}")
        if not (0.0 <= self.maker_fill_haircut <= 1.0):
            raise ValueError("maker_fill_haircut debe estar en [0, 1]")
        if self.fee_maker < 0.0 or self.fee_taker < 0.0 or self.slip_mult < 0.0:
            raise ValueError("Comisiones y multiplicador de slippage deben ser >= 0")
        if self.max_symbols < 1 or self.buffer_bars < 150 or self.max_open < 1:
            raise ValueError("Parámetros de capacidad/buffer fuera de rango")
        if self.max_pos_weight <= 0.0 or self.max_gross <= 0.0 or self.risk_per_trade_pct <= 0.0:
            raise ValueError("Límites de riesgo/sizing deben ser positivos")
        if self.universe_allowlist:
            allow_set = set(self.universe_allowlist)
            missing_anc = [a for a in self.anchor_symbols if a not in allow_set]
            if missing_anc:
                raise ValueError(f"anchor_symbols {missing_anc} deben estar incluidos en universe_allowlist")


# =============================================================================
# INDICADORES INCREMENTALES O(1) — PARIDAD EXACTA CON PANDAS (adjust=False)
# =============================================================================


class EmaInc:
    """EMA incremental O(1) idéntica a `pd.Series.ewm(span=n, adjust=False).mean()`."""

    __slots__ = ("alpha", "val", "init")

    def __init__(self, span: int) -> None:
        self.alpha = 2.0 / (float(span) + 1.0)
        self.val = 0.0
        self.init = False

    def update(self, x: float) -> float:
        xf = float(x)
        if not self.init:
            self.val = xf
            self.init = True
        else:
            self.val += self.alpha * (xf - self.val)
        return self.val


class WilderAtr:
    """ATR incremental de Wilder O(1) idéntico a `quant_bots_rules.calc_atr`."""

    __slots__ = ("inv_n", "val", "prev_c", "init")

    def __init__(self, n: int = 14) -> None:
        self.inv_n = 1.0 / float(n)
        self.val = 1e-9
        self.prev_c: Optional[float] = None
        self.init = False

    def update(self, h: float, l: float, c: float) -> float:
        hf, lf, cf = float(h), float(l), float(c)
        if self.prev_c is None:
            tr = abs(hf - lf)
        else:
            pc = self.prev_c
            tr = max(abs(hf - lf), abs(hf - pc), abs(lf - pc))
        if not self.init:
            self.val = tr
            self.init = True
        else:
            self.val += self.inv_n * (tr - self.val)
        self.prev_c = cf
        return max(1e-9, self.val)


class WilderRsi:
    """RSI incremental de Wilder O(1) idéntico a `quant_bots_rules.calc_rsi`."""

    __slots__ = ("inv_n", "prev_c", "up", "down", "init", "val")

    def __init__(self, n: int = 14) -> None:
        self.inv_n = 1.0 / float(n)
        self.prev_c: Optional[float] = None
        self.up = 0.0
        self.down = 0.0
        self.init = False
        self.val = 50.0

    def update(self, c: float) -> float:
        cf = float(c)
        if self.prev_c is None:
            self.prev_c = cf
            self.val = 50.0
            return self.val
        d = cf - self.prev_c
        self.prev_c = cf
        u = d if d > 0.0 else 0.0
        dn = -d if d < 0.0 else 0.0
        if not self.init:
            self.up = u
            self.down = dn
            self.init = True
        else:
            self.up += self.inv_n * (u - self.up)
            self.down += self.inv_n * (dn - self.down)
        rs = self.up / (self.down + 1e-9)
        self.val = 100.0 - (100.0 / (1.0 + rs))
        return self.val


class AdxInc:
    """ADX / +DI / -DI incremental O(1) idéntico a `quant_bots_rules.calc_adx_di`."""

    __slots__ = ("inv_n", "atr", "prev_h", "prev_l", "pdm", "mdm", "adx", "dm_init", "adx_init", "hist", "val", "pdi", "mdi")

    def __init__(self, n: int = 14) -> None:
        self.inv_n = 1.0 / float(n)
        self.atr = WilderAtr(n)
        self.prev_h: Optional[float] = None
        self.prev_l: Optional[float] = None
        self.pdm = 0.0
        self.mdm = 0.0
        self.adx = 20.0
        self.dm_init = False
        self.adx_init = False
        self.hist: Deque[float] = deque(maxlen=3)
        self.val = 20.0
        self.pdi = 20.0
        self.mdi = 20.0

    def update(self, h: float, l: float, c: float) -> float:
        hf, lf, cf = float(h), float(l), float(c)
        atr_v = self.atr.update(hf, lf, cf)
        if self.prev_h is None or self.prev_l is None:
            plus_raw = 0.0
            minus_raw = 0.0
        else:
            up_move = hf - self.prev_h
            down_move = self.prev_l - lf
            plus_raw = up_move if (up_move > down_move and up_move > 0.0) else 0.0
            minus_raw = down_move if (down_move > up_move and down_move > 0.0) else 0.0
        self.prev_h = hf
        self.prev_l = lf
        if not self.dm_init:
            self.pdm = plus_raw
            self.mdm = minus_raw
            self.dm_init = True
        else:
            self.pdm += self.inv_n * (plus_raw - self.pdm)
            self.mdm += self.inv_n * (minus_raw - self.mdm)
        self.pdi = 100.0 * (self.pdm / atr_v)
        self.mdi = 100.0 * (self.mdm / atr_v)
        dx = 100.0 * abs(self.pdi - self.mdi) / (self.pdi + self.mdi + 1e-9)
        if not self.adx_init:
            self.adx = dx
            self.adx_init = True
        else:
            self.adx += self.inv_n * (dx - self.adx)
        self.val = self.adx
        self.hist.append(self.adx)
        return self.val

    @property
    def prev2(self) -> Optional[float]:
        """Retorna ADX[-2] equivalente a una barra previa si existen >= 2 barras."""
        return self.hist[-2] if len(self.hist) >= 2 else None


class RollingMeanStd:
    """Media y desviación muestral (ddof=1) incremental O(1) con re-suma periódica antideriva."""

    __slots__ = ("win", "buf", "sum_x", "sum_x2", "updates")

    def __init__(self, win: int) -> None:
        self.win = max(2, int(win))
        self.buf: Deque[float] = deque(maxlen=self.win)
        self.sum_x = 0.0
        self.sum_x2 = 0.0
        self.updates = 0

    def update(self, x: float) -> Tuple[float, float]:
        xf = float(x)
        if len(self.buf) == self.win:
            old = self.buf[0]
            self.sum_x -= old
            self.sum_x2 -= old * old
        self.buf.append(xf)
        self.sum_x += xf
        self.sum_x2 += xf * xf
        self.updates += 1
        if self.updates % 500 == 0:
            self.sum_x = math.fsum(self.buf)
            self.sum_x2 = math.fsum(v * v for v in self.buf)
        n = len(self.buf)
        mean = self.sum_x / n
        if n < 2:
            return mean, 0.0
        num = self.sum_x2 - (self.sum_x * self.sum_x) / n
        var = max(0.0, num / (n - 1))
        return mean, math.sqrt(var)

    @property
    def count(self) -> int:
        return len(self.buf)


class RollingVwap:
    """VWAP rodante incremental O(1) sobre N barras."""

    __slots__ = ("win", "buf", "sum_pv", "sum_v", "updates", "val")

    def __init__(self, win: int = 48) -> None:
        self.win = max(2, int(win))
        self.buf: Deque[Tuple[float, float]] = deque(maxlen=self.win)
        self.sum_pv = 0.0
        self.sum_v = 0.0
        self.updates = 0
        self.val = 0.0

    def update(self, h: float, l: float, c: float, v: float) -> float:
        tp = (float(h) + float(l) + float(c)) / 3.0
        vf = max(0.0, float(v))
        pv = tp * vf
        if len(self.buf) == self.win:
            old_pv, old_v = self.buf[0]
            self.sum_pv -= old_pv
            self.sum_v -= old_v
        self.buf.append((pv, vf))
        self.sum_pv += pv
        self.sum_v += vf
        self.updates += 1
        if self.updates % 500 == 0:
            self.sum_pv = math.fsum(p for p, _ in self.buf)
            self.sum_v = math.fsum(q for _, q in self.buf)
        self.val = (self.sum_pv / self.sum_v) if self.sum_v > 1e-12 else float(c)
        return self.val


class MarketInfo:
    """Snapshot L1 e info contractual del instrumento para un símbolo."""

    __slots__ = ("spread_bps", "bid", "ask", "bid_sz", "ask_sz", "funding_8h", "tick", "lot", "min_sz", "ct_val")

    def __init__(
        self,
        spread_bps: float = 1.0,
        bid: float = 0.0,
        ask: float = 0.0,
        bid_sz: Optional[float] = None,
        ask_sz: Optional[float] = None,
        funding_8h: Optional[float] = None,
        tick: float = 0.01,
        lot: float = 0.01,
        min_sz: float = 0.01,
        ct_val: float = 1.0,
    ) -> None:
        self.spread_bps = float(spread_bps)
        self.bid = float(bid)
        self.ask = float(ask)
        self.bid_sz = float(bid_sz) if bid_sz is not None else None
        self.ask_sz = float(ask_sz) if ask_sz is not None else None
        self.funding_8h = float(funding_8h) if funding_8h is not None else None
        self.tick = max(1e-9, float(tick))
        self.lot = max(1e-9, float(lot))
        self.min_sz = max(1e-9, float(min_sz))
        self.ct_val = max(1e-9, float(ct_val))


class SymbolState:
    """Estado de indicadores incrementales y buffer circular numpy float32 por símbolo."""

    __slots__ = (
        "coin", "buf_cap", "ohlcv", "ts_buf", "write_idx", "count", "last_ts",
        "ema48", "ema144", "atr14", "rsi3", "rsi14", "adx14", "bb20", "vwap48",
        "resid_rms", "vol_prev", "donch_hi_prev", "donch_lo_prev", "bb_widths",
        "bb_bw_cur", "bb_bw_prev", "resid_z", "vol_rel", "last_open", "last_high",
        "last_low", "last_close", "last_vol", "close_hist", "donch_ready",
    )

    def __init__(self, coin: str, buf_cap: int = 300, bb_lookback: int = 120, donch_win: int = 12) -> None:
        self.coin = coin
        self.buf_cap = int(buf_cap)
        self.ohlcv = np.zeros((self.buf_cap, 6), dtype=np.float32)
        self.ts_buf = np.zeros(self.buf_cap, dtype=np.int64)
        self.write_idx = 0
        self.count = 0
        self.last_ts = -1

        self.ema48 = EmaInc(48)
        self.ema144 = EmaInc(144)
        self.atr14 = WilderAtr(14)
        self.rsi3 = WilderRsi(3)
        self.rsi14 = WilderRsi(14)
        self.adx14 = AdxInc(14)
        self.bb20 = RollingMeanStd(20)
        self.vwap48 = RollingVwap(48)
        self.resid_rms = RollingMeanStd(48)
        self.vol_prev: Deque[float] = deque(maxlen=20)
        self.donch_hi_prev: Deque[float] = deque(maxlen=max(2, int(donch_win)))
        self.donch_lo_prev: Deque[float] = deque(maxlen=max(2, int(donch_win)))
        self.bb_widths: Deque[float] = deque(maxlen=max(20, int(bb_lookback)) + 1)
        self.bb_bw_cur = 4.0
        self.bb_bw_prev = 4.0
        self.resid_z: Optional[float] = None
        self.vol_rel = 1.0
        self.last_open = 0.0
        self.last_high = 0.0
        self.last_low = 0.0
        self.last_close = 0.0
        self.last_vol = 0.0
        self.close_hist: Deque[float] = deque(maxlen=5)
        self.donch_ready = False

    def push_bar(self, ts: int, o: float, h: float, l: float, c: float, v: float) -> bool:
        """Inserta una vela cerrada si `ts > last_ts`. Retorna True si fue aceptada."""
        ts_i = int(ts)
        if ts_i <= self.last_ts:
            return False
        of, hf, lf, cf, vf = float(o), float(h), float(l), float(c), max(0.0, float(v))
        if not (math.isfinite(of) and math.isfinite(hf) and math.isfinite(lf) and math.isfinite(cf) and cf > 0.0):
            return False

        # Canales Donchian y vol_rel medidos ANTES de incorporar la barra actual (sin dilución)
        self.donch_ready = len(self.donch_hi_prev) == self.donch_hi_prev.maxlen
        if len(self.vol_prev) >= 5:
            med_v = statistics.median(self.vol_prev)
            self.vol_rel = vf / max(med_v, 1e-12)
        else:
            self.vol_rel = 1.0

        # Guardar barra en ring buffer numpy float32
        wi = self.write_idx
        self.ohlcv[wi, 0] = of
        self.ohlcv[wi, 1] = hf
        self.ohlcv[wi, 2] = lf
        self.ohlcv[wi, 3] = cf
        self.ohlcv[wi, 4] = vf
        self.ohlcv[wi, 5] = 0.0
        self.ts_buf[wi] = ts_i
        self.write_idx = (wi + 1) % self.buf_cap
        self.count += 1
        self.last_ts = ts_i

        self.last_open = of
        self.last_high = hf
        self.last_low = lf
        self.last_close = cf
        self.last_vol = vf
        self.close_hist.append(cf)

        self.ema48.update(cf)
        self.ema144.update(cf)
        self.atr14.update(hf, lf, cf)
        self.rsi3.update(cf)
        self.rsi14.update(cf)
        self.adx14.update(hf, lf, cf)
        bb_mid, bb_sd = self.bb20.update(cf)
        self.bb_bw_prev = self.bb_bw_cur
        self.bb_bw_cur = (4.0 * bb_sd / max(bb_mid, 1e-8)) * 100.0
        self.bb_widths.append(self.bb_bw_cur)

        vwap_val = self.vwap48.update(hf, lf, cf, vf)
        resid = cf - vwap_val
        _, r_sd = self.resid_rms.update(resid)
        if self.resid_rms.count >= 20 and r_sd > 1e-9:
            self.resid_z = resid / r_sd
        else:
            self.resid_z = None

        self.vol_prev.append(vf)
        # Donchian se mantiene listo tras calcular candidatos actuales si ya tenía ventanas previas
        return True

    def commit_post_signal_history(self) -> None:
        """Agrega H/L de la barra recién cerrada al historial Donchian para barras futuras."""
        if self.last_ts > 0:
            self.donch_hi_prev.append(self.last_high)
            self.donch_lo_prev.append(self.last_low)

    def prev_donchian_bounds(self) -> Tuple[float, float]:
        return max(self.donch_hi_prev), min(self.donch_lo_prev)

    def is_prev_squeezed(self, pct_max: float, min_samples: int = 40) -> bool:
        """Comprueba si el ancho BB de la barra anterior está en el percentil <= `pct_max` de las previas."""
        n = len(self.bb_widths)
        if n < min_samples + 1:
            return False
        # Última muestra es la barra actual t; evaluamos barra t-1 frente a su ventana previa
        widths_prev = list(self.bb_widths)[:-1]
        if len(widths_prev) < min_samples:
            return False
        thresh = float(np.percentile(widths_prev, pct_max))
        return self.bb_bw_prev <= thresh + 1e-12


class PositionState:
    """Posición abierta perpetua en BOT E."""

    __slots__ = (
        "coin", "setup", "side", "contracts", "qty_base", "entry_px",
        "entry_fee_usd", "sl_px", "tp_px", "atr_entry", "be_moved",
        "bars_held", "open_bar_ts", "open_ts", "spread_bps_entry",
        "tick_sz", "funding_acc_usd", "filled_this_bar",
    )

    def __init__(
        self,
        coin: str,
        setup: str,
        side: str,
        contracts: float,
        qty_base: float,
        entry_px: float,
        entry_fee_usd: float,
        sl_px: float,
        tp_px: float,
        atr_entry: float,
        open_bar_ts: int,
        open_ts: int,
        spread_bps_entry: float,
        tick_sz: float,
        be_moved: bool = False,
        bars_held: int = 0,
        funding_acc_usd: float = 0.0,
        filled_this_bar: bool = False,
    ) -> None:
        self.coin = coin
        self.setup = setup
        self.side = side
        self.contracts = float(contracts)
        self.qty_base = float(qty_base)
        self.entry_px = float(entry_px)
        self.entry_fee_usd = float(entry_fee_usd)
        self.sl_px = float(sl_px)
        self.tp_px = float(tp_px)
        self.atr_entry = float(atr_entry)
        self.be_moved = bool(be_moved)
        self.bars_held = int(bars_held)
        self.open_bar_ts = int(open_bar_ts)
        self.open_ts = int(open_ts)
        self.spread_bps_entry = float(spread_bps_entry)
        self.tick_sz = float(tick_sz)
        self.funding_acc_usd = float(funding_acc_usd)
        self.filled_this_bar = bool(filled_this_bar)

    def to_dict(self) -> Dict[str, Any]:
        return {
            "coin": self.coin,
            "setup": self.setup,
            "side": self.side,
            "contracts": self.contracts,
            "qty_base": self.qty_base,
            "entry_px": self.entry_px,
            "entry_fee_usd": self.entry_fee_usd,
            "sl_px": self.sl_px,
            "tp_px": self.tp_px,
            "atr_entry": self.atr_entry,
            "be_moved": self.be_moved,
            "bars_held": self.bars_held,
            "open_bar_ts": self.open_bar_ts,
            "open_ts": self.open_ts,
            "spread_bps_entry": self.spread_bps_entry,
            "tick_sz": self.tick_sz,
            "funding_acc_usd": self.funding_acc_usd,
        }

    @classmethod
    def from_dict(cls, d: Dict[str, Any]) -> "PositionState":
        return cls(
            coin=str(d["coin"]),
            setup=str(d["setup"]),
            side=str(d["side"]),
            contracts=float(d["contracts"]),
            qty_base=float(d["qty_base"]),
            entry_px=float(d["entry_px"]),
            entry_fee_usd=float(d["entry_fee_usd"]),
            sl_px=float(d["sl_px"]),
            tp_px=float(d["tp_px"]),
            atr_entry=float(d["atr_entry"]),
            open_bar_ts=int(d["open_bar_ts"]),
            open_ts=int(d["open_ts"]),
            spread_bps_entry=float(d.get("spread_bps_entry", 1.0)),
            tick_sz=float(d.get("tick_sz", 0.01)),
            be_moved=bool(d.get("be_moved", False)),
            bars_held=int(d.get("bars_held", 0)),
            funding_acc_usd=float(d.get("funding_acc_usd", 0.0)),
        )


class PendingOrder:
    """Orden límite post-only pendiente de cruce por >= 1 tick."""

    __slots__ = (
        "coin", "setup", "side", "limit_px", "sl_px", "tp_px", "atr_entry",
        "contracts", "qty_base", "sl_pct", "notional_usd", "tick_sz",
        "bars_left", "signal_bar_ts", "score", "seq", "telemetry",
    )

    def __init__(
        self,
        coin: str,
        setup: str,
        side: str,
        limit_px: float,
        sl_px: float,
        tp_px: float,
        atr_entry: float,
        contracts: float,
        qty_base: float,
        sl_pct: float,
        notional_usd: float,
        tick_sz: float,
        bars_left: int,
        signal_bar_ts: int,
        score: float,
        seq: int,
        telemetry: str = "",
    ) -> None:
        self.coin = coin
        self.setup = setup
        self.side = side
        self.limit_px = float(limit_px)
        self.sl_px = float(sl_px)
        self.tp_px = float(tp_px)
        self.atr_entry = float(atr_entry)
        self.contracts = float(contracts)
        self.qty_base = float(qty_base)
        self.sl_pct = float(sl_pct)
        self.notional_usd = float(notional_usd)
        self.tick_sz = float(tick_sz)
        self.bars_left = int(bars_left)
        self.signal_bar_ts = int(signal_bar_ts)
        self.score = float(score)
        self.seq = int(seq)
        self.telemetry = telemetry

    def to_dict(self) -> Dict[str, Any]:
        return {
            "coin": self.coin,
            "setup": self.setup,
            "side": self.side,
            "limit_px": self.limit_px,
            "sl_px": self.sl_px,
            "tp_px": self.tp_px,
            "atr_entry": self.atr_entry,
            "contracts": self.contracts,
            "qty_base": self.qty_base,
            "sl_pct": self.sl_pct,
            "notional_usd": self.notional_usd,
            "tick_sz": self.tick_sz,
            "bars_left": self.bars_left,
            "signal_bar_ts": self.signal_bar_ts,
            "score": self.score,
            "seq": self.seq,
            "telemetry": self.telemetry,
        }

    @classmethod
    def from_dict(cls, d: Dict[str, Any]) -> "PendingOrder":
        return cls(
            coin=str(d["coin"]),
            setup=str(d["setup"]),
            side=str(d["side"]),
            limit_px=float(d["limit_px"]),
            sl_px=float(d["sl_px"]),
            tp_px=float(d["tp_px"]),
            atr_entry=float(d["atr_entry"]),
            contracts=float(d["contracts"]),
            qty_base=float(d["qty_base"]),
            sl_pct=float(d["sl_pct"]),
            notional_usd=float(d["notional_usd"]),
            tick_sz=float(d["tick_sz"]),
            bars_left=int(d["bars_left"]),
            signal_bar_ts=int(d["signal_bar_ts"]),
            score=float(d.get("score", 0.0)),
            seq=int(d.get("seq", 1)),
            telemetry=str(d.get("telemetry", "")),
        )


def symbol_tradeable(min_sz: float, ct_val: float, px: float, equity: float, max_pos_weight: float = 0.22) -> bool:
    """Devuelve False si el nocional mínimo del contrato excede `max_pos_weight * equity` (nunca apalanca para forzar)."""
    if px <= 0.0 or equity <= 0.0 or min_sz <= 0.0 or ct_val <= 0.0:
        return False
    min_notional = float(min_sz) * float(ct_val) * float(px)
    return min_notional <= float(max_pos_weight) * float(equity) + 1e-9


def round_contracts_down(target_notional: float, px: float, ct_val: float, lot_sz: float, min_sz: float) -> Tuple[float, float]:
    """Redondea contratos hacia abajo al múltiplo exacto de `lot_sz`; retorna `(0.0, 0.0)` si queda bajo `min_sz`."""
    if target_notional <= 0.0 or px <= 0.0 or ct_val <= 0.0 or lot_sz <= 0.0:
        return 0.0, 0.0
    raw_ct = target_notional / (ct_val * px)
    steps = math.floor(raw_ct / lot_sz + 1e-12)
    cts = round(steps * lot_sz, 10)
    if cts + 1e-12 < min_sz:
        return 0.0, 0.0
    qty_base = cts * ct_val
    return cts, qty_base


def funding_window_block(now_ts: float, funding_8h: Optional[float], cfg: BotEConfig) -> Optional[str]:
    """
    Evalúa blackout post-liquidación (3 min tras 00/08/16 UTC) y bloqueo direccional
    en los 30 min previos a la liquidación si |funding_8h| supera el umbral.
    """
    period = 8 * 3600
    t_mod = int(now_ts) % period
    if t_mod <= int(cfg.funding_post_block_min) * 60:
        return "BOTH"
    secs_to_next = period - t_mod
    if secs_to_next <= int(cfg.funding_pre_window_min) * 60 and funding_8h is not None:
        if float(funding_8h) > float(cfg.funding_block):
            return "LONG"
        if float(funding_8h) < -float(cfg.funding_block):
            return "SHORT"
    return None


class BotEEngine:
    """Motor puro determinista de BOT E (USDT-SWAP 5m Maker-First)."""

    def __init__(self, cfg: BotEConfig = BotEConfig(), symbols: Optional[List[str]] = None) -> None:
        self.cfg = cfg
        self.universe: List[str] = list(dict.fromkeys(symbols or list(cfg.anchor_symbols)))
        self.sym_states: Dict[str, SymbolState] = {
            c: SymbolState(c, cfg.buffer_bars, cfg.s2_bb_lookback, cfg.s2_donchian) for c in self.universe
        }
        self.positions: Dict[str, PositionState] = {}
        self.pending: Dict[str, PendingOrder] = {}
        self.marks: Dict[str, float] = {}

        self.realized_cash: float = float(cfg.base_capital_usd)
        self.fees_cum_usd: float = 0.0
        self.funding_cum_usd: float = 0.0
        self.gross_pnl_cum_usd: float = 0.0
        self.net_pnl_cum_usd: float = 0.0

        self.eq_curve_24h: Deque[Tuple[int, float]] = deque(maxlen=360)
        self.eq_curve_eq: Deque[float] = deque(maxlen=288)
        self.day_str: str = ""
        self.day_anchor_eq: float = float(cfg.base_capital_usd)
        self.daily_halted: bool = False

        self.consec_losses: int = 0
        self.consec_pause_until: int = 0
        self.kill_pause_until: int = 0
        self.kill_peak_recovery: float = 0.0
        self.kill_reentry_scale: float = 1.0

        self.symbol_cd_bars: Dict[str, int] = {}
        self.bar_step: int = 0
        self.last_bar_close_ts: int = 0
        self.order_seq: int = 0

        self.closed_trades: Deque[Dict[str, Any]] = deque(maxlen=int(cfg.max_closed_trades))
        self.setup_pnls: Dict[str, Deque[float]] = {
            "S1": deque(maxlen=int(cfg.edge_window)),
            "S2": deque(maxlen=int(cfg.edge_window)),
        }
        self.setup_paused_until: Dict[str, int] = {"S1": 0, "S2": 0}
        self.setup_trades_since_resume: Dict[str, int] = {"S1": int(cfg.edge_min_new_trades), "S2": int(cfg.edge_min_new_trades)}
        self.all_closed_outcomes: Deque[int] = deque(maxlen=int(cfg.success_min_trades))
        self.funding_log: Deque[Dict[str, Any]] = deque(maxlen=50)

        self.maker_attempts: int = 0
        self.maker_fills: int = 0
        self.last_candidates: List[Dict[str, Any]] = []
        self.last_vetoes: Dict[str, str] = {}

    def _ensure_sym(self, coin: str) -> SymbolState:
        st = self.sym_states.get(coin)
        if st is None:
            st = SymbolState(coin, self.cfg.buffer_bars, self.cfg.s2_bb_lookback, self.cfg.s2_donchian)
            self.sym_states[coin] = st
        return st

    def set_universe(self, symbols: List[str]) -> None:
        """Actualiza universo; símbolos retirados con posición/orden pendiente siguen en gestión hasta cerrarse."""
        new_uni = list(dict.fromkeys(symbols))
        self.universe = new_uni
        keep = set(new_uni) | set(self.positions.keys()) | set(self.pending.keys()) | set(self.cfg.anchor_symbols)
        for c in list(self.sym_states.keys()):
            if c not in keep:
                del self.sym_states[c]
                self.marks.pop(c, None)
        for c in keep:
            self._ensure_sym(c)

    def current_equity(self, marks_override: Optional[Dict[str, float]] = None) -> float:
        m = marks_override if marks_override is not None else self.marks
        unreal = 0.0
        for c, pos in self.positions.items():
            px = float(m.get(c, pos.entry_px))
            sgn = 1.0 if pos.side == "LONG" else -1.0
            unreal += sgn * pos.qty_base * (px - pos.entry_px)
        return self.realized_cash + unreal

    def _slip_stop_frac(self, spread_bps: float) -> float:
        bps = (float(self.cfg.slip_stop_base_bps) + 0.5 * max(0.0, float(spread_bps))) * float(self.cfg.slip_mult)
        return max(0.0, bps / 10000.0)

    def _slip_half_frac(self, spread_bps: float) -> float:
        bps = 0.5 * max(0.0, float(spread_bps)) * float(self.cfg.slip_mult)
        return max(0.0, bps / 10000.0)

    def _haircut_cancelled(self, seq: int) -> bool:
        if self.cfg.maker_fill_haircut <= 0.0:
            return False
        if self.cfg.maker_fill_haircut >= 1.0:
            return True
        u = random.Random(int(self.cfg.rng_seed) * 1_000_003 + int(seq)).random()
        return u < float(self.cfg.maker_fill_haircut)

    def _emit_close(
        self,
        pos: PositionState,
        px_exec: float,
        b_lo: float,
        b_hi: float,
        now_ts: float,
        action_lbl: str,
        maker_or_taker: str,
        fee_rate: float,
        slippage_bps: float,
        telemetry: str,
    ) -> Dict[str, Any]:
        sgn = 1.0 if pos.side == "LONG" else -1.0
        notional_exit = pos.qty_base * px_exec
        fee_exit = notional_exit * fee_rate
        gross_pnl = sgn * pos.qty_base * (px_exec - pos.entry_px)
        net_pnl = gross_pnl - fee_exit - pos.entry_fee_usd
        notional_entry = max(pos.qty_base * pos.entry_px, 1e-9)
        net_pct = (net_pnl / notional_entry) * 100.0

        self.realized_cash += gross_pnl - fee_exit
        self.fees_cum_usd += fee_exit
        self.gross_pnl_cum_usd += gross_pnl
        self.net_pnl_cum_usd += net_pnl

        px_f = fmt_px_e(px_exec)
        lo_f = fmt_px_e(min(b_lo, px_f))
        hi_f = fmt_px_e(max(b_hi, px_f))
        ts_int = int(now_ts)

        trade_rec = {
            "setup": pos.setup,
            "side": pos.side,
            "coin": pos.coin,
            "entry_px": pos.entry_px,
            "exit_px": px_f,
            "qty_base": pos.qty_base,
            "gross_pnl_usd": round(gross_pnl, 4),
            "fee_usd": round(fee_exit + pos.entry_fee_usd, 4),
            "realized_pnl_usd": round(net_pnl, 4),
            "realized_pnl_pct": round(net_pct, 4),
            "duration_sec": max(0, ts_int - pos.open_ts),
            "closed_ts": ts_int,
            "action": action_lbl,
        }
        self.closed_trades.append(trade_rec)
        self.all_closed_outcomes.append(1 if net_pnl > 0.0 else 0)

        # Control de pérdidas consecutivas y decaimiento de edge por setup
        if net_pnl < 0.0:
            self.consec_losses += 1
            if self.consec_losses >= int(self.cfg.consec_loss_pause):
                self.consec_pause_until = ts_int + int(self.cfg.consec_pause_sec)
                self.consec_losses = 0
        else:
            self.consec_losses = 0

        dq_s = self.setup_pnls[pos.setup]
        dq_s.append(net_pct)
        self.setup_trades_since_resume[pos.setup] += 1
        if (
            len(dq_s) >= int(self.cfg.edge_window)
            and ts_int >= self.setup_paused_until[pos.setup]
            and self.setup_trades_since_resume[pos.setup] >= int(self.cfg.edge_min_new_trades)
        ):
            avg_pct = sum(dq_s) / len(dq_s)
            if avg_pct < 0.0:
                self.setup_paused_until[pos.setup] = ts_int + int(self.cfg.edge_pause_sec)
                self.setup_trades_since_resume[pos.setup] = 0

        if action_lbl.startswith("STOP-LOSS") and net_pnl <= 0.0:
            self.symbol_cd_bars[pos.coin] = self.bar_step + int(self.cfg.symbol_cooldown_bars)

        return {
            "bot_id": "bot_e",
            "bot_code": "BOT E",
            "setup": pos.setup,
            "time_utc": iso_utc(ts_int),
            "ts_iso": iso_min(ts_int),
            "coin": pos.coin,
            "instrument": f"{pos.coin}-USDT-SWAP",
            "side_type": "CLOSE",
            "maker_or_taker": maker_or_taker,
            "action": action_lbl,
            "units": round(pos.qty_base, 6),
            "contracts": round(pos.contracts, 6),
            "price": px_f,
            "bar_low": lo_f,
            "bar_high": hi_f,
            "notional_usd": round(notional_exit, 2),
            "fee_usd": round(fee_exit, 4),
            "slippage_bps": round(slippage_bps, 3),
            "realized_pnl_usd": round(net_pnl, 2),
            "realized_pnl_pct": round(net_pct, 2),
            "telemetry": telemetry,
        }

    def _emit_open(
        self,
        coin: str,
        setup: str,
        side: str,
        contracts: float,
        qty_base: float,
        px_exec: float,
        b_lo: float,
        b_hi: float,
        sl_px: float,
        tp_px: float,
        atr_entry: float,
        now_ts: float,
        bar_open_ts: int,
        spread_bps: float,
        tick_sz: float,
        maker_or_taker: str,
        fee_rate: float,
        slippage_bps: float,
        telemetry: str,
        filled_this_bar: bool,
    ) -> Dict[str, Any]:
        px_f = fmt_px_e(px_exec)
        notional = qty_base * px_f
        fee_entry = notional * fee_rate
        self.realized_cash -= fee_entry
        self.fees_cum_usd += fee_entry
        ts_int = int(now_ts)

        self.positions[coin] = PositionState(
            coin=coin,
            setup=setup,
            side=side,
            contracts=contracts,
            qty_base=qty_base,
            entry_px=px_f,
            entry_fee_usd=fee_entry,
            sl_px=sl_px,
            tp_px=tp_px,
            atr_entry=atr_entry,
            open_bar_ts=bar_open_ts,
            open_ts=ts_int,
            spread_bps_entry=spread_bps,
            tick_sz=tick_sz,
            filled_this_bar=filled_this_bar,
        )
        act = "ENTRADA MAKER S1 REVERSIÓN VWAP-σ" if setup == "S1" else "ENTRADA MAKER S2 RUPTURA COMPRESIÓN"
        lo_f = fmt_px_e(min(b_lo, px_f))
        hi_f = fmt_px_e(max(b_hi, px_f))
        return {
            "bot_id": "bot_e",
            "bot_code": "BOT E",
            "setup": setup,
            "time_utc": iso_utc(ts_int),
            "ts_iso": iso_min(ts_int),
            "coin": coin,
            "instrument": f"{coin}-USDT-SWAP",
            "side_type": side,
            "maker_or_taker": maker_or_taker,
            "action": act,
            "units": round(qty_base, 6),
            "contracts": round(contracts, 6),
            "price": px_f,
            "bar_low": lo_f,
            "bar_high": hi_f,
            "sl_price": fmt_px_e(sl_px),
            "tp_price": fmt_px_e(tp_px),
            "notional_usd": round(notional, 2),
            "fee_usd": round(fee_entry, 4),
            "slippage_bps": round(slippage_bps, 3),
            "realized_pnl_usd": None,
            "realized_pnl_pct": None,
            "telemetry": telemetry,
        }

    def _manage_position_on_bar(
        self,
        coin: str,
        o: float,
        h: float,
        l: float,
        c: float,
        now_ts: float,
        spread_bps: float,
        is_bar_close: bool,
    ) -> Optional[Dict[str, Any]]:
        pos = self.positions.get(coin)
        if pos is None:
            return None

        # 1) Stop-Loss (taker con slippage adverso)
        if pos.side == "LONG" and l <= pos.sl_px:
            slip_f = self._slip_stop_frac(spread_bps)
            raw_px = min(pos.sl_px, o) if o > 0.0 else pos.sl_px
            px_exec = max(1e-9, raw_px * (1.0 - slip_f))
            lbl = "STOP BREAK-EVEN TAKER" if pos.be_moved and px_exec >= pos.entry_px else "STOP-LOSS TAKER"
            ev = self._emit_close(
                pos, px_exec, l, h, now_ts, lbl, "taker",
                self.cfg.fee_taker, slip_f * 10000.0,
                f"Setup={pos.setup}|SL={fmt_px_e(pos.sl_px)}|spr={spread_bps:.2f}bps",
            )
            del self.positions[coin]
            return ev
        if pos.side == "SHORT" and h >= pos.sl_px:
            slip_f = self._slip_stop_frac(spread_bps)
            raw_px = max(pos.sl_px, o) if o > 0.0 else pos.sl_px
            px_exec = raw_px * (1.0 + slip_f)
            lbl = "STOP BREAK-EVEN TAKER" if pos.be_moved and px_exec <= pos.entry_px else "STOP-LOSS TAKER"
            ev = self._emit_close(
                pos, px_exec, l, h, now_ts, lbl, "taker",
                self.cfg.fee_taker, slip_f * 10000.0,
                f"Setup={pos.setup}|SL={fmt_px_e(pos.sl_px)}|spr={spread_bps:.2f}bps",
            )
            del self.positions[coin]
            return ev

        # 2) Take-Profit límite maker (solo si cruza >= 1 tick, nunca en la misma barra de llenado)
        if not pos.filled_this_bar:
            if pos.side == "LONG" and h >= pos.tp_px + pos.tick_sz:
                ev = self._emit_close(
                    pos, pos.tp_px, l, h, now_ts, "TOMA DE BENEFICIO MAKER", "maker",
                    self.cfg.fee_maker, 0.0,
                    f"Setup={pos.setup}|TP={fmt_px_e(pos.tp_px)}|spr={spread_bps:.2f}bps",
                )
                del self.positions[coin]
                return ev
            if pos.side == "SHORT" and l <= pos.tp_px - pos.tick_sz:
                ev = self._emit_close(
                    pos, pos.tp_px, l, h, now_ts, "TOMA DE BENEFICIO MAKER", "maker",
                    self.cfg.fee_maker, 0.0,
                    f"Setup={pos.setup}|TP={fmt_px_e(pos.tp_px)}|spr={spread_bps:.2f}bps",
                )
                del self.positions[coin]
                return ev

        # 3) Move S2 a break-even (+fee_maker + fee_taker) tras +0.7*ATR
        if pos.setup == "S2" and (not pos.be_moved):
            trig = self.cfg.s2_be_trigger_atr * pos.atr_entry
            if pos.side == "LONG" and h >= pos.entry_px + trig:
                pos.sl_px = max(pos.sl_px, pos.entry_px * (1.0 + self.cfg.fee_maker + self.cfg.fee_taker))
                pos.be_moved = True
            elif pos.side == "SHORT" and l <= pos.entry_px - trig:
                pos.sl_px = min(pos.sl_px, pos.entry_px * (1.0 - self.cfg.fee_maker - self.cfg.fee_taker))
                pos.be_moved = True

        # 4) Time-stop solo en cierre de barra 5m
        if is_bar_close:
            pos.bars_held += 1
            max_bars = int(self.cfg.s1_time_stop_bars if pos.setup == "S1" else self.cfg.s2_time_stop_bars)
            if pos.bars_held >= max_bars:
                slip_h = self._slip_half_frac(spread_bps)
                px_exec = max(1e-9, c * (1.0 - slip_h)) if pos.side == "LONG" else c * (1.0 + slip_h)
                ev = self._emit_close(
                    pos, px_exec, l, h, now_ts, "TIME-STOP TAKER", "taker",
                    self.cfg.fee_taker, slip_h * 10000.0,
                    f"Setup={pos.setup}|bars={pos.bars_held}|spr={spread_bps:.2f}bps",
                )
                del self.positions[coin]
                return ev

        return None

    def _try_fill_pending(
        self,
        coin: str,
        bar_ts: int,
        o: float,
        h: float,
        l: float,
        now_ts: float,
        spread_bps: float,
        decrement_expiry: bool,
    ) -> Optional[Dict[str, Any]]:
        po = self.pending.get(coin)
        if po is None or bar_ts <= po.signal_bar_ts:
            return None

        crossed = (
            (po.side == "LONG" and l <= po.limit_px - po.tick_sz)
            or (po.side == "SHORT" and h >= po.limit_px + po.tick_sz)
        )
        if crossed:
            del self.pending[coin]
            self.maker_attempts += 1
            if spread_bps > float(self.cfg.max_spread_bps):
                return None
            if self._haircut_cancelled(po.seq):
                return None
            self.maker_fills += 1
            return self._emit_open(
                coin=coin,
                setup=po.setup,
                side=po.side,
                contracts=po.contracts,
                qty_base=po.qty_base,
                px_exec=po.limit_px,
                b_lo=l,
                b_hi=h,
                sl_px=po.sl_px,
                tp_px=po.tp_px,
                atr_entry=po.atr_entry,
                now_ts=now_ts,
                bar_open_ts=bar_ts,
                spread_bps=spread_bps,
                tick_sz=po.tick_sz,
                maker_or_taker="maker",
                fee_rate=self.cfg.fee_maker,
                slippage_bps=0.0,
                telemetry=po.telemetry,
                filled_this_bar=True,
            )

        if decrement_expiry:
            po.bars_left -= 1
            if po.bars_left <= 0:
                del self.pending[coin]
        return None

    def _apply_funding_settlements(
        self,
        prev_bar_end: int,
        bar_end: int,
        market: Dict[str, MarketInfo],
    ) -> None:
        if prev_bar_end <= 0 or bar_end <= prev_bar_end or not self.positions:
            return
        period = 8 * 3600
        first_settle = ((prev_bar_end // period) + 1) * period
        t_s = first_settle
        while t_s <= bar_end:
            for c, pos in self.positions.items():
                mi = market.get(c)
                if mi is None or mi.funding_8h is None:
                    continue
                mark = float(self.marks.get(c, pos.entry_px))
                sgn = 1.0 if pos.side == "LONG" else -1.0
                delta_cash = -sgn * pos.qty_base * mark * float(mi.funding_8h)
                self.realized_cash += delta_cash
                self.funding_cum_usd += delta_cash
                pos.funding_acc_usd += delta_cash
                self.funding_log.append({
                    "ts": t_s,
                    "coin": c,
                    "side": pos.side,
                    "rate_8h": float(mi.funding_8h),
                    "cash_delta_usd": round(delta_cash, 4),
                })
            t_s += period

    def _update_account_guards(self, ts_now: int, eq_now: float) -> None:
        d_str = iso_min(ts_now)[:10]
        if self.day_str != d_str:
            self.day_str = d_str
            self.day_anchor_eq = max(1e-6, eq_now)
            self.daily_halted = False
        elif (eq_now - self.day_anchor_eq) / max(self.day_anchor_eq, 1e-6) <= float(self.cfg.daily_loss_limit):
            self.daily_halted = True

        self.eq_curve_eq.append(eq_now)
        self.eq_curve_24h.append((ts_now, eq_now))
        cutoff = ts_now - int(self.cfg.kill_window_sec)
        win_eqs = [eq for t, eq in self.eq_curve_24h if t >= cutoff]
        peak_24h = max(win_eqs) if win_eqs else eq_now
        if peak_24h > 0.0 and (eq_now - peak_24h) / peak_24h <= float(self.cfg.kill_dd):
            if ts_now >= self.kill_pause_until:
                self.kill_pause_until = ts_now + int(self.cfg.kill_pause_sec)
                self.kill_peak_recovery = peak_24h
                self.kill_reentry_scale = float(self.cfg.kill_reentry_risk_mult)
        elif self.kill_reentry_scale < 1.0 and ts_now >= self.kill_pause_until and eq_now >= self.kill_peak_recovery:
            self.kill_reentry_scale = 1.0

    def _cost_gate_ok(self, tp_pct: float, sl_pct: float, spread_bps: float) -> bool:
        if tp_pct <= 0.0 or sl_pct <= 0.0:
            return False
        slip_stop = self._slip_stop_frac(spread_bps)
        if self.cfg.entry_mode == "taker":
            c_win = self.cfg.fee_taker + self.cfg.fee_maker + slip_stop
            c_loss = 2.0 * self.cfg.fee_taker + 2.0 * slip_stop
        else:
            c_win = 2.0 * self.cfg.fee_maker
            c_loss = self.cfg.fee_maker + self.cfg.fee_taker + 2.0 * slip_stop

        n_out = len(self.all_closed_outcomes)
        p_win = float(self.cfg.prior_success) if n_out < int(self.cfg.success_min_trades) else (sum(self.all_closed_outcomes) / n_out)
        c_exp = p_win * c_win + (1.0 - p_win) * c_loss
        if tp_pct < float(self.cfg.cost_edge_mult) * c_exp:
            return False
        net_rr = (tp_pct - c_win) / max(sl_pct + c_loss, 1e-9)
        return net_rr >= float(self.cfg.min_net_rr)

    def _generate_candidates(
        self,
        now_ts: int,
        market: Dict[str, MarketInfo],
    ) -> Tuple[List[Dict[str, Any]], Dict[str, str]]:
        vetoes: Dict[str, str] = {}
        btc = self.sym_states.get("BTC")
        if btc is None or btc.last_ts <= 0 or btc.count < 48:
            vetoes["GLOBAL"] = "BTC_WARMUP"
            return [], vetoes

        btc_atr = btc.atr14.val
        btc_atr_pct = btc_atr / max(btc.last_close, 1e-9)
        if not (float(self.cfg.btc_atr_pct_min) <= btc_atr_pct <= float(self.cfg.btc_atr_pct_max)):
            vetoes["GLOBAL"] = "BTC_VOL_OUT_OF_RANGE"
            return [], vetoes

        # Amplitud sobre universo activo con al menos EMA48 calentada
        uni_valid = [c for c in self.universe if (st := self.sym_states.get(c)) is not None and st.last_ts > 0]
        if not uni_valid:
            vetoes["GLOBAL"] = "EMPTY_UNIVERSE"
            return [], vetoes
        breadth = sum(1 for c in uni_valid if self.sym_states[c].last_close > self.sym_states[c].ema48.val) / len(uni_valid)

        # Cascada BTC en las últimas 3 velas cerradas (delta close_t - close_{t-3})
        btc_move_3 = 0.0
        if len(btc.close_hist) >= 4:
            btc_move_3 = btc.close_hist[-1] - btc.close_hist[-4]
        cascade_thr = float(self.cfg.cascade_atr_mult) * btc_atr
        veto_s1_long_cascade = btc_move_3 <= -cascade_thr
        veto_s1_short_cascade = btc_move_3 >= cascade_thr

        # Pausas de cuenta / kill / diarias
        if self.daily_halted:
            vetoes["GLOBAL"] = "DAILY_LOSS_LIMIT"
            return [], vetoes
        if now_ts < self.consec_pause_until:
            vetoes["GLOBAL"] = "CONSEC_LOSS_PAUSE"
            return [], vetoes
        if now_ts < self.kill_pause_until:
            vetoes["GLOBAL"] = "KILL_SWITCH_24H"
            return [], vetoes

        eq_now = self.current_equity()
        cands: List[Dict[str, Any]] = []
        s1_enabled = now_ts >= self.setup_paused_until["S1"]
        s2_enabled = now_ts >= self.setup_paused_until["S2"]

        for c in self.universe:
            if c in self.positions or c in self.pending:
                continue
            if self.bar_step < int(self.symbol_cd_bars.get(c, -1)):
                continue
            st = self.sym_states.get(c)
            mi = market.get(c)
            if st is None or mi is None or st.last_ts <= 0 or st.count < 48:
                continue
            if mi.spread_bps > float(self.cfg.max_spread_bps):
                vetoes[c] = "SPREAD_HIGH"
                continue
            if not symbol_tradeable(mi.min_sz, mi.ct_val, st.last_close, eq_now, self.cfg.max_pos_weight):
                vetoes[c] = "MIN_NOTIONAL_EXCEEDS_CAP"
                continue

            # Imbalance top-of-book solo como veto si bidSz/askSz disponibles
            imb_veto_long = False
            imb_veto_short = False
            if mi.bid_sz is not None and mi.ask_sz is not None and (mi.bid_sz + mi.ask_sz) > 0.0:
                imb = (mi.bid_sz - mi.ask_sz) / (mi.bid_sz + mi.ask_sz)
                if imb < -float(self.cfg.imbalance_veto):
                    imb_veto_long = True
                if imb > float(self.cfg.imbalance_veto):
                    imb_veto_short = True

            fund_blk = funding_window_block(now_ts, mi.funding_8h, self.cfg)
            if fund_blk == "BOTH":
                vetoes[c] = "FUNDING_BLACKOUT"
                continue

            o, h, l, cl = st.last_open, st.last_high, st.last_low, st.last_close
            atr = st.atr14.val
            adx = st.adx14.val
            adx_prev = st.adx14.prev2
            rsi3 = st.rsi3.val
            vrel = st.vol_rel
            e48 = st.ema48.val
            e144 = st.ema144.val
            vwap48 = st.vwap48.val
            z = st.resid_z
            rng = h - l
            lower_wick = ((min(o, cl) - l) / rng) if rng > 1e-12 else 0.0
            upper_wick = ((h - max(o, cl)) / rng) if rng > 1e-12 else 0.0

            # S1 · Reversión VWAP-σ
            if s1_enabled and z is not None and adx <= float(self.cfg.s1_adx_max) and vrel >= float(self.cfg.s1_vol_rel_min):
                if (
                    z <= -float(self.cfg.s1_z_entry)
                    and rsi3 <= float(self.cfg.s1_rsi_long_max)
                    and lower_wick >= float(self.cfg.s1_wick_min)
                    and (not veto_s1_long_cascade)
                    and (not imb_veto_long)
                    and fund_blk != "LONG"
                ):
                    raw_lim = mi.bid if mi.bid > 0.0 else cl * (1.0 - self._slip_half_frac(mi.spread_bps))
                    lim = math.floor(raw_lim / mi.tick + 1e-9) * mi.tick
                    lim = max(mi.tick, lim)
                    tp = lim + float(self.cfg.s1_tp_vwap_frac) * (vwap48 - lim)
                    sl_dist = max(float(self.cfg.s1_sl_atr) * atr, float(self.cfg.min_stop_pct) * lim)
                    sl = l - sl_dist
                    tp_pct = (tp - lim) / max(lim, 1e-9)
                    sl_pct = (lim - sl) / max(lim, 1e-9)
                    if tp > lim and sl > 0.0 and self._cost_gate_ok(tp_pct, sl_pct, mi.spread_bps):
                        cands.append({
                            "coin": c,
                            "setup": "S1",
                            "side": "LONG",
                            "limit_px": lim,
                            "sl_px": sl,
                            "tp_px": tp,
                            "sl_pct": sl_pct,
                            "atr": atr,
                            "tick": mi.tick,
                            "lot": mi.lot,
                            "min_sz": mi.min_sz,
                            "ct_val": mi.ct_val,
                            "spread_bps": mi.spread_bps,
                            "bar_ts": st.last_ts,
                            "lo": l,
                            "hi": h,
                            "close": cl,
                            "score": abs(z) * vrel,
                            "telemetry": f"S1|z={z:+.2f}|RSI3={rsi3:.1f}|vol={vrel:.2f}x|ADX={adx:.1f}|spr={mi.spread_bps:.2f}bps",
                        })
                        continue
                if (
                    z >= float(self.cfg.s1_z_entry)
                    and rsi3 >= float(self.cfg.s1_rsi_short_min)
                    and upper_wick >= float(self.cfg.s1_wick_min)
                    and (not veto_s1_short_cascade)
                    and (not imb_veto_short)
                    and fund_blk != "SHORT"
                ):
                    raw_lim = mi.ask if mi.ask > 0.0 else cl * (1.0 + self._slip_half_frac(mi.spread_bps))
                    lim = math.ceil(raw_lim / mi.tick - 1e-9) * mi.tick
                    tp = lim + float(self.cfg.s1_tp_vwap_frac) * (vwap48 - lim)
                    sl_dist = max(float(self.cfg.s1_sl_atr) * atr, float(self.cfg.min_stop_pct) * lim)
                    sl = h + sl_dist
                    tp_pct = (lim - tp) / max(lim, 1e-9)
                    sl_pct = (sl - lim) / max(lim, 1e-9)
                    if tp < lim and tp > 0.0 and self._cost_gate_ok(tp_pct, sl_pct, mi.spread_bps):
                        cands.append({
                            "coin": c,
                            "setup": "S1",
                            "side": "SHORT",
                            "limit_px": lim,
                            "sl_px": sl,
                            "tp_px": tp,
                            "sl_pct": sl_pct,
                            "atr": atr,
                            "tick": mi.tick,
                            "lot": mi.lot,
                            "min_sz": mi.min_sz,
                            "ct_val": mi.ct_val,
                            "spread_bps": mi.spread_bps,
                            "bar_ts": st.last_ts,
                            "lo": l,
                            "hi": h,
                            "close": cl,
                            "score": abs(z) * vrel,
                            "telemetry": f"S1|z={z:+.2f}|RSI3={rsi3:.1f}|vol={vrel:.2f}x|ADX={adx:.1f}|spr={mi.spread_bps:.2f}bps",
                        })
                        continue

            # S2 · Ruptura tras compresión Bollinger + Donchian
            if (
                s2_enabled
                and st.donch_ready
                and adx_prev is not None
                and adx > adx_prev
                and vrel >= float(self.cfg.s2_vol_rel_min)
            ):
                d_hi, d_lo = st.prev_donchian_bounds()
                brk_long = cl > d_hi and e48 > e144 and cl > e48 and breadth >= float(self.cfg.breadth_long_min)
                brk_short = cl < d_lo and e48 < e144 and cl < e48 and breadth <= float(self.cfg.breadth_short_max)
                if (brk_long or brk_short) and st.is_prev_squeezed(float(self.cfg.s2_bb_pct_max), min_samples=min(40, int(self.cfg.s2_bb_lookback))):
                    if brk_long and (not imb_veto_long) and fund_blk != "LONG":
                        raw_lim = cl - float(self.cfg.s2_entry_offset_atr) * atr
                        lim = max(mi.tick, math.floor(raw_lim / mi.tick + 1e-9) * mi.tick)
                        tp = lim + float(self.cfg.s2_tp_atr) * atr
                        sl_dist = max(float(self.cfg.s2_sl_atr) * atr, float(self.cfg.min_stop_pct) * lim)
                        sl = lim - sl_dist
                        tp_pct = (tp - lim) / max(lim, 1e-9)
                        sl_pct = sl_dist / max(lim, 1e-9)
                        if sl > 0.0 and self._cost_gate_ok(tp_pct, sl_pct, mi.spread_bps):
                            brk_atr = (cl - d_hi) / max(atr, 1e-9)
                            cands.append({
                                "coin": c,
                                "setup": "S2",
                                "side": "LONG",
                                "limit_px": lim,
                                "sl_px": sl,
                                "tp_px": tp,
                                "sl_pct": sl_pct,
                                "atr": atr,
                                "tick": mi.tick,
                                "lot": mi.lot,
                                "min_sz": mi.min_sz,
                                "ct_val": mi.ct_val,
                                "spread_bps": mi.spread_bps,
                                "bar_ts": st.last_ts,
                                "lo": l,
                                "hi": h,
                                "close": cl,
                                "score": brk_atr * vrel,
                                "telemetry": f"S2|brk={brk_atr:.2f}ATR|vol={vrel:.2f}x|ADX={adx:.1f}|brd={breadth:.2f}|spr={mi.spread_bps:.2f}bps",
                            })
                    elif brk_short and (not imb_veto_short) and fund_blk != "SHORT":
                        raw_lim = cl + float(self.cfg.s2_entry_offset_atr) * atr
                        lim = math.ceil(raw_lim / mi.tick - 1e-9) * mi.tick
                        tp = lim - float(self.cfg.s2_tp_atr) * atr
                        sl_dist = max(float(self.cfg.s2_sl_atr) * atr, float(self.cfg.min_stop_pct) * lim)
                        sl = lim + sl_dist
                        tp_pct = (lim - tp) / max(lim, 1e-9)
                        sl_pct = sl_dist / max(lim, 1e-9)
                        if tp > 0.0 and self._cost_gate_ok(tp_pct, sl_pct, mi.spread_bps):
                            brk_atr = (d_lo - cl) / max(atr, 1e-9)
                            cands.append({
                                "coin": c,
                                "setup": "S2",
                                "side": "SHORT",
                                "limit_px": lim,
                                "sl_px": sl,
                                "tp_px": tp,
                                "sl_pct": sl_pct,
                                "atr": atr,
                                "tick": mi.tick,
                                "lot": mi.lot,
                                "min_sz": mi.min_sz,
                                "ct_val": mi.ct_val,
                                "spread_bps": mi.spread_bps,
                                "bar_ts": st.last_ts,
                                "lo": l,
                                "hi": h,
                                "close": cl,
                                "score": brk_atr * vrel,
                                "telemetry": f"S2|brk={brk_atr:.2f}ATR|vol={vrel:.2f}x|ADX={adx:.1f}|brd={breadth:.2f}|spr={mi.spread_bps:.2f}bps",
                            })

        cands.sort(key=lambda item: (-item["score"], item["coin"]))
        return cands, vetoes

    def on_bar_close(
        self,
        now_ts: float,
        bars: Dict[str, Tuple[int, float, float, float, float, float]],
        market: Dict[str, MarketInfo],
        allow_entries: bool = True,
    ) -> List[Dict[str, Any]]:
        """Procesa un cierre de vela 5m completo en orden estrictamente causal."""
        events: List[Dict[str, Any]] = []
        now_i = int(now_ts)
        self.bar_step += 1

        max_bar_open = 0
        accepted_syms: List[str] = []
        for c, row in bars.items():
            st = self._ensure_sym(c)
            ts_b, o, h, l, cl, vol = int(row[0]), float(row[1]), float(row[2]), float(row[3]), float(row[4]), float(row[5])
            if st.push_bar(ts_b, o, h, l, cl, vol):
                accepted_syms.append(c)
                self.marks[c] = cl
                if ts_b > max_bar_open:
                    max_bar_open = ts_b

        # Reset bandera filled_this_bar antes de gestionar salidas de esta barra
        for pos in self.positions.values():
            pos.filled_this_bar = False

        # 2) Liquidaciones funding 8h dentro de (prev_bar_end, bar_end]
        bar_end = (max_bar_open + int(self.cfg.bar_sec)) if max_bar_open > 0 else now_i
        self._apply_funding_settlements(self.last_bar_close_ts, bar_end, market)
        if bar_end > self.last_bar_close_ts:
            self.last_bar_close_ts = bar_end

        # 3) Gestión conservadora de posiciones abiertas (SL -> TP -> BE -> Time-stop)
        for c in list(self.positions.keys()):
            st = self.sym_states.get(c)
            mi = market.get(c)
            if c in bars:
                _, o, h, l, cl, _ = bars[c]
            elif st is not None and st.last_ts > 0:
                o = h = l = cl = st.last_close
            else:
                continue
            sp = mi.spread_bps if mi is not None else self.positions[c].spread_bps_entry
            ev = self._manage_position_on_bar(c, float(o), float(h), float(l), float(cl), now_i, sp, is_bar_close=True)
            if ev is not None:
                events.append(ev)

        # 4) Órdenes límite pendientes: llenado >= 1 tick o expiración
        for c in list(self.pending.keys()):
            if c not in bars:
                continue
            ts_b, o, h, l, cl, _ = bars[c]
            mi = market.get(c)
            sp = mi.spread_bps if mi is not None else 1.0
            ev = self._try_fill_pending(c, int(ts_b), float(o), float(h), float(l), now_i, sp, decrement_expiry=True)
            if ev is not None:
                events.append(ev)

        # 5) Actualizar patrimonio y guardias diarios / consec / kill-switch
        eq_now = self.current_equity()
        self._update_account_guards(now_i, eq_now)

        # 6) Emisión y ranking de candidatos si `allow_entries=True`
        self.last_candidates = []
        if allow_entries:
            cands, vetoes = self._generate_candidates(now_i, market)
            self.last_vetoes = vetoes
            self.last_candidates = [
                {"coin": x["coin"], "setup": x["setup"], "side": x["side"], "score": round(x["score"], 6), "limit_px": x["limit_px"]}
                for x in cands
            ]
            for cand in cands:
                c = cand["coin"]
                open_cnt = len(self.positions) + len(self.pending)
                if open_cnt >= int(self.cfg.max_open):
                    break
                same_dir_cnt = sum(1 for p in self.positions.values() if p.side == cand["side"]) + sum(
                    1 for po in self.pending.values() if po.side == cand["side"]
                )
                if same_dir_cnt >= int(self.cfg.max_same_dir):
                    continue
                gross_used = sum(p.qty_base * float(self.marks.get(p.coin, p.entry_px)) for p in self.positions.values()) + sum(
                    po.notional_usd for po in self.pending.values()
                )
                max_gross_usd = float(self.cfg.max_gross) * eq_now
                rem_gross_usd = max(0.0, max_gross_usd - gross_used)
                if rem_gross_usd <= 1e-6:
                    break

                risk_usd = eq_now * float(self.cfg.risk_per_trade_pct) * self.kill_reentry_scale
                raw_notional = min(
                    risk_usd / max(cand["sl_pct"], 1e-6),
                    float(self.cfg.max_pos_weight) * eq_now,
                    rem_gross_usd,
                )
                cts, qty_base = round_contracts_down(
                    raw_notional, cand["limit_px"], cand["ct_val"], cand["lot"], cand["min_sz"]
                )
                if cts <= 0.0 or qty_base <= 0.0:
                    continue
                notional_u = qty_base * cand["limit_px"]
                if notional_u > float(self.cfg.max_pos_weight) * eq_now + 1e-6:
                    continue
                if gross_used + notional_u > max_gross_usd + 1e-6:
                    continue

                self.order_seq += 1
                if self.cfg.entry_mode == "taker":
                    slip_f = self._slip_stop_frac(cand["spread_bps"])
                    sgn = 1.0 if cand["side"] == "LONG" else -1.0
                    px_exec = max(1e-9, cand["close"] * (1.0 + sgn * slip_f))
                    ev_t = self._emit_open(
                        coin=c,
                        setup=cand["setup"],
                        side=cand["side"],
                        contracts=cts,
                        qty_base=qty_base,
                        px_exec=px_exec,
                        b_lo=cand["lo"],
                        b_hi=cand["hi"],
                        sl_px=cand["sl_px"],
                        tp_px=cand["tp_px"],
                        atr_entry=cand["atr"],
                        now_ts=now_i,
                        bar_open_ts=cand["bar_ts"],
                        spread_bps=cand["spread_bps"],
                        tick_sz=cand["tick"],
                        maker_or_taker="taker",
                        fee_rate=self.cfg.fee_taker,
                        slippage_bps=slip_f * 10000.0,
                        telemetry=cand["telemetry"],
                        filled_this_bar=True,
                    )
                    events.append(ev_t)
                else:
                    self.pending[c] = PendingOrder(
                        coin=c,
                        setup=cand["setup"],
                        side=cand["side"],
                        limit_px=cand["limit_px"],
                        sl_px=cand["sl_px"],
                        tp_px=cand["tp_px"],
                        atr_entry=cand["atr"],
                        contracts=cts,
                        qty_base=qty_base,
                        sl_pct=cand["sl_pct"],
                        notional_usd=notional_u,
                        tick_sz=cand["tick"],
                        bars_left=int(self.cfg.maker_expiry_bars),
                        signal_bar_ts=cand["bar_ts"],
                        score=cand["score"],
                        seq=self.order_seq,
                        telemetry=cand["telemetry"],
                    )
        else:
            self.last_vetoes = {"GLOBAL": "ENTRIES_DISABLED"}

        # Actualizar historial Donchian post-evaluación para la siguiente barra
        for c in accepted_syms:
            self.sym_states[c].commit_post_signal_history()

        return events

    def on_tick(
        self,
        now_ts: float,
        coin: str,
        last_px: float,
        market_info: MarketInfo,
        form_bar_ts: Optional[int] = None,
    ) -> List[Dict[str, Any]]:
        """Gestión intrabarra en vivo cada ~5s reutilizando las mismas reglas de cruce y slippage."""
        events: List[Dict[str, Any]] = []
        px = float(last_px)
        if not math.isfinite(px) or px <= 0.0:
            return events
        self.marks[coin] = px
        now_i = int(now_ts)

        if coin in self.positions:
            self.positions[coin].filled_this_bar = False
            ev = self._manage_position_on_bar(coin, px, px, px, px, now_i, market_info.spread_bps, is_bar_close=False)
            if ev is not None:
                events.append(ev)

        if coin in self.pending:
            cur_bar_ts = int(form_bar_ts) if form_bar_ts is not None else (int(now_i // self.cfg.bar_sec) * self.cfg.bar_sec)
            ev = self._try_fill_pending(coin, cur_bar_ts, px, px, px, now_i, market_info.spread_bps, decrement_expiry=False)
            if ev is not None:
                events.append(ev)
        return events

    def stats_dict(self) -> Dict[str, Any]:
        trades = list(self.closed_trades)
        n_tr = len(trades)
        wins = [float(t["realized_pnl_usd"]) for t in trades if float(t["realized_pnl_usd"]) > 0.0]
        losses = [abs(float(t["realized_pnl_usd"])) for t in trades if float(t["realized_pnl_usd"]) < 0.0]
        win_rate = round((len(wins) / n_tr) * 100.0, 1) if n_tr > 0 else 0.0
        pf = round(sum(wins) / sum(losses), 3) if sum(losses) > 1e-9 else (99.0 if sum(wins) > 0 else 0.0)
        net_exp = round(sum(float(t["realized_pnl_pct"]) for t in trades) / n_tr, 4) if n_tr > 0 else 0.0
        eq_arr = np.asarray(self.eq_curve_eq, dtype=float) if self.eq_curve_eq else np.asarray([self.realized_cash], dtype=float)
        peaks = np.maximum.accumulate(eq_arr)
        max_dd = float(np.min((eq_arr - peaks) / np.maximum(peaks, 1e-9)) * 100.0) if len(eq_arr) > 0 else 0.0
        avg_dur_min = round((sum(int(t["duration_sec"]) for t in trades) / n_tr) / 60.0, 2) if n_tr > 0 else 0.0
        return {
            "n_trades": int(n_tr),
            "win_rate": win_rate,
            "pf": pf,
            "net_expectancy_pct": net_exp,
            "max_dd_pct": round(max_dd, 3),
            "fees_usd": round(self.fees_cum_usd, 4),
            "funding_usd": round(self.funding_cum_usd, 4),
            "gross_pnl_usd": round(self.gross_pnl_cum_usd, 4),
            "net_pnl_usd": round(self.net_pnl_cum_usd, 4),
            "maker_attempts": int(self.maker_attempts),
            "maker_fills": int(self.maker_fills),
            "maker_fill_rate_pct": round((self.maker_fills / self.maker_attempts) * 100.0, 1) if self.maker_attempts > 0 else 0.0,
            "avg_duration_min": avg_dur_min,
        }

    def rolling_by_setup(self) -> Dict[str, Any]:
        out: Dict[str, Any] = {}
        for sk in ("S1", "S2"):
            dq = self.setup_pnls[sk]
            n_s = len(dq)
            p_until = self.setup_paused_until[sk]
            out[sk] = {
                "n": int(n_s),
                "expectancy_last60_pct": round(sum(dq) / n_s, 4) if n_s > 0 else 0.0,
                "paused_until": iso_utc(p_until) if p_until > 0 else None,
            }
        return out

    def snapshot(self) -> Dict[str, Any]:
        eq_now = self.current_equity()
        return {
            "equity_usd": round(eq_now, 2),
            "cash": round(self.realized_cash, 2),
            "stats": self.stats_dict(),
            "open_positions": [pos.to_dict() for pos in self.positions.values()],
            "pending_orders": [po.to_dict() for po in self.pending.values()],
            "rolling_by_setup": self.rolling_by_setup(),
            "universe": list(self.universe),
            "vetoes": dict(self.last_vetoes),
        }

    def to_state(self) -> Dict[str, Any]:
        """Serializa estado contable/riesgo (excluye ring buffers pesados de OHLCV)."""
        return {
            "cfg": asdict(self.cfg),
            "universe": list(self.universe),
            "marks": {k: round(float(v), 8) for k, v in self.marks.items()},
            "positions": [pos.to_dict() for pos in self.positions.values()],
            "pending": [po.to_dict() for po in self.pending.values()],
            "realized_cash": round(self.realized_cash, 6),
            "fees_cum_usd": round(self.fees_cum_usd, 6),
            "funding_cum_usd": round(self.funding_cum_usd, 6),
            "gross_pnl_cum_usd": round(self.gross_pnl_cum_usd, 6),
            "net_pnl_cum_usd": round(self.net_pnl_cum_usd, 6),
            "eq_curve_24h": [[int(t), round(float(e), 4)] for t, e in self.eq_curve_24h],
            "eq_curve_eq": [round(float(e), 4) for e in self.eq_curve_eq],
            "day_str": self.day_str,
            "day_anchor_eq": round(self.day_anchor_eq, 6),
            "daily_halted": self.daily_halted,
            "consec_losses": int(self.consec_losses),
            "consec_pause_until": int(self.consec_pause_until),
            "kill_pause_until": int(self.kill_pause_until),
            "kill_peak_recovery": round(self.kill_peak_recovery, 6),
            "kill_reentry_scale": float(self.kill_reentry_scale),
            "symbol_cd_bars": {k: int(v) for k, v in self.symbol_cd_bars.items()},
            "bar_step": int(self.bar_step),
            "last_bar_close_ts": int(self.last_bar_close_ts),
            "order_seq": int(self.order_seq),
            "closed_trades": list(self.closed_trades),
            "setup_pnls": {k: [round(float(x), 5) for x in v] for k, v in self.setup_pnls.items()},
            "setup_paused_until": {k: int(v) for k, v in self.setup_paused_until.items()},
            "setup_trades_since_resume": {k: int(v) for k, v in self.setup_trades_since_resume.items()},
            "all_closed_outcomes": list(self.all_closed_outcomes),
            "maker_attempts": int(self.maker_attempts),
            "maker_fills": int(self.maker_fills),
            "last_vetoes": dict(self.last_vetoes),
        }

    @classmethod
    def from_state(cls, data: Dict[str, Any], cfg: Optional[BotEConfig] = None) -> "BotEEngine":
        eff_cfg = cfg or BotEConfig()
        eng = cls(cfg=eff_cfg, symbols=list(data.get("universe") or list(eff_cfg.anchor_symbols)))
        eng.marks = {str(k): float(v) for k, v in (data.get("marks") or {}).items()}
        for pd_row in data.get("positions") or []:
            pos = PositionState.from_dict(pd_row)
            eng._ensure_sym(pos.coin)
            eng.positions[pos.coin] = pos
        for po_row in data.get("pending") or []:
            po = PendingOrder.from_dict(po_row)
            eng._ensure_sym(po.coin)
            eng.pending[po.coin] = po

        eng.realized_cash = float(data.get("realized_cash", eff_cfg.base_capital_usd))
        eng.fees_cum_usd = float(data.get("fees_cum_usd", 0.0))
        eng.funding_cum_usd = float(data.get("funding_cum_usd", 0.0))
        eng.gross_pnl_cum_usd = float(data.get("gross_pnl_cum_usd", 0.0))
        eng.net_pnl_cum_usd = float(data.get("net_pnl_cum_usd", 0.0))
        eng.eq_curve_24h = deque(((int(t), float(e)) for t, e in (data.get("eq_curve_24h") or [])), maxlen=360)
        eng.eq_curve_eq = deque((float(e) for e in (data.get("eq_curve_eq") or [])), maxlen=288)
        eng.day_str = str(data.get("day_str", ""))
        eng.day_anchor_eq = float(data.get("day_anchor_eq", eng.realized_cash))
        eng.daily_halted = bool(data.get("daily_halted", False))
        eng.consec_losses = int(data.get("consec_losses", 0))
        eng.consec_pause_until = int(data.get("consec_pause_until", 0))
        eng.kill_pause_until = int(data.get("kill_pause_until", 0))
        eng.kill_peak_recovery = float(data.get("kill_peak_recovery", 0.0))
        eng.kill_reentry_scale = float(data.get("kill_reentry_scale", 1.0))
        eng.symbol_cd_bars = {str(k): int(v) for k, v in (data.get("symbol_cd_bars") or {}).items()}
        eng.bar_step = int(data.get("bar_step", 0))
        eng.last_bar_close_ts = int(data.get("last_bar_close_ts", 0))
        eng.order_seq = int(data.get("order_seq", 0))
        eng.closed_trades = deque((dict(t) for t in (data.get("closed_trades") or [])), maxlen=int(eff_cfg.max_closed_trades))
        sp_in = data.get("setup_pnls") or {}
        eng.setup_pnls = {
            "S1": deque((float(x) for x in (sp_in.get("S1") or [])), maxlen=int(eff_cfg.edge_window)),
            "S2": deque((float(x) for x in (sp_in.get("S2") or [])), maxlen=int(eff_cfg.edge_window)),
        }
        su_in = data.get("setup_paused_until") or {}
        eng.setup_paused_until = {"S1": int(su_in.get("S1", 0)), "S2": int(su_in.get("S2", 0))}
        sr_in = data.get("setup_trades_since_resume") or {}
        eng.setup_trades_since_resume = {
            "S1": int(sr_in.get("S1", eff_cfg.edge_min_new_trades)),
            "S2": int(sr_in.get("S2", eff_cfg.edge_min_new_trades)),
        }
        eng.all_closed_outcomes = deque((int(x) for x in (data.get("all_closed_outcomes") or [])), maxlen=int(eff_cfg.success_min_trades))
        eng.maker_attempts = int(data.get("maker_attempts", 0))
        eng.maker_fills = int(data.get("maker_fills", 0))
        eng.last_vetoes = {str(k): str(v) for k, v in (data.get("last_vetoes") or {}).items()}
        return eng


def evaluate_scalping_readiness(
    tickers: Dict[str, Dict[str, Any]],
    btc_atr_pct: float,
    btc_funding_8h: Optional[float],
    now_ts: float,
    cfg: BotEConfig = BotEConfig(),
) -> Dict[str, Any]:
    """
    Evalúa en tiempo real 5 compuertas cuantitativas de microestructura 5m en OKX USDT-SWAP
    para decidir si existe ventana óptima de scalping Maker-First o mantener BOT E en espera.
    """
    allow_set = {str(x).upper() for x in cfg.universe_allowlist} if cfg.universe_allowlist else None
    eligible: List[Tuple[float, float, str]] = []
    all_spreads: List[Tuple[float, float]] = []
    for coin, tk in (tickers or {}).items():
        c_u = str(coin).upper()
        if allow_set is not None and c_u not in allow_set:
            continue
        t_usd = float(tk.get("turnover_24h_usd", 0.0) or 0.0)
        sp_bps = float(tk.get("spread_bps", 99.0) or 99.0)
        if t_usd > 0.0 and math.isfinite(sp_bps):
            all_spreads.append((t_usd, sp_bps))
        if t_usd >= 50_000_000.0 and sp_bps <= 2.5:
            eligible.append((t_usd, sp_bps, c_u))

    eligible.sort(reverse=True)
    all_spreads.sort(reverse=True)
    top10_spreads = [sp for _, sp in all_spreads[:10]]
    median_top10_sp = float(statistics.median(top10_spreads)) if top10_spreads else 99.0

    n_liq = len(eligible)
    min_liq = max(1, int(cfg.standby_min_liquid_pairs))
    g1_ok = n_liq >= min_liq
    g1_pts = 25.0 if g1_ok else (25.0 * min(1.0, n_liq / float(min_liq)))

    atr_v = max(0.0, float(btc_atr_pct or 0.0))
    atr_min = 0.0011
    atr_max = 0.0038
    g2_ok = atr_min <= atr_v <= atr_max
    if g2_ok:
        g2_pts = 25.0
    elif atr_v < atr_min:
        g2_pts = 25.0 * min(1.0, atr_v / atr_min) if atr_min > 0 else 0.0
    else:
        g2_pts = max(0.0, 25.0 * (1.0 - min(1.0, (atr_v - atr_max) / atr_max)))

    sp_thr = 1.60
    g3_ok = median_top10_sp <= sp_thr
    if g3_ok:
        g3_pts = 20.0
    else:
        g3_pts = max(0.0, 20.0 * (1.0 - min(1.0, (median_top10_sp - sp_thr) / 2.5)))

    cost_rt = float(cfg.fee_maker) + float(cfg.fee_taker) + 0.00015
    edge_ratio = (1.15 * atr_v) / max(cost_rt, 1e-8)
    edge_thr = 3.0
    g4_ok = edge_ratio >= edge_thr
    g4_pts = 20.0 if g4_ok else (20.0 * min(1.0, edge_ratio / edge_thr))

    fr_abs = abs(float(btc_funding_8h or 0.0))
    sec_in_8h = int(float(now_ts)) % (8 * 3600)
    near_funding = (sec_in_8h >= (8 * 3600 - 15 * 60)) or (sec_in_8h <= 3 * 60)
    g5_ok = (fr_abs < 0.00025) and (not near_funding)
    g5_pts = 10.0 if g5_ok else (4.0 if fr_abs < 0.00045 and not near_funding else 0.0)

    total_score = int(round(max(0.0, min(100.0, g1_pts + g2_pts + g3_pts + g4_pts + g5_pts))))
    all_ok = bool(g1_ok and g2_ok and g3_ok and g4_ok and g5_ok)
    ready = bool(all_ok and total_score >= int(cfg.standby_min_score))
    holding = bool(cfg.smart_standby_enabled and (cfg.standby_hold_orders or not ready))

    blockers: List[str] = []
    if not g1_ok:
        blockers.append(f"Liquidez ({n_liq}/{min_liq} pares)")
    if not g2_ok:
        blockers.append(f"BTC ATR 5m ({atr_v*100:.3f}% fuera de 0.11%-0.38%)")
    if not g3_ok:
        blockers.append(f"Spread top-10 ({median_top10_sp:.2f} bps > 1.60)")
    if not g4_ok:
        blockers.append(f"Edge/Costo ({edge_ratio:.2f}x < 3.00x)")
    if not g5_ok:
        blockers.append("Ventana/tasa de funding activa" if near_funding else f"Funding elevado ({fr_abs*100:.4f}%)")

    if ready and not cfg.standby_hold_orders:
        mode_label = "VENTANA ÓPTIMA DETECTADA"
        rec_es = f"Microestructura favorable ({total_score}/100): scalping Maker-First habilitado."
    elif ready and cfg.standby_hold_orders:
        mode_label = "STANDBY · ESPERANDO VENTANA ÓPTIMA 5M"
        rec_es = f"Puntaje óptimo ({total_score}/100); BOT E permanece en espera activa hasta autorización."
    else:
        mode_label = "STANDBY · ESPERANDO VENTANA ÓPTIMA 5M"
        blk_txt = ", ".join(blockers[:3]) if blockers else "condiciones insuficientes"
        rec_es = f"Capital de $1,000.00 protegido en espera ({total_score}/100). Bloqueos: {blk_txt}."

    return {
        "score": total_score,
        "ready": ready,
        "hold_orders": holding,
        "mode_label": mode_label,
        "qualifying_symbols": [c for _, _, c in eligible[:12]],
        "qualifying_count": n_liq,
        "btc_atr_5m_pct": round(atr_v * 100.0, 4),
        "median_top10_spread_bps": round(median_top10_sp, 3),
        "net_edge_ratio": round(edge_ratio, 2),
        "btc_funding_8h_pct": round(float(btc_funding_8h or 0.0) * 100.0, 4),
        "blockers": blockers,
        "recommendation_es": rec_es,
        "gates": [
            {
                "id": "liquid_depth",
                "label": "Profundidad Líquida (≥ $50M & ≤ 2.5 bps)",
                "passed": g1_ok,
                "current": f"{n_liq} pares",
                "target": f"≥ {min_liq} pares",
                "weight": 25,
                "points": round(g1_pts, 1),
            },
            {
                "id": "btc_atr_band",
                "label": "Volatilidad BTC 5m (ATR%)",
                "passed": g2_ok,
                "current": f"{atr_v*100:.3f}%",
                "target": "0.110% – 0.380%",
                "weight": 25,
                "points": round(g2_pts, 1),
            },
            {
                "id": "spread_compression",
                "label": "Spread Mediano Top-10 SWAP",
                "passed": g3_ok,
                "current": f"{median_top10_sp:.2f} bps",
                "target": "≤ 1.60 bps",
                "weight": 20,
                "points": round(g3_pts, 1),
            },
            {
                "id": "net_cost_edge",
                "label": "Múltiplo Edge / Costo Round-Trip",
                "passed": g4_ok,
                "current": f"{edge_ratio:.2f}x",
                "target": "≥ 3.00x",
                "weight": 20,
                "points": round(g4_pts, 1),
            },
            {
                "id": "funding_calm",
                "label": "Calma de Funding 8h",
                "passed": g5_ok,
                "current": f"{fr_abs*100:.4f}%" + (" (corte)" if near_funding else ""),
                "target": "< 0.025% y fuera [-15m,+3m]",
                "weight": 10,
                "points": round(g5_pts, 1),
            },
        ],
        "evaluated_utc": iso_utc(now_ts),
    }
