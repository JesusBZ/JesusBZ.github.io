"""Pruebas unitarias para transición diferida Wave-3, Monitor Standby BOT E y market_intel."""
import json
import pathlib
import sys
import tempfile
import unittest
import urllib.request
from dataclasses import replace

import numpy as np
import pandas as pd

ROOT_DIR = pathlib.Path(__file__).resolve().parent.parent
if str(ROOT_DIR) not in sys.path:
    sys.path.insert(0, str(ROOT_DIR))

import main as bot_main  # noqa: E402
from src.data_ingestion.market_intel import build_market_intelligence_snapshot  # noqa: E402
from src.strategies.bot_e_runner import BotERunner  # noqa: E402
from src.strategies.bot_e_scalper import BotEConfig, evaluate_scalping_readiness  # noqa: E402
from src.strategies.quant_bots_rules import (  # noqa: E402
    BotAConfig,
    BotCConfig,
    fit_supervised_3class_ensemble,
    init_bot_a_state,
    step_bot_a_microtrading,
    step_bot_b_daily,
    step_bot_c_futures,
)


class TestWave3CutoverAndIntel(unittest.TestCase):
    def test_01_wave3_flags_and_configs(self) -> None:
        active = bot_main._active_phase3_flags()
        for f in ("tune_bot_a_v2", "profit_shield_c", "tune_bot_d_v2", "portfolio_governor", "wave3_audit_v3"):
            self.assertIn(f, active)
        cfgs = bot_main._build_bot_configs_from_flags(active)
        self.assertTrue(cfgs["bot_a"].require_positive_obv)
        self.assertTrue(cfgs["bot_a"].check_entry_bar_sl)
        self.assertTrue(cfgs["bot_a"].exclude_forming_bar)
        self.assertEqual(cfgs["bot_a"].slippage_mode, "spread_half_plus")
        self.assertTrue(cfgs["bot_b"].disable_contrarian_dip)
        self.assertTrue(cfgs["bot_b"].cppi_dd_scale_enabled)
        self.assertTrue(cfgs["bot_c"].wire_gatekeeper_risk)
        self.assertTrue(cfgs["bot_c"].block_lateral_entries)
        self.assertTrue(cfgs["bot_c"].dynamic_funding_interval)
        self.assertTrue(cfgs["bot_d"].post_gap_causal_order)
        self.assertTrue(cfgs["bot_d"].strict_oos_holdout_model)
        self.assertTrue(cfgs["gatekeeper"].portfolio_governor_enabled)
        self.assertEqual(cfgs["gatekeeper"].max_abs_beta, 0.45)

    def test_02_deferred_cutover_waits_for_open_positions(self) -> None:
        coins = ["BTC", "ETH", "BNB"]
        legacy_c = BotCConfig(profit_shield=True)
        wave3_c = replace(legacy_c, block_lateral_entries=True, wire_gatekeeper_risk=True, exclude_forming_bar=True)

        # Con operaciones abiertas heredadas: permanece en legacy Wave-2
        pf_open = {"units": {"BTC": 0.003, "ETH": 0.1, "BNB": 0.0}}
        eff1, info1 = bot_main._resolve_bot_cutover(pf_open, coins, wave3_c, legacy_c, "2026-12-27 16:30 UTC")
        self.assertEqual(eff1, legacy_c)
        self.assertFalse(info1["wave3_active"])
        self.assertEqual(info1["status_label"], "EN_ESPERA_DE_CIERRE")
        self.assertEqual(info1["pending_open_coins"], ["BTC", "ETH"])
        self.assertFalse(pf_open["wave3_cutover_done"])

        # Una vez que cierran todas las posiciones: activa Wave-3 permanentemente
        pf_open["units"] = {"BTC": 0.0, "ETH": 0.0, "BNB": 0.0}
        eff2, info2 = bot_main._resolve_bot_cutover(pf_open, coins, wave3_c, legacy_c, "2026-12-28 00:00 UTC")
        self.assertEqual(eff2, wave3_c)
        self.assertTrue(info2["wave3_active"])
        self.assertEqual(info2["status_label"], "WAVE3_ACTIVA")
        self.assertEqual(info2["pending_open_coins"], [])
        self.assertTrue(pf_open["wave3_cutover_done"])

        # Incluso si luego abre una nueva operación, sigue en Wave-3
        pf_open["units"]["BTC"] = 0.005
        eff3, info3 = bot_main._resolve_bot_cutover(pf_open, coins, wave3_c, legacy_c, "2026-12-28 04:00 UTC")
        self.assertEqual(eff3, wave3_c)
        self.assertTrue(info3["wave3_active"])

    def test_03_wave3_rules_bot_a_b_c_d(self) -> None:
        # BOT A: OBV negativo bloqueado con require_positive_obv=True
        coins = ["LINK"]
        ts = pd.Timestamp("2026-12-27 12:15")
        st_a = init_bot_a_state(coins, 1000.0)
        step_bot_a_microtrading(
            state=st_a, ts=ts, coins=coins,
            bar_open_prev={"LINK": 9.8}, bar_close_prev={"LINK": 10.0},
            bar_close_cur={"LINK": 10.05}, bar_low_cur={"LINK": 9.95}, bar_high_cur={"LINK": 10.10},
            atr_prev={"LINK": 0.12}, ema9_prev={"LINK": 9.90}, ema21_prev={"LINK": 9.80},
            ema21_1h_prev={"LINK": 9.90}, ema55_1h_prev={"LINK": 9.60},
            roc10_prev={"LINK": 1.2}, mh_prev={"LINK": 0.2}, mh_prev2={"LINK": 0.1},
            pb_prev={"LINK": 0.70}, pb_prev2={"LINK": 0.60}, rsi_prev={"LINK": 58.0},
            vrel_prev={"LINK": 1.6}, breadth_1h=0.75,
            cfg=BotAConfig(require_positive_obv=True, check_entry_bar_sl=True, slippage_mode="spread_half_plus"),
            adx_1h_prev={"LINK": 26.0}, obv_prev={"LINK": -0.02}, ema200_dist_prev={"LINK": 0.04},
            regime_code="TENDENCIA_ALCISTA", spread_bps_map={"LINK": 1.5},
        )
        self.assertEqual(len(st_a["trades"]), 0)

        # BOT A: check_entry_bar_sl cierra inmediatamente si bar_close_cur <= SL
        st_a2 = init_bot_a_state(coins, 1000.0)
        step_bot_a_microtrading(
            state=st_a2, ts=ts, coins=coins,
            bar_open_prev={"LINK": 9.8}, bar_close_prev={"LINK": 10.0},
            bar_close_cur={"LINK": 9.60}, bar_low_cur={"LINK": 9.55}, bar_high_cur={"LINK": 10.05},
            atr_prev={"LINK": 0.12}, ema9_prev={"LINK": 9.90}, ema21_prev={"LINK": 9.80},
            ema21_1h_prev={"LINK": 9.90}, ema55_1h_prev={"LINK": 9.60},
            roc10_prev={"LINK": 1.2}, mh_prev={"LINK": 0.2}, mh_prev2={"LINK": 0.1},
            pb_prev={"LINK": 0.70}, pb_prev2={"LINK": 0.60}, rsi_prev={"LINK": 58.0},
            vrel_prev={"LINK": 1.6}, breadth_1h=0.75,
            cfg=BotAConfig(require_positive_obv=True, check_entry_bar_sl=True, max_pair_spread_bps=3.5),
            adx_1h_prev={"LINK": 26.0}, obv_prev={"LINK": 0.12}, ema200_dist_prev={"LINK": 0.04},
            regime_code="TENDENCIA_ALCISTA", spread_bps_map={"LINK": 1.5},
        )
        self.assertEqual([t["side_type"] for t in st_a2["trades"]], ["BUY", "SELL"])
        self.assertEqual(st_a2["units"]["LINK"], 0.0)

        # BOT B: disable_contrarian_dip=True anula la compra contrarian %B < 0.16
        wb_dip, _, _ = step_bot_b_daily(
            px_y=np.array([90.0]), s20_y=np.array([100.0]), e12_y=np.array([94.0]), e26_y=np.array([98.0]),
            e50_y=np.array([105.0]), r14_y=np.array([-6.0]), mh_y=np.array([-0.1]), pb_y=np.array([0.08]),
            atr_y=np.array([3.0]), pk15_y=np.array([105.0]), adx_y=np.array([18.0]), vol_y=np.array([0.03]),
            cov_lw=np.array([[0.001]]), coins=["BTC"], obv_y=np.array([0.15]),
            regime_code="MERCADO_LATERAL", disable_contrarian_dip=True,
        )
        self.assertEqual(float(wb_dip[0]), 0.0)

        # BOT C: block_lateral_entries=True bloquea nueva entrada lateral pero conserva posición abierta
        wc_new_lat = step_bot_c_futures(
            np.array([110.0]), np.array([105.0]), np.array([100.0]), np.array([6.0]),
            np.array([0.5]), np.array([0.8]), np.array([26.0]), np.array([30.0]), np.array([14.0]),
            np.array([1.5]), max_gross_leverage=0.70, regime_code="MERCADO_LATERAL",
            prev_wc=np.array([0.0]), exit_hysteresis=True, block_lateral_entries=True,
        )
        self.assertEqual(float(wc_new_lat[0]), 0.0)
        wc_keep_lat = step_bot_c_futures(
            np.array([110.0]), np.array([105.0]), np.array([100.0]), np.array([6.0]),
            np.array([0.5]), np.array([0.8]), np.array([26.0]), np.array([30.0]), np.array([14.0]),
            np.array([1.5]), max_gross_leverage=0.70, regime_code="MERCADO_LATERAL",
            prev_wc=np.array([0.20]), exit_hysteresis=True, block_lateral_entries=True,
        )
        self.assertGreater(float(wc_keep_lat[0]), 0.0)

        # BOT D: keep_validated_split_models=True conserva el modelo exacto validado en split OOS
        rng = np.random.default_rng(7)
        X = rng.normal(size=(90, 10)).astype(np.float32)
        yc = rng.integers(0, 3, size=90)
        yr = rng.normal(scale=0.01, size=90).astype(np.float32)
        b_strict = fit_supervised_3class_ensemble(X, yc, yr, purge_samples=6, seed=7, keep_validated_split_models=True)
        self.assertIs(b_strict["hgb_clf"], b_strict["_oos_bundle"]["hgb_clf"])

    def test_04_bot_e_smart_standby_readiness_and_runner_hold(self) -> None:
        cfg_sb = BotEConfig(smart_standby_enabled=True, standby_hold_orders=True, standby_min_score=82, standby_min_liquid_pairs=4)
        tickers = {
            c: {"turnover_24h_usd": 120_000_000.0, "spread_bps": 1.1, "last": 100.0, "bid": 99.99, "ask": 100.01}
            for c in ("BTC", "ETH", "SOL", "BNB", "XRP")
        }
        # Ventana fuera del corte de funding (now_ts = 10000s -> 2h46m dentro del ciclo 8h)
        rd = evaluate_scalping_readiness(tickers, btc_atr_pct=0.0026, btc_funding_8h=0.0001, now_ts=10000.0, cfg=cfg_sb)
        self.assertEqual(len(rd["gates"]), 5)
        self.assertTrue(rd["ready"])
        self.assertTrue(rd["hold_orders"])
        self.assertGreaterEqual(rd["score"], 82)
        self.assertIn("STANDBY", rd["mode_label"])

        # Runner en modo standby nunca abre posiciones ni órdenes
        class _FakeClient:
            def get_instruments(self):
                return {c: {"lotSz": 0.01, "minSz": 0.01, "ctVal": 1.0, "tickSz": 0.01} for c in tickers}

            def get_swap_tickers(self):
                return tickers

            def get_candles_5m(self, inst_id, limit=300):
                return [(1000 + i * 300, 100.0, 100.4, 99.6, 100.1, 50.0) for i in range(10)]

            def get_funding(self, inst_id):
                return 0.0001

        with tempfile.TemporaryDirectory() as tmp:
            runner = BotERunner(pathlib.Path(tmp), cfg=cfg_sb, client=_FakeClient(), clock=lambda: 10000.0, start_thread=False)
            snap = runner.step_once(now=10000.0)
            self.assertTrue(snap["standby_mode"])
            self.assertIn("scalping_readiness", snap)
            self.assertEqual(snap["vetoes"].get("GLOBAL"), "STANDBY_WAITING_OPTIMAL_WINDOW")
            self.assertEqual(len(snap["open_positions"]), 0)

    def test_05_market_intel_offline_and_endpoint_cors(self) -> None:
        ms = {
            c: {
                "price": 100.0 + i * 5.0,
                "high_24h": 105.0 + i * 5.0,
                "low_24h": 95.0 + i * 5.0,
                "change_24h_pct": -3.0 + i * 1.1,
                "volume_24h_usd": 800_000_000.0,
                "spread_bps": 1.2 + i * 0.4,
            }
            for i, c in enumerate(("BTC", "ETH", "SOL", "BNB", "XRP", "ADA", "AVAX", "LINK"))
        }
        idx = pd.date_range("2026-11-28", periods=30, freq="D")
        c5y = pd.DataFrame({c: np.linspace(90.0, 110.0, 30) for c in ms}, index=idx)
        be_snap = {
            "scalping_readiness": {
                "score": 68,
                "qualifying_count": 7,
                "mode_label": "STANDBY · ESPERANDO VENTANA ÓPTIMA 5M",
                "recommendation_es": "En espera.",
                "gates": [],
            }
        }
        mi = build_market_intelligence_snapshot(ms, close_5y=c5y, regime_info={"code": "MERCADO_LATERAL", "label": "Mercado Lateral", "cross_vol_pct": 1.4}, bot_e_snap=be_snap, offline=True)
        # Strict JSON (allow_nan=False)
        raw = json.dumps(mi, allow_nan=False)
        self.assertGreater(len(raw), 500)
        for key in ("macro_overview", "trending_assets", "top_gainers_24h", "top_losers_24h", "ai_insights", "hourly_flow_24h"):
            self.assertIn(key, mi)
        self.assertEqual(len(mi["ai_insights"]), 3)

        # Endpoint /api/market_intel con CORS localhost:8080
        with tempfile.TemporaryDirectory() as tmp:
            tp = pathlib.Path(tmp)
            bot_main._atomic_write_json(tp / "market_intel.json", mi)
            httpd = bot_main.start_suite_http_server(tp, host="127.0.0.1", port=0)
            port = httpd.server_address[1]
            try:
                req = urllib.request.Request(f"http://127.0.0.1:{port}/api/market_intel", headers={"Origin": "http://localhost:8080"})
                with urllib.request.urlopen(req, timeout=5) as resp:
                    self.assertEqual(resp.status, 200)
                    self.assertEqual(resp.headers.get("Access-Control-Allow-Origin"), "http://localhost:8080")
                    body = json.loads(resp.read().decode("utf-8"))
                    self.assertIn("macro_overview", body)
            finally:
                httpd.shutdown()
                httpd.server_close()


if __name__ == "__main__":
    unittest.main()
