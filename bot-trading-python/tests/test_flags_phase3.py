"""Tests unitarios de Fase 3: regresión bit-a-bit con flags OFF y cobertura S1–S7 con flags ON."""
from datetime import datetime, timezone
import json
import pathlib
import sys
import tempfile
import unittest
from unittest.mock import patch

import numpy as np
import pandas as pd

ROOT_DIR = pathlib.Path(__file__).resolve().parent.parent
if str(ROOT_DIR) not in sys.path:
    sys.path.insert(0, str(ROOT_DIR))

import main as bot_main
from src.strategies.quant_bots_rules import (
    BotAConfig,
    BotBConfig,
    BotCConfig,
    BotDConfig,
    RiskGatekeeperConfig,
    apply_adverse_slippage,
    evaluate_risk_gatekeeper,
    fit_supervised_3class_ensemble,
    init_bot_a_state,
    predict_supervised_3class_ensemble,
    step_bot_a_microtrading,
    step_realtime_futures_protections,
    step_realtime_spot_protections,
    verify_orders_sha256_chain,
)
from tests._replay_harness import build_synthetic_market_inputs, current_library_versions, fingerprint, run_synthetic_replay


BASELINE_FIXTURE = ROOT_DIR / "tests" / "fixtures" / "replay_fingerprint_baseline.json"


