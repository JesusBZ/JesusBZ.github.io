"""
Ejecutor daemon aislado de BOT E ("Maker-First" 5m USDT-SWAP) y cliente REST público OKX.

Aislado completamente de `bot_state_ledger.json`:
  - Persiste su propio estado en `bot_e_state.json` (atómico `os.replace`, <= 1 MB)
  - Mantiene su propia cadena SHA-256 con `GENESIS_HASH_E` reutilizando helpers de `quant_bots_rules.py`
  - Respeta límites de tasa OKX públicos (<= 10 req / 2 s), backoff con jitter, watchdog 60 s y guardia RSS
"""
from __future__ import annotations

from collections import deque
import copy
from datetime import datetime, timezone
import gzip
import json
import logging
import os
import pathlib
import random
import ssl
import threading
import time
import urllib.error
import urllib.request
from urllib.parse import urlencode, urlsplit
from typing import Any, Callable, Deque, Dict, List, Optional, Tuple

from src.execution.runtime_metrics import RSS_HARD_MB, RSS_SOFT_MB, get_rss_mb
from src.strategies.bot_e_scalper import (
    GENESIS_HASH_E,
    BotEConfig,
    BotEEngine,
    MarketInfo,
    evaluate_scalping_readiness,
    iso_utc,
    symbol_tradeable,
)
from src.strategies.quant_bots_rules import (
    append_orders_sha256_chain,
    rollup_orders_sha256_window,
    sign_orders_sha256_chain,
    verify_orders_sha256_chain,
)

logger = logging.getLogger("bot_e_runner")

_OKX_ALLOWED_HOSTS = {"www.okx.com"}
_MAX_RESP_BYTES = 4 * 1024 * 1024  # 4 MB
_BOT_E_SCHEMA = "bot_e_v1"


def _safe_float(val: Any, default: float = 0.0) -> float:
    try:
        v = float(val)
        return v if (v == v and abs(v) != float("inf")) else default
    except (TypeError, ValueError):
        return default


def _replace_atomic(src_tmp: pathlib.Path, dst: pathlib.Path, attempts: int = 5) -> None:
    for i in range(max(1, attempts)):
        try:
            os.replace(src_tmp, dst)
            return
        except (PermissionError, OSError):
            if i == attempts - 1:
                raise
            time.sleep(0.05 * (i + 1))


