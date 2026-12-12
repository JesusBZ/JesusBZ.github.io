"""Telemetría de memoria de proceso (RSS / pico RSS) y frescura de datos sin dependencias externas."""
import sys
from typing import Optional, Tuple

RSS_WARN_MB: float = 350.0
RSS_SOFT_MB: float = 400.0
RSS_HARD_MB: float = 450.0


def get_memory_snapshot_mb() -> Tuple[float, float]:
    """Retorna (rss_mb, peak_rss_mb) del proceso actual usando /proc, WinAPI o resource."""
    try:
        rss_kb: Optional[float] = None
        hwm_kb: Optional[float] = None
        with open("/proc/self/status", "r", encoding="utf-8") as fh:
            for line in fh:
                if line.startswith("VmRSS:"):
                    parts = line.split()
                    if len(parts) >= 2:
                        rss_kb = float(parts[1])
                elif line.startswith("VmHWM:"):
                    parts = line.split()
                    if len(parts) >= 2:
                        hwm_kb = float(parts[1])
                if rss_kb is not None and hwm_kb is not None:
                    break
        if rss_kb is not None:
            rss_mb = round(rss_kb / 1024.0, 2)
            peak_mb = round((hwm_kb if hwm_kb is not None else rss_kb) / 1024.0, 2)
            return rss_mb, max(rss_mb, peak_mb)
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
                rss_mb = round(pmc.WorkingSetSize / (1024.0 * 1024.0), 2)
                peak_mb = round(pmc.PeakWorkingSetSize / (1024.0 * 1024.0), 2)
                return rss_mb, max(rss_mb, peak_mb)
        except Exception:
            pass

    try:
        import resource

        usage = float(resource.getrusage(resource.RUSAGE_SELF).ru_maxrss)
        div = 1024.0 * 1024.0 if sys.platform == "darwin" else 1024.0
        val_mb = round(usage / div, 2)
        return val_mb, val_mb
    except Exception:
        return 0.0, 0.0


def get_rss_mb() -> float:
    """Retorna la memoria RSS actual del proceso en MiB."""
    return get_memory_snapshot_mb()[0]


def compute_data_age_s(
    now_epoch: float,
    quote_epoch: Optional[float],
    bar_close_epoch: Optional[float],
    bar_sec: int = 900,
) -> Optional[float]:
    """Calcula la antigüedad efectiva (segundos) considerando última cotización y última vela cerrada."""
    q_ep = float(quote_epoch or 0.0)
    b_ep = float(bar_close_epoch or 0.0)
    if q_ep <= 0.0 and b_ep <= 0.0:
        return None
    ages = []
    if q_ep > 0.0:
        ages.append(max(0.0, float(now_epoch) - q_ep))
    if b_ep > 0.0:
        ages.append(max(0.0, float(now_epoch) - b_ep - float(bar_sec)))
    return max(ages) if ages else None
