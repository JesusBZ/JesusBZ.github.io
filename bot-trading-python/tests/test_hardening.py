"""Pruebas de endurecimiento (Fases 0, 1 y 2) para telemetría, ledger, memoria y HTTP."""
from datetime import datetime, timezone
import json
import os
import pathlib
import shutil
import socket
import sys
import tempfile
import threading
import time
import unittest
from unittest.mock import patch
import urllib.error
import urllib.request

BOT_DIR = pathlib.Path(__file__).resolve().parents[1]
TESTS_DIR = pathlib.Path(__file__).resolve().parent
for _p in (str(BOT_DIR), str(TESTS_DIR)):
    if _p not in sys.path:
        sys.path.insert(0, _p)

from _replay_harness import build_synthetic_market_inputs, current_library_versions, fingerprint, run_synthetic_replay  # noqa: E402


class TestPhase0Telemetry(unittest.TestCase):
    def test_t01_get_rss_mb_returns_positive_float(self) -> None:
        from src.execution.runtime_metrics import get_memory_snapshot_mb, get_rss_mb

        rss = get_rss_mb()
        self.assertIsInstance(rss, float)
        self.assertGreater(rss, 0.0)
        snap_rss, snap_peak = get_memory_snapshot_mb()
        self.assertIsInstance(snap_rss, float)
        self.assertIsInstance(snap_peak, float)
        self.assertGreater(snap_rss, 0.0)
        self.assertGreaterEqual(snap_peak, snap_rss)

    def test_t02_health_preserves_existing_keys_and_adds_telemetry(self) -> None:
        import main as bot_main
        from main import _atomic_write_json, start_suite_http_server

        with tempfile.TemporaryDirectory() as tmpdir:
            tmp_path = pathlib.Path(tmpdir)
            ledger_obj = {
                "schema_version": "v4_hybrid_3tier",
                "last_sync_utc": "2026-12-10T18:00:00Z",
                "execution_cycles": 7,
                "chain_root_sha256": "deadbeef1234",
                "total_certified_orders": 20,
                "cumulative_certified_orders": 20,
                "telemetry": {"fresh_15m": True},
                "last_cycle_error": "",
            }
            _atomic_write_json(tmp_path / "bot_state_ledger.json", ledger_obj)
            httpd = start_suite_http_server(tmp_path, host="127.0.0.1", port=0)
            port = httpd.server_address[1]
            try:
                with urllib.request.urlopen(f"http://127.0.0.1:{port}/health", timeout=5) as resp:
                    self.assertEqual(resp.status, 200)
                    data = json.loads(resp.read().decode("utf-8"))
                required_prev = {
                    "status",
                    "service",
                    "bots_active",
                    "utc_now",
                    "uptime_seconds",
                    "execution_mode",
                    "plan_profile",
                    "execution_cycles",
                    "last_sync_utc",
                    "last_updated_utc",
                    "chain_root_sha256",
                    "total_certified_orders",
                    "cumulative_certified_orders",
                    "telemetry",
                    "last_cycle_error",
                }
                for key in required_prev:
                    self.assertIn(key, data)
                self.assertEqual(data["bots_active"], 4)
                for key in ("rss_mb", "peak_rss_mb", "thread_count", "last_cycle_duration_s", "data_age_s", "data_veto_code", "phase3_flags_active", "bot_e"):
                    self.assertIn(key, data)
                self.assertEqual(data["phase3_flags_active"], list(bot_main._active_phase3_flags()))
                self.assertIsInstance(data["rss_mb"], (int, float))
                self.assertGreater(data["rss_mb"], 0.0)
                self.assertGreaterEqual(data["peak_rss_mb"], data["rss_mb"])
                self.assertIsInstance(data["thread_count"], int)
                self.assertGreaterEqual(data["thread_count"], 1)
                self.assertIsInstance(data["bot_e"], dict)
                self.assertEqual(set(data["bot_e"].keys()), {"enabled", "last_poll_age_s", "open_positions", "equity_usd", "rss_mb"})
            finally:
                httpd.shutdown()
                httpd.server_close()

    def test_t03_rss_warning_logged_above_350mb(self) -> None:
        import main as bot_main

        inputs = build_synthetic_market_inputs()
        coins = inputs["coins"]
        fixed_now = inputs["fixed_now"]

        class _MockOracle:
            last_intraday_meta = {"source": "mock"}

            def fetch_intraday_ohlcv(self, _coins, timeframe, limit):
                return {"15m": inputs["candles_15m"], "1H": inputs["candles_1h"], "4H": inputs["candles_4h"]}[timeframe]

            def fetch_live_spot_and_futures(self, _coins):
                return {k: dict(v) for k, v in inputs["snap"].items()}

        class _FrozenDatetime(datetime):
            @classmethod
            def now(cls, tz=None):
                return fixed_now if tz is not None else fixed_now.replace(tzinfo=None)

        cached_daily = {
            "day_tag": "2026-12-10",
            "ohlcv_5y": inputs["candles_1d"],
            "close_5y": inputs["close_5y"],
            "high_5y": inputs["high_5y"],
            "low_5y": inputs["low_5y"],
            "bt_5y": {"metrics": {}},
            "funding_hist": {},
        }
        with tempfile.TemporaryDirectory() as tmpdir:
            tmp_path = pathlib.Path(tmpdir)
            old_sync = os.environ.pop("RENDER_SYNC_URL", None)
            try:
                with (
                    patch.object(bot_main, "datetime", _FrozenDatetime),
                    patch.object(bot_main, "get_rss_mb", return_value=375.0),
                    self.assertLogs(bot_main.logger, level="WARNING") as cm,
                ):
                    bot_main.run_cycle(tmp_path, _MockOracle(), coins, 1000.0, cached_daily=cached_daily)
                joined = "\n".join(cm.output)
                self.assertIn("375.0 MB", joined)
                self.assertIn("ciclo normal", joined)
                ledger_t03 = json.loads((tmp_path / "bot_state_ledger.json").read_text(encoding="utf-8"))
                self.assertEqual(
                    ledger_t03["telemetry"]["phase3_flags_active"],
                    list(bot_main._active_phase3_flags()),
                )
                suite_t03 = json.loads((tmp_path / "quant_crypto_suite.json").read_text(encoding="utf-8"))
                self.assertIn("python_source_meta", suite_t03)
                meta_real = bot_main._get_python_source_modules_meta(BOT_DIR)
                self.assertEqual(meta_real["test_bots_rules.py"]["shown_lines"], 80)
            finally:
                if old_sync is not None:
                    os.environ["RENDER_SYNC_URL"] = old_sync


