"""Pruebas unitarias para los upgrades Wave-2 (tune_bot_a_v2, profit_shield_c, tune_bot_d_v2)."""
import pathlib
import sys
import unittest

import numpy as np
import pandas as pd

ROOT_DIR = pathlib.Path(__file__).resolve().parent.parent
if str(ROOT_DIR) not in sys.path:
    sys.path.insert(0, str(ROOT_DIR))

import main as bot_main  # noqa: E402
from src.strategies.quant_bots_rules import (  # noqa: E402
    BotCConfig,
    evaluate_bot_c_profit_shield,
    govern_champion_challenger,
    step_bot_c_futures,
    step_realtime_futures_protections,
)


class TestStrategyUpgradesV2(unittest.TestCase):
    def test_01_wave2_flag_presets_and_active_flags(self) -> None:
        active = bot_main._active_phase3_flags()
        self.assertIn("tune_bot_a_v2", active)
        self.assertIn("profit_shield_c", active)
        self.assertIn("tune_bot_d_v2", active)
        self.assertNotIn("tune_bot_a", active)
        self.assertNotIn("option_a_4h", active)

        cfgs = bot_main._build_bot_configs_from_flags(["tune_bot_a_v2", "profit_shield_c", "tune_bot_d_v2"])
        ca = cfgs["bot_a"]
        self.assertTrue(ca.asymmetric_exit_tuning)
        self.assertEqual(ca.sl_atr_mult, 2.25)
        self.assertEqual(ca.tp_atr_mult, 3.80)
        self.assertEqual(ca.partial_tp_atr, 1.60)
        self.assertEqual(ca.partial_tp_frac, 0.50)
        self.assertEqual(ca.trail_activate_atr, 1.25)
        self.assertEqual(ca.trail_dist_atr, 1.35)
        self.assertEqual(ca.min_atr_pct, 0.0068)
        self.assertEqual(ca.min_adx_1h_trend, 23.0)
        self.assertEqual(ca.min_vol_rel_trend, 1.22)
        self.assertTrue(cfgs["gatekeeper"].use_net_rr)
        self.assertEqual(cfgs["gatekeeper"].net_rr_min, 1.30)

        cc = cfgs["bot_c"]
        self.assertTrue(cc.profit_shield)
        self.assertTrue(cc.universal_sl_cooldown)
        self.assertEqual(cc.sl_cooldown_hours, 12)

        cd = cfgs["bot_d"]
        self.assertEqual(cd.fetch_bars_4h, 960)
        self.assertEqual(cd.train_max_rows, 4800)
        self.assertFalse(cd.calibrate_probs)
        self.assertTrue(cd.brier_skill_gate)
        self.assertTrue(cd.bss_promotion_guard)

    def test_02_bot_c_profit_shield_cppi_ratchet_and_no_deadlock(self) -> None:
        cfg_c = BotCConfig(
            profit_shield=True,
            cppi_activate_profit_pct=0.030,
            cppi_lock_fraction=0.45,
            cppi_min_scale=0.60,
            cppi_cooldown_bars=4,
            max_loss_streak=4,
            streak_cooldown_bars=6,
        )
        pf: dict = {}

        # Peak en $1,062.82 (+6.28%): piso protegido = 1000 + 0.45 * 62.82 = $1,028.27
        sc_hwm, blk_hwm = evaluate_bot_c_profit_shield(pf, 1062.82, 1000.0, 10, cfg_c)
        self.assertFalse(blk_hwm)
        self.assertAlmostEqual(sc_hwm, 1.0, places=5)

        # Caída parcial hacia el piso ($1,045.545 -> cushion ~0.50 -> escala ~0.80)
        sc_mid, blk_mid = evaluate_bot_c_profit_shield(pf, 1045.545, 1000.0, 11, cfg_c)
        self.assertFalse(blk_mid)
        self.assertGreaterEqual(sc_mid, 0.60)
        self.assertLess(sc_mid, 1.0)
        self.assertAlmostEqual(sc_mid, 0.80, places=2)

        # Perforación del piso ($1,028.00 <= $1,028.27): bloquea 4 velas y re-ancla HWM para evitar bloqueo perpetuo
        sc_hit, blk_hit = evaluate_bot_c_profit_shield(pf, 1028.00, 1000.0, 12, cfg_c)
        self.assertTrue(blk_hit)
        self.assertEqual(sc_hit, 0.0)
        self.assertEqual(pf["ratchet_cd_until_step"], 16)
        self.assertAlmostEqual(pf["profit_hwm_usd"], 1028.00, places=2)

        # Durante cooldown permanece bloqueado
        sc_cd, blk_cd = evaluate_bot_c_profit_shield(pf, 1028.00, 1000.0, 15, cfg_c)
        self.assertTrue(blk_cd)
        self.assertEqual(sc_cd, 0.0)

        # Al concluir cooldown (bar_step=16) retoma operación normal (anti-deadlock)
        sc_rec, blk_rec = evaluate_bot_c_profit_shield(pf, 1028.00, 1000.0, 16, cfg_c)
        self.assertFalse(blk_rec)
        self.assertAlmostEqual(sc_rec, 1.0, places=5)

        # Racha de 3 pérdidas consecutivas reduce escala a 0.55x
        pf["consec_losses"] = 3
        sc_l3, blk_l3 = evaluate_bot_c_profit_shield(pf, 1028.00, 1000.0, 17, cfg_c)
        self.assertFalse(blk_l3)
        self.assertAlmostEqual(sc_l3, 0.55, places=5)

        # Pausa por racha activa bloquea nuevas entradas
        pf["streak_cd_until_step"] = 22
        sc_l4, blk_l4 = evaluate_bot_c_profit_shield(pf, 1028.00, 1000.0, 18, cfg_c)
        self.assertTrue(blk_l4)
        self.assertEqual(sc_l4, 0.0)

    def test_03_step_bot_c_futures_profit_shield_regime_and_no_churn(self) -> None:
        # Configuración alcista (j=0) y bajista (j=1)
        px_v = np.array([110.0, 80.0])
        e21_v = np.array([105.0, 86.0])
        e55_v = np.array([100.0, 92.0])
        e200_v = np.array([98.0, 95.0])
        r24_v = np.array([6.0, -6.5])
        mh_v = np.array([0.5, -0.5])
        pb_v = np.array([0.80, 0.20])
        adx_v = np.array([26.0, 26.0])
        pdi_v = np.array([30.0, 12.0])
        mdi_v = np.array([14.0, 29.0])
        atr_v = np.array([1.5, 1.2])

        # 1) MERCADO_LATERAL: veta nuevo Short (j=1) pero permite nuevo Long (j=0) con ADX>=22 y MACD_H>0
        wc_lat = step_bot_c_futures(
            px_v, e21_v, e55_v, r24_v, mh_v, pb_v, adx_v, pdi_v, mdi_v, atr_v,
            max_gross_leverage=0.70, regime_code="MERCADO_LATERAL", exit_hysteresis=True,
            e200_v=e200_v, profit_shield=True, entry_risk_scale=1.0, block_new_entries=False,
        )
        self.assertGreater(float(wc_lat[0]), 0.0)
        self.assertEqual(float(wc_lat[1]), 0.0)

        # 2) ALTA_VOLATILIDAD: veta cualquier nueva entrada
        wc_hv = step_bot_c_futures(
            px_v, e21_v, e55_v, r24_v, mh_v, pb_v, adx_v, pdi_v, mdi_v, atr_v,
            max_gross_leverage=0.70, regime_code="ALTA_VOLATILIDAD", exit_hysteresis=True,
            e200_v=e200_v, profit_shield=True,
        )
        self.assertEqual(float(wc_hv[0]), 0.0)
        self.assertEqual(float(wc_hv[1]), 0.0)

        # 3) TENDENCIA_BAJISTA bajo EMA200 con ADX>=24 y MACD_H<0 sí permite Short (j=1)
        wc_bear_ok = step_bot_c_futures(
            px_v, e21_v, e55_v, r24_v, mh_v, pb_v, adx_v, pdi_v, mdi_v, atr_v,
            max_gross_leverage=0.70, regime_code="TENDENCIA_BAJISTA", exit_hysteresis=True,
            e200_v=e200_v, profit_shield=True,
        )
        self.assertLess(float(wc_bear_ok[1]), 0.0)

        # Sobre EMA200 bloquea el Short incluso en TENDENCIA_BAJISTA
        wc_bear_above = step_bot_c_futures(
            px_v, e21_v, e55_v, r24_v, mh_v, pb_v, adx_v, pdi_v, mdi_v, atr_v,
            max_gross_leverage=0.70, regime_code="TENDENCIA_BAJISTA", exit_hysteresis=True,
            e200_v=np.array([98.0, 75.0]), profit_shield=True,
        )
        self.assertEqual(float(wc_bear_above[1]), 0.0)

        # 4) Posición ya abierta en misma dirección NO se recorta (cero churn) con entry_risk_scale=0.55 o block_new_entries=True
        wc_base_open = step_bot_c_futures(
            px_v, e21_v, e55_v, r24_v, mh_v, pb_v, adx_v, pdi_v, mdi_v, atr_v,
            max_gross_leverage=0.70, prev_wc=np.array([0.18, 0.0]), regime_code="MERCADO_LATERAL",
            exit_hysteresis=True, e200_v=e200_v, profit_shield=True, entry_risk_scale=1.0, block_new_entries=False,
        )
        wc_blocked_new = step_bot_c_futures(
            px_v, e21_v, e55_v, r24_v, mh_v, pb_v, adx_v, pdi_v, mdi_v, atr_v,
            max_gross_leverage=0.70, prev_wc=np.array([0.18, 0.0]), regime_code="MERCADO_LATERAL",
            exit_hysteresis=True, e200_v=e200_v, profit_shield=True, entry_risk_scale=0.55, block_new_entries=True,
        )
        self.assertAlmostEqual(float(wc_blocked_new[0]), float(wc_base_open[0]), places=8)
        self.assertEqual(float(wc_blocked_new[1]), 0.0)

    def test_04_universal_sl_cooldown_and_multi_stop_shock(self) -> None:
        coins = ["ADA", "XRP"]
        cfg_c = BotCConfig(
            profit_shield=True,
            universal_sl_cooldown=True,
            sl_cooldown_hours=12,
            multi_stop_cooldown_bars=3,
        )
        pf_c = {
            "bar_step": 10,
            "realized_cash_c": 1000.0,
            "fees_cum": 0.0,
            "units": {"ADA": -1000.0, "XRP": -100.0},
            "entry": {"ADA": 0.12, "XRP": 0.75},
            "entry_fee": {"ADA": 0.06, "XRP": 0.04},
            "sl": {"ADA": 0.125, "XRP": 0.78},
            "tp": {"ADA": 0.10, "XRP": 0.65},
            "peak": {"ADA": 0.12, "XRP": 0.75},
            "trades": [],
        }
        em = step_realtime_futures_protections(
            pf_c, coins,
            perp_prices={"ADA": 0.126, "XRP": 0.79},
            forming_lows={"ADA": 0.119, "XRP": 0.74},
            forming_highs={"ADA": 0.127, "XRP": 0.80},
            atr_map={"ADA": 0.002, "XRP": 0.01},
            vrel_map={"ADA": 1.8, "XRP": 1.9},
            now_time_utc="2026-12-22 22:20 UTC",
            now_ts_iso="2026-12-22 22:20",
            fee_rate=0.0005,
            cfg_c=cfg_c,
        )
        self.assertEqual(len(em), 2)
        self.assertEqual(pf_c["sl_cooldown_until"]["ADA"]["dir"], 0)
        self.assertEqual(pf_c["sl_cooldown_until"]["XRP"]["dir"], 0)
        self.assertEqual(pf_c["consec_losses"], 2)
        self.assertEqual(pf_c["streak_cd_until_step"], 13)

        # Verificar que _step_bot_c_closed_bar bloquea entrada Larga opuesta durante el cooldown universal (dir=0)
        idx = pd.date_range("2026-12-22 16:00", periods=4, freq="4h")
        df_px = pd.DataFrame({"ADA": [0.118, 0.121, 0.127, 0.128], "XRP": [0.74, 0.75, 0.76, 0.765]}, index=idx)
        df_e21 = df_px * 0.96
        df_e55 = df_px * 0.92
        df_r24 = pd.DataFrame({"ADA": [6.0] * 4, "XRP": [1.0] * 4}, index=idx)
        df_mh = pd.DataFrame({"ADA": [0.6] * 4, "XRP": [0.1] * 4}, index=idx)
        df_pb = pd.DataFrame({"ADA": [0.85] * 4, "XRP": [0.50] * 4}, index=idx)
        df_adx = pd.DataFrame({"ADA": [28.0] * 4, "XRP": [18.0] * 4}, index=idx)
        df_pdi = pd.DataFrame({"ADA": [30.0] * 4, "XRP": [20.0] * 4}, index=idx)
        df_mdi = pd.DataFrame({"ADA": [12.0] * 4, "XRP": [19.0] * 4}, index=idx)
        df_atr = df_px * 0.015
        df_vr = pd.DataFrame({"ADA": [1.5] * 4, "XRP": [1.0] * 4}, index=idx)
        reg_s = pd.Series(["TENDENCIA_ALCISTA"] * 4, index=idx)

        pf_bar = {
            "bar_step": 13,
            "realized_cash_c": 1000.0,
            "fees_cum": 0.0,
            "units": {"ADA": 0.0, "XRP": 0.0},
            "entry": {"ADA": 0.0, "XRP": 0.0},
            "entry_fee": {"ADA": 0.0, "XRP": 0.0},
            "sl": {"ADA": 0.0, "XRP": 0.0},
            "tp": {"ADA": 0.0, "XRP": 0.0},
            "peak": {"ADA": 0.0, "XRP": 0.0},
            "cooldown_step": {"ADA": -1, "XRP": -1},
            "sl_cooldown_until": {
                "ADA": {"until": "2026-12-23 10:20", "dir": 0},
            },
            "dates": [idx[2].strftime("%Y-%m-%d %H:%M")],
            "eq_curve": [1000.0],
            "rets": [],
            "trades": [],
        }
        em_bar = bot_main._step_bot_c_closed_bar(
            pf_bar, 3, coins, df_px, df_px * 0.99, df_px * 1.01,
            df_e21, df_e55, df_r24, df_mh, df_pb, df_adx, df_pdi, df_mdi,
            df_atr, df_vr, np.array([0.0001, 0.0001]), regime_series_4h=reg_s,
            open_4h=df_px, cfg_c=cfg_c, ema200_4h=df_px * 0.90,
        )
        self.assertEqual([t for t in em_bar if t["coin"] == "ADA" and t["side_type"] == "LONG"], [])

    def test_05_govern_champion_challenger_bss_promotion_guard(self) -> None:
        champ = {
            "version": 3,
            "oos_brier_score": 0.2100,
            "oos_brier_skill_score": 0.0200,
            "oos_expectancy_pct": 0.15,
            "best_oos_brier": 0.2100,
            "best_oos_expectancy_pct": 0.15,
        }
        degraded_chall = {
            "oos_brier_score": 0.2110,  # dentro de +0.004
            "oos_brier_skill_score": -0.0900,  # < -0.05
            "oos_expectancy_pct": 0.20,
        }

        # Sin guardia: puede promover por tolerancia Brier
        c_open, d_open = govern_champion_challenger(champ, degraded_chall, "2026-06-24", min_challenger_bss=None)
        self.assertTrue(d_open["promoted"])
        self.assertEqual(c_open["version"], 4)

        # Con guardia BSS >= -0.05: rechaza promover el retador degradado
        c_guard, d_guard = govern_champion_challenger(champ, degraded_chall, "2026-06-24", min_challenger_bss=-0.05)
        self.assertFalse(d_guard["promoted"])
        self.assertEqual(c_guard["version"], 3)
        self.assertIn("Veto BSS", d_guard["reason"])


if __name__ == "__main__":
    unittest.main(verbosity=2)