class TestPhase3Flags(unittest.TestCase):
    def test_phase3_defaults_match_baseline_fingerprint(self) -> None:
        """Regresión: con todos los flags de Fase 3 explícitamente en default, el replay es idéntico bit a bit."""
        expected = json.loads(BASELINE_FIXTURE.read_text(encoding="utf-8"))
        default_cfgs = {
            "bot_a": BotAConfig(),
            "bot_b": BotBConfig(),
            "bot_c": BotCConfig(),
            "bot_d": BotDConfig(),
            "gatekeeper": RiskGatekeeperConfig(),
        }
        with tempfile.TemporaryDirectory() as tmp_dir:
            res = run_synthetic_replay(pathlib.Path(tmp_dir), bot_configs=default_cfgs)
        same_env = (
            sys.platform == expected.get("platform", "win32")
            and current_library_versions() == expected.get("library_versions")
        )
        if same_env:
            self.assertEqual(fingerprint(res["run0"], exclude_bots=("bot_b", "bot_d")), expected["run0_ac"])
            self.assertEqual(fingerprint(res["run1"], exclude_bots=("bot_b", "bot_d")), expected["run1_ac"])
            self.assertEqual(fingerprint(res["run0"]), expected["run0"])
            self.assertEqual(fingerprint(res["run1"]), expected["run1"])
        else:
            with tempfile.TemporaryDirectory() as tmp_dir2:
                res2 = run_synthetic_replay(pathlib.Path(tmp_dir2), bot_configs=default_cfgs)
            self.assertEqual(
                fingerprint(res["run0"], exclude_bots=("bot_b", "bot_d")),
                fingerprint(res2["run0"], exclude_bots=("bot_b", "bot_d")),
            )
            self.assertEqual(
                fingerprint(res["run1"], exclude_bots=("bot_b", "bot_d")),
                fingerprint(res2["run1"], exclude_bots=("bot_b", "bot_d")),
            )
            self.assertEqual(fingerprint(res["run0"]), fingerprint(res2["run0"]))
            self.assertEqual(fingerprint(res["run1"]), fingerprint(res2["run1"]))
            for run_res in (res["run0"], res["run1"]):
                lc = run_res["ledger_chain"]
                ok, _, _, errs = verify_orders_sha256_chain(
                    run_res["certified_orders_chrono"],
                    lc["anchor_sha256"],
                    lc["chain_root_sha256"],
                )
                self.assertTrue(ok, msg=f"Errores cadena SHA-256: {errs}")
                self.assertEqual(set(run_res["portfolios_state"].keys()), {"bot_a", "bot_b", "bot_c", "bot_d"})
                for bk in ("bot_a", "bot_b", "bot_c", "bot_d"):
                    eq = run_res["portfolios_state"][bk]["eq_curve"]
                    self.assertTrue(len(eq) > 0 and all(float(v) > 0.0 for v in eq))

    def test_s1_gatekeeper_net_rr_veto_and_approval(self) -> None:
        """S1: evaluate_risk_gatekeeper evalúa RR neto tras costos solo cuando use_net_rr=True."""
        eq_curve = [1000.0, 1002.0]
        # Caso del piso de BOT A: sl=0.85%, tp=1.8*0.85%=1.53%, fee=0.12%/lado -> RR neto ~1.1835 (< 1.30)
        off_res = evaluate_risk_gatekeeper(
            eq_curve, 1000.0, 0.1, 0.68, rr_ratio=1.80,
            cfg=RiskGatekeeperConfig(use_net_rr=False),
            tp_pct=0.0153, sl_pct=0.0085, fee_rate=0.0012, slippage_bps=0.0,
        )
        self.assertTrue(off_res["approved"])

        on_veto = evaluate_risk_gatekeeper(
            eq_curve, 1000.0, 0.1, 0.68, rr_ratio=1.80,
            cfg=RiskGatekeeperConfig(use_net_rr=True, net_rr_min=1.30),
            tp_pct=0.0153, sl_pct=0.0085, fee_rate=0.0012, slippage_bps=0.0,
        )
        self.assertFalse(on_veto["approved"])
        self.assertEqual(on_veto["veto_code"], "RR_BELOW_MINIMUM")

        on_pass = evaluate_risk_gatekeeper(
            eq_curve, 1000.0, 0.1, 0.68, rr_ratio=1.80,
            cfg=RiskGatekeeperConfig(use_net_rr=True, net_rr_min=1.30),
            tp_pct=0.045, sl_pct=0.025, fee_rate=0.0012, slippage_bps=0.0,
        )
        self.assertTrue(on_pass["approved"])

    def test_s2_rank_candidates_bot_a(self) -> None:
        """S2 (BOT A): rank_candidates=True abre el candidato con mayor score vrel*roc10/atr_pct."""
        coins = ["BTC", "ETH"]
        ts = pd.Timestamp("2026-12-10 12:15")

        def _run_a_once(rank_on: bool) -> str:
            st = init_bot_a_state(coins, base_cap=1000.0)
            st["bar_step_a"] = 5
            step_bot_a_microtrading(
                state=st,
                ts=ts,
                coins=coins,
                bar_open_prev={"BTC": 99.0, "ETH": 99.0},
                bar_close_prev={"BTC": 100.0, "ETH": 100.0},
                bar_close_cur={"BTC": 100.2, "ETH": 100.2},
                bar_low_cur={"BTC": 99.8, "ETH": 99.8},
                bar_high_cur={"BTC": 100.5, "ETH": 100.5},
                atr_prev={"BTC": 0.6, "ETH": 0.45},
                ema9_prev={"BTC": 99.0, "ETH": 99.0},
                ema21_prev={"BTC": 98.0, "ETH": 98.0},
                ema21_1h_prev={"BTC": 99.0, "ETH": 99.0},
                ema55_1h_prev={"BTC": 97.0, "ETH": 97.0},
                roc10_prev={"BTC": 0.5, "ETH": 3.0},
                mh_prev={"BTC": 0.2, "ETH": 0.2},
                mh_prev2={"BTC": 0.1, "ETH": 0.1},
                pb_prev={"BTC": 0.70, "ETH": 0.70},
                pb_prev2={"BTC": 0.60, "ETH": 0.60},
                rsi_prev={"BTC": 58.0, "ETH": 58.0},
                vrel_prev={"BTC": 1.15, "ETH": 2.40},
                breadth_1h=0.75,
                cfg=BotAConfig(max_open_positions=1, rank_candidates=rank_on),
                adx_1h_prev={"BTC": 25.0, "ETH": 25.0},
                obv_prev={"BTC": 0.10, "ETH": 0.20},
                ema200_dist_prev={"BTC": 0.05, "ETH": 0.05},
                regime_code="TENDENCIA_ALCISTA",
            )
            opened = [tr["coin"] for tr in st["trades"] if tr["side_type"] == "BUY"]
            self.assertEqual(len(opened), 1)
            return opened[0]

        self.assertEqual(_run_a_once(False), "BTC")
        self.assertEqual(_run_a_once(True), "ETH")

    def test_s2_rank_candidates_bot_d(self) -> None:
        """S2 (BOT D): rank_candidates=True prioriza mayor (p_up - p_dn)*(1+20*pred_ret) cuando cupo solo alcanza 1."""
        coins = ["BTC", "SOL", "ADA"]
        idx = pd.date_range("2026-12-01 00:00", periods=5, freq="4h")
        df_px = pd.DataFrame({c: [100.0] * 5 for c in coins}, index=idx)
        df_hi = df_px * 1.01
        df_lo = df_px * 0.99
        df_zero = pd.DataFrame({c: [0.0] * 5 for c in coins}, index=idx)
        df_atr = pd.DataFrame({c: [1.0] * 5 for c in coins}, index=idx)
        df_vrel = pd.DataFrame({c: [1.30] * 5 for c in coins}, index=idx)
        df_obv = pd.DataFrame({c: [0.20] * 5 for c in coins}, index=idx)
        df_brel = pd.DataFrame({c: [0.01] * 5 for c in coins}, index=idx)
        df_e9 = pd.DataFrame({c: [99.0] * 5 for c in coins}, index=idx)
        df_e21 = pd.DataFrame({c: [98.0] * 5 for c in coins}, index=idx)
        df_e55 = pd.DataFrame({c: [97.0] * 5 for c in coins}, index=idx)
        df_pb = pd.DataFrame({c: [0.60] * 5 for c in coins}, index=idx)
        df_mh = pd.DataFrame({c: [0.20] * 5 for c in coins}, index=idx)
        df_open = pd.DataFrame({c: [98.0] * 5 for c in coins}, index=idx)
        reg_s = pd.Series(["TENDENCIA_ALCISTA"] * 5, index=idx)

        fake_pred = {
            "prob_bull": np.array([0.48, 0.72, 0.30]),
            "prob_flat": np.array([0.32, 0.18, 0.50]),
            "prob_bear": np.array([0.20, 0.10, 0.20]),
            "pred_net_ret": np.array([0.002, 0.025, 0.000]),
        }

        def _run_d_once(rank_on: bool) -> str:
            pf_d = {
                "cash_usd": 310.0,
                "fees_cum": 0.0,
                "units": {"BTC": 0.0, "SOL": 0.0, "ADA": 6.9},  # ~69% invertido -> queda solo ~6% (<2x min_order)
                "entry": {"BTC": 0.0, "SOL": 0.0, "ADA": 100.0},
                "entry_fee": {"BTC": 0.0, "SOL": 0.0, "ADA": 0.0},
                "partial_taken": {"BTC": False, "SOL": False, "ADA": False},
                "peak": {"BTC": 0.0, "SOL": 0.0, "ADA": 100.0},
                "bars_held": {"BTC": 0, "SOL": 0, "ADA": 0},
                "sl": {"BTC": 0.0, "SOL": 0.0, "ADA": 10.0},
                "tp": {"BTC": 0.0, "SOL": 0.0, "ADA": 500.0},
                "dates": [idx[2].strftime("%Y-%m-%d %H:%M")],
                "eq_curve": [1000.0],
                "rets": [],
                "trades": [],
                "veto_count": 0,
            }
            with patch.object(bot_main, "predict_supervised_3class_ensemble", return_value=fake_pred):
                em, _ = bot_main._step_bot_d_closed_bar(
                    pf_d, 3, coins, df_open, df_px, df_lo, df_hi,
                    df_e9, df_e21, df_e55, df_pb, df_zero,
                    df_zero, df_zero, df_mh, df_zero, df_zero, df_atr, df_vrel,
                    ensemble_bundle={}, obv_4h=df_obv, ema200_dist_4h=df_zero,
                    range_pos_4h=df_zero, btc_rel_4h=df_brel, rsi_accel_4h=df_zero,
                    regime_series_4h=reg_s, regime_probs={"TENDENCIA_ALCISTA": 0.9},
                    cfg_d=BotDConfig(rank_candidates=rank_on),
                )
            buys = [tr["coin"] for tr in em if tr["side_type"] == "BUY"]
            self.assertEqual(len(buys), 1)
            return buys[0]

        self.assertEqual(_run_d_once(False), "BTC")
        self.assertEqual(_run_d_once(True), "SOL")

    def test_s3_rt_use_eff_atr_parity(self) -> None:
        """S3: con rt_use_eff_atr=True, la protección en tiempo real usa eff_atr y min_leg_usd escalado."""
        def _mk_pf(units_btc: float) -> dict:
            return {
                "units": {"BTC": units_btc},
                "entry": {"BTC": 100.0},
                "entry_fee": {"BTC": 0.05},
                "partial_taken": {"BTC": False},
                "peak": {"BTC": 100.0},
                "sl": {"BTC": 99.15},
                "tp": {"BTC": 101.60},
                "sl_buf": {"BTC": 1.15},
                "cash_usd": 1940.0,
                "fees_cum": 0.0,
                "trades": [],
            }

        cfg_a = BotAConfig(rt_use_eff_atr=True)
        raw_atr = 0.20  # debajo del piso eff_atr = 100 * 0.0085 / 2.00 = 0.425
        eff_atr = max(raw_atr * 1.15, 100.0 * (0.0085 / cfg_a.sl_atr_mult))

        # Caso 1: live_px=100.40 alcanza parcial con raw_atr (100.35) pero no con eff_atr (100.74375)
        em_raw = step_realtime_spot_protections(
            _mk_pf(0.60), "bot_a", "BOT A", ["BTC"], {"BTC": 100.40}, {"BTC": 100.0}, {"BTC": 100.40},
            {"BTC": raw_atr}, {"BTC": 1.5}, "2026-12-10 14:25 UTC", "2026-12-10 14:25", cfg_a.fee_rate,
            trail_activate_atr=cfg_a.trail_activate_atr, trail_dist_atr=cfg_a.trail_dist_atr,
            trail_floor_mult=cfg_a.trail_floor_mult, partial_tp_atr=cfg_a.partial_tp_atr,
            partial_tp_frac=cfg_a.partial_tp_frac, min_leg_usd=None,
        )
        em_eff = step_realtime_spot_protections(
            _mk_pf(0.60), "bot_a", "BOT A", ["BTC"], {"BTC": 100.40}, {"BTC": 100.0}, {"BTC": 100.40},
            {"BTC": eff_atr}, {"BTC": 1.5}, "2026-12-10 14:25 UTC", "2026-12-10 14:25", cfg_a.fee_rate,
            trail_activate_atr=cfg_a.trail_activate_atr, trail_dist_atr=cfg_a.trail_dist_atr,
            trail_floor_mult=cfg_a.trail_floor_mult, partial_tp_atr=cfg_a.partial_tp_atr,
            partial_tp_frac=cfg_a.partial_tp_frac, min_leg_usd=24.0,
        )
        self.assertEqual(len(em_raw), 1)
        self.assertEqual(len(em_eff), 0)

        # Caso 2: 0.40 BTC @ 100.80 cruza objetivo eff_atr; piernas ~$18.1/$22.2 >= $12 pero < $24
        em_leg_12 = step_realtime_spot_protections(
            _mk_pf(0.40), "bot_a", "BOT A", ["BTC"], {"BTC": 100.80}, {"BTC": 100.0}, {"BTC": 100.80},
            {"BTC": eff_atr}, {"BTC": 1.5}, "2026-12-10 14:25 UTC", "2026-12-10 14:25", cfg_a.fee_rate,
            partial_tp_atr=cfg_a.partial_tp_atr, partial_tp_frac=cfg_a.partial_tp_frac, min_leg_usd=None,
        )
        em_leg_24 = step_realtime_spot_protections(
            _mk_pf(0.40), "bot_a", "BOT A", ["BTC"], {"BTC": 100.80}, {"BTC": 100.0}, {"BTC": 100.80},
            {"BTC": eff_atr}, {"BTC": 1.5}, "2026-12-10 14:25 UTC", "2026-12-10 14:25", cfg_a.fee_rate,
            partial_tp_atr=cfg_a.partial_tp_atr, partial_tp_frac=cfg_a.partial_tp_frac, min_leg_usd=24.0,
        )
        self.assertEqual(len(em_leg_12), 1)
        self.assertEqual(len(em_leg_24), 0)

    def test_s4_explicit_slippage_b_c_d(self) -> None:
        """S4: slippage_mode='spread_half_plus' aplica spread/2+1 bps adverso y preserva integridad OHLC."""
        self.assertAlmostEqual(apply_adverse_slippage(100.0, "BUY", spread_bps=4.0, extra_bps=1.0, mode="spread_half_plus"), 100.03, places=6)
        self.assertAlmostEqual(apply_adverse_slippage(100.0, "SELL", spread_bps=4.0, extra_bps=1.0, mode="spread_half_plus"), 99.97, places=6)
        self.assertEqual(apply_adverse_slippage(100.0, "BUY", spread_bps=4.0, extra_bps=1.0, mode="none"), 100.0)

        pf_rt_spot = {
            "units": {"BTC": 0.5}, "entry": {"BTC": 100.0}, "entry_fee": {"BTC": 0.05},
            "partial_taken": {"BTC": False}, "peak": {"BTC": 100.0}, "sl": {"BTC": 99.5},
            "tp": {"BTC": 105.0}, "cash_usd": 950.0, "fees_cum": 0.0, "trades": [],
        }
        em_s = step_realtime_spot_protections(
            pf_rt_spot, "bot_b", "BOT B", ["BTC"], {"BTC": 99.5}, {"BTC": 99.5}, {"BTC": 100.2},
            {"BTC": 1.0}, {"BTC": 1.2}, "2026-12-10 14:25 UTC", "2026-12-10 14:25", 0.0010,
            slippage_bps_map={"BTC": 20.0},
        )
        self.assertEqual(len(em_s), 1)
        self.assertLess(em_s[0]["price"], 99.5)
        self.assertEqual(em_s[0]["slippage_bps"], 20.0)
        self.assertLessEqual(em_s[0]["bar_low"], em_s[0]["price"])

        pf_rt_fut = {
            "units": {"BTC": -0.5}, "entry": {"BTC": 100.0}, "entry_fee": {"BTC": 0.025},
            "sl": {"BTC": 101.0}, "tp": {"BTC": 95.0}, "peak": {"BTC": 100.0},
            "realized_cash_c": 1000.0, "fees_cum": 0.0, "trades": [],
        }
        em_f = step_realtime_futures_protections(
            pf_rt_fut, ["BTC"], {"BTC": 101.0}, {"BTC": 100.0}, {"BTC": 101.0},
            {"BTC": 1.0}, {"BTC": 1.2}, "2026-12-10 14:25 UTC", "2026-12-10 14:25", 0.0005,
            slippage_bps_map={"BTC": 20.0},
        )
        self.assertEqual(len(em_f), 1)
        self.assertGreater(em_f[0]["price"], 101.0)
        self.assertGreaterEqual(em_f[0]["bar_high"], em_f[0]["price"])

    def test_s5_replay_oi_filter_bot_c(self) -> None:
        """S5: replay_oi_filter=True consume fetch_oi_history cuando existe y avisa con WARNING si no existe."""
        inputs = build_synthetic_market_inputs()
        c4h = inputs["candles_4h"]
        coins = inputs["coins"]
        oi_df = pd.DataFrame({c: 9.0 for c in coins}, index=c4h["BTC"].index)  # > 6.50 sobrecalentado

        class _OracleWithOI:
            last_intraday_meta = {"source": "mock_oi"}
            oi_calls = 0

            def fetch_intraday_ohlcv(self, _coins, timeframe, limit):
                return {"15m": inputs["candles_15m"], "1H": inputs["candles_1h"], "4H": c4h}[timeframe]

            def fetch_oi_history(self, _coins, timeframe, limit):
                self.oi_calls += 1
                return oi_df

        class _OracleNoOI:
            last_intraday_meta = {"source": "mock_no_oi"}

            def fetch_intraday_ohlcv(self, _coins, timeframe, limit):
                return {"15m": inputs["candles_15m"], "1H": inputs["candles_1h"], "4H": c4h}[timeframe]

        class _Frozen(datetime):
            @classmethod
            def now(cls, tz=None):
                fn = inputs["fixed_now"]
                return fn if tz is not None else fn.replace(tzinfo=None)

        with tempfile.TemporaryDirectory() as tmp0, tempfile.TemporaryDirectory() as tmp1, tempfile.TemporaryDirectory() as tmp2:
            p0, p1, p2 = pathlib.Path(tmp0), pathlib.Path(tmp1), pathlib.Path(tmp2)
            for p_item in (p0, p1, p2):
                bot_main._ledger_mem_invalidate(p_item)

            with patch.object(bot_main, "datetime", _Frozen):
                r_off = bot_main.run_four_algorithmic_bots(
                    _OracleWithOI(), inputs["candles_1d"], inputs["close_5y"], inputs["high_5y"], inputs["low_5y"],
                    inputs["snap"], base_cap=1000.0, cache_bucket={}, base_dir=p0,
                    bot_configs=None,
                )
            last_bar_off = r_off["portfolios_state"]["bot_c"]["last_closed_bar"]
            off_hist_opens = [
                t for t in r_off["portfolios_state"]["bot_c"]["trades"]
                if t.get("side_type") in ("LONG", "SHORT") and str(t.get("ts_iso") or "") < last_bar_off
            ]
            self.assertGreater(len(off_hist_opens), 0)

            o_with = _OracleWithOI()
            with patch.object(bot_main, "datetime", _Frozen):
                r_with = bot_main.run_four_algorithmic_bots(
                    o_with, inputs["candles_1d"], inputs["close_5y"], inputs["high_5y"], inputs["low_5y"],
                    inputs["snap"], base_cap=1000.0, cache_bucket={}, base_dir=p1,
                    bot_configs={"bot_c": BotCConfig(replay_oi_filter=True)},
                )
            self.assertEqual(o_with.oi_calls, 1)
            last_bar_on = r_with["portfolios_state"]["bot_c"]["last_closed_bar"]
            on_hist_opens = [
                t for t in r_with["portfolios_state"]["bot_c"]["trades"]
                if t.get("side_type") in ("LONG", "SHORT") and str(t.get("ts_iso") or "") < last_bar_on
            ]
            self.assertEqual(len(on_hist_opens), 0)

            o_no = _OracleNoOI()
            with self.assertLogs(bot_main.logger, level="WARNING") as cm, patch.object(bot_main, "datetime", _Frozen):
                bot_main.run_four_algorithmic_bots(
                    o_no, inputs["candles_1d"], inputs["close_5y"], inputs["high_5y"], inputs["low_5y"],
                    inputs["snap"], base_cap=1000.0, cache_bucket={}, base_dir=p2,
                    bot_configs={"bot_c": BotCConfig(replay_oi_filter=True)},
                )
            self.assertTrue(any("fetch_oi_history" in m for m in cm.output))

    def test_s6_bot_d_config_validation_and_platt_calibration(self) -> None:
        """S6 / Opción A: BotDConfig valida fetch_bars_4h<=3000 y calibrate=True ajusta calibradores Platt válidos."""
        cfg_ok = BotDConfig(fetch_bars_4h=2400, train_max_rows=14400)
        self.assertEqual(cfg_ok.fetch_bars_4h, 2400)
        self.assertEqual(cfg_ok.train_max_rows, 14400)
        with self.assertRaises(ValueError):
            BotDConfig(fetch_bars_4h=3200)
        with self.assertRaises(ValueError):
            BotDConfig(slippage_mode="invalido")

        rng = np.random.default_rng(7)
        X = rng.normal(size=(150, 15)).astype(np.float32)
        score = X[:, 0] + 0.8 * X[:, 1]
        yc = np.where(score > 0.5, 2, np.where(score < -0.5, 0, 1))
        yr = (0.015 * score).astype(np.float32)

        b_off = fit_supervised_3class_ensemble(X, yc, yr, purge_samples=8, seed=101, calibrate=False)
        b_on = fit_supervised_3class_ensemble(X, yc, yr, purge_samples=8, seed=101, calibrate=True)
        self.assertIsNone(b_off["platt"])
        self.assertTrue(b_on["calibrated"])
        self.assertIsNotNone(b_on["platt"])

        p_off = predict_supervised_3class_ensemble(b_off, X[-10:])
        p_on = predict_supervised_3class_ensemble(b_on, X[-10:])
        sums = p_on["prob_bear"] + p_on["prob_flat"] + p_on["prob_bull"]
        self.assertTrue(np.allclose(sums, 1.0, atol=1e-6))
        self.assertFalse(np.allclose(p_off["prob_bull"], p_on["prob_bull"]))

    def test_s7_portfolio_governor_blocks_excess_beta_only(self) -> None:
        """S7: portfolio_governor_enabled=True veta nuevas entradas largas con beta>0.60 sin forzar cierres."""
        inputs = build_synthetic_market_inputs()
        coins = inputs["coins"]
        c15 = {c: df.copy() for c, df in inputs["candles_15m"].items()}
        c1h = {c: df.copy() for c, df in inputs["candles_1h"].items()}
        c4h = {c: df.copy() for c, df in inputs["candles_4h"].items()}
        c1d = {c: df.copy() for c, df in inputs["candles_1d"].items()}

        class _MockOracle:
            last_intraday_meta = {"source": "mock"}

            def fetch_intraday_ohlcv(self, _coins, timeframe, limit):
                return {"15m": c15, "1H": c1h, "4H": c4h}[timeframe]

        # Primero correr replay semilla en t0 y truncar la última barra 15m/1D/4H para simular persistencia con alto beta
        fresh_now = datetime(2026, 12, 10, 14, 16, 0, tzinfo=timezone.utc)

        class _FrozenFresh(datetime):
            @classmethod
            def now(cls, tz=None):
                return fresh_now if tz is not None else fresh_now.replace(tzinfo=None)

        with tempfile.TemporaryDirectory() as tmp_base:
            tmp_p = pathlib.Path(tmp_base)
            bot_main._ledger_mem_invalidate(tmp_p)
            c15_init = {c: df.iloc[:-2] for c, df in c15.items()}

            class _InitOracle:
                last_intraday_meta = {"source": "mock"}

                def fetch_intraday_ohlcv(self, _coins, timeframe, limit):
                    return {"15m": c15_init, "1H": c1h, "4H": c4h}[timeframe]

            with patch.object(bot_main, "datetime", _FrozenFresh):
                r_seed = bot_main.run_four_algorithmic_bots(
                    _InitOracle(), c1d, inputs["close_5y"], inputs["high_5y"], inputs["low_5y"],
                    inputs["snap"], base_cap=1000.0, cache_bucket={}, base_dir=tmp_p,
                )
            pfs = r_seed["portfolios_state"]
            # Forzar exposición larga pesada en BTC en BOT A/B/D (~beta > +0.90) para activar gobernador en el siguiente ciclo
            px_btc = float(inputs["snap"]["BTC"]["price"])
            for bk in ("bot_a", "bot_b", "bot_d"):
                pfs[bk]["cash_usd"] = 100.0
                pfs[bk]["units"]["BTC"] = 900.0 / px_btc
                pfs[bk]["entry"]["BTC"] = px_btc
                pfs[bk]["sl"]["BTC"] = px_btc * 0.5
                pfs[bk]["tp"]["BTC"] = px_btc * 2.0
            bot_main._update_persistent_ledger_state(
                tmp_p, r_seed["bots"], r_seed["ledger_chain"]["chain_root_sha256"],
                r_seed["ledger_chain"]["total_certified_orders"], r_seed["certified_orders_chrono"],
                pfs, anchor_sha256=r_seed["ledger_chain"]["anchor_sha256"],
                cumulative_orders=r_seed["ledger_chain"]["cumulative_certified_orders"],
            )

            with patch.object(bot_main, "step_bot_a_microtrading", wraps=step_bot_a_microtrading) as spy_a, patch.object(bot_main, "datetime", _FrozenFresh):
                r_gov = bot_main.run_four_algorithmic_bots(
                    _MockOracle(), c1d, inputs["close_5y"], inputs["high_5y"], inputs["low_5y"],
                    inputs["snap"], base_cap=1000.0, cache_bucket={}, base_dir=tmp_p,
                    bot_configs={"gatekeeper": RiskGatekeeperConfig(portfolio_governor_enabled=True, max_abs_beta=0.60)},
                )
            self.assertGreater(spy_a.call_count, 0)
            last_kwargs = spy_a.call_args.kwargs
            self.assertFalse(last_kwargs["allow_long_entries"])
            self.assertTrue(last_kwargs["allow_short_entries"])
            # Posiciones existentes NO fueron cerradas a la fuerza
            self.assertGreater(r_gov["portfolios_state"]["bot_b"]["units"]["BTC"], 0.0)
            self.assertEqual(r_gov["supervisor_3tier"]["portfolio_aggregate_telemetry"]["governor_veto"], "PORTFOLIO_MAX_LONG_BETA")

        al_l, al_s, veto_s = bot_main._governor_allow_entries(False, -0.75, RiskGatekeeperConfig(portfolio_governor_enabled=True, max_abs_beta=0.60))
        self.assertTrue(al_l)
        self.assertFalse(al_s)
        self.assertEqual(veto_s, "PORTFOLIO_MAX_SHORT_BETA")

        # Unit check directo de _compute_portfolio_btc_beta con portafolios all-long BTC
        px_map = {c: 100.0 for c in coins}
        pf_spot = {"cash_usd": 100.0, "units": {c: (9.0 if c == "BTC" else 0.0) for c in coins}}
        pf_fut = {"realized_cash_c": 1000.0, "units": {c: 0.0 for c in coins}, "entry": {c: 100.0 for c in coins}}
        beta_calc = bot_main._compute_portfolio_btc_beta(
            pf_spot, pf_spot, pf_fut, pf_spot, coins, px_map, px_map, pd.Series({"BTC": 1.0})
        )
        self.assertGreater(beta_calc, 0.60)


if __name__ == "__main__":
    unittest.main(verbosity=2)