class TestPhase1LedgerIntegrity(unittest.TestCase):
    _seed_tmp: tempfile.TemporaryDirectory
    _seed_dir: pathlib.Path
    _replay: dict
    _orig_ledger_bytes: bytes

    @classmethod
    def setUpClass(cls) -> None:
        cls._seed_tmp = tempfile.TemporaryDirectory()
        cls._seed_dir = pathlib.Path(cls._seed_tmp.name)
        cls._replay = run_synthetic_replay(cls._seed_dir)
        cls._orig_ledger_bytes = (cls._seed_dir / "bot_state_ledger.json").read_bytes()

    @classmethod
    def tearDownClass(cls) -> None:
        cls._seed_tmp.cleanup()

    def _copy_seed_ledger(self, dst_dir: pathlib.Path) -> dict:
        ledger_p = dst_dir / "bot_state_ledger.json"
        ledger_p.write_bytes(self._orig_ledger_bytes)
        shutil.copy2(ledger_p, dst_dir / "bot_state_ledger.json.bak")
        return json.loads(self._orig_ledger_bytes.decode("utf-8"))

    def test_h1_corrupt_primary_recovers_from_valid_bak(self) -> None:
        import main as bot_main

        with tempfile.TemporaryDirectory() as tmpdir:
            tmp_path = pathlib.Path(tmpdir)
            orig_ledger = self._copy_seed_ledger(tmp_path)

            # Caso 1: basura JSON en principal con .bak válido
            (tmp_path / "bot_state_ledger.json").write_text("{CORRUPT_JSON!!!", encoding="utf-8")
            with self.assertLogs(bot_main.logger, level="WARNING"):
                restored = bot_main._read_ledger_with_recovery(tmp_path)
            self.assertEqual(restored["chain_root_sha256"], orig_ledger["chain_root_sha256"])
            self.assertIn("LEDGER_RESTORED_FROM_BAK", bot_main._consume_ledger_recovery_note())
            self.assertEqual(list(tmp_path.glob("bot_state_ledger.corrupt.*.json")), [])

            # Caso 2: JSON válido pero cadena SHA-256 manipulada con .bak válido
            tampered = json.loads(json.dumps(orig_ledger))
            tampered["certified_orders"][0]["price"] = 999999.0
            (tmp_path / "bot_state_ledger.json").write_text(json.dumps(tampered), encoding="utf-8")
            with self.assertLogs(bot_main.logger, level="WARNING"):
                restored2 = bot_main._read_ledger_with_recovery(tmp_path)
            self.assertEqual(restored2["chain_root_sha256"], orig_ledger["chain_root_sha256"])
            self.assertIn("LEDGER_RESTORED_FROM_BAK", bot_main._consume_ledger_recovery_note())
            self.assertEqual(list(tmp_path.glob("bot_state_ledger.corrupt.*.json")), [])

    def test_h1_bak_rotation_respects_10min_interval(self) -> None:
        import main as bot_main

        with tempfile.TemporaryDirectory() as tmpdir:
            tmp_path = pathlib.Path(tmpdir)
            res = self._replay["run0"]
            bot_main._update_persistent_ledger_state(
                tmp_path, res["bots"], res["ledger_chain"]["chain_root_sha256"],
                res["ledger_chain"]["total_certified_orders"], res["certified_orders_chrono"],
                res["portfolios_state"], anchor_sha256=res["ledger_chain"]["anchor_sha256"],
                cumulative_orders=res["ledger_chain"]["cumulative_certified_orders"],
            )
            bot_main._update_persistent_ledger_state(
                tmp_path, res["bots"], res["ledger_chain"]["chain_root_sha256"],
                res["ledger_chain"]["total_certified_orders"], res["certified_orders_chrono"],
                res["portfolios_state"], anchor_sha256=res["ledger_chain"]["anchor_sha256"],
                cumulative_orders=res["ledger_chain"]["cumulative_certified_orders"],
            )
            bak_path = tmp_path / "bot_state_ledger.json.bak"
            self.assertTrue(bak_path.exists())
            bak_bytes_1 = bak_path.read_bytes()

            # Escribir nuevo estado inmediatamente (< 10 min): .bak no debe rotar
            bot_main._update_persistent_ledger_state(
                tmp_path, res["bots"], res["ledger_chain"]["chain_root_sha256"],
                res["ledger_chain"]["total_certified_orders"], res["certified_orders_chrono"],
                res["portfolios_state"], anchor_sha256=res["ledger_chain"]["anchor_sha256"],
                cumulative_orders=res["ledger_chain"]["cumulative_certified_orders"],
            )
            self.assertEqual(bak_path.read_bytes(), bak_bytes_1)

            # Envejecer .bak 650s y volver a persistir -> .bak debe actualizarse con el archivo principal previo
            old_t = os.stat(bak_path).st_mtime - 650.0
            os.utime(bak_path, (old_t, old_t))
            prev_main_bytes = (tmp_path / "bot_state_ledger.json").read_bytes()
            bot_main._update_persistent_ledger_state(
                tmp_path, res["bots"], res["ledger_chain"]["chain_root_sha256"],
                res["ledger_chain"]["total_certified_orders"], res["certified_orders_chrono"],
                res["portfolios_state"], anchor_sha256=res["ledger_chain"]["anchor_sha256"],
                cumulative_orders=res["ledger_chain"]["cumulative_certified_orders"],
            )
            self.assertEqual(bak_path.read_bytes(), prev_main_bytes)

    def test_h2_corrupt_without_bak_quarantines_and_prunes_to_two(self) -> None:
        import main as bot_main

        with tempfile.TemporaryDirectory() as tmpdir:
            tmp_path = pathlib.Path(tmpdir)
            for idx in range(3):
                (tmp_path / "bot_state_ledger.json").write_text(f"{{bad_json_{idx}", encoding="utf-8")
                with self.assertLogs(bot_main.logger, level="WARNING"):
                    st = bot_main._read_ledger_with_recovery(tmp_path)
                self.assertEqual(st, {})
                self.assertIn("LEDGER_QUARANTINED", bot_main._consume_ledger_recovery_note())
                self.assertFalse((tmp_path / "bot_state_ledger.json").exists())
            quarantined = list(tmp_path.glob("bot_state_ledger.corrupt.*.json"))
            self.assertEqual(len(quarantined), 2)

    def _run_12d_gap_scenario(self, tmp_path: pathlib.Path, preserve_on_gap: bool):
        import main as bot_main

        inputs = build_synthetic_market_inputs()
        fixed_now = inputs["fixed_now"]

        class _MockOracle:
            last_intraday_meta = {"source": "mock"}

            def fetch_intraday_ohlcv(self, _coins, timeframe, limit):
                return {"15m": inputs["candles_15m"], "1H": inputs["candles_1h"], "4H": inputs["candles_4h"]}[timeframe]

        class _FrozenDatetime(datetime):
            @classmethod
            def now(cls, tz=None):
                return fixed_now if tz is not None else fixed_now.replace(tzinfo=None)

        disk_obj = self._copy_seed_ledger(tmp_path)
        disk_obj["portfolios"]["bot_a"]["last_closed_bar"] = "2026-11-25 00:00"
        (tmp_path / "bot_state_ledger.json").write_text(json.dumps(disk_obj), encoding="utf-8")
        bot_main._ledger_mem_invalidate(tmp_path)

        with (
            patch.object(bot_main, "datetime", _FrozenDatetime),
            patch.object(bot_main, "PRESERVE_HISTORY_ON_GAP", preserve_on_gap),
            self.assertLogs(bot_main.logger, level="WARNING"),
        ):
            res1 = bot_main.run_four_algorithmic_bots(
                _MockOracle(), inputs["candles_1d"], inputs["close_5y"], inputs["high_5y"], inputs["low_5y"],
                inputs["snap"], base_cap=1000.0, cache_bucket={}, base_dir=tmp_path,
            )
        return disk_obj, res1

    def test_h3_12d_gap_15m_reinitializes_only_bot_a(self) -> None:
        from src.strategies.quant_bots_rules import verify_orders_sha256_chain

        with tempfile.TemporaryDirectory() as tmpdir:
            tmp_path = pathlib.Path(tmpdir)
            disk_obj, res1 = self._run_12d_gap_scenario(tmp_path, preserve_on_gap=False)
            prev_orders = list(disk_obj["certified_orders"])
            prev_b_eq = list(disk_obj["portfolios"]["bot_b"]["eq_curve"])
            prev_c_eq = list(disk_obj["portfolios"]["bot_c"]["eq_curve"])
            prev_d_eq = list(disk_obj["portfolios"]["bot_d"]["eq_curve"])

            self.assertEqual(res1["telemetry"]["bots_reinitialized"], ["bot_a"])
            self.assertEqual(res1["portfolios_state"]["bot_b"]["eq_curve"][: len(prev_b_eq)], prev_b_eq)
            self.assertEqual(res1["portfolios_state"]["bot_c"]["eq_curve"][: len(prev_c_eq)], prev_c_eq)
            self.assertEqual(res1["portfolios_state"]["bot_d"]["eq_curve"][: len(prev_d_eq)], prev_d_eq)

            new_orders = res1["certified_orders_chrono"]
            self.assertEqual(
                [o["sha256"] for o in new_orders[: len(prev_orders)]],
                [o["sha256"] for o in prev_orders],
            )
            ok_chain, _, _, errs = verify_orders_sha256_chain(
                new_orders,
                res1["ledger_chain"]["anchor_sha256"],
                res1["ledger_chain"]["chain_root_sha256"],
            )
            self.assertTrue(ok_chain, errs)

    def test_wave2_gap_preserves_history_bot_a(self) -> None:
        from src.strategies.quant_bots_rules import verify_orders_sha256_chain

        with tempfile.TemporaryDirectory() as tmpdir:
            tmp_path = pathlib.Path(tmpdir)
            disk_obj, res1 = self._run_12d_gap_scenario(tmp_path, preserve_on_gap=True)
            prev_orders = list(disk_obj["certified_orders"])
            prev_a = disk_obj["portfolios"]["bot_a"]
            prev_trades_a = list(prev_a["trades"])
            after_a = res1["portfolios_state"]["bot_a"]

            self.assertEqual(res1["telemetry"]["bots_reinitialized"], [])
            self.assertEqual(res1["telemetry"]["bots_history_preserved"], ["bot_a"])
            self.assertEqual(after_a["inception_utc"], prev_a["inception_utc"])
            self.assertEqual(after_a["eq_curve"][0], prev_a["eq_curve"][0])
            self.assertEqual(after_a["trades"][: len(prev_trades_a)], prev_trades_a)
            self.assertGreater(len(after_a["eq_curve"]), len(prev_a["eq_curve"]))
            gaps_a = after_a.get("history_gaps") or []
            self.assertGreaterEqual(len(gaps_a), 1)
            self.assertEqual(gaps_a[-1]["prev_last_closed_bar"], "2026-11-25 00:00")

            new_orders = res1["certified_orders_chrono"]
            self.assertEqual(
                [o["sha256"] for o in new_orders[: len(prev_orders)]],
                [o["sha256"] for o in prev_orders],
            )
            ok_chain, _, _, errs = verify_orders_sha256_chain(
                new_orders,
                res1["ledger_chain"]["anchor_sha256"],
                res1["ledger_chain"]["chain_root_sha256"],
            )
            self.assertTrue(ok_chain, errs)

    def test_h4_migration_without_forward_start_and_extended_stats(self) -> None:
        import main as bot_main

        inputs = build_synthetic_market_inputs()
        fixed_now = inputs["fixed_now"]

        class _MockOracle:
            last_intraday_meta = {"source": "mock"}

            def fetch_intraday_ohlcv(self, _coins, timeframe, limit):
                return {"15m": inputs["candles_15m"], "1H": inputs["candles_1h"], "4H": inputs["candles_4h"]}[timeframe]

        class _FrozenDatetime(datetime):
            @classmethod
            def now(cls, tz=None):
                return fixed_now if tz is not None else fixed_now.replace(tzinfo=None)

        res0 = self._replay["run0"]
        for bk in ("bot_a", "bot_b", "bot_c", "bot_d"):
            st = res0["bots"][bk]["stats"]
            self.assertIn("sample_days", st)
            self.assertIn("annualization_reliable", st)
            self.assertIn("forward_stats", st)
            if bk == "bot_a":
                self.assertFalse(st["annualization_reliable"])
            else:
                self.assertTrue(st["annualization_reliable"])
            self.assertFalse(res0["portfolios_state"][bk]["forward_start_inferred"])

        with tempfile.TemporaryDirectory() as tmpdir, patch.object(bot_main, "datetime", _FrozenDatetime):
            tmp_path = pathlib.Path(tmpdir)
            oracle = _MockOracle()
            disk_obj = self._copy_seed_ledger(tmp_path)
            for bk in ("bot_a", "bot_b", "bot_c", "bot_d"):
                disk_obj["portfolios"][bk].pop("forward_start_idx", None)
                disk_obj["portfolios"][bk].pop("forward_start_utc", None)
                disk_obj["portfolios"][bk].pop("forward_start_inferred", None)
            (tmp_path / "bot_state_ledger.json").write_text(json.dumps(disk_obj), encoding="utf-8")
            bot_main._ledger_mem_invalidate(tmp_path)

            res_mig = bot_main.run_four_algorithmic_bots(
                oracle, inputs["candles_1d"], inputs["close_5y"], inputs["high_5y"], inputs["low_5y"],
                inputs["snap"], base_cap=1000.0, cache_bucket={}, base_dir=tmp_path,
            )
            for bk in ("bot_a", "bot_b", "bot_c", "bot_d"):
                self.assertTrue(res_mig["portfolios_state"][bk]["forward_start_inferred"])
                self.assertIn("forward_start_idx", res_mig["portfolios_state"][bk])
                self.assertIn("forward_stats", res_mig["bots"][bk]["stats"])

    def test_baseline_fingerprint_unchanged_after_phase1(self) -> None:
        from src.strategies.quant_bots_rules import verify_orders_sha256_chain

        fixture = json.loads((TESTS_DIR / "fixtures" / "replay_fingerprint_baseline.json").read_text(encoding="utf-8"))
        same_env = (
            sys.platform == fixture.get("platform", "win32")
            and current_library_versions() == fixture.get("library_versions")
        )
        if same_env:
            self.assertEqual(fingerprint(self._replay["run0"], exclude_bots=("bot_b", "bot_d")), fixture["run0_ac"])
            self.assertEqual(fingerprint(self._replay["run1"], exclude_bots=("bot_b", "bot_d")), fixture["run1_ac"])
            self.assertEqual(fingerprint(self._replay["run0"], exclude_bots=fixture["excluded"]), fixture["run0"])
            self.assertEqual(fingerprint(self._replay["run1"], exclude_bots=fixture["excluded"]), fixture["run1"])
        else:
            with tempfile.TemporaryDirectory() as cmp_dir:
                replay2 = run_synthetic_replay(pathlib.Path(cmp_dir))
            self.assertEqual(
                fingerprint(self._replay["run0"], exclude_bots=("bot_b", "bot_d")),
                fingerprint(replay2["run0"], exclude_bots=("bot_b", "bot_d")),
            )
            self.assertEqual(
                fingerprint(self._replay["run1"], exclude_bots=("bot_b", "bot_d")),
                fingerprint(replay2["run1"], exclude_bots=("bot_b", "bot_d")),
            )
            self.assertEqual(fingerprint(self._replay["run0"]), fingerprint(replay2["run0"]))
            self.assertEqual(fingerprint(self._replay["run1"]), fingerprint(replay2["run1"]))
            for run_res in (self._replay["run0"], self._replay["run1"]):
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


