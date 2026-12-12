"""Mide memoria (tracemalloc + RSS), lecturas de ledger y tamaño del suite en un ciclo sintético."""
import argparse
from datetime import datetime, timezone
import gc
import json
import os
import pathlib
import shutil
import sys
import tempfile
import time
import tracemalloc
from unittest.mock import patch

BOT_DIR = pathlib.Path(__file__).resolve().parents[1]
TESTS_DIR = BOT_DIR / "tests"
for p in (str(BOT_DIR), str(TESTS_DIR)):
    if p not in sys.path:
        sys.path.insert(0, p)

from _replay_harness import build_synthetic_market_inputs  # noqa: E402


def _measure_rss_mb() -> float:
    try:
        with open("/proc/self/status", "r", encoding="utf-8") as fh:
            for line in fh:
                if line.startswith("VmRSS:"):
                    parts = line.split()
                    if len(parts) >= 2:
                        return round(float(parts[1]) / 1024.0, 2)
    except OSError:
        pass
    if sys.platform.startswith("win"):
        try:
            import ctypes
            from ctypes import wintypes

            class _PROCESS_MEMORY_COUNTERS(ctypes.Structure):
                _fields_ = [
                    ("cb", wintypes.DWORD),
                    ("PageFaultCount", wintypes.DWORD),
                    ("PeakWorkingSetSize", ctypes.c_size_t),
                    ("WorkingSetSize", ctypes.c_size_t),
                    ("QuotaPeakPagedPoolUsage", ctypes.c_size_t),
                    ("QuotaPagedPoolUsage", ctypes.c_size_t),
                    ("QuotaPeakNonPagedPoolUsage", ctypes.c_size_t),
                    ("QuotaNonPagedPoolUsage", ctypes.c_size_t),
                    ("PagefileUsage", ctypes.c_size_t),
                    ("PeakPagefileUsage", ctypes.c_size_t),
                ]

            k32 = ctypes.WinDLL("kernel32", use_last_error=True)
            k32.GetCurrentProcess.restype = wintypes.HANDLE
            fn = getattr(k32, "K32GetProcessMemoryInfo", None)
            if fn is None:
                psapi = ctypes.WinDLL("psapi", use_last_error=True)
                fn = psapi.GetProcessMemoryInfo
            fn.argtypes = [wintypes.HANDLE, ctypes.POINTER(_PROCESS_MEMORY_COUNTERS), wintypes.DWORD]
            fn.restype = wintypes.BOOL
            pmc = _PROCESS_MEMORY_COUNTERS()
            pmc.cb = ctypes.sizeof(pmc)
            if fn(k32.GetCurrentProcess(), ctypes.byref(pmc), pmc.cb):
                return round(pmc.WorkingSetSize / (1024.0 * 1024.0), 2)
        except Exception:
            pass
    try:
        import resource

        usage = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss
        div = 1024.0 * 1024.0 if sys.platform == "darwin" else 1024.0
        return round(float(usage) / div, 2)
    except Exception:
        return 0.0


def main() -> None:
    parser = argparse.ArgumentParser(description="Mide memoria y lecturas de run_cycle en datos sintéticos.")
    parser.add_argument("--out", type=str, default="", help="Ruta opcional donde escribir el JSON de salida.")
    args = parser.parse_args()
    import main as bot_main

    os.environ.pop("RENDER_SYNC_URL", None)
    inputs = build_synthetic_market_inputs()
    coins = inputs["coins"]
    fixed_now = inputs["fixed_now"]
    candles_15m = inputs["candles_15m"]
    candles_1h = inputs["candles_1h"]
    candles_4h = inputs["candles_4h"]
    candles_1d = inputs["candles_1d"]
    snap = inputs["snap"]

    class _MockOracle:
        last_intraday_meta = {"source": "mock"}

        def fetch_intraday_ohlcv(self, _coins, timeframe, limit):
            return {"15m": candles_15m, "1H": candles_1h, "4H": candles_4h}[timeframe]

        def fetch_live_spot_and_futures(self, _coins):
            return {k: dict(v) for k, v in snap.items()}

    class _FrozenDatetime(datetime):
        @classmethod
        def now(cls, tz=None):
            return fixed_now if tz is not None else fixed_now.replace(tzinfo=None)

    with tempfile.TemporaryDirectory() as tmpdir:
        tmp_path = pathlib.Path(tmpdir)
        (tmp_path / "src" / "strategies").mkdir(parents=True, exist_ok=True)
        (tmp_path / "tests").mkdir(parents=True, exist_ok=True)
        shutil.copy2(BOT_DIR / "main.py", tmp_path / "main.py")
        shutil.copy2(BOT_DIR / "src" / "strategies" / "quant_bots_rules.py", tmp_path / "src" / "strategies" / "quant_bots_rules.py")
        shutil.copy2(BOT_DIR / "tests" / "test_bots_rules.py", tmp_path / "tests" / "test_bots_rules.py")

        cached_daily = {
            "day_tag": "2026-12-10",
            "ohlcv_5y": candles_1d,
            "close_5y": inputs["close_5y"],
            "high_5y": inputs["high_5y"],
            "low_5y": inputs["low_5y"],
            "bt_5y": {"metrics": {}},
            "funding_hist": {},
        }
        oracle = _MockOracle()

        ledger_reads = 0
        orig_read_text = pathlib.Path.read_text

        def _spy_read_text(self_p, *a, **kw):
            nonlocal ledger_reads
            if self_p.name == "bot_state_ledger.json":
                ledger_reads += 1
            return orig_read_text(self_p, *a, **kw)

        with patch.object(bot_main, "datetime", _FrozenDatetime):
            cached_daily = bot_main.run_cycle(tmp_path, oracle, coins, 1000.0, cached_daily=cached_daily)
            # Clear cached ledger if present? No, warm cycle populates disk + mem; measure 2nd cycle.
            snap["BTC"]["price"] = float(candles_15m["BTC"]["close"].iloc[-1]) * 1.001
            gc.collect()
            ledger_reads = 0
            tracemalloc.start()
            t0 = time.monotonic()
            with patch.object(pathlib.Path, "read_text", _spy_read_text):
                cached_daily = bot_main.run_cycle(tmp_path, oracle, coins, 1000.0, cached_daily=cached_daily)
            elapsed_s = time.monotonic() - t0
            _, peak_bytes = tracemalloc.get_traced_memory()
            tracemalloc.stop()

        suite_size = (tmp_path / "quant_crypto_suite.json").stat().st_size
        out = {
            "tracemalloc_peak_mb": round(peak_bytes / (1024.0 * 1024.0), 3),
            "rss_mb": _measure_rss_mb(),
            "suite_json_bytes": int(suite_size),
            "ledger_disk_reads_per_cycle": int(ledger_reads),
            "cycle_duration_s": round(elapsed_s, 4),
            "measured_utc": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        }
        out_json = json.dumps(out, indent=2)
        if args.out:
            pathlib.Path(args.out).write_text(out_json + "\n", encoding="utf-8")
        print(out_json)


if __name__ == "__main__":
    main()
