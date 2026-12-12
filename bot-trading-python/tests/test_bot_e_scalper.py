"""Tests unitarios y de integración aislada para BOT E (scalper 5m USDT-SWAP Maker-First)."""
from datetime import datetime, timezone
import gzip
import hashlib
import json
import os
import pathlib
import subprocess
import sys
import tempfile
import tracemalloc
import unittest
from unittest.mock import patch
import urllib.error
import urllib.request

import numpy as np
import pandas as pd

ROOT_DIR = pathlib.Path(__file__).resolve().parent.parent
if str(ROOT_DIR) not in sys.path:
    sys.path.insert(0, str(ROOT_DIR))

from src.strategies.bot_e_runner import BotERunner, sync_bot_e_state_from_remote
from src.strategies.bot_e_scalper import (
    GENESIS_HASH_E,
    BotEConfig,
    BotEEngine,
    MarketInfo,
    SymbolState,
    fmt_px_e,
    round_contracts_down,
    symbol_tradeable,
)
from src.strategies.quant_bots_rules import (
    append_orders_sha256_chain,
    calc_adx_di,
    calc_atr,
    calc_rsi,
    compute_bollinger,
    fmt_px_dec,
    sign_orders_sha256_chain,
    verify_orders_sha256_chain,
)


def _synth_5m_series(n: int = 600, seed: int = 123, base_px: float = 100.0):
    rng = np.random.default_rng(seed)
    rets = rng.normal(0.0, 0.0022, size=n)
    close = base_px * np.cumprod(1.0 + rets)
    open_p = np.roll(close, 1)
    open_p[0] = close[0] * 0.999
    spread = rng.uniform(0.0008, 0.0032, size=n)
    high = np.maximum(open_p, close) * (1.0 + spread)
    low = np.minimum(open_p, close) * (1.0 - spread)
    vol = rng.uniform(500.0, 3500.0, size=n)
    t0 = 1796000400  # múltiplo de 300s fuera de blackout funding
    ts_arr = [t0 + 300 * i for i in range(n)]
    idx = pd.to_datetime(ts_arr, unit="s", utc=True)
    df = pd.DataFrame({"open": open_p, "high": high, "low": low, "close": close, "volume": vol}, index=idx)
    return ts_arr, df


class _FakeBotEOkxClient:
    """Cliente falso determinista en memoria para tests de BotERunner sin red."""

    def __init__(self, symbols=("BTC", "ETH", "SOL"), base_ts=1796000400):
        self.symbols = list(symbols)
        self.bars = {}
        self.ticks = {}
        for j, c in enumerate(self.symbols):
            _, df = _synth_5m_series(320, seed=500 + j, base_px=(50000.0 if c == "BTC" else 100.0 * (j + 1)))
            rows = []
            for k in range(305):
                ts_k = int(base_ts + k * 300)
                r = df.iloc[k]
                rows.append((ts_k, float(r["open"]), float(r["high"]), float(r["low"]), float(r["close"]), float(r["volume"])))
            self.bars[c] = rows
            last_c = rows[-1][4]
            self.ticks[c] = {
                "coin": c,
                "inst_id": f"{c}-USDT-SWAP",
                "last": last_c,
                "bid": last_c * 0.99995,
                "ask": last_c * 1.00005,
                "bid_sz": 50.0,
                "ask_sz": 50.0,
                "spread_bps": 1.0,
                "turnover_24h_usd": 200_000_000.0,
                "ts_ms": rows[-1][0] * 1000,
            }
        self.instruments = {
            c: {
                "lotSz": 0.001 if c == "BTC" else 0.01,
                "minSz": 0.001 if c == "BTC" else 0.01,
                "ctVal": 0.001 if c == "BTC" else 0.1,
                "tickSz": 0.1 if c == "BTC" else 0.01,
            }
            for c in self.symbols
        }
        self.funding = {c: 0.0001 for c in self.symbols}

    def get_swap_tickers(self):
        return {k: dict(v) for k, v in self.ticks.items()}

    def get_instruments(self):
        return {k: dict(v) for k, v in self.instruments.items()}

    def get_funding(self, inst_id: str):
        return self.funding.get(inst_id.replace("-USDT-SWAP", ""), 0.0001)

    def get_candles_5m(self, inst_id: str, limit: int = 300):
        c = inst_id.replace("-USDT-SWAP", "")
        return list(self.bars[c][-limit:])