class TestPhase2MemoryHttpWatchdog(unittest.TestCase):
    def test_m1_ledger_mem_cache_zero_disk_reads_and_equivalence(self) -> None:
        import main as bot_main

        inputs = build_synthetic_market_inputs()
        fixed_now = inputs["fixed_now"]

        class _MockOracle:
            last_intraday_meta = {"source": "mock"}

            def fetch_intraday_ohlcv(self, _coins, timeframe, limit):
                return {"15m": inputs["candles_15m"], "1H": inputs["candles_1h"], "4H": inputs["candles_4h"]}[timeframe]

        class _FrozenDatetime(datetime):
            @classmethod
            def now(cls, tz=None):
                return fixed_now if tz is not None else fixed_now.replace(tzinfo=None)

        oracle = _MockOracle()
        with tempfile.TemporaryDirectory() as d_mem, tempfile.TemporaryDirectory() as d_disk, patch.object(bot_main, "datetime", _FrozenDatetime):
            p_mem = pathlib.Path(d_mem)
            p_disk = pathlib.Path(d_disk)
            cb_mem: dict = {}
            res0 = bot_main.run_four_algorithmic_bots(
                oracle, inputs["candles_1d"], inputs["close_5y"], inputs["high_5y"], inputs["low_5y"],
                inputs["snap"], base_cap=1000.0, cache_bucket=cb_mem, base_dir=p_mem,
            )
            bot_main._update_persistent_ledger_state(
                p_mem, res0["bots"], res0["ledger_chain"]["chain_root_sha256"],
                res0["ledger_chain"]["total_certified_orders"], res0["certified_orders_chrono"],
                res0["portfolios_state"], anchor_sha256=res0["ledger_chain"]["anchor_sha256"],
                cumulative_orders=res0["ledger_chain"]["cumulative_certified_orders"],
            )
            shutil.copy2(p_mem / "bot_state_ledger.json", p_disk / "bot_state_ledger.json")

            snap2 = {k: dict(v) for k, v in inputs["snap"].items()}
            snap2["BTC"]["price"] = float(inputs["candles_15m"]["BTC"]["close"].iloc[-1]) * 1.001

            reads_before = bot_main._LEDGER_DISK_READS
            res_mem1 = bot_main.run_four_algorithmic_bots(
                oracle, inputs["candles_1d"], inputs["close_5y"], inputs["high_5y"], inputs["low_5y"],
                snap2, base_cap=1000.0, cache_bucket=cb_mem, base_dir=p_mem,
            )
            bot_main._update_persistent_ledger_state(
                p_mem, res_mem1["bots"], res_mem1["ledger_chain"]["chain_root_sha256"],
                res_mem1["ledger_chain"]["total_certified_orders"], res_mem1["certified_orders_chrono"],
                res_mem1["portfolios_state"], anchor_sha256=res_mem1["ledger_chain"]["anchor_sha256"],
                cumulative_orders=res_mem1["ledger_chain"]["cumulative_certified_orders"],
            )
            self.assertEqual(bot_main._LEDGER_DISK_READS, reads_before)

            # Equivalencia forzando lectura desde disco sobre el mismo estado inicial
            bot_main._ledger_mem_invalidate(p_disk)
            cb_disk = dict(cb_mem)
            reads_disk_before = bot_main._LEDGER_DISK_READS
            res_disk1 = bot_main.run_four_algorithmic_bots(
                oracle, inputs["candles_1d"], inputs["close_5y"], inputs["high_5y"], inputs["low_5y"],
                snap2, base_cap=1000.0, cache_bucket=cb_disk, base_dir=p_disk,
            )
            self.assertGreater(bot_main._LEDGER_DISK_READS, reads_disk_before)
            self.assertEqual(fingerprint(res_mem1), fingerprint(res_disk1))

    def test_m2_streaming_json_matches_dumps_byte_for_byte(self) -> None:
        from main import _atomic_write_json_stream

        mods_obj = {"main.py": "print('hola')\n# line 2", "quant_bots_rules.py": "x = 1.25"}
        mods_json = json.dumps(mods_obj, separators=(",", ":"), allow_nan=False)
        items = [
            ("meta", {"cycle": 3, "mode": "paper", "arr": [1, 2.5, True, None]}),
            ("algo_bots", {"bot_a": {"final_usd": 1001.25}}),
            ("python_source_modules", None),
        ]
        expected_obj = {
            "meta": {"cycle": 3, "mode": "paper", "arr": [1, 2.5, True, None]},
            "algo_bots": {"bot_a": {"final_usd": 1001.25}},
            "python_source_modules": mods_obj,
        }
        expected_bytes = json.dumps(expected_obj, separators=(",", ":"), allow_nan=False).encode("utf-8")
        with tempfile.TemporaryDirectory() as tmpdir:
            target = pathlib.Path(tmpdir) / "suite_test.json"
            _atomic_write_json_stream(target, items, prejson={"python_source_modules": mods_json})
            self.assertEqual(target.read_bytes(), expected_bytes)

    def test_m3_gzip_stream_cache_reuses_same_mtime(self) -> None:
        import gzip
        from main import _atomic_write_json, start_suite_http_server

        with tempfile.TemporaryDirectory() as tmpdir:
            tmp_path = pathlib.Path(tmpdir)
            suite_obj = {"meta": {"ok": True}, "rows": list(range(500))}
            suite_p = tmp_path / "quant_crypto_suite.json"
            _atomic_write_json(suite_p, suite_obj)
            httpd = start_suite_http_server(tmp_path, host="127.0.0.1", port=0)
            port = httpd.server_address[1]
            open_count = 0
            orig_open = pathlib.Path.open

            def _spy_open(self_p, *a, **kw):
                nonlocal open_count
                if self_p.name == "quant_crypto_suite.json":
                    open_count += 1
                return orig_open(self_p, *a, **kw)

            try:
                with patch.object(pathlib.Path, "open", _spy_open):
                    for _ in range(3):
                        req = urllib.request.Request(
                            f"http://127.0.0.1:{port}/api/suite",
                            headers={"Accept-Encoding": "gzip"},
                        )
                        with urllib.request.urlopen(req, timeout=5) as resp:
                            self.assertEqual(resp.status, 200)
                            raw = gzip.decompress(resp.read())
                            self.assertEqual(json.loads(raw.decode("utf-8")), suite_obj)
                self.assertEqual(open_count, 1)
            finally:
                httpd.shutdown()
                httpd.server_close()

    def test_m4_memory_guard_skips_bg_ml_above_soft_and_rollover_above_hard(self) -> None:
        import main as bot_main

        inputs = build_synthetic_market_inputs()
        coins = inputs["coins"]
        fixed_now = inputs["fixed_now"]
        rollover_calls = 0

        class _MockOracle:
            last_intraday_meta = {"source": "mock"}

            def fetch_5y_daily_ohlcv(self, _coins, days=1825):
                nonlocal rollover_calls
                rollover_calls += 1
                return inputs["candles_1d"]

            def fetch_intraday_ohlcv(self, _coins, timeframe, limit):
                return {"15m": inputs["candles_15m"], "1H": inputs["candles_1h"], "4H": inputs["candles_4h"]}[timeframe]

            def fetch_live_spot_and_futures(self, _coins):
                return {k: dict(v) for k, v in inputs["snap"].items()}

        class _FrozenDatetime(datetime):
            @classmethod
            def now(cls, tz=None):
                return fixed_now if tz is not None else fixed_now.replace(tzinfo=None)

        cached_daily = {
            "day_tag": "2026-12-09",  # distinto de fixed_now (2026-12-10) -> dispara rollover
            "ohlcv_5y": inputs["candles_1d"],
            "close_5y": inputs["close_5y"],
            "high_5y": inputs["high_5y"],
            "low_5y": inputs["low_5y"],
            "bt_5y": {"metrics": {}},
            "funding_hist": {},
            "ens_4h_key": ("stale-key", 1),
            "ens_4h_models": ({"version": 1, "oos_brier_score": 0.2, "oos_expectancy_pct": 0.1}, {"reason": "ok"}),
        }
        with tempfile.TemporaryDirectory() as tmpdir:
            tmp_path = pathlib.Path(tmpdir)
            old_sync = os.environ.pop("RENDER_SYNC_URL", None)
            prev_deferred = bot_main._ROLLOVER_DEFERRED
            try:
                bot_main._ROLLOVER_DEFERRED = False
                with (
                    patch.object(bot_main, "datetime", _FrozenDatetime),
                    patch.object(bot_main, "get_rss_mb", return_value=460.0),
                    self.assertLogs(bot_main.logger, level="WARNING") as cm,
                ):
                    out_bucket = bot_main.run_cycle(tmp_path, _MockOracle(), coins, 1000.0, cached_daily=cached_daily)
                self.assertEqual(rollover_calls, 0)
                self.assertNotIn("ens_4h_future", out_bucket)
                self.assertIn("Rollover diario pospuesto", "\n".join(cm.output))
                self.assertTrue((tmp_path / "quant_crypto_suite.json").exists())
            finally:
                bot_main._ROLLOVER_DEFERRED = prev_deferred
                if old_sync is not None:
                    os.environ["RENDER_SYNC_URL"] = old_sync

    def test_m5_http_semaphore_returns_503_busy_when_saturated(self) -> None:
        from main import start_suite_http_server

        with tempfile.TemporaryDirectory() as tmpdir:
            tmp_path = pathlib.Path(tmpdir)
            httpd = start_suite_http_server(tmp_path, host="127.0.0.1", port=0, max_concurrent=1)
            port = httpd.server_address[1]
            sock = socket.create_connection(("127.0.0.1", port), timeout=5.0)
            try:
                # Mantener ocupado el único slot enviando cabeceras sin la línea vacía final
                sock.sendall(b"GET /health HTTP/1.1\r\nHost: 127.0.0.1\r\n")
                time.sleep(0.15)
                with self.assertRaises(urllib.error.HTTPError) as ctx:
                    urllib.request.urlopen(f"http://127.0.0.1:{port}/health", timeout=3)
                self.assertEqual(ctx.exception.code, 503)
                body = json.loads(ctx.exception.read().decode("utf-8"))
                self.assertEqual(body, {"status": "busy"})
                sock.sendall(b"Connection: close\r\n\r\n")
                resp_raw = sock.recv(4096)
                self.assertIn(b"200 OK", resp_raw)
            finally:
                sock.close()
                time.sleep(0.1)
                httpd.shutdown()
                httpd.server_close()

    def test_m6_client_ip_rightmost_hop_and_rate_limiter_lru(self) -> None:
        from main import _SlidingWindowRateLimiter, _resolve_client_ip

        # Salto forjado a la izquierda debe ignorarse; se toma el agregado por el proxy a la derecha
        self.assertEqual(_resolve_client_ip("1.2.3.4, 9.9.9.9", "10.0.0.1"), "9.9.9.9")
        self.assertEqual(_resolve_client_ip("spoofed_garbage, 8.8.4.4", "10.0.0.1"), "8.8.4.4")
        self.assertEqual(_resolve_client_ip("1.2.3.4, not_an_ip", "10.0.0.1"), "10.0.0.1")
        self.assertEqual(_resolve_client_ip("", "10.0.0.2"), "10.0.0.2")

        rl = _SlidingWindowRateLimiter(max_keys=10)
        for i in range(50):
            self.assertTrue(rl.allow(f"ip:{i}", max_hits=5, window_sec=60.0))
        self.assertLessEqual(len(rl._buckets), 10)
        self.assertNotIn("ip:0", rl._buckets)
        self.assertIn("ip:49", rl._buckets)

    def test_m7_stale_data_vetoes_new_entries_only_and_allows_exits(self) -> None:
        import main as bot_main

        inputs = build_synthetic_market_inputs()
        coins = inputs["coins"]
        fixed_now = inputs["fixed_now"]

        # Construir velas 15m donde la última barra real con volumen > 0 cerró hace 25 min (13:57 UTC vs 14:22 UTC -> bar open 13:42, o 13:45 -> cierre 14:00 = 22m)
        stale_15m = {k: v.copy() for k, v in inputs["candles_15m"].items()}
        for c in coins:
            # Poner volumen=0 en la penúltima vela (14:00->14:15) y la en formación (14:15), así última real cerrada es 13:45 (cierra 14:00, 22 min atrás => data_age = 22m - 15m = 420s > 180s)
            stale_15m[c].iloc[-1, stale_15m[c].columns.get_loc("volume")] = 0.0
            stale_15m[c].iloc[-2, stale_15m[c].columns.get_loc("volume")] = 0.0

        class _FreshOracle:
            last_intraday_meta = {"source": "mock"}

            def fetch_intraday_ohlcv(self, _coins, timeframe, limit):
                return {"15m": inputs["candles_15m"], "1H": inputs["candles_1h"], "4H": inputs["candles_4h"]}[timeframe]

        class _StaleOracle:
            last_intraday_meta = {"source": "mock"}

            def fetch_intraday_ohlcv(self, _coins, timeframe, limit):
                return {"15m": stale_15m, "1H": inputs["candles_1h"], "4H": inputs["candles_4h"]}[timeframe]

        class _FrozenDatetime(datetime):
            @classmethod
            def now(cls, tz=None):
                return fixed_now if tz is not None else fixed_now.replace(tzinfo=None)

        with tempfile.TemporaryDirectory() as tmpdir, patch.object(bot_main, "datetime", _FrozenDatetime):
            tmp_path = pathlib.Path(tmpdir)
            res0 = bot_main.run_four_algorithmic_bots(
                _FreshOracle(), inputs["candles_1d"], inputs["close_5y"], inputs["high_5y"], inputs["low_5y"],
                inputs["snap"], base_cap=1000.0, cache_bucket={}, base_dir=tmp_path,
            )
            self.assertIsNone(res0["telemetry"]["data_freshness"]["veto_code"])
            self.assertFalse(res0["telemetry"]["data_freshness"]["stale"])

            # Retroceder last_closed_bar 1 barra en el ledger para forzar evaluación incremental con datos obsoletos y posición abierta con SL activo
            pfs_mod = json.loads(json.dumps(res0["portfolios_state"]))
            prev_orders_count = res0["ledger_chain"]["cumulative_certified_orders"]
            pfs_mod["bot_a"]["last_closed_bar"] = "2026-12-10 14:00"
            pfs_mod["bot_a"]["units"]["SOL"] = 1.0
            pfs_mod["bot_a"]["entry"]["SOL"] = float(inputs["snap"]["SOL"]["price"]) * 1.10
            pfs_mod["bot_a"]["sl"]["SOL"] = float(inputs["snap"]["SOL"]["price"]) * 1.05  # fuerza cierre por SL en tiempo real
            bot_main._update_persistent_ledger_state(
                tmp_path, res0["bots"], res0["ledger_chain"]["chain_root_sha256"],
                res0["ledger_chain"]["total_certified_orders"], res0["certified_orders_chrono"],
                pfs_mod, anchor_sha256=res0["ledger_chain"]["anchor_sha256"],
                cumulative_orders=prev_orders_count,
            )

            with self.assertLogs(bot_main.logger, level="WARNING") as cm:
                res_stale = bot_main.run_four_algorithmic_bots(
                    _StaleOracle(), inputs["candles_1d"], inputs["close_5y"], inputs["high_5y"], inputs["low_5y"],
                    inputs["snap"], base_cap=1000.0, cache_bucket={}, base_dir=tmp_path,
                )
            df_meta = res_stale["telemetry"]["data_freshness"]
            self.assertTrue(df_meta["stale"])
            self.assertEqual(df_meta["veto_code"], "STALE_DATA")
            self.assertGreater(df_meta["data_age_s"], 180.0)
            self.assertIn("STALE_DATA", "\n".join(cm.output))
            new_orders = res_stale["certified_orders_chrono"][len(res0["certified_orders_chrono"]) :]
            self.assertFalse(any(o["side_type"] in ("BUY", "LONG", "SHORT") for o in new_orders))
            self.assertTrue(any(o["bot_id"] == "bot_a" and o["coin"] == "SOL" and o["side_type"] == "SELL" for o in new_orders))


