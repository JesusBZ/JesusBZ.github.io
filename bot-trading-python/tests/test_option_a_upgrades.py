"""Pruebas unitarias para mejoras Opción A, Wave-1+ (BOT A/C/D), Sharpe plano y CORS."""
from datetime import datetime, timezone
import pathlib
import sys
import tempfile
import unittest
from unittest.mock import patch

import numpy as np
import pandas as pd

ROOT_DIR = pathlib.Path(__file__).resolve().parent.parent
TESTS_DIR = pathlib.Path(__file__).resolve().parent
for _p in (str(ROOT_DIR), str(TESTS_DIR)):
    if _p not in sys.path:
        sys.path.insert(0, _p)

import main as bot_main  # noqa: E402
from src.data_ingestion.okx_bybit_client import MultiExchangeCryptoOracle, _px_dec  # noqa: E402
from src.strategies.quant_bots_rules import (  # noqa: E402
    BotAConfig,
    BotCConfig,
    BotDConfig,
    RiskGatekeeperConfig,
    calc_metrics,
    init_bot_a_state,
    step_bot_a_microtrading,
    step_bot_c_futures,
)
from tests._replay_harness import build_synthetic_market_inputs  # noqa: E402


class TestOptionAUpgrades(unittest.TestCase):
    def test_01_subcent_price_precision(self) -> None:
        self.assertEqual(_px_dec(45123.4567), 45123.46)
        self.assertEqual(_px_dec(12.34567), 12.3457)
        self.assertEqual(_px_dec(0.4123456), 0.41235)
        self.assertEqual(_px_dec(0.00412345), 0.004123)
        self.assertEqual(_px_dec(0.000012349), 0.00001235)

    def test_02_paginated_spot_no_boundary_gap_and_okx_confirm_filter(self) -> None:
        oracle = MultiExchangeCryptoOracle()
        oracle._bybit_blocked = True
        sec_step = 14400
        # Timestamp en mitad de vela 4H (p. ej. 02:17 UTC) para probar ausencia de huecos entre bloques
        now_fixed = 1797301020  # múltiplo de 14400 + 8220s
        floor_now = (now_fixed // sec_step) * sec_step

        def _mock_kc_spot(_coin: str, _kc_t: str, start_s: int, end_s: int):
            s0 = ((int(start_s) + sec_step - 1) // sec_step) * sec_step
            rows = []
            t = s0
            while t <= int(end_s) and t < floor_now:
                px = 100.0 + (t % 100000) * 1e-4
                rows.append((t * 1000, px, px * 1.01, px * 0.99, px * 1.002, 500.0))
                t += sec_step
            return rows[-1490:]

        with patch("src.data_ingestion.okx_bybit_client.time.time", return_value=float(now_fixed)):
            with patch.object(oracle, "_fetch_kucoin_candles", side_effect=_mock_kc_spot):
                _, df_spot = oracle._fetch_single_coin_intraday("BTC", bar="4H", lim=2400, market="spot")

        # 2399 barras históricas + 1 barra de guardia en floor_now = 2400 filas contiguas cada 4H
        self.assertEqual(len(df_spot), 2400)
        diffs = df_spot.index.to_series().diff().dropna().dt.total_seconds()
        self.assertTrue((diffs == sec_step).all(), f"Huecos detectados: {diffs[diffs != sec_step].to_dict()}")

        # OKX fallback debe descartar velas con r[8] == "0" (no confirmadas) y retener r[8] == "1"
        oracle2 = MultiExchangeCryptoOracle()
        oracle2._bybit_blocked = True
        base_ms = (floor_now - 4 * sec_step) * 1000

        def _mock_okx_get(url: str):
            if "/api/v5/market/candles" in url:
                return {
                    "data": [
                        [str(base_ms + 3 * sec_step * 1000), "103", "199", "99", "195", "10", "10", "10", "0"],
                        [str(base_ms + 2 * sec_step * 1000), "102", "104", "101", "103", "20", "20", "20", "1"],
                        [str(base_ms + 1 * sec_step * 1000), "101", "103", "100", "102", "20", "20", "20", "1"],
                        [str(base_ms), "100", "102", "99", "101", "20", "20", "20", "1"],
                    ]
                }
            return {"data": []}

        with patch("src.data_ingestion.okx_bybit_client.time.time", return_value=float(now_fixed)):
            with patch.object(oracle2, "_fetch_kucoin_candles", side_effect=RuntimeError("KC down")):
                with patch.object(oracle2, "_get_json", side_effect=_mock_okx_get):
                    _, df_okx = oracle2._fetch_single_coin_intraday("BTC", bar="4H", lim=60, market="spot")

        unconf_ts = pd.Timestamp(base_ms + 3 * sec_step * 1000, unit="ms", tz="UTC").tz_localize(None)
        self.assertNotIn(unconf_ts, df_okx.index)
        self.assertEqual(float(df_okx["high"].max()), 104.0)

    def test_03_swap_intraday_kraken_l1_and_swap_oi_vol_ratio(self) -> None:
        oracle = MultiExchangeCryptoOracle()
        oracle._bybit_blocked = True
        sec_step = 14400
        now_fixed = 1797307200
        base_ms = (now_fixed - 3 * sec_step) * 1000

        # Case A: OKX USDT-SWAP lee r[6] (base currency volCcy), descarta r[8]=="0" y no se sobrescribe por history-candles
        def _mock_swap_get(url: str):
            if "instId=BTC-USDT-SWAP" in url and "/candles?" in url:
                return {
                    "data": [
                        [str(base_ms + 3 * sec_step * 1000), "50000", "51000", "49000", "50500", "999999", "111.0", "5600000", "0"],
                        [str(base_ms + 2 * sec_step * 1000), "49500", "50200", "49200", "50000", "999999", "1234.5", "61725000", "1"],
                        [str(base_ms + 1 * sec_step * 1000), "49000", "49800", "48800", "49500", "999999", "2345.0", "116077500", "1"],
                    ]
                }
            if "/history-candles?" in url:
                return {
                    "data": [
                        [str(base_ms + 1 * sec_step * 1000), "40000", "40100", "39900", "40000", "1", "1.0", "40000", "1"],
                        [str(base_ms), "48500", "49200", "48200", "49000", "999999", "3456.0", "169344000", "1"],
                    ]
                }
            return {"data": []}

        with patch("src.data_ingestion.okx_bybit_client.time.time", return_value=float(now_fixed)):
            with patch.object(oracle, "_get_json", side_effect=_mock_swap_get):
                out_sw = oracle.fetch_intraday_ohlcv(["BTC"], bar="4H", limit=60, market="swap")

        df_sw = out_sw["BTC"]
        ts_1 = pd.Timestamp(base_ms + 1 * sec_step * 1000, unit="ms", tz="UTC").tz_localize(None)
        ts_2 = pd.Timestamp(base_ms + 2 * sec_step * 1000, unit="ms", tz="UTC").tz_localize(None)
        # r[6] base currency (no contratos r[5]) y sin sobrescribir ts_1 por history-candles
        self.assertAlmostEqual(float(df_sw.loc[ts_2, "volume"]), 1234.5, places=3)
        self.assertAlmostEqual(float(df_sw.loc[ts_1, "close"]), 49500.0, places=3)

        # Case B: Respuesta swap KuCoin Futures fallback cuando OKX falla + fetch_live_spot_and_futures Kraken L1 y swap vol OI
        oracle_kcf = MultiExchangeCryptoOracle()
        oracle_kcf._bybit_blocked = True

        def _mock_kcf_fail_okx(url: str):
            if "www.okx.com" in url:
                raise RuntimeError("OKX timeout")
            if "api-futures.kucoin.com" in url:
                return {"data": [[base_ms + sec_step * 1000, 49000.0, 49600.0, 48800.0, 49400.0, 50000, 9880000.0]]}
            return {"data": []}

        with patch("src.data_ingestion.okx_bybit_client.time.time", return_value=float(now_fixed)):
            with patch.object(oracle_kcf, "_get_json", side_effect=_mock_kcf_fail_okx):
                out_kcf = oracle_kcf.fetch_intraday_ohlcv(["BTC"], bar="4H", limit=60, market="swap")
        self.assertAlmostEqual(float(out_kcf["BTC"].iloc[-2]["volume"]), 9880000.0 / 49400.0, places=2)

        # Case C: fetch_live_spot_and_futures con Kraken L1 y oi_vol_ratio usando SWAP volCcy24h * perp_price
        oracle_live = MultiExchangeCryptoOracle()
        oracle_live._bybit_blocked = True

        def _mock_live_json(url: str):
            if "instType=SPOT" in url:
                return {
                    "data": [{
                        "instId": "BTC-USDT", "last": "50000", "open24h": "49000",
                        "high24h": "50500", "low24h": "48800", "bidPx": "49999",
                        "askPx": "50001", "volCcy24h": "100000000",
                    }]
                }
            if "tickers?instType=SWAP" in url:
                # volCcy24h en OKX SWAP es moneda base: 20,000 BTC * $50,000 = $1,000,000,000
                return {"data": [{"instId": "BTC-USDT-SWAP", "last": "50000", "volCcy24h": "20000"}]}
            if "open-interest?instType=SWAP" in url:
                return {"data": [{"instId": "BTC-USDT-SWAP", "oiUsd": "500000000"}]}
            if "funding-rate?" in url:
                return {"data": [{"fundingRate": "0.0001"}]}
            if "api.kucoin.com" in url:
                raise RuntimeError("KuCoin offline")
            if "api.kraken.com" in url:
                return {"result": {"XBTUSDT": {"c": ["50025.0", "1"], "o": "49000", "h": ["50500", "50500"], "l": ["48800", "48800"], "b": ["50024", "1"], "a": ["50026", "1"], "v": ["10", "500"]}}}
            return {}

        with patch.object(oracle_live, "_get_json", side_effect=_mock_live_json):
            live_snap = oracle_live.fetch_live_spot_and_futures(["BTC"])
        btc_q = live_snap["BTC"]
        self.assertIn("Kraken", btc_q["secondary_source"])
        self.assertEqual(btc_q["bybit_price"], 50025.0)
        self.assertAlmostEqual(btc_q["swap_volume_24h_usd"], 1_000_000_000.0, places=1)
        # 500M OI / 1,000M SWAP vol = 0.50 (en vez de 500M / 100M Spot = 5.00)
        self.assertAlmostEqual(btc_q["oi_vol_ratio"], 0.50, places=3)

    def test_04_calc_metrics_flat_cash_sharpe_guard(self) -> None:
        # Curva totalmente plana (sin operaciones cerradas) y con ruido num. < 1e-12
        eq_flat = np.full(120, 1000.0, dtype=float)
        rets_flat = np.zeros(119, dtype=float)
        m_flat = calc_metrics(eq_flat, rets_flat, 96.0 * 365.0, "BOT A")
        self.assertEqual(m_flat["sharpe"], 0.0)
        self.assertEqual(m_flat["sortino"], 0.0)

        rng = np.random.default_rng(1)
        rets_tiny = rng.normal(0.0, 1e-13, size=80)
        eq_tiny = np.concatenate([[1000.0], 1000.0 * np.cumprod(1.0 + rets_tiny)])
        m_tiny = calc_metrics(eq_tiny, rets_tiny, 6.0 * 365.0, "BOT D")
        self.assertEqual(m_tiny["sharpe"], 0.0)
        self.assertEqual(m_tiny["sortino"], 0.0)

        # Curva activa con volatilidad real debe calcular Sharpe != 0
        rets_act = np.array([0.008, -0.004, 0.011, -0.003, 0.009, 0.005] * 15, dtype=float)
        eq_act = np.concatenate([[1000.0], 1000.0 * np.cumprod(1.0 + rets_act)])
        m_act = calc_metrics(eq_act, rets_act, 6.0 * 365.0, "ACT")
        self.assertNotEqual(m_act["sharpe"], 0.0)

    def test_05_bot_a_asymmetric_exit_and_tune_preset(self) -> None:
        cfgs_tune = bot_main._build_bot_configs_from_flags(["tune_bot_a"])
        self.assertTrue(cfgs_tune["gatekeeper"].use_net_rr)
        self.assertEqual(cfgs_tune["gatekeeper"].net_rr_min, 1.30)
        ca = cfgs_tune["bot_a"]
        self.assertTrue(ca.asymmetric_exit_tuning)
        self.assertEqual(ca.partial_tp_atr, 2.50)
        self.assertEqual(ca.partial_tp_frac, 0.25)
        self.assertEqual(ca.trail_activate_atr, 1.75)
        self.assertEqual(ca.trail_dist_atr, 1.60)
        self.assertEqual(ca.min_atr_pct, 0.0048)
        self.assertEqual(ca.min_adx_1h_trend, 22.0)
        self.assertEqual(ca.min_vol_rel_trend, 1.18)

        # Posición abierta con +0.8% de ganancia y cruce leve EMA9 < EMA21*0.998 y MACD < 0
        coins = ["BTC"]
        ts = pd.Timestamp("2026-12-10 12:15")
        base_kw = dict(
            ts=ts,
            coins=coins,
            bar_open_prev={"BTC": 100.7},
            bar_close_prev={"BTC": 100.8},
            bar_close_cur={"BTC": 100.9},
            bar_low_cur={"BTC": 100.5},
            bar_high_cur={"BTC": 101.2},
            atr_prev={"BTC": 0.6},
            ema9_prev={"BTC": 99.7},
            ema21_prev={"BTC": 100.0},
            ema21_1h_prev={"BTC": 100.2},
            ema55_1h_prev={"BTC": 99.0},
            roc10_prev={"BTC": 0.5},
            mh_prev={"BTC": -0.05},
            mh_prev2={"BTC": -0.02},
            pb_prev={"BTC": 0.6},
            pb_prev2={"BTC": 0.55},
            rsi_prev={"BTC": 54.0},
            vrel_prev={"BTC": 1.1},
            breadth_1h=0.75,
            bar_open_cur={"BTC": 100.8},
        )
        st_off = init_bot_a_state(coins, 1000.0)
        st_off["units"]["BTC"] = 2.0
        st_off["entry"]["BTC"] = 100.0
        st_off["sl"]["BTC"] = 98.8
        st_off["tp"]["BTC"] = 102.5
        st_off["peak"]["BTC"] = 100.8
        st_off["cash_usd"] = 800.0
        step_bot_a_microtrading(st_off, cfg=BotAConfig(asymmetric_exit_tuning=False), **base_kw)
        self.assertEqual(st_off["units"]["BTC"], 0.0)
        self.assertEqual(st_off["trades"][-1]["action"], "SALIDA CRUCE EMA 9/21")

        st_on = init_bot_a_state(coins, 1000.0)
        st_on["units"]["BTC"] = 2.0
        st_on["entry"]["BTC"] = 100.0
        st_on["sl"]["BTC"] = 98.8
        st_on["tp"]["BTC"] = 102.5
        st_on["peak"]["BTC"] = 100.8
        st_on["cash_usd"] = 800.0
        step_bot_a_microtrading(st_on, cfg=BotAConfig(asymmetric_exit_tuning=True), **base_kw)
        self.assertGreater(st_on["units"]["BTC"], 0.0)

    def test_06_bot_c_exit_hysteresis_and_separate_swap_window(self) -> None:
        # Retroceso leve en corto ya abierto: r24=-0.2%, pb=0.53 -> sin histéresis cierra a 0; con histéresis mantiene
        px_v = np.array([100.0])
        e21_v = np.array([100.4])
        e55_v = np.array([101.2])
        r24_v = np.array([-0.20])
        mh_v = np.array([-0.05])
        pb_v = np.array([0.53])
        adx_v = np.array([23.0])
        pdi_v = np.array([18.0])
        mdi_v = np.array([22.0])
        atr_v = np.array([1.5])
        prev_wc = np.array([-0.18])

        wc_off = step_bot_c_futures(
            px_v, e21_v, e55_v, r24_v, mh_v, pb_v, adx_v, pdi_v, mdi_v, atr_v,
            prev_wc=prev_wc, regime_code="TENDENCIA_BAJISTA", exit_hysteresis=False,
        )
        wc_on = step_bot_c_futures(
            px_v, e21_v, e55_v, r24_v, mh_v, pb_v, adx_v, pdi_v, mdi_v, atr_v,
            prev_wc=prev_wc, regime_code="TENDENCIA_BAJISTA", exit_hysteresis=True,
        )
        self.assertEqual(float(wc_off[0]), 0.0)
        self.assertLess(float(wc_on[0]), -0.05)

        # Cuando supera EMA55 * 1.008 sí debe cerrar incluso con histéresis
        wc_break = step_bot_c_futures(
            np.array([102.5]), e21_v, e55_v, np.array([1.5]), mh_v, np.array([0.70]),
            adx_v, pdi_v, mdi_v, atr_v, prev_wc=prev_wc, regime_code="TENDENCIA_BAJISTA", exit_hysteresis=True,
        )
        self.assertGreaterEqual(float(wc_break[0]), 0.0)

        # Integración: BOT D recibe 450+ velas Spot 4H y BOT C recibe 300 velas SWAP 4H sin IndexError en eval_start_4h_c
        inputs = build_synthetic_market_inputs()
        coins = inputs["coins"]
        rng = np.random.default_rng(77)
        idx_long_spot = pd.date_range(end=inputs["candles_4h"]["BTC"].index[-1], periods=460, freq="4h")
        candles_4h_spot_long = {}
        for k, c in enumerate(coins):
            rets = rng.normal(0.0004, 0.01, size=len(idx_long_spot))
            cls = 100.0 * (k + 1) * np.cumprod(1.0 + rets)
            candles_4h_spot_long[c] = pd.DataFrame(
                {"open": cls * 0.999, "high": cls * 1.006, "low": cls * 0.994, "close": cls, "volume": np.full(len(cls), 2000.0)},
                index=idx_long_spot,
            )

        calls_seen = []

        class _SwapCapableMockOracle:
            supports_swap_intraday = True
            last_intraday_meta = {"source": "mock_swap"}

            def fetch_intraday_ohlcv(self, _coins, timeframe, limit, market="spot"):
                calls_seen.append((timeframe, limit, market))
                if timeframe == "15m":
                    return inputs["candles_15m"]
                if timeframe == "1H":
                    return inputs["candles_1h"]
                if timeframe == "4H" and market == "swap":
                    return inputs["candles_4h"]
                return candles_4h_spot_long

        class _Frozen(datetime):
            @classmethod
            def now(cls, tz=None):
                fn = inputs["fixed_now"]
                return fn if tz is not None else fn.replace(tzinfo=None)

        cfgs = bot_main._build_bot_configs_from_flags(["swap_candles_c", "option_a_4h", "exit_hysteresis_c"])
        with tempfile.TemporaryDirectory() as tmpdir, patch.object(bot_main, "datetime", _Frozen):
            res = bot_main.run_four_algorithmic_bots(
                _SwapCapableMockOracle(), inputs["candles_1d"], inputs["close_5y"], inputs["high_5y"], inputs["low_5y"],
                inputs["snap"], base_cap=1000.0, cache_bucket={}, base_dir=pathlib.Path(tmpdir), bot_configs=cfgs,
            )
        self.assertIn(("4H", 400, "swap"), calls_seen)
        self.assertIn(("4H", 2400, "spot"), calls_seen)
        self.assertGreater(len(res["portfolios_state"]["bot_c"]["eq_curve"]), 10)
        self.assertGreater(len(res["portfolios_state"]["bot_d"]["eq_curve"]), 10)

    def test_07_bot_d_brier_skill_gate_and_calibrated_thresholds(self) -> None:
        coins = ["BTC"]
        idx = pd.date_range("2026-12-01 00:00", periods=40, freq="4h")
        cls = np.linspace(100.0, 120.0, 40)
        close_df = pd.DataFrame({"BTC": cls}, index=idx)
        open_df = pd.DataFrame({"BTC": cls * 0.996}, index=idx)
        high_df = pd.DataFrame({"BTC": cls * 1.005}, index=idx)
        low_df = pd.DataFrame({"BTC": cls * 0.995}, index=idx)
        ema9 = pd.DataFrame({"BTC": cls * 0.995}, index=idx)
        ema21 = pd.DataFrame({"BTC": cls * 0.990}, index=idx)
        ema55 = pd.DataFrame({"BTC": cls * 0.980}, index=idx)
        pb = pd.DataFrame({"BTC": np.full(40, 0.70)}, index=idx)
        bw = pd.DataFrame({"BTC": np.full(40, 0.04)}, index=idx)
        r12 = pd.DataFrame({"BTC": np.full(40, 2.0)}, index=idx)
        r24 = pd.DataFrame({"BTC": np.full(40, 3.0)}, index=idx)
        mh = pd.DataFrame({"BTC": np.full(40, 0.4)}, index=idx)
        rsi = pd.DataFrame({"BTC": np.full(40, 60.0)}, index=idx)
        stoch = pd.DataFrame({"BTC": np.full(40, 75.0)}, index=idx)
        atr = pd.DataFrame({"BTC": cls * 0.015}, index=idx)
        vrel = pd.DataFrame({"BTC": np.full(40, 1.3)}, index=idx)
        obv = pd.DataFrame({"BTC": np.full(40, 0.30)}, index=idx)
        brel = pd.DataFrame({"BTC": np.full(40, 0.01)}, index=idx)
        reg_s = pd.Series(["TENDENCIA_ALCISTA"] * 40, index=idx)

        def _empty_pf() -> dict:
            return {
                "cash_usd": 1000.0, "fees_cum": 0.0,
                "units": {"BTC": 0.0}, "entry": {"BTC": 0.0}, "entry_fee": {"BTC": 0.0},
                "partial_taken": {"BTC": False}, "peak": {"BTC": 0.0},
                "sl": {"BTC": 0.0}, "tp": {"BTC": 0.0}, "bars_held": {"BTC": 0},
                "dates": [idx[-2].strftime("%Y-%m-%d %H:%M")], "eq_curve": [1000.0],
                "rets": [], "trades": [], "veto_count": 0,
            }

        def _run_d(bss: float, calibrated: bool, prob_up: float, cfg_d: BotDConfig):
            pf = _empty_pf()
            bundle = {"oos_brier_skill_score": bss, "calibrated": calibrated}
            fake_ens = {
                "prob_bull": np.array([prob_up]),
                "prob_flat": np.array([0.40]),
                "prob_bear": np.array([max(0.01, 0.60 - prob_up)]),
                "pred_net_ret": np.array([0.008]),
            }
            with patch.object(bot_main, "build_ta_feature_tensor", return_value=np.zeros((1, 1, 15))):
                with patch.object(bot_main, "predict_supervised_3class_ensemble", return_value=fake_ens):
                    emitted, _ = bot_main._step_bot_d_closed_bar(
                        pf, 39, coins, open_df, close_df, low_df, high_df,
                        ema9, ema21, ema55, pb, bw, r12, r24, mh, rsi, stoch, atr, vrel,
                        bundle, obv_4h=obv, btc_rel_4h=brel, regime_series_4h=reg_s,
                        cfg_d=cfg_d,
                    )
            return pf, emitted

        # BSS = -0.10 (< -0.05) con brier_skill_gate=True veta nuevas entradas
        pf_veto, em_veto = _run_d(-0.10, False, 0.55, BotDConfig(brier_skill_gate=True))
        self.assertEqual(len(em_veto), 0)
        self.assertEqual(pf_veto["veto_count"], 1)

        # BSS en [-0.05, 0) permite entrada pero con escala 0.65x frente a BSS >= 0
        pf_def, em_def = _run_d(-0.02, False, 0.55, BotDConfig(brier_skill_gate=True))
        pf_full, em_full = _run_d(0.05, False, 0.55, BotDConfig(brier_skill_gate=True))
        self.assertEqual(len(em_def), 1)
        self.assertEqual(len(em_full), 1)
        self.assertLess(em_def[0]["notional_usd"], em_full[0]["notional_usd"])

        # Probabilidades calibradas Platt (p_up=0.41 < 0.45): bloqueadas sin calibración/gate, aprobadas con gate calibrado
        _, em_uncal = _run_d(0.02, True, 0.41, BotDConfig(brier_skill_gate=False))
        _, em_cal = _run_d(0.02, True, 0.41, BotDConfig(brier_skill_gate=True))
        self.assertEqual(len(em_uncal), 0)
        self.assertEqual(len(em_cal), 1)

    def test_08_incremental_4h_tail_merge_and_frontend_cors_clean(self) -> None:
        inputs = build_synthetic_market_inputs()
        coins = inputs["coins"]
        c4h_old = {c: df.iloc[:-5].copy() for c, df in inputs["candles_4h"].items()}
        c4h_tail = {c: df.iloc[-10:].copy() for c, df in inputs["candles_4h"].items()}
        merged = bot_main._merge_ohlcv_tail(c4h_old, c4h_tail, coins, max_bars=120)
        for c in coins:
            self.assertEqual(len(merged[c]), 120)
            self.assertTrue(merged[c].index.is_unique)
            self.assertEqual(merged[c].index[-1], inputs["candles_4h"][c].index[-1])

        # En un cambio de vela 4H con caché completa, run_four_algorithmic_bots solicita tail de 60 barras en vez de 2400
        idx_long = pd.date_range(end=inputs["candles_4h"]["BTC"].index[-1], periods=2400, freq="4h")
        rng_8 = np.random.default_rng(88)
        full_cache_4h = {}
        for k_c, c in enumerate(coins):
            rets_8 = rng_8.normal(0.0003, 0.01, size=2400)
            cls_8 = 100.0 * (k_c + 1) * np.cumprod(1.0 + rets_8)
            full_cache_4h[c] = pd.DataFrame(
                {
                    "open": cls_8 * 0.999,
                    "high": cls_8 * 1.006,
                    "low": cls_8 * 0.994,
                    "close": cls_8,
                    "volume": rng_8.uniform(1000.0, 2500.0, size=2400),
                },
                index=idx_long,
            )
        cache_bucket = {
            "key_4h": "2026-12-10-2",
            "fetched_4h_bars_cfg": 2400,
            "candles_4h_raw": full_cache_4h,
            "key_15m": "2026-12-10 14-1",
            "candles_15m_raw": inputs["candles_15m"],
            "key_1h": "2026-12-10 14",
            "candles_1h_raw": inputs["candles_1h"],
        }
        req_limits = []

        class _TailMockOracle:
            last_intraday_meta = {"source": "mock"}

            def fetch_intraday_ohlcv(self, _coins, timeframe, limit):
                req_limits.append((timeframe, limit))
                if timeframe == "4H":
                    return {c: full_cache_4h[c].tail(limit) for c in _coins}
                return {"15m": inputs["candles_15m"], "1H": inputs["candles_1h"]}[timeframe]

        class _Frozen(datetime):
            @classmethod
            def now(cls, tz=None):
                fn = inputs["fixed_now"]
                return fn if tz is not None else fn.replace(tzinfo=None)

        cfgs = bot_main._build_bot_configs_from_flags(["option_a_4h"])
        dummy_bundle = {
            "version": 1, "train_samples": 14400, "purged_gap": 48,
            "oos_brier_score": 0.20, "oos_brier_skill_score": 0.01,
            "oos_expectancy_pct": 0.2, "calibrated": True,
        }
        dummy_pred = {
            "prob_bull": np.full(len(coins), 0.34),
            "prob_flat": np.full(len(coins), 0.33),
            "prob_bear": np.full(len(coins), 0.33),
            "pred_net_ret": np.zeros(len(coins)),
        }
        with tempfile.TemporaryDirectory() as tmpdir, patch.object(bot_main, "datetime", _Frozen):
            with patch.object(bot_main, "fit_supervised_3class_ensemble", return_value=dummy_bundle):
                with patch.object(bot_main, "predict_supervised_3class_ensemble", return_value=dummy_pred):
                    bot_main.run_four_algorithmic_bots(
                        _TailMockOracle(), inputs["candles_1d"], inputs["close_5y"], inputs["high_5y"], inputs["low_5y"],
                        inputs["snap"], base_cap=1000.0, cache_bucket=cache_bucket, base_dir=pathlib.Path(tmpdir),
                        bot_configs=cfgs,
                    )
        self.assertIn(("4H", 60), req_limits)
        self.assertNotIn(("4H", 2400), req_limits)
        self.assertEqual(len(cache_bucket["candles_4h_raw"]["BTC"]), 2400)

        html_txt = (ROOT_DIR / "index.html").read_text(encoding="utf-8").lower()
        self.assertNotIn("api.bybit.com", html_txt)


if __name__ == "__main__":
    unittest.main()