class TestBotEScalper(unittest.TestCase):
    def test_01_indicator_parity_vs_reference(self) -> None:
        """1. Paridad <= 1e-6 relativa tras calentamiento vs calc_atr, calc_rsi(3,14), calc_adx_di, compute_bollinger."""
        ts_arr, df = _synth_5m_series(600, seed=77, base_px=45000.0)
        atr_ref = calc_atr(df, 14).to_numpy()
        rsi3_ref = calc_rsi(df["close"], 3).to_numpy()
        rsi14_ref = calc_rsi(df["close"], 14).to_numpy()
        adx_ref, pdi_ref, mdi_ref = calc_adx_di(df, 14)
        bb_mid_ref, _, _, _, bb_bw_ref = compute_bollinger(df["close"], 20, 2.0)

        st = SymbolState("BTC", buf_cap=300)
        max_rel_errs = {"atr": 0.0, "rsi3": 0.0, "rsi14": 0.0, "adx": 0.0, "pdi": 0.0, "mdi": 0.0, "bb_mid": 0.0, "bb_bw": 0.0}

        for i in range(len(df)):
            r = df.iloc[i]
            st.push_bar(ts_arr[i], float(r["open"]), float(r["high"]), float(r["low"]), float(r["close"]), float(r["volume"]))
            st.commit_post_signal_history()
            if i >= 150:
                pairs = [
                    ("atr", st.atr14.val, float(atr_ref[i])),
                    ("rsi3", st.rsi3.val, float(rsi3_ref[i])),
                    ("rsi14", st.rsi14.val, float(rsi14_ref[i])),
                    ("adx", st.adx14.val, float(adx_ref.iloc[i])),
                    ("pdi", st.adx14.pdi, float(pdi_ref.iloc[i])),
                    ("mdi", st.adx14.mdi, float(mdi_ref.iloc[i])),
                    ("bb_mid", st.bb20.update if False else (sum(st.bb20.buf) / len(st.bb20.buf)), float(bb_mid_ref.iloc[i])),
                    ("bb_bw", st.bb_bw_cur, float(bb_bw_ref.iloc[i])),
                ]
                for key, got, exp in pairs:
                    rel = abs(got - exp) / max(abs(exp), 1.0)
                    if rel > max_rel_errs[key]:
                        max_rel_errs[key] = rel

        for k, err in max_rel_errs.items():
            self.assertLessEqual(err, 1e-6, msg=f"Paridad excedida en {k}: {err}")

    def test_02_no_future_leakage(self) -> None:
        """2. Sin fuga futura: candidatos en t <= 195 no cambian al perturbar barras posteriores."""
        ts_arr, df_btc = _synth_5m_series(220, seed=42, base_px=40000.0)
        _, df_eth = _synth_5m_series(220, seed=43, base_px=2500.0)
        # Inyectar reversión extrema S1 en barra 190 para asegurar candidatos reales
        df_eth.iloc[190, df_eth.columns.get_loc("close")] = float(df_eth["close"].iloc[189]) * 0.96
        df_eth.iloc[190, df_eth.columns.get_loc("low")] = float(df_eth["close"].iloc[190]) * 0.992
        df_eth.iloc[190, df_eth.columns.get_loc("high")] = float(df_eth["close"].iloc[189])
        df_eth.iloc[190, df_eth.columns.get_loc("volume")] = 25000.0

        cfg = BotEConfig(s1_adx_max=80.0, s1_vol_rel_min=1.2, s1_wick_min=0.0, cost_edge_mult=1.0, min_net_rr=0.5)
        mkt = {
            "BTC": MarketInfo(spread_bps=1.0, tick=0.1, lot=0.001, min_sz=0.001, ct_val=0.001),
            "ETH": MarketInfo(spread_bps=1.0, tick=0.01, lot=0.01, min_sz=0.01, ct_val=0.1),
        }

        eng_clean = BotEEngine(cfg=cfg, symbols=["BTC", "ETH"])
        eng_dirty = BotEEngine(cfg=cfg, symbols=["BTC", "ETH"])
        snaps_clean, snaps_dirty = [], []

        for i in range(196):
            bars = {
                c: (ts_arr[i], float(df.iloc[i]["open"]), float(df.iloc[i]["high"]), float(df.iloc[i]["low"]), float(df.iloc[i]["close"]), float(df.iloc[i]["volume"]))
                for c, df in [("BTC", df_btc), ("ETH", df_eth)]
            }
            eng_clean.on_bar_close(ts_arr[i] + 300, bars, mkt, allow_entries=True)
            snaps_clean.append(list(eng_clean.last_candidates))

        df_eth_pert = df_eth.copy()
        df_eth_pert.iloc[196:, :] = df_eth_pert.iloc[196:, :] * 3.0
        for i in range(220):
            bars = {
                c: (ts_arr[i], float(df.iloc[i]["open"]), float(df.iloc[i]["high"]), float(df.iloc[i]["low"]), float(df.iloc[i]["close"]), float(df.iloc[i]["volume"]))
                for c, df in [("BTC", df_btc), ("ETH", df_eth_pert)]
            }
            eng_dirty.on_bar_close(ts_arr[i] + 300, bars, mkt, allow_entries=True)
            if i < 196:
                snaps_dirty.append(list(eng_dirty.last_candidates))

        self.assertEqual(snaps_clean, snaps_dirty)

    def test_03_simulator_crossing_haircut_sl_and_timestop(self) -> None:
        """3. Simulador: tocar no llena; cruzar >= 1 tick sí; haircut reproducible; SL adverso; time-stop."""
        from src.strategies.bot_e_scalper import PendingOrder, PositionState

        # a) Tocar vs cruzar >= 1 tick
        cfg = BotEConfig(maker_fill_haircut=0.0)
        mkt = {"ETH": MarketInfo(spread_bps=1.0, tick=0.1, lot=0.01, min_sz=0.01, ct_val=1.0)}
        eng = BotEEngine(cfg=cfg, symbols=["ETH"])
        eng.pending["ETH"] = PendingOrder(
            coin="ETH", setup="S1", side="LONG", limit_px=100.0, sl_px=98.0, tp_px=102.0,
            atr_entry=0.5, contracts=1.0, qty_base=1.0, sl_pct=0.02, notional_usd=100.0,
            tick_sz=0.1, bars_left=3, signal_bar_ts=1796000400, score=5.0, seq=1,
        )
        # Barra siguiente toca 100.0 exacto y luego 99.95 (< 1 tick = 0.1 debajo) -> NO debe llenar
        evs1 = eng.on_bar_close(1796001000, {"ETH": (1796000700, 100.5, 100.8, 100.0, 100.4, 1000.0)}, mkt, allow_entries=False)
        self.assertEqual(len(evs1), 0)
        self.assertIn("ETH", eng.pending)

        evs2 = eng.on_bar_close(1796001300, {"ETH": (1796001000, 100.4, 100.6, 99.95, 100.3, 1000.0)}, mkt, allow_entries=False)
        self.assertEqual(len(evs2), 0)
        self.assertIn("ETH", eng.pending)

        # Barra 3 cruza >= 1 tick (low <= 99.9) -> LLENA al límite 100.0
        eng.pending["ETH"].bars_left = 2
        evs3 = eng.on_bar_close(1796001600, {"ETH": (1796001300, 100.3, 100.5, 99.90, 100.2, 1000.0)}, mkt, allow_entries=False)
        self.assertEqual(len(evs3), 1)
        self.assertEqual(evs3[0]["price"], 100.0)
        self.assertIn("ETH", eng.positions)

        # b) Haircut determinístico reproducible
        outcomes_a = []
        outcomes_b = []
        for s in range(1, 25):
            e1 = BotEEngine(cfg=BotEConfig(maker_fill_haircut=0.5, rng_seed=999), symbols=["ETH"])
            e2 = BotEEngine(cfg=BotEConfig(maker_fill_haircut=0.5, rng_seed=999), symbols=["ETH"])
            for ex in (e1, e2):
                ex.pending["ETH"] = PendingOrder("ETH", "S1", "LONG", 100.0, 98.0, 102.0, 0.5, 1.0, 1.0, 0.02, 100.0, 0.1, 2, 1796000400, 5.0, s)
            r1 = e1.on_bar_close(1796001000, {"ETH": (1796000700, 100.2, 100.3, 99.5, 100.0, 1000.0)}, mkt, allow_entries=False)
            r2 = e2.on_bar_close(1796001000, {"ETH": (1796000700, 100.2, 100.3, 99.5, 100.0, 1000.0)}, mkt, allow_entries=False)
            self.assertEqual(len(r1), len(r2))
            outcomes_a.append(len(r1))
            outcomes_b.append(len(r2))
        self.assertEqual(outcomes_a, outcomes_b)
        self.assertTrue(0 in outcomes_a and 1 in outcomes_a)

        # c) SL taker con slippage adverso debajo de SL
        eng_sl = BotEEngine(cfg=BotEConfig(), symbols=["ETH"])
        eng_sl.positions["ETH"] = PositionState("ETH", "S1", "LONG", 1.0, 1.0, 100.0, 0.02, 99.0, 102.0, 0.5, 1796000400, 1796000400, 2.0, 0.1)
        evs_sl = eng_sl.on_bar_close(1796001000, {"ETH": (1796000700, 99.5, 99.6, 98.5, 98.8, 1000.0)}, mkt, allow_entries=False)
        self.assertEqual(len(evs_sl), 1)
        self.assertLess(evs_sl[0]["price"], 99.0)
        self.assertEqual(evs_sl[0]["maker_or_taker"], "taker")

        # d) Time-stop tras s1_time_stop_bars = 6
        eng_ts = BotEEngine(cfg=BotEConfig(s1_time_stop_bars=6), symbols=["ETH"])
        eng_ts.positions["ETH"] = PositionState("ETH", "S1", "LONG", 1.0, 1.0, 100.0, 0.02, 95.0, 105.0, 0.5, 1796000400, 1796000400, 1.0, 0.1)
        ts_evs = []
        for k in range(1, 7):
            b_ts = 1796000400 + k * 300
            ev_k = eng_ts.on_bar_close(b_ts + 300, {"ETH": (b_ts, 100.0, 100.2, 99.8, 100.1, 1000.0)}, mkt, allow_entries=False)
            ts_evs.extend(ev_k)
        self.assertEqual(len(ts_evs), 1)
        self.assertEqual(ts_evs[0]["action"], "TIME-STOP TAKER")

    def test_04_cost_edge_gate_blocks_low_tp(self) -> None:
        """4. Compuerta de edge bloquea señales con tp_pct < 3x costo o RR neto < 1.25."""
        eng = BotEEngine(cfg=BotEConfig())
        self.assertFalse(eng._cost_gate_ok(tp_pct=0.0020, sl_pct=0.0010, spread_bps=2.0))
        self.assertFalse(eng._cost_gate_ok(tp_pct=0.0040, sl_pct=0.0035, spread_bps=2.0))
        self.assertTrue(eng._cost_gate_ok(tp_pct=0.0060, sl_pct=0.0025, spread_bps=2.0))

    def test_05_risk_and_drawdown_limits(self) -> None:
        """5. Límites: bruto<=0.65, pos<=0.22, max_open, max_same_dir, daily loss, 4 pérdidas, kill-switch."""
        from src.strategies.bot_e_scalper import PositionState

        eng = BotEEngine(cfg=BotEConfig(), symbols=["BTC", "ETH", "SOL", "BNB"])
        mkt = {c: MarketInfo(spread_bps=1.0, tick=0.01, lot=0.01, min_sz=0.01, ct_val=1.0) for c in ["BTC", "ETH", "SOL", "BNB"]}

        # Probar max_open=3 y max_same_dir=2 y gross <= 0.65 via _generate_candidates + on_bar_close mock
        cands = [
            {"coin": c, "setup": "S2", "side": "LONG", "limit_px": 100.0, "sl_px": 99.5, "tp_px": 101.0, "sl_pct": 0.005,
             "atr": 0.5, "tick": 0.01, "lot": 0.01, "min_sz": 0.01, "ct_val": 1.0, "spread_bps": 1.0, "bar_ts": 1796000400,
             "lo": 99.8, "hi": 100.2, "close": 100.0, "score": 10.0 - j, "telemetry": "test"}
            for j, c in enumerate(["BTC", "ETH", "SOL", "BNB"])
        ]
        # Hacer la última SHORT para probar max_same_dir=2 sobre LONGs y max_open=3 total
        cands[2]["side"] = "SHORT"
        cands[2]["tp_px"] = 99.0
        cands[2]["sl_px"] = 100.5
        eng._generate_candidates = lambda now_i, m: (cands, {})  # type: ignore[method-assign]
        eng.on_bar_close(1796000700, {"BTC": (1796000400, 100, 100, 100, 100, 10)}, mkt, allow_entries=True)

        self.assertLessEqual(len(eng.pending), 3)
        long_n = sum(1 for po in eng.pending.values() if po.side == "LONG")
        self.assertLessEqual(long_n, 2)
        for po in eng.pending.values():
            self.assertLessEqual(po.notional_usd, 0.22 * 1000.0 + 1e-6)
        self.assertLessEqual(sum(po.notional_usd for po in eng.pending.values()), 0.65 * 1000.0 + 1e-6)

        # Daily loss limit -1.5%
        eng_d = BotEEngine(cfg=BotEConfig())
        eng_d._update_account_guards(1796000400, 1000.0)
        eng_d._update_account_guards(1796000700, 984.0)  # -1.6% <= -1.5%
        self.assertTrue(eng_d.daily_halted)
        # Al cambiar de día UTC se desbloquea
        eng_d._update_account_guards(1796000400 + 86400, 984.0)
        self.assertFalse(eng_d.daily_halted)

        # 4 pérdidas consecutivas -> pausa 60 min
        eng_c = BotEEngine(cfg=BotEConfig())
        for k in range(4):
            eng_c.positions["BTC"] = PositionState("BTC", "S1", "LONG", 1.0, 1.0, 100.0, 0.02, 99.0, 102.0, 0.5, 1000, 1000, 1.0, 0.1)
            eng_c._emit_close(eng_c.positions["BTC"], 99.0, 98.9, 100.0, 1796001000 + k * 600, "STOP-LOSS TAKER", "taker", 0.0005, 1.5, "")
            del eng_c.positions["BTC"]
        self.assertGreater(eng_c.consec_pause_until, 1796001000 + 3 * 600)

        # Kill-switch -5% 24h -> pausa 24h y escala 0.5x hasta recuperar pico
        eng_k = BotEEngine(cfg=BotEConfig())
        eng_k._update_account_guards(1796000400, 1000.0)
        eng_k._update_account_guards(1796000700, 945.0)
        self.assertGreaterEqual(eng_k.kill_pause_until, 1796000700 + 86400)
        self.assertEqual(eng_k.kill_reentry_scale, 0.5)
        eng_k._update_account_guards(1796000700 + 86500, 1005.0)
        self.assertEqual(eng_k.kill_reentry_scale, 1.0)

    def test_06_lot_rounding_and_min_notional_discard(self) -> None:
        """6. Redondeo exacto a lotSz y descarte cuando nocional mínimo > 0.22 * equity."""
        cts, qty = round_contracts_down(98.0, px=100.0, ct_val=1.0, lot_sz=0.3, min_sz=0.3)
        self.assertAlmostEqual(cts, 0.9, places=6)
        self.assertAlmostEqual(qty, 0.9, places=6)
        self.assertEqual(round_contracts_down(20.0, px=100.0, ct_val=1.0, lot_sz=0.5, min_sz=0.5), (0.0, 0.0))

        self.assertFalse(symbol_tradeable(min_sz=1.0, ct_val=1.0, px=250.0, equity=1000.0, max_pos_weight=0.22))
        self.assertTrue(symbol_tradeable(min_sz=0.01, ct_val=0.01, px=50000.0, equity=1000.0, max_pos_weight=0.22))

    def test_07_sha256_chain_bot_e_and_tamper_detection(self) -> None:
        """7. Cadena SHA-256 propia JBZ-E-*: firma, anexo, verificación y detección de manipulación."""
        tr1 = {
            "bot_id": "bot_e", "bot_code": "BOT E", "time_utc": "2026-12-10 12:00 UTC",
            "instrument": "ETH-USDT-SWAP", "side_type": "LONG", "units": 1.0,
            "price": 100.0, "bar_low": 99.5, "bar_high": 100.5,
            "notional_usd": 100.0, "fee_usd": 0.02, "realized_pnl_usd": None,
            "realized_pnl_pct": None, "sl_price": 99.0, "tp_price": 101.5,
        }
        tr2 = {
            "bot_id": "bot_e", "bot_code": "BOT E", "time_utc": "2026-12-10 12:15 UTC",
            "instrument": "ETH-USDT-SWAP", "side_type": "CLOSE", "units": 1.0,
            "price": 101.5, "bar_low": 100.2, "bar_high": 101.8,
            "notional_usd": 101.5, "fee_usd": 0.02, "realized_pnl_usd": 1.46,
            "realized_pnl_pct": 1.46,
        }
        chain, root = sign_orders_sha256_chain([tr1], GENESIS_HASH_E)
        self.assertTrue(chain[0]["tx_id"].startswith("JBZ-E-"))
        chain, root = append_orders_sha256_chain(chain, [tr2], GENESIS_HASH_E)
        self.assertEqual(chain[1]["tx_id"], "JBZ-E-0002")
        ok, _, _, errs = verify_orders_sha256_chain(chain, GENESIS_HASH_E, root)
        self.assertTrue(ok, msg=str(errs))

        tampered_px = [dict(x) for x in chain]
        tampered_px[0]["price"] = 100.2
        self.assertFalse(verify_orders_sha256_chain(tampered_px, GENESIS_HASH_E, root)[0])

        tampered_pnl = [dict(x) for x in chain]
        tampered_pnl[1]["realized_pnl_usd"] = 999.0
        self.assertFalse(verify_orders_sha256_chain(tampered_pnl, GENESIS_HASH_E, root)[0])

    def test_08_persistence_roundtrip_and_restart_open_position(self) -> None:
        """8. Ida y vuelta en bot_e_state.json preservando posición abierta y cadena SHA-256 tras reinicio."""
        from src.strategies.bot_e_scalper import PositionState

        fake = _FakeBotEOkxClient()
        t_now = [float(fake.bars["BTC"][-1][0] + 400)]

        with tempfile.TemporaryDirectory() as tmp:
            p = pathlib.Path(tmp)
            r1 = BotERunner(p, cfg=BotEConfig(), client=fake, clock=lambda: t_now[0], rss_fn=lambda: 150.0, start_thread=False)
            r1.step_once()
            # Abrir posición sintética y registrarla en cadena
            with r1._lock:
                px_e = fake.ticks["ETH"]["last"]
                ev_op = r1.engine._emit_open(
                    "ETH", "S1", "LONG", 1.0, 0.1, px_e, px_e * 0.99, px_e * 1.01,
                    px_e * 0.99, px_e * 1.02, 0.5, t_now[0], fake.bars["ETH"][-1][0],
                    1.0, 0.01, "maker", 0.0002, 0.0, "test_open", True,
                )
                r1._append_chain_events_locked([ev_op])
                root_saved = r1.chain_root
            r1.stop()
            self.assertTrue((p / "bot_e_state.json").exists())

            r2 = BotERunner(p, cfg=BotEConfig(), client=fake, clock=lambda: t_now[0] + 5.0, rss_fn=lambda: 150.0, start_thread=False)
            self.assertIn("ETH", r2.engine.positions)
            self.assertEqual(r2.chain_root, root_saved)
            self.assertEqual(r2.engine.positions["ETH"].entry_px, r1.engine.positions["ETH"].entry_px)
            snap = r2.step_once()
            self.assertEqual(len(snap["open_positions"]), 1)

            # Corrupt state triggers quarantine
            (p / "bot_e_state.json").write_text("{corrupt", encoding="utf-8")
            r3 = BotERunner(p, cfg=BotEConfig(), client=fake, clock=lambda: t_now[0] + 10.0, rss_fn=lambda: 150.0, start_thread=False)
            self.assertEqual(len(list(p.glob("bot_e_state.corrupt.*.json"))), 1)
            self.assertEqual(len(r3.engine.positions), 0)

    def test_09_memory_20k_bars_12_symbols_under_10mb(self) -> None:
        """9. Memoria con tracemalloc: 20,000 barras × 12 símbolos crecen < 10 MB y mantienen deques acotados."""
        coins = ["BTC", "ETH", "SOL", "BNB", "XRP", "ADA", "AVAX", "LINK", "DOGE", "DOT", "LTC", "SUI"]
        eng = BotEEngine(cfg=BotEConfig(max_symbols=12), symbols=coins)
        mkt = {c: MarketInfo(spread_bps=1.0, tick=0.01, lot=0.01, min_sz=0.01, ct_val=1.0) for c in coins}

        t0 = 1796000400
        px = np.array([50000.0, 2500.0, 150.0, 600.0, 1.5, 0.8, 35.0, 20.0, 0.25, 8.0, 90.0, 3.0], dtype=np.float64)
        rng = np.random.default_rng(11)

        def _feed(start_i: int, end_i: int) -> None:
            for i in range(start_i, end_i):
                rets = rng.normal(0.0, 0.0022, size=12)
                nxt = px * (1.0 + rets)
                bars = {}
                for j, c in enumerate(coins):
                    o_v = float(px[j])
                    c_v = float(nxt[j])
                    hi_v = max(o_v, c_v) * 1.002
                    lo_v = min(o_v, c_v) * 0.998
                    bars[c] = (t0 + i * 300, o_v, hi_v, lo_v, c_v, float(rng.uniform(1000.0, 5000.0)))
                    px[j] = nxt[j]
                eng.on_bar_close(t0 + (i + 1) * 300, bars, mkt, allow_entries=True)

        _feed(0, 500)
        tracemalloc.start()
        snap0 = tracemalloc.take_snapshot()
        _feed(500, 20500)
        snap1 = tracemalloc.take_snapshot()
        _, peak_bytes = tracemalloc.get_traced_memory()
        tracemalloc.stop()

        diff_bytes = sum(stat.size_diff for stat in snap1.compare_to(snap0, "lineno"))
        growth_mb = max(0.0, diff_bytes) / (1024.0 * 1024.0)
        peak_mb = peak_bytes / (1024.0 * 1024.0)
        self.assertLess(growth_mb, 10.0, msg=f"Crecimiento memoria BOT E excede 10 MB: {growth_mb:.2f} MB")
        self.assertLess(peak_mb, 10.0, msg=f"Pico tracemalloc BOT E excede 10 MB: {peak_mb:.2f} MB")
        self.assertLessEqual(len(eng.closed_trades), eng.cfg.max_closed_trades)
        self.assertLessEqual(len(eng.eq_curve_eq), 288)

    def test_10_isolation_from_bot_state_ledger(self) -> None:
        """10. Aislamiento total: BOT E no toca ni modifica bot_state_ledger.json ni sus claves."""
        fake = _FakeBotEOkxClient()
        t_now = [float(fake.bars["BTC"][-1][0] + 610)]
        ledger_dummy = {
            "schema_version": "v4_hybrid_3tier",
            "portfolios": {
                "bot_a": {"cash_usd": 1000.0},
                "bot_b": {"cash_usd": 1000.0},
                "bot_c": {"realized_cash_c": 1000.0},
                "bot_d": {"cash_usd": 1000.0},
            },
        }
        with tempfile.TemporaryDirectory() as tmp:
            p = pathlib.Path(tmp)
            ledger_fp = p / "bot_state_ledger.json"
            ledger_fp.write_text(json.dumps(ledger_dummy), encoding="utf-8")
            sha_before = hashlib.sha256(ledger_fp.read_bytes()).hexdigest()

            runner = BotERunner(p, cfg=BotEConfig(), client=fake, clock=lambda: t_now[0], rss_fn=lambda: 150.0, start_thread=False)
            runner.step_once()
            # Avanzar varias velas nuevas y ejecutar pasos
            for step_k in range(1, 5):
                next_ts = fake.bars["BTC"][-1][0] + 300
                t_now[0] = float(next_ts + 310)
                for c in fake.symbols:
                    prev_r = fake.bars[c][-1]
                    c_new = prev_r[4] * (1.0 + 0.001 * (-1 if step_k % 2 else 1))
                    fake.bars[c].append((next_ts, prev_r[4], max(prev_r[4], c_new) * 1.001, min(prev_r[4], c_new) * 0.999, c_new, 2500.0))
                    fake.ticks[c]["last"] = c_new
                runner.step_once()
            runner.stop()

            self.assertTrue((p / "bot_e_state.json").exists())
            sha_after = hashlib.sha256(ledger_fp.read_bytes()).hexdigest()
            self.assertEqual(sha_before, sha_after)
            self.assertEqual(set(json.loads(ledger_fp.read_text(encoding="utf-8"))["portfolios"].keys()), {"bot_a", "bot_b", "bot_c", "bot_d"})

    def test_11_subprocess_no_heavy_ml_or_pandas_imports(self) -> None:
        """11. Extra: importar bot_e_scalper en proceso limpio no carga pandas, sklearn ni arch."""
        code = (
            "import sys; import src.strategies.bot_e_scalper; "
            "print(','.join(m for m in ('pandas','sklearn','arch') if m in sys.modules))"
        )
        res = subprocess.run([sys.executable, "-c", code], cwd=str(ROOT_DIR), capture_output=True, text=True, check=True)
        self.assertEqual(res.stdout.strip(), "")

    def test_12_main_http_bot_e_default_off_and_enabled_snapshot(self) -> None:
        """12. Extra: main.py conserva bots_active=4, BOT E off por defecto, y /api/bot_e responde JSON válido."""
        import main as bot_main

        with tempfile.TemporaryDirectory() as tmp:
            p = pathlib.Path(tmp)
            httpd = bot_main.start_suite_http_server(p, host="127.0.0.1", port=0)
            port = httpd.server_address[1]
            try:
                with urllib.request.urlopen(f"http://127.0.0.1:{port}/health", timeout=5) as r_h:
                    h = json.loads(r_h.read().decode("utf-8"))
                self.assertEqual(h["bots_active"], 4)
                self.assertFalse(h["bot_e"]["enabled"])

                with urllib.request.urlopen(f"http://127.0.0.1:{port}/api/bot_e", timeout=5) as r_e:
                    be_off = json.loads(r_e.read().decode("utf-8"))
                self.assertEqual(be_off, {"enabled": False, "status": "disabled"})

                class _FakeRunner:
                    def get_snapshot(self):
                        return {"enabled": True, "last_poll_age_s": 1.2, "open_positions": [{"coin": "BTC"}], "equity_usd": 1004.5, "rss_mb": 199.0}

                with bot_main._BOT_E_LOCK:
                    bot_main._BOT_E_RUNNER = _FakeRunner()
                with urllib.request.urlopen(f"http://127.0.0.1:{port}/health", timeout=5) as r_h2:
                    h2 = json.loads(r_h2.read().decode("utf-8"))
                self.assertEqual(h2["bots_active"], 4)
                self.assertTrue(h2["bot_e"]["enabled"])
                self.assertEqual(h2["bot_e"]["open_positions"], 1)
                self.assertEqual(h2["bot_e"]["equity_usd"], 1004.5)

                with urllib.request.urlopen(f"http://127.0.0.1:{port}/api/bot_e", timeout=5) as r_e2:
                    be_on = json.loads(r_e2.read().decode("utf-8"))
                self.assertTrue(be_on["enabled"])
                self.assertEqual(be_on["equity_usd"], 1004.5)
            finally:
                with bot_main._BOT_E_LOCK:
                    bot_main._BOT_E_RUNNER = None
                httpd.shutdown()
                httpd.server_close()

    def test_13_sync_bot_e_state_from_remote(self) -> None:
        """13. Sincronización remota BOT E: adopta remoto mayor, rechaza manipulado y preserva local mayor."""

        def _make_state(n_orders: int, updated_utc: str, tamper: bool = False) -> bytes:
            raw_trades = [
                {
                    "bot_id": "bot_e",
                    "bot_code": "BOT E",
                    "time_utc": f"2026-12-10 12:{k:02d} UTC",
                    "instrument": "BTC-USDT-SWAP",
                    "side_type": "LONG",
                    "units": 0.01,
                    "price": 50000.0 + k,
                    "bar_low": 49990.0,
                    "bar_high": 50020.0,
                    "notional_usd": 500.0,
                    "fee_usd": 0.10,
                    "realized_pnl_usd": None,
                    "realized_pnl_pct": None,
                }
                for k in range(n_orders)
            ]
            signed, root = sign_orders_sha256_chain(raw_trades, GENESIS_HASH_E)
            if tamper and signed:
                signed[0]["price"] = 99999.0
            payload = {
                "schema": "bot_e_v1",
                "genesis_sha256": GENESIS_HASH_E,
                "anchor_sha256": GENESIS_HASH_E,
                "chain_root_sha256": root,
                "cumulative_certified_orders": n_orders,
                "certified_orders": signed,
                "engine": BotEEngine(cfg=BotEConfig()).to_state(),
                "universe": ["BTC", "ETH"],
                "last_bar_ts": {},
                "updated_utc": updated_utc,
            }
            return json.dumps(payload, separators=(",", ":"), allow_nan=False).encode("utf-8")

        class _MockResp:
            def __init__(self, body_bytes: bytes, gz: bool = True) -> None:
                self._data = gzip.compress(body_bytes) if gz else body_bytes
                self.headers = {"Content-Encoding": "gzip"} if gz else {}

            def read(self, n: int = -1) -> bytes:
                return self._data[:n] if n >= 0 else self._data

            def __enter__(self):
                return self

            def __exit__(self, *args):
                return False

        with tempfile.TemporaryDirectory() as tmp:
            p = pathlib.Path(tmp)
            local_bytes = _make_state(2, "2026-12-12T10:00:00Z")
            (p / "bot_e_state.json").write_bytes(local_bytes)

            # (a) Remoto válido con más órdenes -> se adopta
            rem_more = _make_state(4, "2026-12-12T11:00:00Z")
            with patch("urllib.request.urlopen", return_value=_MockResp(rem_more, gz=True)):
                self.assertTrue(sync_bot_e_state_from_remote(p, "https://example.onrender.com"))
            adopted = json.loads((p / "bot_e_state.json").read_text(encoding="utf-8"))
            self.assertEqual(adopted["cumulative_certified_orders"], 4)

            # (b) Remoto manipulado -> se rechaza y no cambia local
            rem_bad = _make_state(6, "2026-12-12T12:00:00Z", tamper=True)
            with patch("urllib.request.urlopen", return_value=_MockResp(rem_bad, gz=True)):
                self.assertFalse(sync_bot_e_state_from_remote(p, "https://example.onrender.com"))
            still_4 = json.loads((p / "bot_e_state.json").read_text(encoding="utf-8"))
            self.assertEqual(still_4["cumulative_certified_orders"], 4)

            # (c) Remoto con menos órdenes -> conserva local
            rem_less = _make_state(1, "2026-12-12T09:00:00Z")
            with patch("urllib.request.urlopen", return_value=_MockResp(rem_less, gz=False)):
                self.assertFalse(sync_bot_e_state_from_remote(p, "https://example.onrender.com"))
            still_4_b = json.loads((p / "bot_e_state.json").read_text(encoding="utf-8"))
            self.assertEqual(still_4_b["cumulative_certified_orders"], 4)

    def test_14_http_api_bot_e_state_404_and_200(self) -> None:
        """14. Endpoint GET /api/bot_e_state devuelve 404 sin archivo y 200 al existir estado."""
        import main as bot_main

        with tempfile.TemporaryDirectory() as tmp:
            p = pathlib.Path(tmp)
            httpd = bot_main.start_suite_http_server(p, host="127.0.0.1", port=0)
            port = httpd.server_address[1]
            try:
                with self.assertRaises(urllib.error.HTTPError) as ctx:
                    urllib.request.urlopen(f"http://127.0.0.1:{port}/api/bot_e_state", timeout=5)
                self.assertEqual(ctx.exception.code, 404)
                body_404 = json.loads(ctx.exception.read().decode("utf-8"))
                self.assertEqual(body_404, {"status": "not_found"})

                state_obj = {"schema": "bot_e_v1", "cumulative_certified_orders": 0, "certified_orders": []}
                (p / "bot_e_state.json").write_text(json.dumps(state_obj), encoding="utf-8")
                with urllib.request.urlopen(f"http://127.0.0.1:{port}/api/bot_e_state", timeout=5) as resp:
                    self.assertEqual(resp.status, 200)
                    got = json.loads(resp.read().decode("utf-8"))
                self.assertEqual(got["schema"], "bot_e_v1")
            finally:
                httpd.shutdown()
                httpd.server_close()

    def test_15_select_universe_allowlist_excludes_non_crypto(self) -> None:
        """15. _select_universe excluye símbolos fuera de allowlist (p. ej. NVDA) aunque tengan mayor turnover."""
        fake = _FakeBotEOkxClient(symbols=("BTC", "ETH", "SOL", "NVDA"))
        fake.ticks["NVDA"]["turnover_24h_usd"] = 5_000_000_000.0
        fake.ticks["SOL"]["turnover_24h_usd"] = 100_000_000.0
        with tempfile.TemporaryDirectory() as tmp:
            runner = BotERunner(pathlib.Path(tmp), cfg=BotEConfig(), client=fake, start_thread=False)
            selected = runner._select_universe(fake.get_swap_tickers(), fake.get_instruments(), max_syms=12)
        self.assertIn("BTC", selected)
        self.assertIn("ETH", selected)
        self.assertIn("SOL", selected)
        self.assertNotIn("NVDA", selected)

    def test_16_bot_e_config_allowlist_requires_anchors(self) -> None:
        """16. BotEConfig exige que las anclas estén presentes en universe_allowlist cuando no está vacía."""
        with self.assertRaises(ValueError):
            BotEConfig(universe_allowlist=("SOL",))

    def test_17_subcent_price_formatting_and_chain_verification(self) -> None:
        """17. Formato sub-centavo (PEPE ~4e-6) preserva 6 cifras significativas sin romper precios >= 0.01."""
        self.assertEqual(fmt_px_e(4.123456e-6), 4.12346e-06)
        self.assertEqual(fmt_px_dec(4.123456e-6), 4.12346e-06)
        self.assertEqual(fmt_px_dec(0.25), 0.25)
        self.assertEqual(fmt_px_dec(1.23456), 1.2346)
        self.assertEqual(fmt_px_dec(60340.123), 60340.12)
        self.assertEqual(fmt_px_dec(0.0), 0.0)

        tr = {
            "bot_id": "bot_e",
            "bot_code": "BOT E",
            "time_utc": "2026-12-10 12:00 UTC",
            "instrument": "PEPE-USDT-SWAP",
            "side_type": "LONG",
            "units": 5_000_000.0,
            "price": 4.1e-6,
            "bar_low": 4.0e-6,
            "bar_high": 4.2e-6,
            "notional_usd": 20.5,
            "fee_usd": 0.0041,
            "realized_pnl_usd": None,
            "realized_pnl_pct": None,
        }
        signed, root = sign_orders_sha256_chain([tr], GENESIS_HASH_E)
        self.assertGreater(signed[0]["price"], 0.0)
        ok, _, _, errs = verify_orders_sha256_chain(signed, GENESIS_HASH_E, root)
        self.assertTrue(ok, msg=str(errs))

    def test_18_engine_subcent_pepe_open_close_pnl(self) -> None:
        """18. Engine abre y cierra posición sintética PEPE (~4e-6, tick=1e-9, ct_val=1e7) con PnL% realista."""
        eng = BotEEngine(cfg=BotEConfig())
        px_in = 4.0e-6
        px_out = 4.08e-6
        cts, qty = round_contracts_down(200.0, px=px_in, ct_val=1e7, lot_sz=0.1, min_sz=0.1)
        self.assertGreater(cts, 0.0)
        ev_open = eng._emit_open(
            coin="PEPE",
            setup="S2",
            side="LONG",
            contracts=cts,
            qty_base=qty,
            px_exec=px_in,
            b_lo=3.98e-6,
            b_hi=4.05e-6,
            sl_px=3.95e-6,
            tp_px=4.12e-6,
            atr_entry=3.0e-8,
            now_ts=1796000400.0,
            bar_open_ts=1796000100,
            spread_bps=0.5,
            tick_sz=1e-9,
            maker_or_taker="MAKER",
            fee_rate=eng.cfg.fee_maker,
            slippage_bps=0.0,
            telemetry="test_pepe_open",
            filled_this_bar=False,
        )
        pos = eng.positions["PEPE"]
        self.assertGreater(pos.entry_px, 0.0)
        self.assertGreater(ev_open["price"], 0.0)

        ev_close = eng._emit_close(
            pos=pos,
            px_exec=px_out,
            b_lo=4.00e-6,
            b_hi=4.10e-6,
            now_ts=1796000700.0,
            action_lbl="TAKE-PROFIT S2 TEST",
            maker_or_taker="MAKER",
            fee_rate=eng.cfg.fee_maker,
            slippage_bps=0.0,
            telemetry="test_pepe_close",
        )
        del eng.positions["PEPE"]
        self.assertGreater(ev_close["price"], 0.0)
        self.assertLess(abs(eng.closed_trades[-1]["realized_pnl_pct"]), 50.0)
        self.assertGreater(eng.closed_trades[-1]["realized_pnl_usd"], 0.0)


if __name__ == "__main__":
    unittest.main(verbosity=2)