class TestWave2(unittest.TestCase):
    def test_env_int_parsing_and_clamping(self) -> None:
        import main as bot_main

        var_name = "_TEST_WAVE2_PROXY_HOPS"
        env_clean = {k: v for k, v in os.environ.items() if k != var_name}
        with patch.dict(os.environ, env_clean, clear=True):
            self.assertEqual(bot_main._env_int(var_name, 1, 0, 5), 1)
        with patch.dict(os.environ, {var_name: "1"}, clear=False):
            self.assertEqual(bot_main._env_int(var_name, 1, 0, 5), 1)
        with patch.dict(os.environ, {var_name: "abc"}, clear=False), self.assertLogs(bot_main.logger, level="WARNING"):
            self.assertEqual(bot_main._env_int(var_name, 1, 0, 5), 1)
        with patch.dict(os.environ, {var_name: "9"}, clear=False), self.assertLogs(bot_main.logger, level="WARNING"):
            self.assertEqual(bot_main._env_int(var_name, 1, 0, 5), 5)

    def test_source_excerpt_truncation(self) -> None:
        import main as bot_main

        txt_300 = "\n".join(f"line_{i} = {i}" for i in range(300))
        ex_300 = bot_main._source_excerpt(txt_300, "big.py", max_lines=80)
        lines_300 = ex_300.splitlines()
        self.assertEqual(len(lines_300), 82)
        self.assertIn("Vista parcial", ex_300)
        self.assertNotIn("line_80 =", ex_300)

        txt_10 = "\n".join(f"line_{i} = {i}" for i in range(10))
        ex_10 = bot_main._source_excerpt(txt_10, "small.py", max_lines=80)
        lines_10 = ex_10.splitlines()
        self.assertEqual(len(lines_10), 7)
        self.assertIn("line_4 = 4", ex_10)
        self.assertNotIn("line_5 = 5", ex_10)

    def test_load_python_source_modules_excerpt_and_test_count(self) -> None:
        import main as bot_main

        mods, n_tests = bot_main._load_python_source_modules_and_tests(BOT_DIR)
        self.assertEqual(set(mods.keys()), {"quant_bots_rules.py", "main.py", "test_bots_rules.py"})
        for lbl, excerpt in mods.items():
            self.assertLessEqual(len(excerpt.splitlines()), 83, msg=f"Demasiadas líneas en {lbl}")
            self.assertIn("Vista parcial", excerpt)
        self.assertEqual(n_tests, 53)

    def test_build_bot_configs_from_flags(self) -> None:
        import main as bot_main

        with self.assertLogs(bot_main.logger, level="WARNING") as cm:
            cfgs = bot_main._build_bot_configs_from_flags(["slippage_mode", "use_net_rr", "foo"])
        self.assertIn("foo", "\n".join(cm.output))
        self.assertTrue(cfgs["gatekeeper"].use_net_rr)
        self.assertEqual(cfgs["gatekeeper"].net_rr_min, 1.30)
        self.assertEqual(cfgs["bot_b"].slippage_mode, "spread_half_plus")
        self.assertEqual(cfgs["bot_c"].slippage_mode, "spread_half_plus")
        self.assertEqual(cfgs["bot_d"].slippage_mode, "spread_half_plus")
        self.assertFalse(cfgs["bot_a"].rank_candidates)

    def test_active_phase3_flags_env_override(self) -> None:
        import main as bot_main

        env_clean = {k: v for k, v in os.environ.items() if k != "QUANT_PHASE3_FLAGS"}
        with patch.dict(os.environ, env_clean, clear=True):
            self.assertEqual(bot_main._active_phase3_flags(), bot_main.PHASE3_WAVE1_FLAGS)
        with patch.dict(os.environ, {"QUANT_PHASE3_FLAGS": "none"}, clear=False):
            self.assertEqual(bot_main._active_phase3_flags(), ())
        with patch.dict(os.environ, {"QUANT_PHASE3_FLAGS": "rank_candidates_a, slippage_b"}, clear=False):
            self.assertEqual(bot_main._active_phase3_flags(), ("rank_candidates_a", "slippage_b"))


if __name__ == "__main__":
    unittest.main()