class OkxPublicClient:
    """Cliente REST público solo-lectura de OKX v5 (urllib + TLS >= 1.2 + throttling <= 10 req/2 s)."""

    def __init__(self, base_url: str = "https://www.okx.com", timeout_sec: float = 8.0) -> None:
        self.base_url = base_url.rstrip("/")
        self.timeout_sec = float(timeout_sec)
        self._ssl_ctx = ssl.create_default_context()
        self._ssl_ctx.minimum_version = ssl.TLSVersion.TLSv1_2
        self._rate_lock = threading.Lock()
        self._req_times: Deque[float] = deque()

    def _pace(self) -> None:
        while True:
            wait_s = 0.0
            now = time.monotonic()
            with self._rate_lock:
                while self._req_times and (now - self._req_times[0]) >= 2.0:
                    self._req_times.popleft()
                if len(self._req_times) < 10:
                    self._req_times.append(now)
                    return
                wait_s = max(0.02, 2.0 - (now - self._req_times[0]) + 0.02)
            time.sleep(wait_s)

    def _get_json(self, path: str, params: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
        qs = f"?{urlencode(params)}" if params else ""
        url = f"{self.base_url}{path}{qs}"
        parsed = urlsplit(url)
        host = (parsed.hostname or "").lower()
        if parsed.scheme.lower() != "https" or host not in _OKX_ALLOWED_HOSTS:
            raise ValueError(f"Host OKX no permitido: {url}")

        last_exc: Optional[Exception] = None
        for attempt in range(4):
            self._pace()
            req = urllib.request.Request(
                url,
                headers={"Accept": "application/json", "User-Agent": "JBZ-BotE-Paper/1.0"},
                method="GET",
            )
            try:
                with urllib.request.urlopen(req, timeout=self.timeout_sec, context=self._ssl_ctx) as resp:
                    status = int(getattr(resp, "status", 200))
                    if status == 429 or status >= 500:
                        raise urllib.error.HTTPError(url, status, f"HTTP {status}", resp.headers, None)
                    raw = resp.read(_MAX_RESP_BYTES + 1)
                    if len(raw) > _MAX_RESP_BYTES:
                        raise ValueError(f"Respuesta OKX excede {_MAX_RESP_BYTES} bytes")
                    payload = json.loads(raw.decode("utf-8"))
                    if str(payload.get("code", "0")) != "0":
                        raise RuntimeError(f"Error API OKX ({path}): {payload.get('code')} {payload.get('msg')}")
                    return payload
            except urllib.error.HTTPError as exc_http:
                last_exc = exc_http
                if exc_http.code not in (429, 500, 502, 503, 504) or attempt >= 3:
                    raise
            except (urllib.error.URLError, TimeoutError, OSError, json.JSONDecodeError) as exc_net:
                last_exc = exc_net
                if attempt >= 3:
                    raise
            backoff = 0.5 * (2 ** attempt) + random.uniform(0.0, 0.25)
            time.sleep(backoff)
        raise RuntimeError(f"Fallo agotado en {url}: {last_exc}")

    def get_swap_tickers(self) -> Dict[str, Dict[str, Any]]:
        """Una llamada masiva SWAP: devuelve tickers -USDT-SWAP indexados por moneda base."""
        data = self._get_json("/api/v5/market/tickers", {"instType": "SWAP"}).get("data") or []
        out: Dict[str, Dict[str, Any]] = {}
        for row in data:
            inst = str(row.get("instId") or "")
            if not inst.endswith("-USDT-SWAP"):
                continue
            coin = inst[:-10]
            last = _safe_float(row.get("last"))
            if last <= 0.0:
                continue
            bid = _safe_float(row.get("bidPx"), last) or last
            ask = _safe_float(row.get("askPx"), last) or last
            if ask < bid:
                ask = bid
            mid = 0.5 * (bid + ask)
            spread_bps = ((ask - bid) / mid) * 10000.0 if mid > 0.0 else 0.0
            vol_ccy = _safe_float(row.get("volCcy24h"))
            turnover_usd = vol_ccy * last if vol_ccy > 0.0 else (_safe_float(row.get("vol24h")) * last)
            out[coin] = {
                "coin": coin,
                "inst_id": inst,
                "last": last,
                "bid": bid,
                "ask": ask,
                "bid_sz": _safe_float(row.get("bidSz"), 0.0),
                "ask_sz": _safe_float(row.get("askSz"), 0.0),
                "spread_bps": spread_bps,
                "turnover_24h_usd": turnover_usd,
                "ts_ms": int(_safe_float(row.get("ts"), 0.0)),
            }
        return out

    def get_candles_5m(self, inst_id: str, limit: int = 300) -> List[Tuple[int, float, float, float, float, float]]:
        """Obtiene velas 5m CONFIRMADAS (`confirm == '1'`) en orden cronológico ascendente."""
        lim = max(1, min(300, int(limit)))
        rows = self._get_json("/api/v5/market/candles", {"instId": inst_id, "bar": "5m", "limit": lim}).get("data") or []
        return self._parse_confirmed_candles(rows)

    def get_history_candles_5m(
        self,
        inst_id: str,
        after_ms: Optional[int] = None,
        limit: int = 100,
    ) -> List[Tuple[int, float, float, float, float, float]]:
        """Paginación de histórico 5m (`/api/v5/market/history-candles`), solo velas confirmadas."""
        params: Dict[str, Any] = {"instId": inst_id, "bar": "5m", "limit": max(1, min(100, int(limit)))}
        if after_ms is not None:
            params["after"] = int(after_ms)
        rows = self._get_json("/api/v5/market/history-candles", params).get("data") or []
        return self._parse_confirmed_candles(rows)

    @staticmethod
    def _parse_confirmed_candles(rows: List[List[Any]]) -> List[Tuple[int, float, float, float, float, float]]:
        by_ts: Dict[int, Tuple[int, float, float, float, float, float]] = {}
        for r in rows:
            if len(r) < 9 or str(r[8]) != "1":
                continue
            ts_s = int(float(r[0]) // 1000)
            o_v, h_v, l_v, c_v = _safe_float(r[1]), _safe_float(r[2]), _safe_float(r[3]), _safe_float(r[4])
            v_v = _safe_float(r[5])
            if c_v <= 0.0 or h_v < l_v:
                continue
            by_ts[ts_s] = (ts_s, o_v, h_v, l_v, c_v, v_v)
        return [by_ts[k] for k in sorted(by_ts.keys())]

    def get_instruments(self) -> Dict[str, Dict[str, float]]:
        """Metadatos mínimos (`lotSz`, `minSz`, `ctVal`, `tickSz`) de contratos USDT-SWAP activos."""
        rows = self._get_json("/api/v5/public/instruments", {"instType": "SWAP"}).get("data") or []
        out: Dict[str, Dict[str, float]] = {}
        for row in rows:
            inst = str(row.get("instId") or "")
            if not inst.endswith("-USDT-SWAP") or str(row.get("state") or "live") != "live":
                continue
            coin = inst[:-10]
            out[coin] = {
                "lotSz": max(1e-9, _safe_float(row.get("lotSz"), 0.01)),
                "minSz": max(1e-9, _safe_float(row.get("minSz"), 0.01)),
                "ctVal": max(1e-9, _safe_float(row.get("ctVal"), 1.0)),
                "tickSz": max(1e-9, _safe_float(row.get("tickSz"), 0.01)),
            }
        return out

    def get_funding(self, inst_id: str) -> Optional[float]:
        """Tasa de funding 8h vigente/estimada para un perpetuo SWAP."""
        rows = self._get_json("/api/v5/public/funding-rate", {"instId": inst_id}).get("data") or []
        if not rows:
            return None
        val = _safe_float(rows[0].get("fundingRate"), float("nan"))
        return val if val == val else None

    def get_funding_history(
        self,
        inst_id: str,
        after_ms: Optional[int] = None,
        limit: int = 100,
    ) -> List[Tuple[int, float]]:
        """Histórico de liquidaciones funding 8h en orden ascendente `(ts_sec, rate)`."""
        params: Dict[str, Any] = {"instId": inst_id, "limit": max(1, min(100, int(limit)))}
        if after_ms is not None:
            params["after"] = int(after_ms)
        rows = self._get_json("/api/v5/public/funding-rate-history", params).get("data") or []
        out: Dict[int, float] = {}
        for r in rows:
            ts_s = int(float(r.get("fundingTime", 0)) // 1000)
            rate = _safe_float(r.get("fundingRate"), float("nan"))
            if ts_s > 0 and rate == rate:
                out[ts_s] = rate
        return [(k, out[k]) for k in sorted(out.keys())]


class BotERunner:
    """Hilo daemon aislado para BOT E con polling cada 5s, cadena SHA-256 propia y estado en `bot_e_state.json`."""

    def __init__(
        self,
        base_dir: pathlib.Path,
        cfg: BotEConfig = BotEConfig(),
        client: Optional[Any] = None,
        clock: Callable[[], float] = time.time,
        rss_fn: Callable[[], float] = get_rss_mb,
        start_thread: bool = True,
    ) -> None:
        self.base_dir = pathlib.Path(base_dir)
        self.cfg = cfg
        self.client = client if client is not None else OkxPublicClient()
        self.clock = clock
        self.rss_fn = rss_fn

        self._lock = threading.Lock()
        self._stop_event = threading.Event()
        self._thread: Optional[threading.Thread] = None

        self.state_path = self.base_dir / "bot_e_state.json"
        self.engine = BotEEngine(cfg=cfg, symbols=list(cfg.anchor_symbols))
        self.certified_orders: List[Dict[str, Any]] = []
        self.chain_anchor: str = GENESIS_HASH_E
        self.chain_root: str = GENESIS_HASH_E
        self.cumulative_orders: int = 0

        self.last_bar_ts: Dict[str, int] = {}
        self.forming_bars: Dict[str, Tuple[int, float, float, float]] = {}
        self.instruments_cache: Dict[str, Dict[str, float]] = {}
        self.instruments_ts: float = 0.0
        self.universe_ts: float = 0.0
        self.funding_cache: Dict[str, Optional[float]] = {}
        self.funding_ts: float = 0.0

        self.last_poll_ts: float = 0.0
        self.last_ticker_ts: float = 0.0
        self.last_candle_check_ts: float = 0.0
        self.last_save_ts: float = 0.0
        self.last_flush_mono: float = -100.0
        self.dirty: bool = False
        self.last_hard_rss_warn_ts: float = 0.0
        self.last_error: str = ""
        self.last_rss_mb: float = 0.0
        self.last_readiness: Dict[str, Any] = evaluate_scalping_readiness({}, 0.0, None, float(self.clock()), self.cfg)

        self._load_state_or_reset()
        if start_thread:
            self.start()

    def start(self) -> None:
        if self._thread is not None and self._thread.is_alive():
            return
        self._stop_event.clear()
        self._thread = threading.Thread(target=self._run_loop, name="bot-e-runner", daemon=True)
        self._thread.start()
        logger.info("Hilo daemon BOT E iniciado (poll=%.1fs, paper SWAP).", self.cfg.poll_sec)

    def stop(self, timeout: float = 10.0) -> None:
        self._stop_event.set()
        if self._thread is not None and self._thread.is_alive():
            self._thread.join(timeout=timeout)
        with self._lock:
            self._persist_state_locked(force=True)
        logger.info("BOT E detenido ordenadamente y estado persistido.")

    def _run_loop(self) -> None:
        while not self._stop_event.is_set():
            try:
                self.step_once()
            except Exception as exc:
                self.last_error = str(exc)
                logger.warning("Aviso en ciclo BOT E: %s", exc)
            if self._stop_event.wait(float(self.cfg.poll_sec)):
                break

    def _quarantine_corrupt_locked(self, reason: str) -> None:
        if self.state_path.exists():
            ts_tag = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ")
            q_path = self.base_dir / f"bot_e_state.corrupt.{ts_tag}.json"
            try:
                os.replace(self.state_path, q_path)
            except OSError:
                pass
            corrupts = sorted(self.base_dir.glob("bot_e_state.corrupt.*.json"), key=lambda p: p.name)
            for old_f in corrupts[:-2]:
                try:
                    old_f.unlink()
                except OSError:
                    pass
        logger.warning("Estado corrupto de BOT E puesto en cuarentena (%s); reiniciando limpio.", reason)

    def _load_state_or_reset(self) -> None:
        if not self.state_path.exists():
            return
        try:
            raw = json.loads(self.state_path.read_text(encoding="utf-8"))
            if not isinstance(raw, dict) or raw.get("schema") != _BOT_E_SCHEMA:
                raise ValueError("Esquema inválido en bot_e_state.json")
            orders = list(raw.get("certified_orders") or [])
            anchor = str(raw.get("anchor_sha256") or GENESIS_HASH_E)
            root = str(raw.get("chain_root_sha256") or GENESIS_HASH_E)
            ok, _, _, errs = verify_orders_sha256_chain(orders, anchor, root)
            if not ok:
                raise ValueError(f"Cadena SHA-256 inválida: {errs[:2]}")
            eng_data = raw.get("engine") or {}
            self.engine = BotEEngine.from_state(eng_data, cfg=self.cfg)
            self.certified_orders = orders
            self.chain_anchor = anchor
            self.chain_root = root
            self.cumulative_orders = int(raw.get("cumulative_certified_orders", len(orders)))
            self.last_bar_ts = {str(k): int(v) for k, v in (raw.get("last_bar_ts") or {}).items()}
            uni = [str(x) for x in (raw.get("universe") or self.engine.universe)]
            if uni:
                self.engine.set_universe(uni)
            logger.info("BOT E restaurado desde disco (%d órdenes certificadas).", len(self.certified_orders))
        except Exception as exc:
            self._quarantine_corrupt_locked(str(exc))
            self.engine = BotEEngine(cfg=self.cfg, symbols=list(self.cfg.anchor_symbols))
            self.certified_orders = []
            self.chain_anchor = GENESIS_HASH_E
            self.chain_root = GENESIS_HASH_E
            self.cumulative_orders = 0
            self.last_bar_ts = {}

    def _append_chain_events_locked(self, new_events: List[Dict[str, Any]]) -> None:
        if not new_events:
            return
        for ev in new_events:
            ev.setdefault("bot_id", "bot_e")
            ev.setdefault("bot_code", "BOT E")
        if not self.certified_orders and self.chain_anchor == GENESIS_HASH_E and self.cumulative_orders == 0:
            signed, root = sign_orders_sha256_chain([dict(e) for e in new_events], GENESIS_HASH_E, start_seq=1)
            self.certified_orders = signed
            self.chain_root = root
            self.chain_anchor = GENESIS_HASH_E
        else:
            start_s = self.cumulative_orders + 1 if not self.certified_orders else None
            self.certified_orders, self.chain_root = append_orders_sha256_chain(
                self.certified_orders, new_events, genesis_hash=self.chain_anchor, start_seq=start_s
            )
        self.cumulative_orders += len(new_events)
        if len(self.certified_orders) > 600:
            self.certified_orders, self.chain_anchor = rollup_orders_sha256_window(
                self.certified_orders, max_len=600, keep_last=500, default_anchor=self.chain_anchor
            )
        self.dirty = True

    def _persist_state_locked(self, now_ts: Optional[float] = None, force: bool = False) -> None:
        now = float(self.clock()) if now_ts is None else float(now_ts)
        since_save = now - self.last_save_ts
        should_save = force or (self.dirty and since_save >= 30.0) or (since_save >= 300.0)
        if not should_save:
            return

        if len(self.certified_orders) > 500:
            self.certified_orders, self.chain_anchor = rollup_orders_sha256_window(
                self.certified_orders, max_len=500, keep_last=500, default_anchor=self.chain_anchor
            )
        ok, _, _, errs = verify_orders_sha256_chain(self.certified_orders, self.chain_anchor, self.chain_root)
        if not ok:
            raise RuntimeError(f"Verificación SHA-256 pre-guardado falló en BOT E: {errs}")

        def _build_bytes() -> bytes:
            payload = {
                "schema": _BOT_E_SCHEMA,
                "genesis_sha256": GENESIS_HASH_E,
                "anchor_sha256": self.chain_anchor,
                "chain_root_sha256": self.chain_root,
                "cumulative_certified_orders": int(self.cumulative_orders),
                "certified_orders": self.certified_orders,
                "engine": self.engine.to_state(),
                "universe": list(self.engine.universe),
                "last_bar_ts": dict(self.last_bar_ts),
                "updated_utc": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
            }
            return json.dumps(payload, separators=(",", ":"), allow_nan=False).encode("utf-8")

        raw_bytes = _build_bytes()
        # Garantizar bot_e_state.json <= 1 MB recortando historiales acotados si hiciera falta
        if len(raw_bytes) > 1_000_000:
            while len(self.engine.closed_trades) > 100 and len(raw_bytes) > 1_000_000:
                self.engine.closed_trades.popleft()
                raw_bytes = _build_bytes()
            if len(raw_bytes) > 1_000_000 and len(self.certified_orders) > 150:
                self.certified_orders, self.chain_anchor = rollup_orders_sha256_window(
                    self.certified_orders, max_len=150, keep_last=150, default_anchor=self.chain_anchor
                )
                raw_bytes = _build_bytes()

        self.base_dir.mkdir(parents=True, exist_ok=True)
        tmp_path = self.base_dir / "bot_e_state.json.tmp"
        with open(tmp_path, "wb") as fp:
            fp.write(raw_bytes)
            fp.flush()
        _replace_atomic(tmp_path, self.state_path)
        self.last_save_ts = now
        self.dirty = False

    def _select_universe(
        self,
        tickers: Dict[str, Dict[str, Any]],
        insts: Dict[str, Dict[str, float]],
        max_syms: int,
    ) -> List[str]:
        eq_now = max(100.0, self.engine.current_equity())
        allow_set = {str(x).upper() for x in self.cfg.universe_allowlist} if self.cfg.universe_allowlist else None
        selected: List[str] = []
        for anc in self.cfg.anchor_symbols:
            if allow_set is not None and str(anc).upper() not in allow_set:
                continue
            if anc in tickers and anc in insts:
                selected.append(anc)
        ranked = []
        for c, tk in tickers.items():
            if c in selected or c not in insts:
                continue
            if allow_set is not None and str(c).upper() not in allow_set:
                continue
            if float(tk.get("spread_bps", 99.0)) > float(self.cfg.max_spread_bps):
                continue
            if float(tk.get("turnover_24h_usd", 0.0)) < float(self.cfg.min_turnover_24h_usd):
                continue
            mi = insts[c]
            if not symbol_tradeable(mi["minSz"], mi["ctVal"], float(tk["last"]), eq_now, self.cfg.max_pos_weight):
                continue
            ranked.append((float(tk["turnover_24h_usd"]), c))
        ranked.sort(reverse=True)
        for _, c in ranked:
            if len(selected) >= max_syms:
                break
            selected.append(c)
        return selected or list(self.cfg.anchor_symbols)

    def _build_market_map(self, coins: List[str], tickers: Dict[str, Dict[str, Any]]) -> Dict[str, MarketInfo]:
        out: Dict[str, MarketInfo] = {}
        for c in coins:
            tk = tickers.get(c) or {}
            inst = self.instruments_cache.get(c) or {"lotSz": 0.01, "minSz": 0.01, "ctVal": 1.0, "tickSz": 0.01}
            last_px = float(tk.get("last") or self.engine.marks.get(c) or 0.0)
            out[c] = MarketInfo(
                spread_bps=float(tk.get("spread_bps", 99.0 if c not in tickers else 1.0)),
                bid=float(tk.get("bid", last_px)),
                ask=float(tk.get("ask", last_px)),
                bid_sz=tk.get("bid_sz"),
                ask_sz=tk.get("ask_sz"),
                funding_8h=self.funding_cache.get(c),
                tick=float(inst["tickSz"]),
                lot=float(inst["lotSz"]),
                min_sz=float(inst["minSz"]),
                ct_val=float(inst["ctVal"]),
            )
        return out

    def _seed_symbol_warmup(self, coin: str) -> Optional[Tuple[int, float, float, float, float, float]]:
        rows = self.client.get_candles_5m(f"{coin}-USDT-SWAP", limit=int(self.cfg.buffer_bars))
        if not rows:
            return None
        restored_ts = int(self.last_bar_ts.get(coin, 0))
        st = self.engine._ensure_sym(coin)
        newest_unprocessed: Optional[Tuple[int, float, float, float, float, float]] = None
        for r in rows:
            ts_b = int(r[0])
            if restored_ts > 0 and ts_b > restored_ts:
                newest_unprocessed = r
                continue
            if st.push_bar(ts_b, r[1], r[2], r[3], r[4], r[5]):
                st.commit_post_signal_history()
                self.engine.marks[coin] = float(r[4])
            if ts_b > restored_ts:
                self.last_bar_ts[coin] = ts_b
        return newest_unprocessed

    def step_once(self, now: Optional[float] = None) -> Dict[str, Any]:
        """Ejecuta un ciclo de 5s de BOT E (tickers, gestión tick, velas 5m cerradas, persistencia)."""
        now_ts = float(self.clock()) if now is None else float(now)
        self.last_poll_ts = now_ts
        rss_mb = float(self.rss_fn())
        self.last_rss_mb = rss_mb

        # 1) Refrescar instrumentos cada 24 h (siempre antes de universo)
        if (not self.instruments_cache) or ((now_ts - self.instruments_ts) >= float(self.cfg.instruments_ttl_sec)):
            try:
                inst_fresh = self.client.get_instruments()
                if inst_fresh:
                    self.instruments_cache = inst_fresh
                    self.instruments_ts = now_ts
            except Exception as exc_inst:
                logger.warning("No se pudo actualizar instrumentos SWAP para BOT E: %s", exc_inst)

        # 2) Tickers masivos (1 llamada SWAP)
        tickers: Dict[str, Dict[str, Any]] = {}
        try:
            tickers = self.client.get_swap_tickers()
            if tickers:
                self.last_ticker_ts = now_ts
        except Exception as exc_tk:
            logger.warning("Fallo obteniendo tickers SWAP para BOT E: %s", exc_tk)

        data_age_s = (now_ts - self.last_ticker_ts) if self.last_ticker_ts > 0 else 9999.0
        allow_entries = True
        veto_global: Optional[str] = None
        if data_age_s > float(self.cfg.data_stale_sec):
            allow_entries = False
            veto_global = "STALE_DATA"
        if rss_mb > RSS_HARD_MB:
            allow_entries = False
            veto_global = "RSS_HARD_LIMIT"
            if (now_ts - self.last_hard_rss_warn_ts) >= 300.0:
                logger.warning("BOT E pausa nuevas entradas por memoria RSS %.1f MB > %.0f MB", rss_mb, RSS_HARD_MB)
                self.last_hard_rss_warn_ts = now_ts

        # 3) Universo cada 60 min (o reducción a 6 símbolos si RSS > RSS_SOFT_MB)
        target_max_syms = int(self.cfg.reduced_universe if rss_mb > RSS_SOFT_MB else self.cfg.max_symbols)
        need_uni_refresh = (
            tickers
            and (
                (self.universe_ts == 0.0)
                or ((now_ts - self.universe_ts) >= float(self.cfg.universe_refresh_sec))
                or (len(self.engine.universe) > target_max_syms)
            )
        )
        if need_uni_refresh:
            new_uni = self._select_universe(tickers, self.instruments_cache, target_max_syms)
            with self._lock:
                self.engine.set_universe(new_uni)
            self.universe_ts = now_ts

        with self._lock:
            active_syms = list(self.engine.universe)
            managed_syms = list(
                dict.fromkeys(active_syms + list(self.engine.positions.keys()) + list(self.engine.pending.keys()))
            )

        # Sembrar símbolos sin historial en memoria todavía (primera vez o reinicio)
        seed_bars: Dict[str, Tuple[int, float, float, float, float, float]] = {}
        for c in managed_syms:
            st = self.engine.sym_states.get(c)
            if st is None or st.count == 0:
                try:
                    unproc = self._seed_symbol_warmup(c)
                    if unproc is not None:
                        seed_bars[c] = unproc
                except Exception as exc_seed:
                    logger.warning("Error sembrando histórico 5m BOT E para %s: %s", c, exc_seed)

        # 4) Refrescar funding cada 15 min
        if (now_ts - self.funding_ts) >= 900.0 or not self.funding_cache:
            for c in managed_syms:
                try:
                    fr = self.client.get_funding(f"{c}-USDT-SWAP")
                    if fr is not None:
                        self.funding_cache[c] = fr
                except Exception:
                    pass
            self.funding_ts = now_ts

        mkt_map = self._build_market_map(managed_syms, tickers)

        # 5) Gestión por tick para posiciones abiertas u órdenes límite pendientes
        tick_events: List[Dict[str, Any]] = []
        if tickers:
            with self._lock:
                for c in managed_syms:
                    if c not in tickers:
                        continue
                    tk_c = tickers[c]
                    px_c = float(tk_c["last"])
                    self.engine.marks[c] = px_c
                    if c in self.engine.positions or c in self.engine.pending:
                        evs = self.engine.on_tick(now_ts, c, px_c, mkt_map[c])
                        tick_events.extend(evs)
                if tick_events:
                    self._append_chain_events_locked(tick_events)

        # 6) Evaluar Monitor de Espera Inteligente (Smart Standby 5m)
        btc_st = self.engine.sym_states.get("BTC")
        btc_atr_pct = 0.0
        if btc_st is not None and btc_st.count > 0:
            btc_px = float(tickers.get("BTC", {}).get("last") or self.engine.marks.get("BTC") or 0.0)
            if btc_px > 0.0:
                btc_atr_pct = float(btc_st.atr14.val) / btc_px
        self.last_readiness = evaluate_scalping_readiness(
            tickers=tickers,
            btc_atr_pct=btc_atr_pct,
            btc_funding_8h=self.funding_cache.get("BTC"),
            now_ts=now_ts,
            cfg=self.cfg,
        )
        if self.cfg.smart_standby_enabled and (self.cfg.standby_hold_orders or not self.last_readiness["ready"]):
            allow_entries = False
            veto_global = "STANDBY_WAITING_OPTIMAL_WINDOW"
            with self._lock:
                self.engine.last_vetoes["GLOBAL"] = veto_global
        elif not veto_global:
            with self._lock:
                if self.engine.last_vetoes.get("GLOBAL") == "STANDBY_WAITING_OPTIMAL_WINDOW":
                    self.engine.last_vetoes.pop("GLOBAL", None)

        # 7) Cierre de vela 5m cuando `now >= last_bar_open + 2*bar_sec + 3` (<= 12 llamadas)
        known_last = max([ts for ts in self.last_bar_ts.values() if ts > 0], default=0)
        bar_due = (known_last == 0) or (now_ts >= (known_last + 2 * int(self.cfg.bar_sec) + 3))
        bar_events: List[Dict[str, Any]] = []
        if bar_due and (now_ts - self.last_candle_check_ts) >= 5.0:
            self.last_candle_check_ts = now_ts
            new_bars: Dict[str, Tuple[int, float, float, float, float, float]] = dict(seed_bars)
            for c in managed_syms:
                try:
                    recent = self.client.get_candles_5m(f"{c}-USDT-SWAP", limit=3)
                    prev_ts = int(self.last_bar_ts.get(c, 0))
                    for r in recent:
                        if int(r[0]) > prev_ts:
                            new_bars[c] = r
                            prev_ts = int(r[0])
                except Exception as exc_c:
                    logger.warning("Fallo consultando vela 5m confirmada para %s: %s", c, exc_c)
            if new_bars:
                with self._lock:
                    for c, row_b in new_bars.items():
                        self.last_bar_ts[c] = max(int(self.last_bar_ts.get(c, 0)), int(row_b[0]))
                    bar_events = self.engine.on_bar_close(now_ts, new_bars, mkt_map, allow_entries=allow_entries)
                    if veto_global:
                        self.engine.last_vetoes["GLOBAL"] = veto_global
                    self._append_chain_events_locked(bar_events)

        with self._lock:
            self._persist_state_locked(now_ts=now_ts, force=False)
            snap = self._snapshot_locked(now_ts)
        return snap

    def _snapshot_locked(self, now_ts: Optional[float] = None) -> Dict[str, Any]:
        now = float(self.clock()) if now_ts is None else float(now_ts)
        eng_snap = self.engine.snapshot()
        return {
            "enabled": True,
            "bot_id": "bot_e",
            "bot_code": "BOT E",
            "last_poll_age_s": round(max(0.0, now - self.last_poll_ts), 1) if self.last_poll_ts > 0 else None,
            "data_age_s": round(max(0.0, now - self.last_ticker_ts), 1) if self.last_ticker_ts > 0 else None,
            "equity_usd": eng_snap["equity_usd"],
            "cash": eng_snap["cash"],
            "stats": eng_snap["stats"],
            "open_positions": copy.deepcopy(eng_snap["open_positions"]),
            "pending_orders": copy.deepcopy(eng_snap["pending_orders"]),
            "last_100_orders": copy.deepcopy(self.certified_orders[-100:]),
            "rolling_by_setup": copy.deepcopy(eng_snap["rolling_by_setup"]),
            "universe": list(eng_snap["universe"]),
            "vetoes": dict(eng_snap["vetoes"]),
            "standby_mode": bool(self.cfg.smart_standby_enabled),
            "scalping_readiness": copy.deepcopy(self.last_readiness),
            "chain": {
                "genesis": GENESIS_HASH_E,
                "root": self.chain_root,
                "anchor": self.chain_anchor,
                "cumulative": int(self.cumulative_orders),
            },
            "rss_mb": round(float(self.last_rss_mb or self.rss_fn()), 1),
            "fee_tier_notice": "Comisiones SWAP por defecto: maker=0.02%, taker=0.05%. Verificar tier real en OKX.",
            "updated_utc": iso_utc(now),
        }

    def flush_state(self, min_interval_sec: float = 10.0) -> bool:
        """Persiste `bot_e_state.json` bajo demanda, como máximo una vez cada `min_interval_sec`."""
        with self._lock:
            now_m = time.monotonic()
            if (now_m - self.last_flush_mono) < float(min_interval_sec):
                return False
            self._persist_state_locked(force=True)
            self.last_flush_mono = now_m
            return True

    def get_snapshot(self) -> Dict[str, Any]:
        """Devuelve copia JSON-safe del estado actual de BOT E bajo lock."""
        with self._lock:
            return self._snapshot_locked()


def _load_valid_local_bot_e_state(state_path: pathlib.Path) -> Optional[Dict[str, Any]]:
    if not state_path.exists():
        return None
    try:
        raw = json.loads(state_path.read_text(encoding="utf-8"))
        if not isinstance(raw, dict) or raw.get("schema") != _BOT_E_SCHEMA:
            return None
        orders = list(raw.get("certified_orders") or [])
        anchor = str(raw.get("anchor_sha256") or GENESIS_HASH_E)
        root = str(raw.get("chain_root_sha256") or GENESIS_HASH_E)
        ok, _, _, _ = verify_orders_sha256_chain(orders, anchor, root)
        return raw if ok else None
    except Exception:
        return None


def sync_bot_e_state_from_remote(
    base_dir: pathlib.Path,
    base_url: str,
    timeout: float = 12.0,
) -> bool:
    """
    Sincroniza `bot_e_state.json` vía HTTPS desde `/api/bot_e_state` antes de arrancar `BotERunner`
    en Render para evitar pérdida de historial/cadena SHA-256 ante redeploys en disco efímero.
    """
    clean_base = str(base_url or "").strip().rstrip("/")
    if not clean_base:
        return False
    parsed = urlsplit(clean_base)
    if parsed.scheme.lower() != "https" or not parsed.hostname:
        return False

    max_bytes = 2 * 1024 * 1024
    try:
        ssl_ctx = ssl.create_default_context()
        ssl_ctx.minimum_version = ssl.TLSVersion.TLSv1_2
        req = urllib.request.Request(
            f"{clean_base}/api/bot_e_state",
            headers={
                "Accept": "application/json",
                "Accept-Encoding": "gzip",
                "User-Agent": "JBZ-BotE-StateSync/1.0",
            },
        )
        with urllib.request.urlopen(req, timeout=float(timeout), context=ssl_ctx) as resp:
            raw = resp.read(max_bytes + 1)
            if len(raw) > max_bytes:
                logger.info("Sincronización BOT E omitida: payload remoto excede 2 MB.")
                return False
            enc = str(resp.headers.get("Content-Encoding") or "").lower()
            if "gzip" in enc:
                raw = gzip.decompress(raw)
                if len(raw) > max_bytes:
                    logger.info("Sincronización BOT E omitida: payload descomprimido excede 2 MB.")
                    return False

        rem = json.loads(raw.decode("utf-8"))
        if not isinstance(rem, dict) or rem.get("schema") != _BOT_E_SCHEMA:
            return False
        rem_orders = rem.get("certified_orders")
        if not isinstance(rem_orders, list):
            return False
        rem_anchor = str(rem.get("anchor_sha256") or GENESIS_HASH_E)
        rem_root = str(rem.get("chain_root_sha256") or GENESIS_HASH_E)
        ok_chain, _, _, _ = verify_orders_sha256_chain(rem_orders, rem_anchor, rem_root)
        if not ok_chain:
            logger.info("Sincronización BOT E rechazada: cadena SHA-256 remota inválida.")
            return False

        state_path = pathlib.Path(base_dir) / "bot_e_state.json"
        loc = _load_valid_local_bot_e_state(state_path)
        rem_cum = int(rem.get("cumulative_certified_orders", len(rem_orders)))
        rem_upd = str(rem.get("updated_utc") or "")
        if loc is not None:
            loc_orders = list(loc.get("certified_orders") or [])
            loc_cum = int(loc.get("cumulative_certified_orders", len(loc_orders)))
            loc_upd = str(loc.get("updated_utc") or "")
            if rem_cum < loc_cum or (rem_cum == loc_cum and rem_upd <= loc_upd):
                return False

        state_path.parent.mkdir(parents=True, exist_ok=True)
        out_bytes = json.dumps(rem, separators=(",", ":"), allow_nan=False).encode("utf-8")
        if len(out_bytes) > max_bytes:
            return False
        tmp_path = state_path.parent / "bot_e_state.json.tmp"
        with open(tmp_path, "wb") as fp:
            fp.write(out_bytes)
            fp.flush()
        _replace_atomic(tmp_path, state_path)
        logger.info("Estado BOT E sincronizado desde Render (%d órdenes, raíz %s...).", rem_cum, rem_root[:12])
        return True
    except Exception as exc_sync:
        logger.info("Sincronización previa de BOT E omitida: %s", exc_sync)
        return False
