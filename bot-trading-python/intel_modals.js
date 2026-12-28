/* ==========================================================================
   JBZ Módulo Analítico — 8 Módulos Interactivos
   (Macro/AI · Cartera · Tendencia/Watchlist · Líderes/Bot E · Flujo 24h · Spot · Futuros · Riesgo)
   Deep Navy + Executive Gold + Emerald + Cyan + Coral
   ========================================================================== */
(function () {
  'use strict';

  var WATCHLIST_KEY = 'jbz_quant_watchlist_v1';
  var DEFAULT_WATCHLIST = ['BTC', 'ETH', 'SOL', 'LINK', 'NEAR'];

  try {
    localStorage.removeItem('jbz_spot_desk_v1');
    localStorage.removeItem('jbz_fut_desk_v1');
  } catch (e) {}

  var TERMINAL_COINS = ['BTC', 'ETH', 'SOL', 'BNB', 'XRP', 'ADA', 'AVAX', 'LINK', 'DOGE', 'NEAR', 'APT', 'UNI', 'DOT', 'SUI', 'LTC', 'BCH'];

  var PALETTE_COINS = {
    BTC: '#B8955A', ETH: '#38BDF8', SOL: '#10B981', BNB: '#D9C29A',
    XRP: '#60A5FA', ADA: '#0284C7', AVAX: '#F43F5E', LINK: '#1D4ED8',
    DOGE: '#F59E0B', NEAR: '#34D399', APT: '#94A3B8', UNI: '#EC4899',
    DOT: '#FB7185', SUI: '#22D3EE', LTC: '#CBD5E1', BCH: '#059669',
    USDT: '#10B981'
  };

  var COIN_NAMES = {
    BTC: 'Bitcoin', ETH: 'Ethereum', SOL: 'Solana', BNB: 'BNB',
    XRP: 'Ripple', ADA: 'Cardano', AVAX: 'Avalanche', LINK: 'Chainlink',
    DOGE: 'Dogecoin', NEAR: 'NEAR Protocol', APT: 'Aptos', UNI: 'Uniswap',
    DOT: 'Polkadot', SUI: 'Sui', LTC: 'Litecoin', BCH: 'Bitcoin Cash'
  };

  var BAR_TO_OKX = { '1m': '1m', '5m': '5m', '15m': '15m', '1h': '1H', '4h': '4H', '1D': '1D' };

  var MODAL_TABS = [
    { id: 'macro', label: '1. Pulso Macro' },
    { id: 'portfolio', label: '2. Cartera' },
    { id: 'trending', label: '3. Tendencia' },
    { id: 'insights', label: '4. AI & Bot E' },
    { id: 'flow', label: '5. Flujo 24h' },
    { id: 'spot', label: '6. Spot' },
    { id: 'futures', label: '7. Futuros' },
    { id: 'risk', label: '8. Riesgo' }
  ];

  var STATE = {
    open: false,
    tab: 'macro',
    suite: null,
    book: {},
    portfolioScope: 'ALL',
    portfolioRange: '90D',
    portfolioChartMode: 'usd',
    riskScope: 'ALL',
    riskRange: '90D',
    m4View: 'all',
    botETab: 'positions',
    botELive: null,
    showMcap: true,
    showVol: true,
    searchQuery: '',
    expandedInsightId: null,
    showAddWatch: false,
    watchlist: loadJson(WATCHLIST_KEY, DEFAULT_WATCHLIST.slice()),
    lastModalRenderTs: 0,
    // Spot Terminal state (solo lectura algorítmica)
    spot: {
      coin: 'BTC',
      tf: '1h',
      showMa20: true,
      showEma50: true,
      showVol: true,
      obMode: 'both',
      bottomTab: 'open',
      candles: [],
      asks: [],
      bids: [],
      trades: [],
      loading: false
    },
    // Futures Terminal state (solo lectura algorítmica)
    fut: {
      coin: 'BTC',
      tf: '1h',
      showMa20: true,
      showEma50: true,
      showVol: true,
      bottomTab: 'positions',
      candles: [],
      asks: [],
      bids: [],
      markPx: 0,
      indexPx: 0,
      oiUsd: 0,
      fundingRate: 0.0001,
      nextFundingTs: 0,
      fundingHist: [],
      loading: false
    }
  };

  var _termCache = {};
  var _termTimer = null;
  var _countdownTimer = null;

  function loadJson(key, fallback) {
    try {
      var raw = localStorage.getItem(key);
      if (raw) {
        var parsed = JSON.parse(raw);
        if (parsed != null) return parsed;
      }
    } catch (e) {}
    return fallback;
  }

  function saveJson(key, val) {
    try { localStorage.setItem(key, JSON.stringify(val)); } catch (e) {}
  }

  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;')
      .replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  function fmtPx(v) {
    var n = Number(v || 0);
    if (!isFinite(n)) return '$0.00';
    var d = Math.abs(n) >= 100 ? 2 : (Math.abs(n) >= 1 ? 4 : 5);
    return '$' + n.toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d });
  }

  function fmtPxRaw(v) {
    var n = Number(v || 0);
    if (!isFinite(n)) return '0';
    var d = Math.abs(n) >= 100 ? 2 : (Math.abs(n) >= 1 ? 4 : 5);
    return n.toFixed(d);
  }

  function fmtUsd(v) {
    var n = Number(v || 0);
    if (!isFinite(n)) return '$0.00';
    return (n < 0 ? '-$' : '$') + Math.abs(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  }

  function fmtSignedUsd(v) {
    var n = Number(v || 0);
    if (!isFinite(n)) return '+$0.00';
    return (n >= 0 ? '+$' : '-$') + Math.abs(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  }

  function fmtCompact(v) {
    var n = Number(v || 0);
    var sign = n < 0 ? '-' : '';
    var a = Math.abs(n);
    if (a >= 1e12) return sign + '$' + (a / 1e12).toFixed(2) + 'T';
    if (a >= 1e9) return sign + '$' + (a / 1e9).toFixed(2) + 'B';
    if (a >= 1e6) return sign + '$' + (a / 1e6).toFixed(2) + 'M';
    if (a >= 1e3) return sign + '$' + (a / 1e3).toFixed(1) + 'K';
    return sign + '$' + a.toFixed(0);
  }

  function fmtPctBadge(v) {
    var n = Number(v || 0);
    var cls = n >= 0 ? 'up' : 'down';
    var tri = n >= 0 ? '▲' : '▼';
    return '<span class="jbz-delta-pill ' + cls + '">' + tri + ' ' + Math.abs(n).toFixed(2) + '%</span>';
  }

  function sparkSvg(vals, w, h, color, fillAlpha) {
    if (!vals || vals.length < 2) return '<svg width="' + w + '" height="' + h + '"></svg>';
    var minV = Math.min.apply(null, vals);
    var maxV = Math.max.apply(null, vals);
    var span = Math.max(maxV - minV, 1e-9);
    var pts = [];
    for (var i = 0; i < vals.length; i++) {
      var x = (i / (vals.length - 1)) * w;
      var y = h - 3 - ((vals[i] - minV) / span) * (h - 6);
      pts.push(x.toFixed(1) + ',' + y.toFixed(1));
    }
    var strokeC = color || (vals[vals.length - 1] >= vals[0] ? '#10B981' : '#F43F5E');
    var polyPts = pts.join(' ');
    var fill = fillAlpha ? '<polygon points="0,' + h + ' ' + polyPts + ' ' + w + ',' + h + '" fill="' + strokeC + '" fill-opacity="' + fillAlpha + '"></polygon>' : '';
    return '<svg viewBox="0 0 ' + w + ' ' + h + '" width="' + w + '" height="' + h + '" style="display:block;overflow:visible;">' +
      fill + '<polyline fill="none" stroke="' + strokeC + '" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" points="' + polyPts + '"></polyline></svg>';
  }

  function calcSma(arr, period) {
    var out = [];
    for (var i = 0; i < arr.length; i++) {
      var st = Math.max(0, i - period + 1);
      var sum = 0;
      for (var j = st; j <= i; j++) sum += arr[j];
      out.push(sum / (i - st + 1));
    }
    return out;
  }

  function calcEma(arr, period) {
    var k = 2 / (period + 1);
    var out = [];
    for (var i = 0; i < arr.length; i++) {
      out.push(i === 0 ? arr[0] : (arr[i] * k + out[i - 1] * (1 - k)));
    }
    return out;
  }

  function getMarketIntel() {
    if (STATE.suite && STATE.suite.market_intel) return STATE.suite.market_intel;
    var cards = (STATE.suite && STATE.suite.market_cards) || [];
    var assets = cards.map(function (c, i) {
      var px = Number((STATE.book[c.coin] && STATE.book[c.coin].price) || c.price || 0);
      var chg = Number((STATE.book[c.coin] && STATE.book[c.coin].change_24h_pct) || c.change_24h_pct || 0);
      return {
        rank: i + 1, symbol: c.coin, name: c.name || COIN_NAMES[c.coin] || c.coin,
        color: PALETTE_COINS[c.coin] || '#B8955A', price: px, change_24h_pct: chg,
        market_cap_usd: px * 1e7, volume_24h_usd: Number(c.volume_24h_usd || 0),
        spread_bps: Number(c.spread_bps || 1.2), realized_vol_pct: 2.5,
        sparkline_7d: [px * 0.97, px * 0.98, px * 0.975, px * 0.99, px * 0.995, px],
        bot_signal_label: chg >= 1.5 ? 'Momentum Alcista' : (chg <= -1.5 ? 'Presión Bajista' : 'Rango Neutral')
      };
    });
    return {
      macro_overview: {
        source_label: 'OKX API v5',
        total_market_cap_usd: 2.48e12, market_cap_change_24h_pct: 0,
        sparkline_mcap_14d: [2.46, 2.47, 2.48, 2.48],
        volume_24h_usd: 8.6e10, volume_change_24h_pct: 0, volume_7d_avg_usd: 8.1e10,
        dominance: { btc_pct: 57.5, eth_pct: 11.4, stable_pct: 8.0, alts_pct: 23.1 },
        fear_greed: { value: 50, label_es: 'Neutral', yesterday: 50, last_week: 50, source_label: 'OKX' },
        market_performance_30d: { dates: ['D-3', 'D-2', 'D-1', 'Hoy'], market_cap_t: [2.46, 2.47, 2.475, 2.48], volume_b: [75, 80, 78, 86], change_30d_pct: 0, avg_daily_vol_b: 79.8, period_high_t: 2.48 },
        ai_market_pulse: {
          score: 58, regime_badge: 'Mercado Lateral', volatility_badge: 'Volatilidad Media', risk_badge: 'Riesgo Moderado',
          momentum_score: 55, participation_score: 60,
          bullets_es: [
            'Sincronizando métricas de amplitud de mercado.',
            'Monitoreo de volatilidad transversal activo.',
            'Evaluando condiciones de liquidez y participación.'
          ]
        }
      },
      trending_assets: assets,
      top_gainers_24h: assets.slice().sort(function (a, b) { return b.change_24h_pct - a.change_24h_pct; }).slice(0, 5),
      top_losers_24h: assets.slice().sort(function (a, b) { return a.change_24h_pct - b.change_24h_pct; }).slice(0, 5),
      ai_insights: [],
      hourly_flow_24h: {
        source_label: 'Velas 1H OKX USDT-SWAP',
        inflow_24h_usd: 0, outflow_24h_usd: 0, net_flow_24h_usd: 0,
        whale_blocks_count: 0, whale_delta_pct: 0,
        hours: [], inflow_hourly_m: [], outflow_hourly_m: [], large_movements: [],
        disclaimer_es: 'Flujo horario calculado sobre rango OHLC y volumen de velas 1H OKX USDT-SWAP · Análisis cuantitativo.'
      }
    };
  }

  function liveAssetList() {
    var mi = getMarketIntel();
    return (mi.trending_assets || []).map(function (a) {
      var cp = Object.assign({}, a);
      var b = STATE.book[cp.symbol];
      if (b && Number(b.price) > 0) {
        cp.price = Number(b.price);
        if (b.change_24h_pct != null) cp.change_24h_pct = Number(b.change_24h_pct);
      }
      return cp;
    });
  }

  function findAsset(coin) {
    var list = liveAssetList();
    var a = list.find(function (x) { return x.symbol === coin; });
    if (a) return a;
    var b = STATE.book[coin] || {};
    return {
      symbol: coin, name: COIN_NAMES[coin] || coin, color: PALETTE_COINS[coin] || '#B8955A',
      price: Number(b.price || 0), change_24h_pct: Number(b.change_24h_pct || 0),
      high_24h: Number(b.high_24h || b.price || 0), low_24h: Number(b.low_24h || b.price || 0),
      volume_24h_usd: Number(b.volume_24h_usd || 0), spread_bps: Number(b.spread_bps || 1.0)
    };
  }

  var PF_BOT_META = {
    bot_a: { code: 'BOT A', color: '#38BDF8' },
    bot_b: { code: 'BOT B', color: '#D9C29A' },
    bot_c: { code: 'BOT C', color: '#10B981' },
    bot_d: { code: 'BOT D', color: '#A78BFA' }
  };
  var MONTHS_ES = ['Ene', 'Feb', 'Mar', 'Abr', 'May', 'Jun', 'Jul', 'Ago', 'Sep', 'Oct', 'Nov', 'Dic'];

  function parseBotDateMs(s) {
    var clean = String(s || '').replace(/\s*UTC$/i, '').trim();
    if (!clean) return NaN;
    if (clean.length === 10) return Date.parse(clean + 'T00:00:00Z');
    var iso = clean.replace(' ', 'T');
    if (iso.length === 16) iso += ':00Z';
    else if (!/[zZ]|[+-]\d{2}:\d{2}$/.test(iso)) iso += 'Z';
    var ms = Date.parse(iso);
    return isFinite(ms) ? ms : NaN;
  }

  function fmtShortDateEs(ms, withHour) {
    if (!isFinite(ms)) return '';
    var d = new Date(ms);
    var day = String(d.getUTCDate()).padStart(2, '0');
    var mon = MONTHS_ES[d.getUTCMonth()] || '';
    if (!withHour) return day + ' ' + mon;
    var hh = String(d.getUTCHours()).padStart(2, '0');
    return day + ' ' + mon + ' ' + hh + 'h';
  }

  function buildNiceTicks(minVal, maxVal, targetCount) {
    var mn = Number(minVal), mx = Number(maxVal);
    if (!isFinite(mn)) mn = 0;
    if (!isFinite(mx)) mx = 100;
    if (mx <= mn) {
      var pad0 = Math.max(Math.abs(mn) * 0.02, 1);
      mn -= pad0; mx += pad0;
    }
    var cnt = Math.max(2, targetCount || 4);
    var rawStep = (mx - mn) / cnt;
    var pow = Math.pow(10, Math.floor(Math.log(Math.max(rawStep, 1e-9)) / Math.LN10));
    var norm = rawStep / pow;
    var mult = norm <= 1 ? 1 : (norm <= 2 ? 2 : (norm <= 2.5 ? 2.5 : (norm <= 5 ? 5 : 10)));
    var step = mult * pow;
    var niceMin = Math.floor(mn / step) * step;
    var niceMax = Math.ceil(mx / step) * step;
    var ticks = [];
    for (var v = niceMin; v <= niceMax + step * 0.001; v += step) {
      ticks.push(Number(v.toFixed(6)));
      if (ticks.length > 10) break;
    }
    return { ticks: ticks, min: niceMin, max: niceMax, step: step };
  }

  function samplePairsAt(pairs, baseUsd, tsMs) {
    if (!pairs || !pairs.length) return baseUsd;
    if (tsMs < pairs[0].ms) return baseUsd;
    if (tsMs >= pairs[pairs.length - 1].ms) return pairs[pairs.length - 1].eq;
    var lo = 0, hi = pairs.length - 1;
    while (lo <= hi) {
      var mid = (lo + hi) >> 1;
      if (pairs[mid].ms <= tsMs) lo = mid + 1;
      else hi = mid - 1;
    }
    return pairs[Math.max(0, hi)].eq;
  }

  function getAggregatedPortfolio(scope, range) {
    var bots = (STATE.suite && STATE.suite.algo_bots) || {};
    var allKeys = ['bot_a', 'bot_b', 'bot_c', 'bot_d'];
    var keys = scope === 'ALL' ? allKeys : [scope];
    var totalVal = 0, baseTotal = 0, investedUsd = 0;
    var holdingsMap = {};

    keys.forEach(function (bk) {
      var b = bots[bk];
      if (!b) return;
      var st = b.stats || {};
      baseTotal += Number(st.base_usd || 1000);
      totalVal += Number(st.final_usd || 1000);
      var isFut = !!b.is_futures || bk === 'bot_c';
      (b.active_positions || []).forEach(function (p) {
        var coin = String(p.coin || '').toUpperCase();
        if (!coin || coin === 'USDT') return;
        var q = STATE.book[coin] || {};
        var px = Number(isFut ? (q.perp_price || q.price || p.market_price || p.entry_price || 0) : (q.price || p.market_price || p.entry_price || 0));
        var units = Math.abs(Number(p.units || 0));
        var liveNot = (units > 0 && px > 0) ? (units * px) : Math.abs(Number(p.notional_usd || 0));
        if (liveNot > 0.01) {
          holdingsMap[coin] = (holdingsMap[coin] || 0) + liveNot;
          investedUsd += liveNot;
        }
      });
    });

    // Preparar series (timestamp UTC, patrimonio) por bot
    var parsedBots = {};
    var globalEndMs = 0;
    var scopeEarliestMs = Infinity;
    var allEarliestMs = Infinity;

    allKeys.forEach(function (bk) {
      var b = bots[bk];
      var baseU = Number((b && b.stats && b.stats.base_usd) || 1000);
      var finalU = Number((b && b.stats && b.stats.final_usd) || baseU);
      var rawEc = (b && Array.isArray(b.equity_curve)) ? b.equity_curve : [];
      var rawDt = (b && Array.isArray(b.dates)) ? b.dates : [];
      var lim = Math.min(rawEc.length, rawDt.length);
      var pairs = [];
      for (var j = 0; j < lim; j++) {
        var ms = parseBotDateMs(rawDt[j]);
        var eq = Number(rawEc[j]);
        if (isFinite(ms) && isFinite(eq) && eq > 0) pairs.push({ ms: ms, eq: eq });
      }
      pairs.sort(function (a, c) { return a.ms - c.ms; });
      if (pairs.length) {
        pairs[pairs.length - 1].eq = finalU;
        if (pairs[pairs.length - 1].ms > globalEndMs) globalEndMs = pairs[pairs.length - 1].ms;
        if (pairs[0].ms < allEarliestMs) allEarliestMs = pairs[0].ms;
        if (keys.indexOf(bk) >= 0 && pairs[0].ms < scopeEarliestMs) scopeEarliestMs = pairs[0].ms;
      }
      parsedBots[bk] = { pairs: pairs, baseUsd: baseU, finalUsd: finalU };
    });

    if (!globalEndMs) globalEndMs = Date.now();
    if (!isFinite(allEarliestMs)) allEarliestMs = globalEndMs - 90 * 86400000;
    if (!isFinite(scopeEarliestMs)) scopeEarliestMs = allEarliestMs;

    var stepMs = range === '7D' ? 4 * 3600000 : (range === '30D' ? 12 * 3600000 : 86400000);
    var winStartMs = range === '7D' ? (globalEndMs - 7 * 86400000)
      : (range === '30D' ? (globalEndMs - 30 * 86400000)
      : (range === '90D' ? (globalEndMs - 90 * 86400000) : scopeEarliestMs));
    if (scope !== 'ALL') winStartMs = Math.max(winStartMs, scopeEarliestMs);
    if (winStartMs >= globalEndMs) winStartMs = globalEndMs - 86400000;

    // Generar rejilla temporal uniforme (garantizando inicio y punto final vivo)
    var gridTs = [];
    for (var t = winStartMs; t < globalEndMs; t += stepMs) gridTs.push(t);
    gridTs.push(globalEndMs);

    // Submuestrear si excede 110 puntos preservando primero, pico, valle y final
    var rawTotals = gridTs.map(function (ts) {
      var s = 0;
      keys.forEach(function (bk) {
        var pb = parsedBots[bk];
        s += samplePairsAt(pb.pairs, pb.baseUsd, ts);
      });
      return s;
    });
    if (rawTotals.length) rawTotals[rawTotals.length - 1] = totalVal;

    var timestamps = gridTs;
    var curve = rawTotals;
    if (gridTs.length > 110) {
      var pkI = 0, trI = 0;
      for (var ii = 1; ii < rawTotals.length; ii++) {
        if (rawTotals[ii] > rawTotals[pkI]) pkI = ii;
        if (rawTotals[ii] < rawTotals[trI]) trI = ii;
      }
      var keep = { 0: true };
      keep[gridTs.length - 1] = true;
      keep[pkI] = true;
      keep[trI] = true;
      var stride = (gridTs.length - 1) / 105;
      for (var sk = 1; sk < 105; sk++) keep[Math.round(sk * stride)] = true;
      var idxs = Object.keys(keep).map(Number).sort(function (a, b) { return a - b; });
      timestamps = idxs.map(function (ix) { return gridTs[ix]; });
      curve = idxs.map(function (ix) { return rawTotals[ix]; });
    }
    curve = curve.map(function (v) { return Number(v.toFixed(2)); });
    if (curve.length) curve[curve.length - 1] = Number(totalVal.toFixed(2));

    var withHr = range === '7D';
    var labels = timestamps.map(function (ms) { return fmtShortDateEs(ms, withHr); });

    var peakVal = -Infinity, peakIdx = 0, troughVal = Infinity, troughIdx = 0;
    var periodDeltas = [];
    for (var ci = 0; ci < curve.length; ci++) {
      if (curve[ci] > peakVal) { peakVal = curve[ci]; peakIdx = ci; }
      if (curve[ci] < troughVal) { troughVal = curve[ci]; troughIdx = ci; }
      periodDeltas.push(ci === 0 ? 0 : Number((curve[ci] - curve[ci - 1]).toFixed(2)));
    }
    if (!isFinite(peakVal)) { peakVal = totalVal; troughVal = totalVal; }

    var startVal = curve.length ? curve[0] : baseTotal;
    var winPnl = totalVal - startVal;
    var winPnlPct = startVal > 0 ? (winPnl / startVal) * 100 : 0;
    var ts24h = globalEndMs - 86400000;
    var idx24 = 0;
    for (var k24 = 0; k24 < timestamps.length; k24++) {
      if (timestamps[k24] <= ts24h) idx24 = k24;
    }
    var pnl24 = curve.length >= 2 ? (totalVal - curve[idx24]) : 0;
    var pnl24Pct = (curve[idx24] || 0) > 0 ? (pnl24 / curve[idx24]) * 100 : 0;
    var totPnl = totalVal - baseTotal;
    var totPnlPct = baseTotal > 0 ? (totPnl / baseTotal) * 100 : 0;

    // Curvas individuales de los 4 bots sobre la misma rejilla temporal
    var botCurves = {};
    allKeys.forEach(function (bk) {
      var pb = parsedBots[bk];
      var eqArr = timestamps.map(function (ts) { return Number(samplePairsAt(pb.pairs, pb.baseUsd, ts).toFixed(2)); });
      if (eqArr.length) eqArr[eqArr.length - 1] = Number(pb.finalUsd.toFixed(2));
      var bStart = eqArr.length ? eqArr[0] : pb.baseUsd;
      var retArr = eqArr.map(function (v) { return bStart > 0 ? Number((((v / bStart) - 1) * 100).toFixed(2)) : 0; });
      var sparkPts = [];
      var spStep = Math.max(1, Math.floor(eqArr.length / 24));
      for (var si = 0; si < eqArr.length; si += spStep) sparkPts.push(eqArr[si]);
      if (eqArr.length && sparkPts[sparkPts.length - 1] !== eqArr[eqArr.length - 1]) sparkPts.push(eqArr[eqArr.length - 1]);
      var bPnl = pb.finalUsd - bStart;
      var bPct = bStart > 0 ? (bPnl / bStart) * 100 : 0;
      botCurves[bk] = {
        id: bk,
        code: PF_BOT_META[bk].code,
        color: PF_BOT_META[bk].color,
        eqCurve: eqArr,
        retPctCurve: retArr,
        spark: sparkPts,
        startVal: bStart,
        endVal: pb.finalUsd,
        pnlUsd: bPnl,
        pnlPct: bPct,
        totPnlUsd: pb.finalUsd - pb.baseUsd,
        totPnlPct: pb.baseUsd > 0 ? ((pb.finalUsd - pb.baseUsd) / pb.baseUsd) * 100 : 0
      };
    });

    // Agrupación de barras por sub-período según ventana
    var periodGranularity = range === 'ALL' ? 'Mensual' : (range === '90D' ? 'Quincenal' : (range === '30D' ? 'Semanal' : 'Diario'));
    var buckets = [];
    var bucketMap = {};
    for (var bi = 0; bi < timestamps.length; bi++) {
      var dt = new Date(timestamps[bi]);
      var bKey, bLbl;
      if (range === 'ALL') {
        bKey = dt.getUTCFullYear() + '-' + String(dt.getUTCMonth() + 1).padStart(2, '0');
        bLbl = MONTHS_ES[dt.getUTCMonth()] || bKey;
      } else if (range === '90D') {
        var half = dt.getUTCDate() <= 15 ? 1 : 2;
        bKey = dt.getUTCFullYear() + '-' + String(dt.getUTCMonth() + 1).padStart(2, '0') + '-H' + half;
        bLbl = (half === 1 ? '01 ' : '16 ') + (MONTHS_ES[dt.getUTCMonth()] || '');
      } else if (range === '30D') {
        var daysFromEnd = Math.floor((globalEndMs - timestamps[bi]) / 86400000);
        var wkIdx = Math.floor(daysFromEnd / 6);
        bKey = 'W' + (99 - wkIdx);
        bLbl = fmtShortDateEs(timestamps[bi], false);
      } else {
        bKey = dt.toISOString().slice(0, 10);
        bLbl = String(dt.getUTCDate()).padStart(2, '0') + ' ' + (MONTHS_ES[dt.getUTCMonth()] || '');
      }
      if (!bucketMap[bKey]) {
        bucketMap[bKey] = { key: bKey, label: bLbl, startEq: curve[bi], endEq: curve[bi] };
        buckets.push(bucketMap[bKey]);
      } else {
        bucketMap[bKey].endEq = curve[bi];
        if (range === '30D') bucketMap[bKey].label = fmtShortDateEs(timestamps[bi], false);
      }
    }
    var periodBars = buckets.map(function (bk, idx) {
      var prevClose = idx === 0 ? bk.startEq : buckets[idx - 1].endEq;
      var pnlU = bk.endEq - prevClose;
      var rPct = prevClose > 0 ? (pnlU / prevClose) * 100 : 0;
      return { label: bk.label, pnlUsd: Number(pnlU.toFixed(2)), retPct: Number(rPct.toFixed(2)) };
    });

    // Perfil agregado de operaciones cerradas
    var closedOrders = 0, winsSum = 0, sumWinMag = 0, sumLossMag = 0, lossesSum = 0;
    var perBotRets = [];
    keys.forEach(function (bk) {
      var te = (bots[bk] && bots[bk].trade_eval) || null;
      if (!te) return;
      var cl = Number(te.closed_orders || 0);
      var wr = Number(te.win_rate_pct || 0);
      var wEst = Math.round((cl * wr) / 100);
      var lEst = Math.max(0, cl - wEst);
      closedOrders += cl;
      winsSum += wEst;
      lossesSum += lEst;
      sumWinMag += wEst * Math.abs(Number(te.avg_win_pct || 0));
      sumLossMag += lEst * Math.abs(Number(te.avg_loss_pct || 0));
      if (Array.isArray(te.trade_returns_pct) && te.trade_returns_pct.length) {
        perBotRets.push(te.trade_returns_pct.map(Number).filter(isFinite));
      }
    });
    var winRatePct = closedOrders > 0 ? (winsSum / closedOrders) * 100 : 0;
    var avgWinPct = winsSum > 0 ? (sumWinMag / winsSum) : 0;
    var avgLossPct = lossesSum > 0 ? -(sumLossMag / lossesSum) : 0;
    var singleTe = keys.length === 1 && bots[keys[0]] ? bots[keys[0]].trade_eval : null;
    var profitFactor = singleTe && singleTe.profit_factor != null
      ? Number(singleTe.profit_factor)
      : (sumLossMag > 0 ? (sumWinMag / sumLossMag) : null);

    var recentReturnsPct = [];
    if (perBotRets.length === 1) {
      recentReturnsPct = perBotRets[0].slice(-36);
    } else if (perBotRets.length > 1) {
      var capPer = Math.max(4, Math.ceil(36 / perBotRets.length));
      var trimmed = perBotRets.map(function (arr) { return arr.slice(-capPer); });
      var maxArrLen = Math.max.apply(null, trimmed.map(function (a) { return a.length; }));
      for (var ri = 0; ri < maxArrLen && recentReturnsPct.length < 36; ri++) {
        for (var rj = 0; rj < trimmed.length && recentReturnsPct.length < 36; rj++) {
          if (ri < trimmed[rj].length) recentReturnsPct.push(trimmed[rj][ri]);
        }
      }
    }

    // Reconciliación exacta 100% de Asignación (sin duplicar margen sobre nocional)
    var cashUsd = Math.max(0, totalVal - investedUsd);
    var alloc = [];
    Object.keys(holdingsMap).forEach(function (c) {
      alloc.push({ coin: c, value: holdingsMap[c], color: PALETTE_COINS[c] || '#38BDF8', isCash: false });
    });
    alloc.sort(function (a, b) { return b.value - a.value; });
    if (cashUsd > 0.01) alloc.push({ coin: 'USDT', value: cashUsd, color: '#10B981', isCash: true });
    var sumAlloc = alloc.reduce(function (acc, x) { return acc + x.value; }, 0) || totalVal || 1;
    alloc.forEach(function (x) { x.pct = (x.value / sumAlloc) * 100; });

    return {
      totalVal: totalVal, baseTotal: baseTotal, pnl24: pnl24, pnl24Pct: pnl24Pct,
      winPnl: winPnl, winPnlPct: winPnlPct,
      totPnl: totPnl, totPnlPct: totPnlPct,
      peakVal: peakVal, peakIdx: peakIdx, troughVal: troughVal, troughIdx: troughIdx,
      curve: curve, timestamps: timestamps, labels: labels, periodDeltas: periodDeltas,
      botCurves: botCurves, periodBars: periodBars, periodGranularity: periodGranularity,
      tradeProfile: {
        closedOrders: closedOrders,
        winsEst: winsSum,
        lossesEst: lossesSum,
        winRatePct: winRatePct,
        profitFactor: profitFactor,
        avgWinPct: avgWinPct,
        avgLossPct: avgLossPct,
        recentReturnsPct: recentReturnsPct
      },
      investedUsd: investedUsd,
      investedPct: (investedUsd / sumAlloc) * 100,
      cashUsd: cashUsd,
      cashPct: (cashUsd / sumAlloc) * 100,
      alloc: alloc,
      assetCount: Object.keys(holdingsMap).length
    };
  }

  function coinIconHtml(symbol, sizePx, fallbackColor) {
    var raw = String(symbol || '').toUpperCase().trim();
    var sym = raw === 'USDT' ? 'USDT' : (raw.replace(/[-/]?USDT.*$/, '') || raw);
    var sz = Number(sizePx || 28);
    var fbCol = fallbackColor || PALETTE_COINS[sym] || '#B8955A';
    var fs = Math.max(8, Math.round(sz * 0.34));
    return '<span class="jbz-coin-ico has-img" style="width:' + sz + 'px;height:' + sz + 'px;font-size:' + fs + 'px;" data-fb-sym="' + esc(sym.toLowerCase()) + '" data-fb-col="' + esc(fbCol) + '" data-fb-txt="' + esc(sym.slice(0, 3)) + '">' +
      '<img src="icons/' + esc(sym.toLowerCase()) + '.png?v=20261227k" alt="' + esc(sym) + '" decoding="async" />' +
    '</span>';
  }

  function resolveBotEEndpoint() {
    var base = 'https://jbz-quant-crypto-multibot.onrender.com';
    try {
      var host = String(window.location.hostname || '').toLowerCase();
      var qp = new URLSearchParams(window.location.search || '').get('api') || '';
      if (host === '127.0.0.1' || host === 'localhost') {
        base = /^http:\/\/(?:127\.0\.0\.1|localhost):\d{1,5}\/?$/i.test(qp) ? qp.trim() : 'http://127.0.0.1:10000';
      }
    } catch (e) {}
    return base.replace(/\/+$/, '') + '/api/bot_e?v=' + Date.now();
  }

  function getBotESnapshot() {
    return STATE.botELive || (STATE.suite && STATE.suite.bot_e_summary) || {};
  }

  var BOT_E_ALLOWLIST = {
    BTC:1, ETH:1, SOL:1, XRP:1, DOGE:1, ADA:1, LINK:1, AVAX:1,
    LTC:1, BCH:1, DOT:1, TON:1, SUI:1, TRX:1, NEAR:1, APT:1,
    ARB:1, OP:1, UNI:1, AAVE:1, ETC:1, FIL:1, ATOM:1, PEPE:1,
    SHIB:1, WIF:1, ZEC:1, BNB:1, HYPE:1, ONDO:1, ENA:1, TIA:1,
    INJ:1, SEI:1, FET:1, XLM:1, HBAR:1, ICP:1, CRV:1, LDO:1,
    WLD:1, JUP:1, BONK:1, TAO:1, RENDER:1
  };
  var _botEOkxCacheTs = 0;
  var _botEOkxInFlight = false;
  var _botEBootFetched = false;
  var _botEFromServer = false;

  function _computeWilderAtrPct(rowsNewestFirst) {
    var closed = (rowsNewestFirst || []).filter(function (r) { return String(r && r[8] != null ? r[8] : '1') !== '0'; }).slice().reverse();
    if (closed.length < 2) return 0;
    var trs = [];
    for (var i = 1; i < closed.length; i++) {
      var h = parseFloat(closed[i][2]), l = parseFloat(closed[i][3]), pc = parseFloat(closed[i - 1][4]);
      if (isFinite(h) && isFinite(l) && isFinite(pc)) {
        trs.push(Math.max(h - l, Math.abs(h - pc), Math.abs(l - pc)));
      }
    }
    if (!trs.length) return 0;
    var n = Math.min(14, trs.length);
    var atr = 0;
    for (var j = 0; j < n; j++) atr += trs[j];
    atr /= n;
    for (var k = n; k < trs.length; k++) atr = (atr * 13 + trs[k]) / 14;
    var lastC = parseFloat(closed[closed.length - 1][4]);
    return (isFinite(lastC) && lastC > 0 && isFinite(atr)) ? (atr / lastC) : 0;
  }

  function fetchDirectOkxBotEReadiness() {
    if (_botEFromServer || _botEOkxInFlight) return;
    if (Date.now() - _botEOkxCacheTs < 15000 && STATE.botELive && STATE.botELive.scalping_readiness && (STATE.botELive.scalping_readiness.gates || []).length === 5) return;
    _botEOkxInFlight = true;
    Promise.all([
      fetchOkxJson('https://www.okx.com/api/v5/market/tickers?instType=SWAP'),
      fetchOkxJson('https://www.okx.com/api/v5/market/candles?instId=BTC-USDT-SWAP&bar=5m&limit=32'),
      fetchOkxJson('https://www.okx.com/api/v5/public/funding-rate?instId=BTC-USDT-SWAP')
    ]).then(function (res) {
      _botEOkxInFlight = false;
      if (_botEFromServer) return;
      var tkRows = (res[0] && res[0].data) || [];
      var cRows = (res[1] && res[1].data) || [];
      var frRow = (res[2] && res[2].data && res[2].data[0]) || null;
      if (!tkRows.length) return;

      var eligible = [];
      var allSpreads = [];
      tkRows.forEach(function (row) {
        var inst = String(row.instId || '');
        if (!/-USDT-SWAP$/.test(inst)) return;
        var coin = inst.slice(0, -10).toUpperCase();
        if (!BOT_E_ALLOWLIST[coin]) return;
        var last = parseFloat(row.last || 0);
        if (!isFinite(last) || last <= 0) return;
        var bid = parseFloat(row.bidPx || last) || last;
        var ask = Math.max(bid, parseFloat(row.askPx || last) || last);
        var mid = 0.5 * (bid + ask);
        var spBps = mid > 0 ? ((ask - bid) / mid) * 10000.0 : 99.0;
        var volCcy = parseFloat(row.volCcy24h || 0);
        var turnoverUsd = volCcy > 0 ? (volCcy * last) : (parseFloat(row.vol24h || 0) * last);
        if (turnoverUsd > 0 && isFinite(spBps)) allSpreads.push([turnoverUsd, spBps]);
        if (turnoverUsd >= 50000000.0 && spBps <= 2.5) eligible.push([turnoverUsd, spBps, coin]);
      });

      eligible.sort(function (a, b) { return b[0] - a[0]; });
      allSpreads.sort(function (a, b) { return b[0] - a[0]; });
      var top10Sp = allSpreads.slice(0, 10).map(function (x) { return x[1]; }).sort(function (a, b) { return a - b; });
      var medSp = 99.0;
      if (top10Sp.length) {
        var midIdx = top10Sp.length >> 1;
        medSp = (top10Sp.length % 2 === 1) ? top10Sp[midIdx] : (top10Sp[midIdx - 1] + top10Sp[midIdx]) * 0.5;
      }

      var nLiq = eligible.length;
      var minLiq = 10;
      var g1Ok = nLiq >= minLiq;
      var g1Pts = g1Ok ? 25.0 : (25.0 * Math.min(1.0, nLiq / minLiq));

      var atrV = Math.max(0.0, _computeWilderAtrPct(cRows));
      var atrMin = 0.0011, atrMax = 0.0038;
      var g2Ok = atrV >= atrMin && atrV <= atrMax;
      var g2Pts = g2Ok ? 25.0 : (atrV < atrMin ? (25.0 * Math.min(1.0, atrV / atrMin)) : Math.max(0.0, 25.0 * (1.0 - Math.min(1.0, (atrV - atrMax) / atrMax))));

      var spThr = 1.60;
      var g3Ok = medSp <= spThr;
      var g3Pts = g3Ok ? 20.0 : Math.max(0.0, 20.0 * (1.0 - Math.min(1.0, (medSp - spThr) / 2.5)));

      var costRt = 0.0002 + 0.0005 + 0.00015;
      var edgeRatio = (1.15 * atrV) / costRt;
      var g4Ok = edgeRatio >= 3.0;
      var g4Pts = g4Ok ? 20.0 : (20.0 * Math.min(1.0, edgeRatio / 3.0));

      var fr8h = frRow ? (parseFloat(frRow.fundingRate || 0) || 0) : 0;
      var frAbs = Math.abs(fr8h);
      var secIn8h = Math.floor(Date.now() / 1000) % 28800;
      var nearFund = (secIn8h >= 28800 - 900) || (secIn8h <= 180);
      var g5Ok = (frAbs < 0.00025) && !nearFund;
      var g5Pts = g5Ok ? 10.0 : ((frAbs < 0.00045 && !nearFund) ? 4.0 : 0.0);

      var totalScore = Math.round(Math.max(0, Math.min(100, g1Pts + g2Pts + g3Pts + g4Pts + g5Pts)));
      var ready = g1Ok && g2Ok && g3Ok && g4Ok && g5Ok && totalScore >= 82;
      var blockers = [];
      if (!g1Ok) blockers.push('Liquidez (' + nLiq + '/' + minLiq + ' pares)');
      if (!g2Ok) blockers.push('BTC ATR 5m (' + (atrV * 100).toFixed(3) + '% fuera de 0.11%-0.38%)');
      if (!g3Ok) blockers.push('Spread top-10 (' + medSp.toFixed(2) + ' bps > 1.60)');
      if (!g4Ok) blockers.push('Edge/Costo (' + edgeRatio.toFixed(2) + 'x < 3.00x)');
      if (!g5Ok) blockers.push(nearFund ? 'Ventana de funding activa' : ('Funding elevado (' + (frAbs * 100).toFixed(4) + '%)'));

      _botEOkxCacheTs = Date.now();
      STATE.botELive = {
        bot_id: 'bot_e',
        enabled: true,
        standby_mode: true,
        equity_usd: 1000.0,
        cash: 1000.0,
        open_positions: [],
        pending_orders: [],
        last_100_orders: [],
        stats: { n_trades: 0, net_pnl_usd: 0, gross_pnl_usd: 0, win_rate: 0, pf: 0, net_expectancy_pct: 0, maker_fill_rate_pct: 0, avg_duration_min: 0, max_dd_pct: 0, fees_usd: 0, funding_usd: 0 },
        rolling_by_setup: { S1: { n: 0, expectancy_last60_pct: 0 }, S2: { n: 0, expectancy_last60_pct: 0 } },
        vetoes: { GLOBAL: 'STANDBY_WAITING_OPTIMAL_WINDOW' },
        universe: eligible.slice(0, 12).map(function (x) { return x[2]; }),
        scalping_readiness: {
          score: totalScore,
          ready: ready,
          hold_orders: true,
          mode_label: ready ? 'VENTANA ÓPTIMA DETECTADA' : 'STANDBY · ESPERANDO VENTANA ÓPTIMA 5M',
          qualifying_symbols: eligible.slice(0, 12).map(function (x) { return x[2]; }),
          qualifying_count: nLiq,
          blockers: blockers,
          gates: [
            { id: 'liquid_depth', label: 'Profundidad Líquida (≥ $50M & ≤ 2.5 bps)', passed: g1Ok, current: nLiq + ' pares', target: '≥ ' + minLiq + ' pares', weight: 25, points: Number(g1Pts.toFixed(1)) },
            { id: 'btc_atr_band', label: 'Volatilidad BTC 5m (ATR%)', passed: g2Ok, current: (atrV * 100).toFixed(3) + '%', target: '0.110% – 0.380%', weight: 25, points: Number(g2Pts.toFixed(1)) },
            { id: 'spread_compression', label: 'Spread Mediano Top-10 SWAP', passed: g3Ok, current: medSp.toFixed(2) + ' bps', target: '≤ 1.60 bps', weight: 20, points: Number(g3Pts.toFixed(1)) },
            { id: 'net_cost_edge', label: 'Múltiplo Edge / Costo Round-Trip', passed: g4Ok, current: edgeRatio.toFixed(2) + 'x', target: '≥ 3.00x', weight: 20, points: Number(g4Pts.toFixed(1)) },
            { id: 'funding_calm', label: 'Calma de Funding 8h', passed: g5Ok, current: (frAbs * 100).toFixed(4) + '%' + (nearFund ? ' (corte)' : ''), target: '< 0.025% y fuera [-15m,+3m]', weight: 10, points: Number(g5Pts.toFixed(1)) }
          ]
        }
      };
      renderDockSummary();
      if (STATE.open && STATE.tab === 'insights' && !isUserTyping()) renderModalContent();
    }).catch(function () {
      _botEOkxInFlight = false;
    });
  }

  function refreshBotELiveSnapshot() {
    fetch(resolveBotEEndpoint(), { cache: 'no-store' })
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (data) {
        if (data && data.bot_id === 'bot_e' && data.scalping_readiness && Array.isArray(data.scalping_readiness.gates) && data.scalping_readiness.gates.length > 0) {
          _botEFromServer = true;
          STATE.botELive = data;
          if (STATE.suite) STATE.suite.bot_e_summary = data;
          renderDockSummary();
          if (STATE.open && STATE.tab === 'insights' && !isUserTyping()) renderModalContent();
        } else {
          fetchDirectOkxBotEReadiness();
        }
      })
      .catch(function () {
        fetchDirectOkxBotEReadiness();
      });
  }

  function renderDockSummary() {
    var dock = document.getElementById('jbzIntelDock');
    if (!dock) return;
    var mi = getMarketIntel();
    var mo = mi.macro_overview || {};
    var agg = getAggregatedPortfolio('ALL', 'ALL');
    var beSnap = getBotESnapshot();
    var beSt = beSnap.stats || {};
    var beOpenCnt = (beSnap.open_positions || []).length;
    var beTrades = Number(beSt.n_trades || 0);
    var beScore = Number((beSnap.scalping_readiness || {}).score || 0);
    var botC = (STATE.suite && STATE.suite.algo_bots && STATE.suite.algo_bots.bot_c) || {};
    var cCut = botC.strategy_cutover || {};
    var cWait = (cCut.pending_open_coins && cCut.pending_open_coins.length) > 0;

    var setTxt = function (id, txt) { var el = document.getElementById(id); if (el) el.textContent = txt; };
    setTxt('jbzDockMacroVal', fmtCompact(mo.total_market_cap_usd) + ' · F&G ' + (mo.fear_greed ? mo.fear_greed.value : '--'));
    setTxt('jbzDockPortVal', fmtUsd(agg.totalVal) + ' (' + (agg.totPnlPct >= 0 ? '+' : '') + agg.totPnlPct.toFixed(2) + '%)');
    setTxt('jbzDockTrendVal', (mi.trending_assets || []).length + ' activos');
    setTxt('jbzDockBotEVal', (beOpenCnt > 0 || beTrades > 0)
      ? (fmtUsd(beSnap.equity_usd || 1000) + ' · ' + (beOpenCnt > 0 ? beOpenCnt + ' pos.' : beTrades + ' ops'))
      : ('Score ' + beScore + '/100'));
    setTxt('jbzDockFlowVal', 'Neto ' + fmtCompact((mi.hourly_flow_24h || {}).net_flow_24h_usd || 0));
    setTxt('jbzDockSpotVal', 'BTC ' + fmtPx((STATE.book.BTC && STATE.book.BTC.price) || 0));
    setTxt('jbzDockFutVal', cWait ? cCut.pending_open_coins.length + ' pos. activas' : 'USDT-SWAP');
    var rkDock = computeRiskAnalytics('ALL', '90D');
    setTxt('jbzDockRiskVal', 'Score ' + rkDock.riskScore + '/100 · DD ' + rkDock.maxDrawdownPct.toFixed(1) + '%');

    var elBadgeCut = document.getElementById('jbzDockCutoverBadge');
    if (elBadgeCut) elBadgeCut.style.display = 'none';
    var elBadgeE = document.getElementById('jbzDockStandbyBadge');
    if (elBadgeE) {
      elBadgeE.className = beScore >= 82 ? 'jbz-pill-badge emerald' : 'jbz-pill-badge cyan';
      elBadgeE.textContent = 'Bot E: ' + beScore + '/100';
    }
  }

  /* =========================================================================
     MÓDULO 01: PULSO MACRO & AI MARKET PULSE
     ========================================================================= */
  function renderMacroModalHtml() {
    var mi = getMarketIntel();
    var mo = mi.macro_overview || {};
    var dom = mo.dominance || { btc_pct: 57, eth_pct: 11, stable_pct: 8, alts_pct: 24 };
    var fg = mo.fear_greed || { value: 50, label_es: 'Neutral', yesterday: 50, last_week: 50 };
    var perf = mo.market_performance_30d || { dates: [], market_cap_t: [], volume_b: [], change_30d_pct: 0, avg_daily_vol_b: 0, period_high_t: 0 };
    var pulse = mo.ai_market_pulse || { score: 60, regime_badge: 'Lateral', volatility_badge: 'Media', risk_badge: 'Moderado', momentum_score: 55, participation_score: 55, bullets_es: [] };

    var volNow = Number(mo.volume_24h_usd || 0);
    var volAvg = Math.max(Number(mo.volume_7d_avg_usd || volNow || 1), 1);
    var volRatioNow = Math.min(100, (volNow / Math.max(volNow, volAvg)) * 100);
    var volRatioAvg = Math.min(100, (volAvg / Math.max(volNow, volAvg)) * 100);

    var fgVal = Math.max(0, Math.min(100, Number(fg.value || 50)));
    var fgAng = Math.PI - (fgVal / 100) * Math.PI;
    var gx = 70 + 50 * Math.cos(fgAng);
    var gy = 68 - 50 * Math.sin(fgAng);
    var fgColor = fgVal <= 25 ? '#F43F5E' : (fgVal <= 45 ? '#F59E0B' : (fgVal <= 55 ? '#D9C29A' : '#10B981'));

    var pScore = Math.max(0, Math.min(100, Number(pulse.score || 0)));
    var arcLen = 226.2;
    var arcDash = (pScore / 100) * arcLen;

    var cw = 720, ch = 250, padL = 56, padR = 16, padT = 18, padB = 32;
    var plotW = cw - padL - padR, plotH = ch - padT - padB;
    var mcArr = perf.market_cap_t || [], vlArr = perf.volume_b || [], dtArr = perf.dates || [];
    var nP = Math.max(mcArr.length, 1);
    var mcMin = mcArr.length ? Math.min.apply(null, mcArr) * 0.985 : 2.0;
    var mcMax = mcArr.length ? Math.max.apply(null, mcArr) * 1.015 : 3.0;
    var mcSpan = Math.max(mcMax - mcMin, 0.05);
    var vlMax = vlArr.length ? Math.max.apply(null, vlArr) * 1.25 : 100;

    var gridSvg = '', barsSvg = '', hitRects = '', linePts = [];
    var barW = Math.max(4, (plotW / nP) * 0.52);
    for (var gi = 0; gi <= 4; gi++) {
      var gyLine = padT + (gi / 4) * plotH;
      var gVal = mcMax - (gi / 4) * mcSpan;
      gridSvg += '<line x1="' + padL + '" y1="' + gyLine.toFixed(1) + '" x2="' + (cw - padR) + '" y2="' + gyLine.toFixed(1) + '" stroke="rgba(199,210,227,0.10)" stroke-dasharray="3,4"></line>';
      gridSvg += '<text x="' + (padL - 8) + '" y="' + (gyLine + 4).toFixed(1) + '" fill="#94A3B8" font-size="10" text-anchor="end" font-family="JetBrains Mono,monospace">$' + gVal.toFixed(2) + 'T</text>';
    }
    for (var i = 0; i < nP; i++) {
      var xC = padL + (nP > 1 ? (i / (nP - 1)) * plotW : plotW / 2);
      if (STATE.showVol && i < vlArr.length) {
        var bh = (Number(vlArr[i]) / Math.max(vlMax, 1)) * (plotH * 0.42);
        barsSvg += '<rect x="' + (xC - barW / 2).toFixed(1) + '" y="' + (padT + plotH - bh).toFixed(1) + '" width="' + barW.toFixed(1) + '" height="' + bh.toFixed(1) + '" rx="2" fill="#38BDF8" fill-opacity="0.34"></rect>';
      }
      if (i < mcArr.length) {
        var yP = padT + ((mcMax - Number(mcArr[i])) / mcSpan) * plotH;
        linePts.push(xC.toFixed(1) + ',' + yP.toFixed(1));
      }
      if (i % Math.max(1, Math.floor(nP / 6)) === 0 || i === nP - 1) {
        gridSvg += '<text x="' + xC.toFixed(1) + '" y="' + (ch - 9) + '" fill="#94A3B8" font-size="10" text-anchor="middle" font-family="JetBrains Mono,monospace">' + esc(dtArr[i] || '') + '</text>';
      }
      hitRects += '<rect class="jbz-mp-hit" data-date="' + esc(dtArr[i] || '') + '" data-mcap="' + Number(mcArr[i] || 0).toFixed(3) + '" data-vol="' + Number(vlArr[i] || 0).toFixed(2) + '" x="' + (xC - plotW / Math.max(nP * 2, 2)).toFixed(1) + '" y="' + padT + '" width="' + (plotW / Math.max(nP, 1)).toFixed(1) + '" height="' + plotH + '" fill="transparent"></rect>';
    }
    var areaSvg = (STATE.showMcap && linePts.length >= 2)
      ? '<polygon points="' + linePts[0].split(',')[0] + ',' + (padT + plotH) + ' ' + linePts.join(' ') + ' ' + linePts[linePts.length - 1].split(',')[0] + ',' + (padT + plotH) + '" fill="url(#jbzGoldArea)"></polygon>' +
        '<polyline points="' + linePts.join(' ') + '" fill="none" stroke="#D9C29A" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"></polyline>'
      : '';

    var bulletsHtml = (pulse.bullets_es || []).map(function (b) {
      var cleanB = String(b || '')
        .replace(/\s*seguidos en OKX/gi, '')
        .replace(/régimen GMM:\s*/gi, '')
        .replace(/\s*·\s*fuente:[^)]+/gi, '')
        .trim();
      return '<li>' + esc(cleanB) + '</li>';
    }).join('');

    return '' +
      '<div class="jbz-kpi-4">' +
        '<div class="jbz-card gold-top">' +
          '<div class="jbz-card-label"><span>Capitalización Total</span><span class="txt-gold">MKT</span></div>' +
          '<div style="display:flex;align-items:flex-end;justify-content:space-between;gap:0.5rem;">' +
            '<div><div class="jbz-kpi-num">' + fmtCompact(mo.total_market_cap_usd) + '</div>' +
            '<div style="margin-top:0.4rem;">' + fmtPctBadge(mo.market_cap_change_24h_pct) + ' <span class="txt-muted" style="font-size:0.72rem;margin-left:4px;">24h</span></div></div>' +
            '<div>' + sparkSvg(mo.sparkline_mcap_14d || [], 86, 40, '#D9C29A', 0.22) + '</div>' +
          '</div>' +
        '</div>' +
        '<div class="jbz-card">' +
          '<div class="jbz-card-label"><span>Volumen Trading 24h</span><span class="txt-cyan">VOL</span></div>' +
          '<div style="display:flex;align-items:center;gap:0.5rem;flex-wrap:wrap;"><span class="jbz-kpi-num">' + fmtCompact(volNow) + '</span>' + fmtPctBadge(mo.volume_change_24h_pct) + '</div>' +
          '<div style="margin-top:0.55rem;display:grid;grid-template-columns:56px 1fr 64px;gap:0.4rem;align-items:center;font-family:JetBrains Mono,monospace;font-size:0.69rem;color:#E2E8F0;">' +
            '<span>Hoy</span><div class="jbz-bar-track"><div class="jbz-bar-fill" style="width:' + volRatioNow.toFixed(0) + '%;background:linear-gradient(90deg,#B8955A,#D9C29A);"></div></div><span style="text-align:right;font-weight:700;">' + fmtCompact(volNow) + '</span>' +
            '<span>Prom.7d</span><div class="jbz-bar-track"><div class="jbz-bar-fill" style="width:' + volRatioAvg.toFixed(0) + '%;background:#475569;"></div></div><span style="text-align:right;color:#94A3B8;">' + fmtCompact(volAvg) + '</span>' +
          '</div>' +
        '</div>' +
        '<div class="jbz-card">' +
          '<div class="jbz-card-label"><span>Dominancia BTC</span><span class="txt-gold">DOM</span></div>' +
          '<div class="jbz-kpi-num">' + Number(dom.btc_pct).toFixed(1) + '%</div>' +
          '<div class="jbz-dom-bar">' +
            '<div style="width:' + dom.btc_pct + '%;background:#B8955A;"></div>' +
            '<div style="width:' + dom.eth_pct + '%;background:#38BDF8;"></div>' +
            '<div style="width:' + dom.stable_pct + '%;background:#10B981;"></div>' +
            '<div style="width:' + dom.alts_pct + '%;background:#475569;"></div>' +
          '</div>' +
          '<div class="jbz-dom-legend">' +
            '<span><i class="jbz-dot-sw" style="background:#B8955A;"></i>BTC ' + Number(dom.btc_pct).toFixed(1) + '%</span>' +
            '<span><i class="jbz-dot-sw" style="background:#38BDF8;"></i>ETH ' + Number(dom.eth_pct).toFixed(1) + '%</span>' +
            '<span><i class="jbz-dot-sw" style="background:#10B981;"></i>Stable ' + Number(dom.stable_pct).toFixed(1) + '%</span>' +
            '<span><i class="jbz-dot-sw" style="background:#475569;"></i>Alts ' + Number(dom.alts_pct).toFixed(1) + '%</span>' +
          '</div>' +
        '</div>' +
        '<div class="jbz-card">' +
          '<div class="jbz-card-label"><span>Fear &amp; Greed</span><span style="color:' + fgColor + ';">SENT</span></div>' +
          '<div style="display:flex;align-items:center;justify-content:space-between;gap:0.6rem;">' +
            '<svg viewBox="0 0 140 80" width="128" height="72">' +
              '<path d="M 20 68 A 50 50 0 0 1 42 26" fill="none" stroke="#F43F5E" stroke-width="8" stroke-linecap="round"></path>' +
              '<path d="M 46 23 A 50 50 0 0 1 68 18" fill="none" stroke="#F59E0B" stroke-width="8" stroke-linecap="round"></path>' +
              '<path d="M 72 18 A 50 50 0 0 1 94 23" fill="none" stroke="#D9C29A" stroke-width="8" stroke-linecap="round"></path>' +
              '<path d="M 98 26 A 50 50 0 0 1 120 68" fill="none" stroke="#10B981" stroke-width="8" stroke-linecap="round"></path>' +
              '<circle cx="' + gx.toFixed(1) + '" cy="' + gy.toFixed(1) + '" r="6" fill="#071326" stroke="#FFFFFF" stroke-width="2.5"></circle>' +
            '</svg>' +
            '<div style="text-align:right;">' +
              '<div class="jbz-kpi-num" style="font-size:1.72rem;">' + fgVal + '</div>' +
              '<div style="font-weight:700;font-size:0.79rem;color:' + fgColor + ';">' + esc(fg.label_es) + '</div>' +
              '<div style="font-family:JetBrains Mono,monospace;font-size:0.66rem;color:#94A3B8;margin-top:0.2rem;">Ayer ' + esc(fg.yesterday) + ' · 7d ' + esc(fg.last_week) + '</div>' +
            '</div>' +
          '</div>' +
        '</div>' +
      '</div>' +
      '<div class="jbz-split-65-35">' +
        '<div class="jbz-card" id="jbzMacroPerfCard">' +
          '<div style="display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:0.5rem;margin-bottom:0.55rem;">' +
            '<div style="font-size:0.96rem;font-weight:800;color:#FFFFFF;">Market Performance (30D)</div>' +
            '<div class="jbz-ctrl-pills">' +
              '<button type="button" class="jbz-ctrl-pill gold ' + (STATE.showMcap ? 'active' : '') + '" data-toggle="mcap">● Market cap</button>' +
              '<button type="button" class="jbz-ctrl-pill ' + (STATE.showVol ? 'active' : '') + '" data-toggle="vol">● Volumen</button>' +
            '</div>' +
          '</div>' +
          '<div class="jbz-chart-tooltip" id="jbzMpTooltip"></div>' +
          '<svg viewBox="0 0 ' + cw + ' ' + ch + '" style="width:100%;height:auto;display:block;">' +
            '<defs><linearGradient id="jbzGoldArea" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="#D9C29A" stop-opacity="0.34"></stop><stop offset="100%" stop-color="#D9C29A" stop-opacity="0.01"></stop></linearGradient></defs>' +
            gridSvg + barsSvg + areaSvg + hitRects +
          '</svg>' +
          '<div style="display:grid;grid-template-columns:repeat(3,1fr);gap:0.7rem;padding-top:0.65rem;margin-top:0.45rem;border-top:1px solid rgba(199,210,227,0.12);font-family:JetBrains Mono,monospace;">' +
            '<div><span class="txt-muted" style="display:block;font-size:0.66rem;">Cambio 30D</span><strong style="font-size:0.94rem;color:' + (Number(perf.change_30d_pct) >= 0 ? '#6EE7B7' : '#FDA4AF') + ';">' + (Number(perf.change_30d_pct) >= 0 ? '▲ ' : '▼ ') + Math.abs(Number(perf.change_30d_pct)).toFixed(2) + '%</strong></div>' +
            '<div><span class="txt-muted" style="display:block;font-size:0.66rem;">Volumen medio diario</span><strong style="font-size:0.94rem;color:#FFFFFF;">$' + Number(perf.avg_daily_vol_b).toFixed(1) + 'B</strong></div>' +
            '<div><span class="txt-muted" style="display:block;font-size:0.66rem;">Máximo del periodo</span><strong class="txt-gold" style="font-size:0.94rem;">$' + Number(perf.period_high_t).toFixed(2) + 'T</strong></div>' +
          '</div>' +
        '</div>' +
        '<div class="jbz-card gold-top">' +
          '<div class="jbz-card-label"><span>✦ AI Market Pulse</span></div>' +
          '<div style="text-align:center;margin:0.35rem 0 0.65rem 0;">' +
            '<svg viewBox="0 0 180 108" width="182" height="102">' +
              '<path d="M 18 96 A 72 72 0 0 1 162 96" fill="none" stroke="rgba(199,210,227,0.15)" stroke-width="11" stroke-linecap="round"></path>' +
              '<path d="M 18 96 A 72 72 0 0 1 162 96" fill="none" stroke="url(#jbzPulseGrad)" stroke-width="11" stroke-linecap="round" stroke-dasharray="' + arcDash.toFixed(1) + ' ' + arcLen.toFixed(1) + '"></path>' +
              '<defs><linearGradient id="jbzPulseGrad" x1="0" y1="0" x2="1" y2="0"><stop offset="0%" stop-color="#B8955A"></stop><stop offset="60%" stop-color="#D9C29A"></stop><stop offset="100%" stop-color="#10B981"></stop></linearGradient></defs>' +
              '<text x="90" y="88" text-anchor="middle" fill="#FFFFFF" font-family="JetBrains Mono,monospace" font-size="30" font-weight="800">' + pScore + '<tspan font-size="13" fill="#94A3B8">/100</tspan></text>' +
            '</svg>' +
            '<div style="display:flex;flex-wrap:wrap;justify-content:center;gap:0.36rem;margin-top:-0.25rem;">' +
              '<span class="jbz-pill-badge emerald">' + esc(pulse.regime_badge) + '</span>' +
              '<span class="jbz-pill-badge amber">' + esc(pulse.volatility_badge) + '</span>' +
              '<span class="jbz-pill-badge cyan">' + esc(pulse.risk_badge) + '</span>' +
            '</div>' +
          '</div>' +
          '<div style="display:grid;grid-template-columns:1fr 1fr;gap:0.75rem;margin:0.75rem 0;font-family:JetBrains Mono,monospace;font-size:0.72rem;">' +
            '<div><div style="display:flex;justify-content:space-between;margin-bottom:4px;"><span style="color:#E2E8F0;">Momentum</span><strong style="color:#FFFFFF;">' + esc(pulse.momentum_score) + '</strong></div><div class="jbz-bar-track"><div class="jbz-bar-fill" style="width:' + pulse.momentum_score + '%;background:linear-gradient(90deg,#B8955A,#D9C29A);"></div></div></div>' +
            '<div><div style="display:flex;justify-content:space-between;margin-bottom:4px;"><span style="color:#E2E8F0;">Participación</span><strong style="color:#FFFFFF;">' + esc(pulse.participation_score) + '</strong></div><div class="jbz-bar-track"><div class="jbz-bar-fill" style="width:' + pulse.participation_score + '%;background:#38BDF8;"></div></div></div>' +
          '</div>' +
          '<ul class="jbz-bullets">' + bulletsHtml + '</ul>' +
        '</div>' +
      '</div>';
  }

  /* =========================================================================
     MÓDULO 02: PORTFOLIO PERFORMANCE & ALLOCATION (GRÁFICOS INSTITUCIONALES)
     ========================================================================= */
  function renderPortfolioModalHtml() {
    var agg = getAggregatedPortfolio(STATE.portfolioScope, STATE.portfolioRange);
    var mode = STATE.portfolioChartMode || 'usd';
    var rangeLbl = STATE.portfolioRange === 'ALL' ? 'TODO' : STATE.portfolioRange;
    var tp = agg.tradeProfile || { closedOrders: 0, winRatePct: 0, profitFactor: null, avgWinPct: 0, avgLossPct: 0, recentReturnsPct: [] };
    var pfTxt = (tp.profitFactor != null && isFinite(tp.profitFactor)) ? tp.profitFactor.toFixed(2) : '—';

    // ----- GRÁFICO PRINCIPAL SVG (700 × 254) -----
    var cw = 700, ch = 254, padL = 62, padR = 66, padT = 22, padB = 30;
    var plotW = cw - padL - padR, plotH = ch - padT - padB;
    var nP = agg.curve.length;
    var chartSvg = '';
    var legendHtml = '';

    if (mode === 'bots') {
      var botKeys = ['bot_a', 'bot_b', 'bot_c', 'bot_d'];
      var allRet = [0];
      botKeys.forEach(function (bk) {
        allRet = allRet.concat(agg.botCurves[bk].retPctCurve || []);
      });
      var rMin = Math.min.apply(null, allRet);
      var rMax = Math.max.apply(null, allRet);
      var rPad = Math.max((rMax - rMin) * 0.14, 0.5);
      var rNice = buildNiceTicks(rMin - rPad, rMax + rPad, 4);
      var rSpan = Math.max(rNice.max - rNice.min, 0.1);
      var yRet = function (v) { return padT + ((rNice.max - v) / rSpan) * plotH; };

      var gBots = '';
      rNice.ticks.forEach(function (tv) {
        var ty = yRet(tv);
        gBots += '<line x1="' + padL + '" y1="' + ty.toFixed(1) + '" x2="' + (cw - padR) + '" y2="' + ty.toFixed(1) + '" stroke="rgba(199,210,227,' + (Math.abs(tv) < 1e-6 ? '0.28' : '0.09') + ')"' + (Math.abs(tv) < 1e-6 ? ' stroke-dasharray="4,4"' : '') + '></line>';
        gBots += '<text x="' + (padL - 8) + '" y="' + (ty + 3.5).toFixed(1) + '" fill="#94A3B8" font-size="9.5" text-anchor="end" font-family="JetBrains Mono,monospace">' + (tv > 0 ? '+' : '') + tv.toFixed(1) + '%</text>';
      });

      var xStepB = Math.max(1, Math.floor(Math.max(1, nP) / 5));
      for (var xi = 0; xi < nP; xi++) {
        var xx = padL + (nP > 1 ? (xi / (nP - 1)) * plotW : plotW / 2);
        if ((xi % xStepB === 0 && (nP - 1 - xi) >= Math.max(4, Math.floor(xStepB * 0.6))) || xi === nP - 1) {
          gBots += '<text x="' + xx.toFixed(1) + '" y="' + (ch - 9) + '" fill="#94A3B8" font-size="9.2" text-anchor="middle" font-family="JetBrains Mono,monospace">' + esc(agg.labels[xi] || '') + '</text>';
        }
      }

      var linesSvg = '';
      var endTags = [];
      botKeys.forEach(function (bk) {
        var bc = agg.botCurves[bk];
        var activeEmph = STATE.portfolioScope === 'ALL' || STATE.portfolioScope === bk;
        var bPts = bc.retPctCurve.map(function (rv, idx) {
          var px = padL + (nP > 1 ? (idx / (nP - 1)) * plotW : plotW / 2);
          return px.toFixed(1) + ',' + yRet(rv).toFixed(1);
        }).join(' ');
        if (bc.retPctCurve.length >= 2) {
          linesSvg += '<polyline points="' + bPts + '" fill="none" stroke="' + bc.color + '" stroke-width="' + (activeEmph ? '2.2' : '1.2') + '" stroke-opacity="' + (activeEmph ? '0.96' : '0.32') + '" stroke-linejoin="round" stroke-linecap="round"></polyline>';
        }
        var lastR = bc.retPctCurve.length ? bc.retPctCurve[bc.retPctCurve.length - 1] : 0;
        var ey = yRet(lastR);
        linesSvg += '<circle cx="' + (cw - padR).toFixed(1) + '" cy="' + ey.toFixed(1) + '" r="' + (activeEmph ? '3.4' : '2.2') + '" fill="' + bc.color + '" fill-opacity="' + (activeEmph ? '1' : '0.4') + '"></circle>';
        endTags.push({ code: bc.code.replace('BOT ', ''), color: bc.color, y: ey, rawY: ey, val: lastR, emph: activeEmph });
      });

      // Anticolisión en etiquetas derechas de la comparativa
      endTags.sort(function (a, b) { return a.y - b.y; });
      for (var ti = 1; ti < endTags.length; ti++) {
        if (endTags[ti].y - endTags[ti - 1].y < 14) endTags[ti].y = endTags[ti - 1].y + 14;
      }
      var overBot = endTags.length ? (endTags[endTags.length - 1].y - (padT + plotH - 4)) : 0;
      if (overBot > 0) endTags.forEach(function (et) { et.y -= overBot; });
      var endTagsSvg = endTags.map(function (et) {
        return '<rect x="' + (cw - padR + 5) + '" y="' + (et.y - 6.5).toFixed(1) + '" width="58" height="13" rx="3" fill="#071326" stroke="' + et.color + '" stroke-opacity="' + (et.emph ? '0.68' : '0.3') + '" stroke-width="0.9"></rect>' +
          '<text x="' + (cw - padR + 34) + '" y="' + (et.y + 3).toFixed(1) + '" fill="' + et.color + '" font-size="8.4" font-weight="700" text-anchor="middle" font-family="JetBrains Mono,monospace">' + et.code + ' ' + (et.val >= 0 ? '+' : '') + et.val.toFixed(1) + '%</text>';
      }).join('');

      var slotWB = nP > 1 ? (plotW / nP) : plotW;
      var hitsBots = '';
      for (var hi = 0; hi < nP; hi++) {
        var hx = padL + (nP > 1 ? (hi / (nP - 1)) * plotW : plotW / 2);
        hitsBots += '<rect class="jbz-pf-hit" data-mode="bots" data-date="' + esc(agg.labels[hi] || '') + '"' +
          ' data-cx="' + hx.toFixed(1) + '"' +
          ' data-ba="' + Number(agg.botCurves.bot_a.retPctCurve[hi] || 0).toFixed(2) + '"' +
          ' data-bb="' + Number(agg.botCurves.bot_b.retPctCurve[hi] || 0).toFixed(2) + '"' +
          ' data-bc="' + Number(agg.botCurves.bot_c.retPctCurve[hi] || 0).toFixed(2) + '"' +
          ' data-bd="' + Number(agg.botCurves.bot_d.retPctCurve[hi] || 0).toFixed(2) + '"' +
          ' x="' + Math.max(padL, hx - slotWB / 2).toFixed(1) + '" y="' + padT + '" width="' + Math.max(6, slotWB).toFixed(1) + '" height="' + plotH + '" fill="transparent"></rect>';
      }

      chartSvg = '<svg viewBox="0 0 ' + cw + ' ' + ch + '" style="width:100%;height:auto;display:block;">' +
        gBots + linesSvg + endTagsSvg +
        '<line id="jbzPfCrosshair" x1="0" y1="' + padT + '" x2="0" y2="' + (padT + plotH) + '" stroke="rgba(217,194,154,0.45)" stroke-dasharray="3,3" stroke-width="1" style="display:none;pointer-events:none;"></line>' +
        hitsBots + '</svg>';

      legendHtml = botKeys.map(function (bk) {
        var bc = agg.botCurves[bk];
        return '<span><i class="jbz-dot-sw" style="background:' + bc.color + ';"></i>' + bc.code + ' <strong style="color:' + (bc.pnlPct >= 0 ? '#6EE7B7' : '#FDA4AF') + ';">' + (bc.pnlPct >= 0 ? '+' : '') + bc.pnlPct.toFixed(2) + '%</strong></span>';
      }).join('');
    } else {
      var isPctMode = mode === 'pct';
      var seriesVals = isPctMode
        ? agg.curve.map(function (v) { return agg.baseTotal > 0 ? ((v / agg.baseTotal) - 1) * 100 : 0; })
        : agg.curve.slice();
      var baseRef = isPctMode ? 0 : agg.baseTotal;
      var yArr = seriesVals.concat([baseRef]);
      var mnRaw = Math.min.apply(null, yArr);
      var mxRaw = Math.max.apply(null, yArr);
      var yPad = Math.max((mxRaw - mnRaw) * 0.14, isPctMode ? 0.5 : (agg.baseTotal * 0.008));
      var nice = buildNiceTicks(mnRaw - yPad, mxRaw + yPad, 4);
      var span = Math.max(nice.max - nice.min, isPctMode ? 0.2 : 10);
      var yOf = function (v) { return padT + ((nice.max - v) / span) * plotH; };
      var baseY = Math.max(padT, Math.min(padT + plotH, yOf(baseRef)));

      var gLines = '';
      nice.ticks.forEach(function (tv) {
        var ty = yOf(tv);
        var tickTxt = isPctMode
          ? ((tv > 0 ? '+' : '') + tv.toFixed(Math.abs(nice.step) < 1 ? 1 : 0) + '%')
          : ('$' + Math.round(tv).toLocaleString('en-US'));
        gLines += '<line x1="' + padL + '" y1="' + ty.toFixed(1) + '" x2="' + (cw - padR) + '" y2="' + ty.toFixed(1) + '" stroke="rgba(199,210,227,0.09)" stroke-dasharray="3,4"></line>';
        gLines += '<text x="' + (padL - 8) + '" y="' + (ty + 3.5).toFixed(1) + '" fill="#94A3B8" font-size="9.5" text-anchor="end" font-family="JetBrains Mono,monospace">' + tickTxt + '</text>';
      });

      var baseLine = '<line x1="' + padL + '" y1="' + baseY.toFixed(1) + '" x2="' + (cw - padR) + '" y2="' + baseY.toFixed(1) + '" stroke="#D9C29A" stroke-opacity="0.58" stroke-dasharray="5,4" stroke-width="1.25"></line>';

      // Micro-barras de impulso por período (ancladas al borde inferior del gráfico)
      var maxAbsDelta = Math.max(1e-6, Math.max.apply(null, agg.periodDeltas.map(function (d) { return Math.abs(d); })));
      var barW = Math.max(2.2, Math.min(8, (plotW / Math.max(nP, 1)) * 0.6));
      var impulseBars = '';
      var pts = [];
      var hits = '';
      var slotW = nP > 1 ? (plotW / nP) : plotW;
      var xStep = Math.max(1, Math.floor(Math.max(1, nP) / 5));

      for (var i = 0; i < nP; i++) {
        var x = padL + (nP > 1 ? (i / (nP - 1)) * plotW : plotW / 2);
        var y = yOf(seriesVals[i]);
        pts.push(x.toFixed(1) + ',' + y.toFixed(1));
        var dVal = agg.periodDeltas[i] || 0;
        if (i > 0 && Math.abs(dVal) > 0.01) {
          var bh = (Math.abs(dVal) / maxAbsDelta) * 26;
          impulseBars += '<rect x="' + (x - barW / 2).toFixed(1) + '" y="' + (padT + plotH - bh).toFixed(1) + '" width="' + barW.toFixed(1) + '" height="' + Math.max(1.5, bh).toFixed(1) + '" rx="1" fill="' + (dVal >= 0 ? '#10B981' : '#F43F5E') + '" fill-opacity="0.30"></rect>';
        }
        if ((i % xStep === 0 && (nP - 1 - i) >= Math.max(4, Math.floor(xStep * 0.6))) || i === nP - 1) {
          gLines += '<text x="' + x.toFixed(1) + '" y="' + (ch - 9) + '" fill="#94A3B8" font-size="9.2" text-anchor="middle" font-family="JetBrains Mono,monospace">' + esc(agg.labels[i] || '') + '</text>';
        }
        var pnlAt = agg.curve[i] - agg.baseTotal;
        var retAt = agg.baseTotal > 0 ? (pnlAt / agg.baseTotal) * 100 : 0;
        hits += '<rect class="jbz-pf-hit" data-mode="single" data-date="' + esc(agg.labels[i] || '') + '"' +
          ' data-eq="' + agg.curve[i].toFixed(2) + '" data-pnl="' + pnlAt.toFixed(2) + '"' +
          ' data-ret="' + retAt.toFixed(2) + '" data-delta="' + dVal.toFixed(2) + '"' +
          ' data-cx="' + x.toFixed(1) + '" data-cy="' + y.toFixed(1) + '"' +
          ' x="' + Math.max(padL, x - slotW / 2).toFixed(1) + '" y="' + padT + '" width="' + Math.max(6, slotW).toFixed(1) + '" height="' + plotH + '" fill="transparent"></rect>';
      }

      var poly = pts.join(' ');
      var areaClosed = pts.length >= 2
        ? (padL + ',' + baseY.toFixed(1) + ' ' + poly + ' ' + (cw - padR) + ',' + baseY.toFixed(1))
        : '';

      var dualSvg = pts.length >= 2
        ? '<g clip-path="url(#jbzPfClipAbove)">' +
            '<polygon points="' + areaClosed + '" fill="url(#jbzPfAreaUp)"></polygon>' +
            '<polyline points="' + poly + '" fill="none" stroke="#10B981" stroke-width="2.35" stroke-linejoin="round" stroke-linecap="round"></polyline>' +
          '</g>' +
          '<g clip-path="url(#jbzPfClipBelow)">' +
            '<polygon points="' + areaClosed + '" fill="url(#jbzPfAreaDn)"></polygon>' +
            '<polyline points="' + poly + '" fill="none" stroke="#F43F5E" stroke-width="2.35" stroke-linejoin="round" stroke-linecap="round"></polyline>' +
          '</g>'
        : '';

      // Marcador de pico (Máx)
      var pkX = padL + (nP > 1 ? (agg.peakIdx / (nP - 1)) * plotW : plotW / 2);
      var pkY = yOf(seriesVals[agg.peakIdx] != null ? seriesVals[agg.peakIdx] : baseRef);
      var pkLblTxt = isPctMode
        ? ('Máx ' + (seriesVals[agg.peakIdx] >= 0 ? '+' : '') + Number(seriesVals[agg.peakIdx] || 0).toFixed(2) + '%')
        : ('Máx ' + fmtUsd(agg.peakVal));
      var pkPillW = Math.max(76, pkLblTxt.length * 5.6 + 10);
      var pkPillX = Math.max(padL + 2, Math.min(cw - padR - pkPillW - 2, pkX - pkPillW / 2));
      var pkPillY = pkY > padT + 22 ? (pkY - 20) : (pkY + 8);
      var pkSvg = nP >= 3
        ? '<circle cx="' + pkX.toFixed(1) + '" cy="' + pkY.toFixed(1) + '" r="3.4" fill="#071326" stroke="#D9C29A" stroke-width="1.8"></circle>' +
          '<rect x="' + pkPillX.toFixed(1) + '" y="' + pkPillY.toFixed(1) + '" width="' + pkPillW.toFixed(0) + '" height="14" rx="3" fill="#071326" fill-opacity="0.92" stroke="#D9C29A" stroke-opacity="0.55" stroke-width="0.8"></rect>' +
          '<text x="' + (pkPillX + pkPillW / 2).toFixed(1) + '" y="' + (pkPillY + 10).toFixed(1) + '" fill="#D9C29A" font-size="8.4" font-weight="700" text-anchor="middle" font-family="JetBrains Mono,monospace">' + pkLblTxt + '</text>'
        : '';

      // Pastilla derecha valor actual
      var lastV = seriesVals.length ? seriesVals[seriesVals.length - 1] : baseRef;
      var lastY = yOf(lastV);
      var liveCol = lastV >= baseRef ? '#10B981' : '#F43F5E';
      var liveTxt = isPctMode
        ? ((lastV >= 0 ? '+' : '') + lastV.toFixed(2) + '%')
        : ('$' + Math.round(agg.totalVal).toLocaleString('en-US'));
      var liveTag = '<circle cx="' + (cw - padR).toFixed(1) + '" cy="' + lastY.toFixed(1) + '" r="4" fill="' + liveCol + '" stroke="#071326" stroke-width="1.5"></circle>' +
        '<rect x="' + (cw - padR + 5) + '" y="' + (lastY - 8.5).toFixed(1) + '" width="58" height="17" rx="3" fill="' + liveCol + '"></rect>' +
        '<text x="' + (cw - padR + 34) + '" y="' + (lastY + 3.4).toFixed(1) + '" fill="#071326" font-size="8.8" font-weight="800" text-anchor="middle" font-family="JetBrains Mono,monospace">' + liveTxt + '</text>';

      chartSvg = '<svg viewBox="0 0 ' + cw + ' ' + ch + '" style="width:100%;height:auto;display:block;">' +
        '<defs>' +
          '<clipPath id="jbzPfClipAbove"><rect x="' + padL + '" y="0" width="' + plotW + '" height="' + baseY.toFixed(1) + '"></rect></clipPath>' +
          '<clipPath id="jbzPfClipBelow"><rect x="' + padL + '" y="' + baseY.toFixed(1) + '" width="' + plotW + '" height="' + Math.max(0, ch - baseY).toFixed(1) + '"></rect></clipPath>' +
          '<linearGradient id="jbzPfAreaUp" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="#10B981" stop-opacity="0.34"></stop><stop offset="100%" stop-color="#10B981" stop-opacity="0.03"></stop></linearGradient>' +
          '<linearGradient id="jbzPfAreaDn" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="#F43F5E" stop-opacity="0.03"></stop><stop offset="100%" stop-color="#F43F5E" stop-opacity="0.34"></stop></linearGradient>' +
        '</defs>' +
        gLines + impulseBars + baseLine + dualSvg + pkSvg + liveTag +
        '<line id="jbzPfCrosshair" x1="0" y1="' + padT + '" x2="0" y2="' + (padT + plotH) + '" stroke="rgba(217,194,154,0.45)" stroke-dasharray="3,3" stroke-width="1" style="display:none;pointer-events:none;"></line>' +
        '<circle id="jbzPfHoverDot" cx="0" cy="0" r="4.2" fill="#FFFFFF" stroke="#D9C29A" stroke-width="2" style="display:none;pointer-events:none;"></circle>' +
        hits + '</svg>';

      legendHtml =
        '<span><i class="jbz-dot-sw" style="background:#10B981;"></i>Sobre base</span>' +
        '<span><i class="jbz-dot-sw" style="background:#F43F5E;"></i>Bajo base</span>' +
        '<span><i style="display:inline-block;width:12px;border-top:1.5px dashed #D9C29A;margin-right:4px;vertical-align:middle;"></i>Base ' + (isPctMode ? '0.00%' : fmtUsd(agg.baseTotal)) + '</span>';
    }

    // ----- TARJETA DERECHA: DONUT + EXPOSICIÓN + ACTIVOS -----
    var r = 64, circ = 2 * Math.PI * r, offset = 0, donutSegs = '';
    agg.alloc.forEach(function (item) {
      var segLen = (item.pct / 100) * circ;
      if (segLen <= 0.2) return;
      var gap = agg.alloc.length > 1 ? 1.8 : 0;
      donutSegs += '<circle cx="86" cy="86" r="' + r + '" fill="none" stroke="' + item.color + '" stroke-width="19" stroke-linecap="butt" stroke-dasharray="' + Math.max(0.5, segLen - gap).toFixed(2) + ' ' + circ.toFixed(2) + '" stroke-dashoffset="' + (-offset).toFixed(2) + '"></circle>';
      offset += segLen;
    });

    var allocRows = agg.alloc.map(function (item) {
      return '<div class="jbz-alloc-row">' +
        '<span style="display:inline-flex;align-items:center;gap:0.42rem;color:#FFFFFF;font-weight:700;">' + coinIconHtml(item.coin, 20, item.color) + esc(item.coin) + '</span>' +
        '<div class="jbz-bar-track"><div class="jbz-bar-fill" style="width:' + Math.min(100, item.pct).toFixed(1) + '%;background:' + item.color + ';"></div></div>' +
        '<span style="text-align:right;color:#E2E8F0;">' + fmtUsd(item.value) + '</span>' +
        '<span style="text-align:right;font-weight:800;color:#FFFFFF;">' + item.pct.toFixed(1) + '%</span></div>';
    }).join('');

    // ----- TARJETA INFERIOR 1: RETORNO POR PERÍODO -----
    var pBars = agg.periodBars || [];
    var pw = 360, ph = 148, pPadL = 12, pPadR = 12, pPadT = 22, pPadB = 26;
    var pPlotW = pw - pPadL - pPadR, pPlotH = ph - pPadT - pPadB;
    var pMaxAbs = Math.max(0.5, Math.max.apply(null, pBars.map(function (b) { return Math.abs(b.retPct); }).concat([0.5])));
    var pZeroY = pPadT + pPlotH / 2;
    var pSlotW = pPlotW / Math.max(pBars.length, 1);
    var pBarW = Math.max(10, Math.min(34, pSlotW * 0.58));
    var pLabelEvery = pBars.length > 7 ? 2 : 1;
    var pBarsSvg = '<line x1="' + pPadL + '" y1="' + pZeroY.toFixed(1) + '" x2="' + (pw - pPadR) + '" y2="' + pZeroY.toFixed(1) + '" stroke="rgba(199,210,227,0.28)" stroke-width="1"></line>';
    pBars.forEach(function (b, idx) {
      var bx = pPadL + (idx + 0.5) * pSlotW;
      var bh = (Math.abs(b.retPct) / pMaxAbs) * (pPlotH * 0.44);
      var up = b.retPct >= 0;
      var by = up ? (pZeroY - bh) : pZeroY;
      var bCol = up ? '#10B981' : '#F43F5E';
      pBarsSvg += '<rect x="' + (bx - pBarW / 2).toFixed(1) + '" y="' + by.toFixed(1) + '" width="' + pBarW.toFixed(1) + '" height="' + Math.max(2, bh).toFixed(1) + '" rx="2.5" fill="' + bCol + '" fill-opacity="0.88"><title>' + esc(b.label) + ': ' + (b.retPct >= 0 ? '+' : '') + b.retPct.toFixed(2) + '% (' + fmtSignedUsd(b.pnlUsd) + ')</title></rect>';
      if (pBars.length <= 8 || idx % 2 === 0 || idx === pBars.length - 1) {
        var ly = up ? (by - 4) : (by + Math.max(2, bh) + 9);
        pBarsSvg += '<text x="' + bx.toFixed(1) + '" y="' + ly.toFixed(1) + '" fill="' + (up ? '#6EE7B7' : '#FDA4AF') + '" font-size="8.2" font-weight="700" text-anchor="middle" font-family="JetBrains Mono,monospace">' + (b.retPct >= 0 ? '+' : '') + b.retPct.toFixed(1) + '%</text>';
      }
      if (idx % pLabelEvery === 0 || idx === pBars.length - 1) {
        pBarsSvg += '<text x="' + bx.toFixed(1) + '" y="' + (ph - 7) + '" fill="#94A3B8" font-size="8.6" text-anchor="middle" font-family="JetBrains Mono,monospace">' + esc(b.label) + '</text>';
      }
    });
    var periodChartSvg = pBars.length
      ? '<svg viewBox="0 0 ' + pw + ' ' + ph + '" style="width:100%;height:auto;display:block;margin-top:0.35rem;">' + pBarsSvg + '</svg>'
      : '<div class="txt-muted" style="font-size:0.74rem;padding:2rem 0;text-align:center;">Sin datos suficientes.</div>';

    // ----- TARJETA INFERIOR 2: RENDIMIENTO POR BOT -----
    var allBotKeys = ['bot_a', 'bot_b', 'bot_c', 'bot_d'];
    var maxBotAbs = Math.max(0.5, Math.max.apply(null, allBotKeys.map(function (bk) { return Math.abs(agg.botCurves[bk].pnlPct || 0); })));
    var botRowsHtml = allBotKeys.map(function (bk) {
      var bc = agg.botCurves[bk];
      var isAct = STATE.portfolioScope === bk;
      var up = bc.pnlPct >= 0;
      var fillW = Math.min(50, (Math.abs(bc.pnlPct) / maxBotAbs) * 50);
      return '<div class="jbz-pf-bot-row ' + (isAct ? 'active' : '') + '" data-pfbotrow="' + bk + '">' +
        '<span class="jbz-pf-bot-badge"><i class="jbz-dot-sw" style="background:' + bc.color + ';margin:0;"></i>' + bc.code + '</span>' +
        '<div>' + sparkSvg(bc.spark, 62, 20, up ? '#10B981' : '#F43F5E', 0.16) + '</div>' +
        '<div class="jbz-pf-diverge-track"><div class="jbz-pf-diverge-fill ' + (up ? 'pos' : 'neg') + '" style="width:' + Math.max(2, fillW).toFixed(1) + '%;"></div></div>' +
        '<div style="text-align:right;font-family:JetBrains Mono,monospace;line-height:1.18;">' +
          '<strong style="display:block;font-size:0.71rem;color:' + (up ? '#6EE7B7' : '#FDA4AF') + ';">' + (up ? '+' : '') + bc.pnlPct.toFixed(2) + '%</strong>' +
          '<span class="txt-muted" style="font-size:0.62rem;">' + fmtSignedUsd(bc.pnlUsd) + '</span>' +
        '</div>' +
      '</div>';
    }).join('');

    // ----- TARJETA INFERIOR 3: PERFIL DE OPERACIONES -----
    var winPctBar = Math.max(0, Math.min(100, tp.winRatePct || 0));
    var losePctBar = Math.max(0, 100 - winPctBar);
    var trRets = tp.recentReturnsPct || [];
    var tw = 340, th = 72, tPadL = 6, tPadR = 6, tPadT = 8, tPadB = 8;
    var tPlotW = tw - tPadL - tPadR, tPlotH = th - tPadT - tPadB;
    var tZeroY = tPadT + tPlotH / 2;
    var tMaxAbs = Math.max(1.0, Math.max.apply(null, trRets.map(function (v) { return Math.abs(v); }).concat([1.0])));
    var tSlot = tPlotW / Math.max(trRets.length, 1);
    var tBarW = Math.max(2.6, Math.min(10, tSlot * 0.68));
    var tBarsSvg = '<line x1="' + tPadL + '" y1="' + tZeroY.toFixed(1) + '" x2="' + (tw - tPadR) + '" y2="' + tZeroY.toFixed(1) + '" stroke="rgba(199,210,227,0.28)" stroke-width="1"></line>';
    trRets.forEach(function (rv, idx) {
      var tx = tPadL + (idx + 0.5) * tSlot;
      var thBar = (Math.abs(rv) / tMaxAbs) * (tPlotH * 0.46);
      var up = rv >= 0;
      tBarsSvg += '<rect x="' + (tx - tBarW / 2).toFixed(1) + '" y="' + (up ? (tZeroY - thBar) : tZeroY).toFixed(1) + '" width="' + tBarW.toFixed(1) + '" height="' + Math.max(1.6, thBar).toFixed(1) + '" rx="1.2" fill="' + (up ? '#10B981' : '#F43F5E') + '" fill-opacity="0.88"><title>' + (rv >= 0 ? '+' : '') + rv.toFixed(2) + '%</title></rect>';
    });
    var tradeDistSvg = trRets.length
      ? '<svg viewBox="0 0 ' + tw + ' ' + th + '" style="width:100%;height:auto;display:block;">' + tBarsSvg + '</svg>'
      : '<div class="txt-muted" style="font-size:0.72rem;text-align:center;padding:1rem 0;">Sin operaciones cerradas.</div>';

    var scopeTitle = STATE.portfolioScope === 'ALL' ? 'Consolidada ($4k)' : STATE.portfolioScope.toUpperCase().replace('_', ' ');

    return '' +
      '<div style="display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:0.55rem;margin-bottom:0.8rem;">' +
        '<div class="jbz-ctrl-pills">' +
          ['ALL', 'bot_a', 'bot_b', 'bot_c', 'bot_d'].map(function (sc) {
            return '<button type="button" class="jbz-ctrl-pill gold ' + (STATE.portfolioScope === sc ? 'active' : '') + '" data-pfscope="' + sc + '">' + (sc === 'ALL' ? 'Consolidada ($4k)' : sc.toUpperCase().replace('_', ' ')) + '</button>';
          }).join('') +
        '</div>' +
        '<div class="jbz-ctrl-pills">' +
          [['usd', 'Curva $'], ['pct', 'Retorno %'], ['bots', 'Comparativa']].map(function (md) {
            return '<button type="button" class="jbz-ctrl-pill ' + (mode === md[0] ? 'active' : '') + '" data-pfmode="' + md[0] + '">' + md[1] + '</button>';
          }).join('') +
        '</div>' +
        '<div class="jbz-ctrl-pills">' +
          ['7D', '30D', '90D', 'ALL'].map(function (rg) {
            return '<button type="button" class="jbz-ctrl-pill ' + (STATE.portfolioRange === rg ? 'active' : '') + '" data-pfrange="' + rg + '">' + (rg === 'ALL' ? 'TODO' : rg) + '</button>';
          }).join('') +
        '</div>' +
      '</div>' +
      '<div class="jbz-pf-kpi-grid">' +
        '<div class="jbz-pf-kpi-card gold-top">' +
          '<span class="jbz-pf-kpi-label">Patrimonio Actual</span>' +
          '<div class="jbz-pf-kpi-val">' + fmtUsd(agg.totalVal) + '</div>' +
          '<div class="jbz-pf-kpi-sub">Base ' + fmtUsd(agg.baseTotal) + '</div>' +
        '</div>' +
        '<div class="jbz-pf-kpi-card ' + (agg.totPnl >= 0 ? 'emerald-top' : 'coral-top') + '">' +
          '<span class="jbz-pf-kpi-label">P&amp;L Acumulado</span>' +
          '<div class="jbz-pf-kpi-val" style="color:' + (agg.totPnl >= 0 ? '#6EE7B7' : '#FDA4AF') + ' !important;">' + fmtSignedUsd(agg.totPnl) + '</div>' +
          '<div class="jbz-pf-kpi-sub">' + fmtPctBadge(agg.totPnlPct) + '</div>' +
        '</div>' +
        '<div class="jbz-pf-kpi-card ' + (agg.winPnl >= 0 ? 'emerald-top' : 'coral-top') + '">' +
          '<span class="jbz-pf-kpi-label">P&amp;L Ventana (' + esc(rangeLbl) + ')</span>' +
          '<div class="jbz-pf-kpi-val" style="color:' + (agg.winPnl >= 0 ? '#6EE7B7' : '#FDA4AF') + ' !important;">' + fmtSignedUsd(agg.winPnl) + '</div>' +
          '<div class="jbz-pf-kpi-sub">' + fmtPctBadge(agg.winPnlPct) + '</div>' +
        '</div>' +
        '<div class="jbz-pf-kpi-card cyan-top">' +
          '<span class="jbz-pf-kpi-label">Máximo / Mínimo</span>' +
          '<div class="jbz-pf-kpi-val">' + fmtUsd(agg.peakVal) + '</div>' +
          '<div class="jbz-pf-kpi-sub">Mín ' + fmtUsd(agg.troughVal) + '</div>' +
        '</div>' +
        '<div class="jbz-pf-kpi-card">' +
          '<span class="jbz-pf-kpi-label">Profit Factor</span>' +
          '<div class="jbz-pf-kpi-val">' + pfTxt + '</div>' +
          '<div class="jbz-pf-kpi-sub">Acierto ' + tp.winRatePct.toFixed(1) + '% · ' + tp.closedOrders + ' ops</div>' +
        '</div>' +
      '</div>' +
      '<div class="jbz-split-60-40">' +
        '<div class="jbz-card gold-top" id="jbzPfChartCard">' +
          '<div style="display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:0.45rem;margin-bottom:0.2rem;">' +
            '<div style="font-size:0.96rem;font-weight:800;color:#FFFFFF;">' + (mode === 'bots' ? 'Comparativa de Bots (%)' : 'Curva de Rendimiento') + '</div>' +
            '<span class="jbz-pill-badge">' + esc(scopeTitle + ' · ' + rangeLbl) + '</span>' +
          '</div>' +
          '<div class="jbz-pf-chart-wrap">' +
            '<div class="jbz-chart-tooltip" id="jbzPfTooltip"></div>' +
            chartSvg +
          '</div>' +
          '<div class="jbz-pf-legend">' + legendHtml + '</div>' +
        '</div>' +
        '<div class="jbz-card">' +
          '<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:0.45rem;">' +
            '<div style="font-size:0.96rem;font-weight:800;color:#FFFFFF;">Asignación</div>' +
            '<span class="jbz-pill-badge ' + (agg.assetCount > 0 ? 'cyan' : 'emerald') + '">' + agg.assetCount + ' activos</span>' +
          '</div>' +
          '<div style="position:relative;width:172px;height:172px;margin:0.15rem auto 0.65rem auto;">' +
            '<svg viewBox="0 0 172 172" width="172" height="172" style="transform:rotate(-90deg);">' +
              '<circle cx="86" cy="86" r="' + r + '" fill="none" stroke="rgba(148,163,184,0.14)" stroke-width="19"></circle>' + donutSegs +
            '</svg>' +
            '<div style="position:absolute;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center;text-align:center;gap:0.14rem;">' +
              '<span class="txt-muted" style="font-family:JetBrains Mono,monospace;font-size:0.60rem;letter-spacing:0.06em;">TOTAL</span>' +
              '<strong style="font-family:JetBrains Mono,monospace;font-size:1.06rem;color:#FFFFFF;">$' + Math.round(agg.totalVal).toLocaleString('en-US') + '</strong>' +
              fmtPctBadge(agg.totPnlPct) +
            '</div>' +
          '</div>' +
          '<div class="jbz-pf-exp-meter">' +
            '<div class="jbz-pf-exp-labels">' +
              '<span><i class="jbz-dot-sw" style="background:#38BDF8;"></i>Activos <strong style="color:#FFFFFF;">' + agg.investedPct.toFixed(1) + '%</strong></span>' +
              '<span><i class="jbz-dot-sw" style="background:#10B981;"></i>USDT <strong style="color:#FFFFFF;">' + agg.cashPct.toFixed(1) + '%</strong></span>' +
            '</div>' +
            '<div class="jbz-pf-exp-bar">' +
              '<div style="width:' + Math.min(100, agg.investedPct).toFixed(1) + '%;background:linear-gradient(90deg,#B8955A,#38BDF8);"></div>' +
              '<div style="width:' + Math.min(100, agg.cashPct).toFixed(1) + '%;background:#10B981;"></div>' +
            '</div>' +
            '<div class="jbz-pf-exp-labels">' +
              '<span class="txt-muted">' + fmtUsd(agg.investedUsd) + '</span>' +
              '<span class="txt-muted">' + fmtUsd(agg.cashUsd) + '</span>' +
            '</div>' +
          '</div>' +
          '<div>' + allocRows + '</div>' +
        '</div>' +
      '</div>' +
      '<div class="jbz-pf-lower-grid">' +
        '<div class="jbz-card">' +
          '<div style="display:flex;justify-content:space-between;align-items:center;gap:0.4rem;">' +
            '<strong style="font-size:0.90rem;color:#FFFFFF;">Retorno por Período</strong>' +
            '<span class="jbz-pill-badge cyan">' + esc(agg.periodGranularity) + '</span>' +
          '</div>' +
          periodChartSvg +
        '</div>' +
        '<div class="jbz-card">' +
          '<div style="display:flex;justify-content:space-between;align-items:center;gap:0.4rem;">' +
            '<strong style="font-size:0.90rem;color:#FFFFFF;">Rendimiento por Bot</strong>' +
            '<span class="jbz-pill-badge">' + esc(rangeLbl) + '</span>' +
          '</div>' +
          '<div class="jbz-pf-bot-list">' + botRowsHtml + '</div>' +
        '</div>' +
        '<div class="jbz-card">' +
          '<div style="display:flex;justify-content:space-between;align-items:center;gap:0.4rem;">' +
            '<strong style="font-size:0.90rem;color:#FFFFFF;">Perfil de Operaciones</strong>' +
            '<span class="jbz-pill-badge emerald">' + tp.closedOrders + ' ops</span>' +
          '</div>' +
          '<div class="jbz-pf-exp-labels" style="margin-top:0.48rem;">' +
            '<span class="txt-emerald"><strong>' + winPctBar.toFixed(1) + '%</strong> Ganadoras</span>' +
            '<span class="txt-coral"><strong>' + losePctBar.toFixed(1) + '%</strong> Perdedoras</span>' +
          '</div>' +
          '<div class="jbz-pf-wl-track">' +
            '<div style="width:' + winPctBar.toFixed(1) + '%;background:linear-gradient(90deg,#059669,#34D399);"></div>' +
            '<div style="width:' + losePctBar.toFixed(1) + '%;background:linear-gradient(90deg,#FB7185,#E11D48);"></div>' +
          '</div>' +
          '<div class="jbz-pf-payoff-grid">' +
            '<div class="jbz-pf-payoff-item"><span>Ganancia Media</span><strong class="txt-emerald">+' + tp.avgWinPct.toFixed(2) + '%</strong></div>' +
            '<div class="jbz-pf-payoff-item"><span>Pérdida Media</span><strong class="txt-coral">' + tp.avgLossPct.toFixed(2) + '%</strong></div>' +
          '</div>' +
          tradeDistSvg +
        '</div>' +
      '</div>';
  }

  /* =========================================================================
     MÓDULO 03: TRENDING ASSETS & WATCHLIST
     ========================================================================= */
  function renderTrendingModalHtml() {
    var assets = liveAssetList();
    var q = String(STATE.searchQuery || '').trim().toLowerCase();
    var filtered = assets.filter(function (a) {
      return !q || a.symbol.toLowerCase().indexOf(q) >= 0 || a.name.toLowerCase().indexOf(q) >= 0;
    });

    var rowsHtml = filtered.map(function (a) {
      var pinned = STATE.watchlist.indexOf(a.symbol) >= 0;
      return '<tr>' +
        '<td style="color:#94A3B8;">' + esc(a.rank || '') + '</td>' +
        '<td><div class="jbz-coin-cell">' +
          coinIconHtml(a.symbol, 28, a.color) +
          '<div><div class="jbz-coin-name">' + esc(a.name) + '</div><div class="jbz-coin-sym">' + esc(a.symbol) + '</div></div>' +
        '</div></td>' +
        '<td class="r" style="color:#FFFFFF;font-weight:700;">' + fmtPx(a.price) + '</td>' +
        '<td class="r">' + fmtPctBadge(a.change_24h_pct) + '</td>' +
        '<td class="r">' + fmtCompact(a.market_cap_usd) + '</td>' +
        '<td class="r">' + fmtCompact(a.volume_24h_usd) + '</td>' +
        '<td>' + sparkSvg(a.sparkline_7d || [], 70, 24, Number(a.change_24h_pct) >= 0 ? '#10B981' : '#F43F5E', 0.14) + '</td>' +
        '<td class="r" style="white-space:nowrap;">' +
          '<button type="button" class="jbz-star-btn ' + (pinned ? 'pinned' : '') + '" data-star="' + esc(a.symbol) + '" title="Fijar en Watchlist">★</button> ' +
          '<button type="button" class="jbz-action-btn" data-analyze="' + esc(a.symbol) + '">Spot</button>' +
        '</td></tr>';
    }).join('');

    var watchRows = STATE.watchlist.map(function (sym) {
      var a = assets.find(function (x) { return x.symbol === sym; });
      if (!a) return '';
      var up = Number(a.change_24h_pct) >= 0;
      return '<div class="jbz-watch-row">' +
        '<div class="jbz-coin-cell" style="cursor:pointer;" data-analyze="' + esc(a.symbol) + '">' +
          coinIconHtml(a.symbol, 28, a.color) +
          '<div><div class="jbz-coin-name">' + esc(a.symbol) + '</div><div class="jbz-coin-sym">' + esc(a.name) + '</div></div>' +
        '</div>' +
        '<div>' + sparkSvg(a.sparkline_7d || [], 64, 22, up ? '#10B981' : '#F43F5E', 0.12) + '</div>' +
        '<div style="text-align:right;font-family:JetBrains Mono,monospace;">' +
          '<div style="color:#FFFFFF;font-size:0.79rem;font-weight:700;">' + fmtPx(a.price) + '</div>' +
          '<div style="font-size:0.67rem;color:' + (up ? '#6EE7B7' : '#FDA4AF') + ';">' + (up ? '▲ ' : '▼ ') + Math.abs(Number(a.change_24h_pct)).toFixed(2) + '%</div>' +
        '</div>' +
        '<button type="button" class="jbz-star-btn pinned" data-star="' + esc(a.symbol) + '" title="Quitar">★</button></div>';
    }).join('') || '<p class="txt-muted" style="font-size:0.78rem;padding:0.8rem 0;">Sin activos fijados.</p>';

    var unpinned = assets.filter(function (a) { return STATE.watchlist.indexOf(a.symbol) < 0; });
    var addPicker = STATE.showAddWatch
      ? '<select id="jbzAddWatchSelect" class="jbz-modal-add-sel"><option value="">Seleccionar activo...</option>' +
        unpinned.map(function (a) { return '<option value="' + esc(a.symbol) + '">' + esc(a.symbol + ' — ' + a.name) + '</option>'; }).join('') +
        '</select>'
      : '';

    return '' +
      '<div class="jbz-split-65-35">' +
        '<div class="jbz-card gold-top">' +
          '<div style="display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:0.65rem;">' +
            '<div style="font-size:0.96rem;font-weight:800;color:#FFFFFF;">Activos en Tendencia</div>' +
            '<input type="text" id="jbzTrendSearch" class="jbz-search-input" placeholder="Filtrar activos (ej. SOL, BTC)..." value="' + esc(STATE.searchQuery) + '" />' +
          '</div>' +
          '<div class="jbz-table-wrap"><table class="jbz-table">' +
            '<thead><tr><th>#</th><th>Activo</th><th class="r">Precio</th><th class="r">24h</th><th class="r">Cap. Est.</th><th class="r">Volumen 24h</th><th>Tendencia 7D</th><th class="r">Acción</th></tr></thead>' +
            '<tbody>' + (rowsHtml || '<tr><td colspan="8" style="text-align:center;">Sin coincidencias.</td></tr>') + '</tbody>' +
          '</table></div>' +
        '</div>' +
        '<div class="jbz-card">' +
          '<div style="display:flex;justify-content:space-between;align-items:center;gap:0.4rem;margin-bottom:0.6rem;">' +
            '<div style="font-size:0.96rem;font-weight:800;color:#FFFFFF;">★ Watchlist</div>' +
            '<button type="button" class="jbz-action-btn" id="jbzToggleAddWatch">+ Agregar</button>' +
          '</div>' +
          (addPicker ? '<div style="margin-bottom:0.6rem;">' + addPicker + '</div>' : '') +
          '<div>' + watchRows + '</div>' +
        '</div>' +
      '</div>';
  }

  /* =========================================================================
     MÓDULO 04: TOP GAINERS / LOSERS + AI MARKET INSIGHTS & BOT E
     ========================================================================= */
  function renderLeaderRow(a) {
    var up = Number(a.change_24h_pct) >= 0;
    return '<div class="jbz-watch-row" style="cursor:pointer;" data-analyze="' + esc(a.symbol) + '">' +
      '<div class="jbz-coin-cell">' +
        coinIconHtml(a.symbol, 28, a.color) +
        '<div><div class="jbz-coin-name">' + esc(a.name) + '</div><div class="jbz-coin-sym">' + fmtPx(a.price) + ' · Spread ' + Number(a.spread_bps || 0).toFixed(2) + ' bps</div></div>' +
      '</div>' +
      '<div>' + sparkSvg(a.sparkline_7d || [], 74, 26, up ? '#10B981' : '#F43F5E', 0.14) + '</div>' +
      '<div>' + fmtPctBadge(a.change_24h_pct) + '</div></div>';
  }

  function translateBotEVeto(code, blockers) {
    var map = {
      STANDBY_WAITING_OPTIMAL_WINDOW: (blockers && blockers.length)
        ? ('Espera inteligente activa: aguardando ' + blockers.join(', ') + ' para liberar entradas 5m.')
        : 'Espera inteligente activa: condiciones de microestructura en evaluación continua.',
      DATA_STALE: 'Pausa preventiva: latencia de datos 5m por encima del umbral permitido.',
      DAILY_LOSS_LIMIT: 'Freno diario activado (-1.5%): nuevas entradas pausadas hasta la próxima sesión UTC.',
      CONSEC_LOSS_PAUSE: 'Pausa táctica de 1h tras 4 pérdidas consecutivas.',
      KILL_SWITCH_24H: 'Kill-switch de seguridad 24h activado (-5.0% drawdown).'
    };
    return map[code] || String(code || 'Operación habilitada — escaneando señales S1 y S2.');
  }

  function renderBotEPanelHtml() {
    var be = getBotESnapshot();
    var st = be.stats || {};
    var beReady = be.scalping_readiness || {};
    var beScore = Number(beReady.score || 0);
    var openPos = Array.isArray(be.open_positions) ? be.open_positions : [];
    var pendingOrd = Array.isArray(be.pending_orders) ? be.pending_orders : [];
    var certOrders = Array.isArray(be.last_100_orders) ? be.last_100_orders : [];
    var rolling = be.rolling_by_setup || {};
    var vetoes = be.vetoes || {};
    var globalVeto = vetoes.GLOBAL || '';
    var uniList = (beReady.qualifying_symbols && beReady.qualifying_symbols.length)
      ? beReady.qualifying_symbols
      : (be.universe || []);

    var statusCls = 'amber';
    var statusTxt = 'STANDBY · SCORE ' + beScore + '/100';
    if (openPos.length > 0 || pendingOrd.length > 0) {
      statusCls = 'emerald';
      statusTxt = 'EN EJECUCIÓN ACTIVA · ' + openPos.length + ' POS.';
    } else if (beReady.ready && !beReady.hold_orders) {
      statusCls = 'emerald';
      statusTxt = 'LISTO · ESCANEANDO 5M';
    }

    var nTrades = Number(st.n_trades || 0);
    var netPnl = Number(st.net_pnl_usd || 0);
    var grossPnl = Number(st.gross_pnl_usd || 0);
    var netExp = Number(st.net_expectancy_pct || 0);
    var maxDd = Number(st.max_dd_pct || 0);

    var gatesHtml = (beReady.gates || []).map(function (g) {
      return '<div class="jbz-gate-row">' +
        '<span>' + (g.passed ? '<strong class="txt-emerald">✔</strong>' : '<strong class="txt-coral">✖</strong>') + ' ' + esc(g.label) + '</span>' +
        '<span style="color:#FFFFFF;">' + esc(g.current) + ' <span class="txt-muted">/ ' + esc(g.target) + ' (' + esc(g.points) + '/' + esc(g.weight) + ' pts)</span></span></div>';
    }).join('') || '<div class="txt-muted" style="font-size:0.74rem;">Cargando indicadores...</div>';

    var uniChips = uniList.map(function (sym) {
      var upSym = String(sym || '').toUpperCase();
      var canOpen = TERMINAL_COINS.indexOf(upSym) >= 0;
      return '<span class="jbz-bote-coin-chip"' + (canOpen ? (' data-open-fut="' + esc(upSym) + '" title="Ver ' + esc(upSym) + 'USDT en Terminal Futuros"') : '') + '>' + coinIconHtml(upSym, 15) + esc(upSym) + '</span>';
    }).join('') || '<span class="txt-muted" style="font-size:0.72rem;">Sin pares calificados aún.</span>';

    var setupRows = [
      { key: 'S1', name: 'S1 · Reversión VWAP-σ' },
      { key: 'S2', name: 'S2 · Ruptura BB + Donchian' }
    ].map(function (sd) {
      var rr = rolling[sd.key] || { n: 0, expectancy_last60_pct: 0, paused_until: null };
      var expVal = Number(rr.expectancy_last60_pct || 0);
      var paused = !!rr.paused_until;
      return '<div class="jbz-bote-setup-row">' +
        '<span><strong style="color:#FFFFFF;">' + esc(sd.name) + '</strong> <span class="txt-muted">(' + Number(rr.n || 0) + ' ops)</span></span>' +
        '<span><span class="' + (expVal >= 0 ? 'txt-emerald' : 'txt-coral') + '">' + (expVal >= 0 ? '+' : '') + expVal.toFixed(3) + '%</span> · <span class="' + (paused ? 'txt-coral' : 'txt-gold') + '">' + (paused ? 'Pausado' : 'Activo') + '</span></span>' +
      '</div>';
    }).join('');

    var vetoMsg = translateBotEVeto(globalVeto, beReady.blockers || []);

    var botEResultsHtml = '';
    if (STATE.botETab === 'positions') {
      var pRows = openPos.map(function (p) {
        var coin = String(p.coin || '').toUpperCase();
        var q = STATE.book[coin] || {};
        var entry = Number(p.entry_px || 0);
        var mark = Number(q.perp_price || q.price || entry);
        var qty = Math.abs(Number(p.qty_base || p.contracts || 0));
        var isShort = String(p.side || '').toUpperCase() === 'SHORT';
        var mtm = (isShort ? -1 : 1) * qty * (mark - entry) + Number(p.funding_acc_usd || 0);
        return '<tr class="jbz-risk-row-link" data-open-fut="' + esc(coin) + '">' +
          '<td><div class="jbz-coin-cell">' + coinIconHtml(coin, 20) + '<strong>' + esc(coin) + 'USDT</strong></div></td>' +
          '<td><span class="jbz-pill-badge">' + esc(p.setup || '—') + '</span></td>' +
          '<td class="' + (isShort ? 'txt-coral' : 'txt-emerald') + '" style="font-weight:800;">' + esc(p.side || 'LONG') + '</td>' +
          '<td class="r">' + qty.toFixed(entry >= 100 ? 4 : 2) + '</td>' +
          '<td class="r">' + fmtPx(entry) + '</td>' +
          '<td class="r">' + fmtPx(mark) + '</td>' +
          '<td class="r">' + (p.sl_px ? fmtPx(p.sl_px) : '—') + ' / ' + (p.tp_px ? fmtPx(p.tp_px) : '—') + '</td>' +
          '<td class="r">' + Number(p.bars_held || 0) + '</td>' +
          '<td class="r ' + (mtm >= 0 ? 'txt-emerald' : 'txt-coral') + '"><strong>' + fmtSignedUsd(mtm) + '</strong></td></tr>';
      }).join('');
      botEResultsHtml = '<table class="jbz-table"><thead><tr><th>Contrato</th><th>Setup</th><th>Lado</th><th class="r">Cant.</th><th class="r">Entrada</th><th class="r">Mark</th><th class="r">SL / TP</th><th class="r">Velas 5m</th><th class="r">PnL MTM</th></tr></thead><tbody>' +
        (pRows || '<tr><td colspan="9" style="text-align:center;color:#94A3B8 !important;">Sin posiciones abiertas.</td></tr>') + '</tbody></table>';
    } else if (STATE.botETab === 'pending') {
      var poRows = pendingOrd.map(function (po) {
        var isShort = String(po.side || '').toUpperCase() === 'SHORT';
        return '<tr><td><div class="jbz-coin-cell">' + coinIconHtml(po.coin || '', 20) + '<strong>' + esc(po.coin || '') + 'USDT</strong></div></td>' +
          '<td><span class="jbz-pill-badge cyan">' + esc(po.setup || '—') + '</span></td>' +
          '<td class="' + (isShort ? 'txt-coral' : 'txt-emerald') + '" style="font-weight:800;">' + esc(po.side || 'LONG') + '</td>' +
          '<td class="r">' + fmtPx(po.limit_px || 0) + '</td>' +
          '<td class="r">' + (po.sl_px ? fmtPx(po.sl_px) : '—') + ' / ' + (po.tp_px ? fmtPx(po.tp_px) : '—') + '</td>' +
          '<td class="r">' + Number(po.contracts || 0) + '</td></tr>';
      }).join('');
      botEResultsHtml = '<table class="jbz-table"><thead><tr><th>Contrato</th><th>Setup</th><th>Lado</th><th class="r">Precio Límite</th><th class="r">SL / TP</th><th class="r">Contratos</th></tr></thead><tbody>' +
        (poRows || '<tr><td colspan="6" style="text-align:center;color:#94A3B8 !important;">Sin órdenes en cola.</td></tr>') + '</tbody></table>';
    } else {
      var ordRows = certOrders.slice().reverse().slice(0, 50).map(function (o) {
        var units = Number(o.units != null ? o.units : (o.qty_base != null ? o.qty_base : (o.contracts || 0)));
        var px = Number(o.price != null ? o.price : (o.entry_px != null ? o.entry_px : 0));
        var fee = Number(o.fee_usd || 0);
        var pnl = o.realized_pnl_usd != null ? Number(o.realized_pnl_usd) : null;
        return '<tr><td>' + esc(String(o.time_utc || '').slice(5, 16)) + '</td>' +
          '<td><strong>' + esc(o.instrument || (o.coin ? o.coin + '-USDT-SWAP' : '—')) + '</strong></td>' +
          '<td>' + esc(o.action || o.side_type || '—') + '</td>' +
          '<td class="r">' + units.toFixed(4) + '</td>' +
          '<td class="r">' + fmtPx(px) + '</td>' +
          '<td class="r">' + fmtUsd(fee) + '</td>' +
          '<td class="r ' + (pnl == null ? '' : (pnl >= 0 ? 'txt-emerald' : 'txt-coral')) + '">' + (pnl != null ? ('<strong>' + fmtSignedUsd(pnl) + '</strong>') : '—') + '</td></tr>';
      }).join('');
      botEResultsHtml = '<table class="jbz-table"><thead><tr><th>Fecha UTC</th><th>Contrato</th><th>Acción</th><th class="r">Unid.</th><th class="r">Precio</th><th class="r">Comisión</th><th class="r">PnL Realiz.</th></tr></thead><tbody>' +
        (ordRows || '<tr><td colspan="7" style="text-align:center;color:#94A3B8 !important;">Sin operaciones registradas.</td></tr>') + '</tbody></table>';
    }

    return '' +
      '<div class="jbz-bote-section">' +
        '<div class="jbz-bote-header">' +
          '<div style="font-size:1.0rem;font-weight:800;color:#FFFFFF;">BOT E · Scalper Algorítmico 5m</div>' +
          '<span class="jbz-pill-badge ' + statusCls + '">' + esc(statusTxt) + '</span>' +
        '</div>' +
        '<div class="jbz-bote-kpi-grid">' +
          '<div class="jbz-bote-kpi"><span class="jbz-bote-kpi-label">Patrimonio Actual</span><span class="jbz-bote-kpi-val">' + fmtUsd(be.equity_usd != null ? be.equity_usd : 1000) + '</span><span class="jbz-bote-kpi-sub">Liquidez ' + fmtUsd(be.cash != null ? be.cash : 1000) + '</span></div>' +
          '<div class="jbz-bote-kpi"><span class="jbz-bote-kpi-label">PnL Neto Acum.</span><span class="jbz-bote-kpi-val ' + (netPnl >= 0 ? 'txt-emerald' : 'txt-coral') + '">' + fmtSignedUsd(netPnl) + '</span><span class="jbz-bote-kpi-sub">Bruto ' + fmtSignedUsd(grossPnl) + '</span></div>' +
          '<div class="jbz-bote-kpi"><span class="jbz-bote-kpi-label">Operaciones / Win</span><span class="jbz-bote-kpi-val">' + nTrades + ' ops</span><span class="jbz-bote-kpi-sub">Acierto ' + Number(st.win_rate || 0).toFixed(1) + '%</span></div>' +
          '<div class="jbz-bote-kpi"><span class="jbz-bote-kpi-label">Profit Factor</span><span class="jbz-bote-kpi-val">' + (nTrades > 0 ? Number(st.pf || 0).toFixed(2) : '—') + '</span><span class="jbz-bote-kpi-sub">Exp. ' + (netExp >= 0 ? '+' : '') + netExp.toFixed(3) + '%</span></div>' +
          '<div class="jbz-bote-kpi"><span class="jbz-bote-kpi-label">Fill Maker / Dur.</span><span class="jbz-bote-kpi-val">' + Number(st.maker_fill_rate_pct || 0).toFixed(1) + '%</span><span class="jbz-bote-kpi-sub">' + Number(st.avg_duration_min || 0).toFixed(1) + ' min prom.</span></div>' +
          '<div class="jbz-bote-kpi"><span class="jbz-bote-kpi-label">Max DD / Fricción</span><span class="jbz-bote-kpi-val ' + (Math.abs(maxDd) >= 3 ? 'txt-coral' : '') + '">' + maxDd.toFixed(2) + '%</span><span class="jbz-bote-kpi-sub">Fees ' + fmtUsd(st.fees_usd || 0) + ' · Fund. ' + fmtSignedUsd(st.funding_usd || 0) + '</span></div>' +
        '</div>' +
        '<div class="jbz-split-60-40" style="margin-bottom:0.85rem;">' +
          '<div class="jbz-card" style="border-left:3.5px solid #38BDF8;">' +
            '<div style="display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:0.4rem;margin-bottom:0.45rem;">' +
              '<strong style="color:#FFFFFF;font-size:0.89rem;">Compuertas de Activación (5m)</strong>' +
              '<span class="jbz-pill-badge ' + (beScore >= 82 ? 'emerald' : 'amber') + '">Score ' + beScore + '/100</span>' +
            '</div>' + gatesHtml +
          '</div>' +
          '<div class="jbz-card">' +
            '<div style="font-size:0.89rem;font-weight:800;color:#FFFFFF;">Universo Activo &amp; Desempeño por Setup</div>' +
            '<div class="txt-muted" style="font-size:0.70rem;margin-top:0.15rem;">Liquidez ≥ $50M · Spread ≤ 2.5 bps</div>' +
            '<div class="jbz-bote-uni-chips">' + uniChips + '</div>' +
            '<div style="margin-top:0.62rem;">' + setupRows + '</div>' +
            '<div class="jbz-risk-alert info" style="margin-top:0.62rem;padding:0.52rem 0.7rem;">' +
              '<div class="jbz-risk-alert-title" style="font-size:0.73rem;"><span>●</span><span>Estado del Gobernador</span></div>' +
              '<p style="font-size:0.70rem;">' + esc(vetoMsg) + '</p>' +
            '</div>' +
          '</div>' +
        '</div>' +
        '<div style="font-size:0.92rem;font-weight:800;color:#FFFFFF;margin-bottom:0.5rem;">Reglas del BOT E</div>' +
        '<div class="jbz-grid-3" style="margin-bottom:0.85rem;">' +
          '<div class="jbz-bote-rule-card">' +
            '<div class="jbz-bote-rule-title"><span>Setup S1 · Reversión VWAP-σ</span><span class="jbz-pill-badge">RANGO</span></div>' +
            '<ul class="jbz-bote-rule-list">' +
              '<li><strong>Régimen:</strong> ADX(14) ≤ 22 y filtros globales BTC/amplitud.</li>' +
              '<li><strong>Entrada:</strong> |Z-VWAP| ≥ 2.0σ + RSI(3) ≤ 12 (Long) o ≥ 88 (Short).</li>' +
              '<li><strong>Confirmación:</strong> Volumen relativo ≥ 1.8x y mecha de rechazo ≥ 0.40.</li>' +
              '<li><strong>Salidas:</strong> TP al 60% hacia VWAP, SL = 1.0x ATR(14), time-stop 6 velas (30m).</li>' +
            '</ul>' +
          '</div>' +
          '<div class="jbz-bote-rule-card cyan-top">' +
            '<div class="jbz-bote-rule-title"><span>Setup S2 · Ruptura BB + Donchian</span><span class="jbz-pill-badge cyan">IMPULSO</span></div>' +
            '<ul class="jbz-bote-rule-list">' +
              '<li><strong>Compresión:</strong> Ancho Bollinger en percentil ≤ 20% (120 velas 5m).</li>' +
              '<li><strong>Ruptura:</strong> Canal Donchian(12) con volumen relativo ≥ 2.0x.</li>' +
              '<li><strong>Ejecución:</strong> Límite Maker con retroceso 0.15x ATR (expira en 2 velas).</li>' +
              '<li><strong>Salidas:</strong> TP = 1.3x ATR, SL = 0.8x ATR, break-even +0.7x ATR, time-stop 8 velas (40m).</li>' +
            '</ul>' +
          '</div>' +
          '<div class="jbz-bote-rule-card emerald-top">' +
            '<div class="jbz-bote-rule-title"><span>Compuerta de Costos &amp; Riesgo</span><span class="jbz-pill-badge emerald">LÍMITES</span></div>' +
            '<ul class="jbz-bote-rule-list">' +
              '<li><strong>Edge obligatorio:</strong> TP ≥ 3.0x costo round-trip (maker 0.02% / taker 0.05%) y RR neto ≥ 1.25.</li>' +
              '<li><strong>Tamaño:</strong> Riesgo 0.25%/op ($2.50), máx. 22%/activo y 65% bruto (≤ 3 pos., ≤ 2 misma dirección).</li>' +
              '<li><strong>Protección:</strong> Corte diario -1.5%, pausa 1h tras 4 pérdidas y kill-switch 24h en -5.0%.</li>' +
              '<li><strong>Funding:</strong> Bloqueo [-30m, +3m] si tasa 8h ≥ 0.03%.</li>' +
            '</ul>' +
          '</div>' +
        '</div>' +
        '<div class="jbz-card">' +
          '<div style="display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:0.5rem;margin-bottom:0.45rem;">' +
            '<strong style="color:#FFFFFF;font-size:0.90rem;">Resultados del BOT E</strong>' +
            '<div class="jbz-sub-tabs" style="border:none;padding:0;margin:0;">' +
              [['positions', 'Posiciones Abiertas (' + openPos.length + ')'], ['pending', 'Órdenes en Cola (' + pendingOrd.length + ')'], ['orders', 'Historial (' + certOrders.length + ')']].map(function (tb) {
                return '<button type="button" class="jbz-sub-tab ' + (STATE.botETab === tb[0] ? 'active' : '') + '" data-betab="' + tb[0] + '">' + esc(tb[1]) + '</button>';
              }).join('') +
            '</div>' +
          '</div>' +
          '<div class="jbz-table-wrap">' + botEResultsHtml + '</div>' +
        '</div>' +
      '</div>';
  }

  function renderInsightsModalHtml() {
    var mi = getMarketIntel();
    var assets = liveAssetList();
    var gainers = assets.slice().sort(function (a, b) { return b.change_24h_pct - a.change_24h_pct; }).slice(0, 5);
    var losers = assets.slice().sort(function (a, b) { return a.change_24h_pct - b.change_24h_pct; }).slice(0, 5);
    var insights = mi.ai_insights || [];

    var insightsHtml = insights.map(function (ins) {
      var sev = String(ins.severity || 'Medium');
      var badgeCls = sev === 'High' ? 'amber' : (sev === 'Low' ? 'emerald' : 'cyan');
      var fillC = sev === 'High' ? '#F59E0B' : (sev === 'Low' ? '#10B981' : '#D9C29A');
      var isExp = STATE.expandedInsightId === ins.id;
      var gatesHtml = '';
      if (isExp && ins.bot_e_gates && ins.bot_e_gates.length) {
        gatesHtml = '<div style="margin-top:0.55rem;">' + ins.bot_e_gates.map(function (g) {
          return '<div class="jbz-gate-row">' +
            '<span>' + (g.passed ? '<strong class="txt-emerald">✔</strong>' : '<strong class="txt-coral">✖</strong>') + ' ' + esc(g.label) + '</span>' +
            '<span style="color:#FFFFFF;">' + esc(g.current) + ' <span class="txt-muted">(' + esc(g.target) + ')</span></span></div>';
        }).join('') + '</div>';
      }
      var cleanSum = String(ins.summary_es || '').replace(/en modo paper|modo observación paper/gi, '').trim();
      var cleanDet = String(ins.detail_es || '')
        .replace(/simulado/gi, 'asignado')
        .replace(/\s*\(Wave-3\)/gi, '')
        .replace(/\s*de Wave-3/gi, '')
        .replace(/OKX Spot\/SWAP/gi, 'activos')
        .replace(/Régimen actual GMM:/gi, 'Régimen actual:')
        .replace(/Estado:\s*STANDBY[^.]*\.\s*/gi, '');
      return '<div class="jbz-card jbz-insight-card gold-top">' +
        '<div style="display:flex;justify-content:space-between;align-items:center;gap:0.5rem;">' +
          '<strong style="font-size:0.91rem;color:#FFFFFF;">' + esc(ins.title) + '</strong>' +
          '<span class="jbz-pill-badge ' + badgeCls + '">' + esc(ins.severity_es || sev) + '</span>' +
        '</div>' +
        '<p style="margin:0;font-size:0.81rem;line-height:1.52;color:#E2E8F0 !important;">' + esc(cleanSum) + '</p>' +
        '<div class="jbz-metric-duo">' +
          '<div class="jbz-metric-mini"><span>' + esc(ins.metric_a.label) + '</span><strong>' + esc(ins.metric_a.value) + '</strong></div>' +
          '<div class="jbz-metric-mini"><span>' + esc(ins.metric_b.label) + '</span><strong>' + esc(ins.metric_b.value) + '</strong></div>' +
        '</div>' +
        '<div>' +
          '<div style="display:flex;justify-content:space-between;font-family:JetBrains Mono,monospace;font-size:0.68rem;margin-bottom:4px;"><span class="txt-muted">Confianza / Score</span><strong style="color:#FFFFFF;">' + esc(ins.confidence_pct) + '%</strong></div>' +
          '<div class="jbz-bar-track"><div class="jbz-bar-fill" style="width:' + Math.min(100, Number(ins.confidence_pct || 0)) + '%;background:' + fillC + ';"></div></div>' +
        '</div>' +
        '<div><button type="button" class="jbz-action-btn" data-insight="' + esc(ins.id) + '">' + (isExp ? 'Ocultar Análisis ▲' : 'Ver Análisis →') + '</button></div>' +
        (isExp ? '<div class="jbz-insight-detail-drawer">' + esc(cleanDet) + gatesHtml + '</div>' : '') +
      '</div>';
    }).join('');

    var viewBar = '<div style="display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:0.6rem;margin-bottom:0.85rem;">' +
      '<div class="jbz-ctrl-pills">' +
        [['all', 'Vista Integrada'], ['bote', '⚡ Reglas & Resultados del BOT E'], ['leaders', '↗ Líderes 24h & Señales AI']].map(function (vw) {
          return '<button type="button" class="jbz-ctrl-pill gold ' + (STATE.m4View === vw[0] ? 'active' : '') + '" data-m4view="' + vw[0] + '">' + esc(vw[1]) + '</button>';
        }).join('') +
      '</div>' +
    '</div>';

    var leadersBlock = (STATE.m4View !== 'bote')
      ? ('<div class="jbz-split-50-50" style="margin-bottom:0.9rem;">' +
          '<div class="jbz-card"><div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:0.45rem;"><strong class="txt-emerald" style="font-size:0.94rem;">↗ Top Gainers (24h)</strong><span class="jbz-pill-badge emerald">24h</span></div>' + gainers.map(renderLeaderRow).join('') + '</div>' +
          '<div class="jbz-card"><div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:0.45rem;"><strong class="txt-coral" style="font-size:0.94rem;">↘ Top Losers (24h)</strong><span class="jbz-pill-badge coral">24h</span></div>' + losers.map(renderLeaderRow).join('') + '</div>' +
        '</div>' +
        '<div style="font-size:0.96rem;font-weight:800;color:#FFFFFF;margin-bottom:0.6rem;">AI Market Insights</div>' +
        '<div class="jbz-grid-3">' + insightsHtml + '</div>')
      : '';

    var botEBlock = (STATE.m4View !== 'leaders') ? renderBotEPanelHtml() : '';
    return viewBar + leadersBlock + botEBlock;
  }

  /* =========================================================================
     MÓDULO 05: FLUJO HORARIO 24H & GRANDES BLOQUES
     ========================================================================= */
  function renderFlowModalHtml() {
    var fl = (getMarketIntel().hourly_flow_24h) || {};
    var hrs = fl.hours || [], infM = fl.inflow_hourly_m || [], outM = fl.outflow_hourly_m || [], blocks = fl.large_movements || [];
    var cw = 720, ch = 248, padL = 54, padR = 14, padT = 18, padB = 30;
    var plotW = cw - padL - padR, plotH = ch - padT - padB;
    var maxM = Math.max(10, Math.max.apply(null, infM.concat(outM).concat([10]))) * 1.15;

    var grid = '', bars = '';
    for (var gi = 0; gi <= 3; gi++) {
      var gy = padT + (gi / 3) * plotH;
      grid += '<line x1="' + padL + '" y1="' + gy.toFixed(1) + '" x2="' + (cw - padR) + '" y2="' + gy.toFixed(1) + '" stroke="rgba(199,210,227,0.10)"></line>';
      grid += '<text x="' + (padL - 8) + '" y="' + (gy + 4).toFixed(1) + '" fill="#94A3B8" font-size="10" text-anchor="end" font-family="JetBrains Mono,monospace">$' + (maxM - (gi / 3) * maxM).toFixed(0) + 'M</text>';
    }
    var slotW = plotW / Math.max(hrs.length, 1);
    var bw = Math.max(3, slotW * 0.34);
    for (var i = 0; i < hrs.length; i++) {
      var x0 = padL + i * slotW + slotW * 0.14;
      var hIn = (Number(infM[i] || 0) / maxM) * plotH;
      var hOut = (Number(outM[i] || 0) / maxM) * plotH;
      bars += '<rect x="' + x0.toFixed(1) + '" y="' + (padT + plotH - hIn).toFixed(1) + '" width="' + bw.toFixed(1) + '" height="' + hIn.toFixed(1) + '" rx="2" fill="#F43F5E" fill-opacity="0.86"><title>' + esc(hrs[i]) + ' · Vendedor: $' + Number(infM[i] || 0).toFixed(1) + 'M</title></rect>';
      bars += '<rect x="' + (x0 + bw + 2).toFixed(1) + '" y="' + (padT + plotH - hOut).toFixed(1) + '" width="' + bw.toFixed(1) + '" height="' + hOut.toFixed(1) + '" rx="2" fill="#10B981" fill-opacity="0.88"><title>' + esc(hrs[i]) + ' · Comprador: $' + Number(outM[i] || 0).toFixed(1) + 'M</title></rect>';
      if (i % 3 === 0 || i === hrs.length - 1) grid += '<text x="' + (x0 + bw).toFixed(1) + '" y="' + (ch - 9) + '" fill="#94A3B8" font-size="9.5" text-anchor="middle" font-family="JetBrains Mono,monospace">' + esc(hrs[i]) + '</text>';
    }
    var netFlow = Number(fl.net_flow_24h_usd || 0);
    var blocksHtml = blocks.map(function (b) {
      var isOut = b.direction === 'OUTFLOW';
      return '<div class="jbz-block-item">' +
        '<div class="jbz-coin-cell">' + coinIconHtml(b.coin, 28, PALETTE_COINS[b.coin]) +
        '<div><div class="jbz-coin-name">' + esc(b.coin) + '/USDT</div><div class="jbz-coin-sym" style="color:' + (isOut ? '#6EE7B7' : '#FDA4AF') + ' !important;">' + esc(String(b.direction_es || '').replace(/\s*\((?:respaldo|SWAP)\)/gi, '')) + ' · ' + esc(b.age_label) + '</div></div></div>' +
        '<div style="text-align:right;font-family:JetBrains Mono,monospace;"><strong style="color:#FFFFFF;font-size:0.89rem;display:block;">' + fmtCompact(b.notional_usd) + '</strong><span class="txt-muted" style="font-size:0.67rem;">Px ' + fmtPx(b.price) + '</span></div></div>';
    }).join('') || '<p class="txt-muted" style="font-size:0.78rem;">Sin bloques extremos detectados en la ventana actual.</p>';

    return '' +
      '<div class="jbz-split-65-35">' +
        '<div class="jbz-card gold-top">' +
          '<div style="display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;margin-bottom:0.6rem;">' +
            '<div style="font-size:0.96rem;font-weight:800;color:#FFFFFF;">Flujo Horario 24h</div>' +
          '</div>' +
          '<div class="jbz-kpi-4" style="margin-bottom:0.72rem;">' +
            '<div class="jbz-metric-mini"><span>Flujo vendedor</span><strong class="txt-coral">' + fmtCompact(fl.inflow_24h_usd) + '</strong></div>' +
            '<div class="jbz-metric-mini"><span>Absorción compradora</span><strong class="txt-emerald">' + fmtCompact(fl.outflow_24h_usd) + '</strong></div>' +
            '<div class="jbz-metric-mini"><span>Flujo neto 24h</span><strong class="' + (netFlow <= 0 ? 'txt-emerald' : 'txt-coral') + '">' + fmtCompact(netFlow) + '</strong></div>' +
            '<div class="jbz-metric-mini"><span>Eventos institucionales</span><strong>' + esc(fl.whale_blocks_count || 0) + ' <span class="txt-gold" style="font-size:0.69rem;">(' + (Number(fl.whale_delta_pct || 0) >= 0 ? '+' : '') + Number(fl.whale_delta_pct || 0).toFixed(1) + '%)</span></strong></div>' +
          '</div>' +
          '<svg viewBox="0 0 ' + cw + ' ' + ch + '" style="width:100%;height:auto;display:block;">' + grid + bars + '</svg>' +
        '</div>' +
        '<div class="jbz-card">' +
          '<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:0.6rem;">' +
            '<div style="font-size:0.96rem;font-weight:800;color:#FFFFFF;">Grandes Bloques</div>' +
            '<span class="jbz-pill-badge">≥ $8M</span>' +
          '</div>' + blocksHtml +
        '</div>' +
      '</div>';
  }

  /* =========================================================================
     CANDLESTICK SVG BUILDER (SHARED BY SPOT & FUTURES TERMINALS)
     ========================================================================= */
  function buildCandlesSvg(candles, cfg) {
    var cw = 720, ch = 340, padL = 10, padR = 66, padT = 16, padB = 26;
    var plotW = cw - padL - padR, volH = cfg.showVol ? 54 : 0;
    var priceH = ch - padT - padB - volH - (cfg.showVol ? 8 : 0);

    if (!candles || candles.length < 4) {
      return '<div style="height:310px;display:flex;align-items:center;justify-content:center;color:#94A3B8;font-family:JetBrains Mono,monospace;font-size:0.78rem;">Cargando gráfico...</div>';
    }

    var lows = candles.map(function (c) { return c.l; });
    var highs = candles.map(function (c) { return c.h; });
    var closes = candles.map(function (c) { return c.c; });
    var vols = candles.map(function (c) { return c.v; });

    var extraLvls = (cfg.lines || []).map(function (ln) { return ln.price; }).filter(function (v) { return v > 0; });
    var minP = Math.min.apply(null, lows.concat(extraLvls));
    var maxP = Math.max.apply(null, highs.concat(extraLvls));
    var padP = Math.max((maxP - minP) * 0.08, maxP * 0.001);
    minP -= padP; maxP += padP;
    var pSpan = Math.max(maxP - minP, 1e-9);
    var vMax = Math.max(Math.max.apply(null, vols), 1);

    var yOf = function (p) { return padT + ((maxP - p) / pSpan) * priceH; };
    var n = candles.length;
    var slot = plotW / n;
    var bodyW = Math.max(2.6, Math.min(9, slot * 0.64));

    var grid = '';
    for (var gi = 0; gi <= 5; gi++) {
      var gy = padT + (gi / 5) * priceH;
      var gp = maxP - (gi / 5) * pSpan;
      grid += '<line x1="' + padL + '" y1="' + gy.toFixed(1) + '" x2="' + (cw - padR) + '" y2="' + gy.toFixed(1) + '" stroke="rgba(199,210,227,0.08)"></line>';
      grid += '<text x="' + (cw - padR + 6) + '" y="' + (gy + 3.5).toFixed(1) + '" fill="#94A3B8" font-size="9.5" font-family="JetBrains Mono,monospace">' + fmtPxRaw(gp) + '</text>';
    }

    var bodySvg = '', volSvg = '', hitsSvg = '';
    var volTop = padT + priceH + 8;
    for (var i = 0; i < n; i++) {
      var c = candles[i];
      var xc = padL + (i + 0.5) * slot;
      var up = c.c >= c.o;
      var col = up ? '#10B981' : '#F43F5E';
      var yh = yOf(c.h), yl = yOf(c.l), yo = yOf(c.o), yc = yOf(c.c);
      var bTop = Math.min(yo, yc);
      var bH = Math.max(1.4, Math.abs(yc - yo));
      bodySvg += '<line x1="' + xc.toFixed(1) + '" y1="' + yh.toFixed(1) + '" x2="' + xc.toFixed(1) + '" y2="' + yl.toFixed(1) + '" stroke="' + col + '" stroke-width="1.2"></line>';
      bodySvg += '<rect x="' + (xc - bodyW / 2).toFixed(1) + '" y="' + bTop.toFixed(1) + '" width="' + bodyW.toFixed(1) + '" height="' + bH.toFixed(1) + '" fill="' + col + '" rx="0.8"></rect>';
      if (cfg.showVol) {
        var vh = (c.v / vMax) * volH;
        volSvg += '<rect x="' + (xc - bodyW / 2).toFixed(1) + '" y="' + (volTop + volH - vh).toFixed(1) + '" width="' + bodyW.toFixed(1) + '" height="' + Math.max(1, vh).toFixed(1) + '" fill="' + col + '" fill-opacity="0.32"></rect>';
      }
      var xStep = Math.max(1, Math.floor(n / 6));
      if ((i % xStep === 0 && (n - 1 - i) >= Math.max(5, Math.floor(xStep * 0.6))) || i === n - 1) {
        grid += '<text x="' + xc.toFixed(1) + '" y="' + (ch - 7) + '" fill="#94A3B8" font-size="9.5" text-anchor="middle" font-family="JetBrains Mono,monospace">' + esc(c.t) + '</text>';
      }
      hitsSvg += '<rect class="jbz-candle-hit" data-scope="' + esc(cfg.scope) + '" data-o="' + fmtPxRaw(c.o) + '" data-h="' + fmtPxRaw(c.h) + '" data-l="' + fmtPxRaw(c.l) + '" data-c="' + fmtPxRaw(c.c) + '" data-v="' + fmtCompact(c.vq) + '" data-up="' + (up ? '1' : '0') + '" data-t="' + esc(c.t) + '" x="' + (xc - slot / 2).toFixed(1) + '" y="' + padT + '" width="' + slot.toFixed(1) + '" height="' + (priceH + volH + 8) + '" fill="transparent"></rect>';
    }

    var maSvg = '';
    if (cfg.showMa20) {
      var ma20 = calcSma(closes, 20);
      maSvg += '<polyline fill="none" stroke="#D9C29A" stroke-width="1.5" points="' + ma20.map(function (v, idx) { return (padL + (idx + 0.5) * slot).toFixed(1) + ',' + yOf(v).toFixed(1); }).join(' ') + '"></polyline>';
    }
    if (cfg.showEma50) {
      var ema50 = calcEma(closes, 50);
      maSvg += '<polyline fill="none" stroke="#38BDF8" stroke-width="1.5" points="' + ema50.map(function (v, idx) { return (padL + (idx + 0.5) * slot).toFixed(1) + ',' + yOf(v).toFixed(1); }).join(' ') + '"></polyline>';
    }

    // Active position lines (Entry/TP/SL)
    var posLinesSvg = (cfg.lines || []).map(function (ln) {
      if (!ln.price || ln.price < minP || ln.price > maxP) return '';
      var ly = yOf(ln.price);
      var lblTxt = esc(ln.label) + ' ' + fmtPxRaw(ln.price);
      var pillW = Math.max(70, lblTxt.length * 5.8 + 10);
      return '<line x1="' + padL + '" y1="' + ly.toFixed(1) + '" x2="' + (cw - padR) + '" y2="' + ly.toFixed(1) + '" stroke="' + ln.color + '" stroke-dasharray="4,4" stroke-width="1.2"></line>' +
        '<rect x="' + (padL + 3) + '" y="' + (ly - 13.5).toFixed(1) + '" width="' + pillW.toFixed(0) + '" height="12.5" rx="3" fill="#071326" fill-opacity="0.88" stroke="' + ln.color + '" stroke-opacity="0.55" stroke-width="0.7"></rect>' +
        '<text x="' + (padL + 8) + '" y="' + (ly - 4).toFixed(1) + '" fill="' + ln.color + '" font-size="8.6" font-weight="700" font-family="JetBrains Mono,monospace">' + lblTxt + '</text>';
    }).join('');

    var lastPx = closes[n - 1];
    var lyLast = yOf(lastPx);
    var lastCol = lastPx >= candles[n - 1].o ? '#10B981' : '#F43F5E';
    var priceTag = '<line x1="' + padL + '" y1="' + lyLast.toFixed(1) + '" x2="' + (cw - padR) + '" y2="' + lyLast.toFixed(1) + '" stroke="' + lastCol + '" stroke-dasharray="2,3" stroke-width="1.0" stroke-opacity="0.7"></line>' +
      '<rect x="' + (cw - padR + 2) + '" y="' + (lyLast - 8.5).toFixed(1) + '" width="62" height="17" rx="3" fill="' + lastCol + '"></rect>' +
      '<text x="' + (cw - padR + 33) + '" y="' + (lyLast + 3.5).toFixed(1) + '" fill="#071326" font-size="9.2" font-weight="800" text-anchor="middle" font-family="JetBrains Mono,monospace">' + fmtPxRaw(lastPx) + '</text>';

    return '<svg viewBox="0 0 ' + cw + ' ' + ch + '" style="width:100%;height:auto;display:block;background:#071326;border-radius:8px;">' +
      grid + volSvg + bodySvg + maSvg + posLinesSvg + priceTag + hitsSvg + '</svg>';
  }

  /* =========================================================================
     OKX LIVE FETCHERS FOR TERMINALS (CACHED + DIRECT CORS)
     ========================================================================= */
  function fetchOkxJson(url) {
    return fetch(url, { cache: 'no-store' }).then(function (r) { return r.ok ? r.json() : null; }).catch(function () { return null; });
  }

  function parseCandles(payload) {
    var rows = (payload && payload.data) || [];
    return rows.slice().reverse().map(function (r) {
      var ts = parseInt(r[0], 10);
      var dt = new Date(ts).toISOString();
      var o = parseFloat(r[1]), h = parseFloat(r[2]), l = parseFloat(r[3]), c = parseFloat(r[4]);
      var v = parseFloat(r[5] || 0);
      var vq = parseFloat(r[7] || 0) || (v * c);
      return { ts: ts, t: dt.slice(11, 16), o: o, h: h, l: l, c: c, v: v, vq: vq };
    });
  }

  function refreshSpotTerminalData(force) {
    var sp = STATE.spot;
    var inst = sp.coin + '-USDT';
    var bar = BAR_TO_OKX[sp.tf] || '1H';
    var cKey = 'SP:' + inst + ':' + bar;
    var now = Date.now();
    if (!force && _termCache[cKey] && (now - _termCache[cKey].ts) < 6000) return;
    _termCache[cKey] = { ts: now };

    Promise.all([
      fetchOkxJson('https://www.okx.com/api/v5/market/candles?instId=' + encodeURIComponent(inst) + '&bar=' + bar + '&limit=68'),
      fetchOkxJson('https://www.okx.com/api/v5/market/books?instId=' + encodeURIComponent(inst) + '&sz=8'),
      fetchOkxJson('https://www.okx.com/api/v5/market/trades?instId=' + encodeURIComponent(inst) + '&limit=10')
    ]).then(function (res) {
      if (STATE.spot.coin + '-USDT' !== inst || (BAR_TO_OKX[STATE.spot.tf] || '1H') !== bar) return;
      var parsed = parseCandles(res[0]);
      if (parsed.length) STATE.spot.candles = parsed;
      var bk = (res[1] && res[1].data && res[1].data[0]) || null;
      if (bk) {
        STATE.spot.asks = (bk.asks || []).slice(0, 7).reverse().map(function (r) { return [parseFloat(r[0]), parseFloat(r[1])]; });
        STATE.spot.bids = (bk.bids || []).slice(0, 7).map(function (r) { return [parseFloat(r[0]), parseFloat(r[1])]; });
      }
      var trs = (res[2] && res[2].data) || [];
      if (trs.length) {
        STATE.spot.trades = trs.slice(0, 10).map(function (t) {
          return { px: parseFloat(t.px), sz: parseFloat(t.sz), side: t.side, time: new Date(parseInt(t.ts, 10)).toISOString().slice(11, 19) };
        });
      }
      if (STATE.open && STATE.tab === 'spot' && !isUserTyping()) renderModalContent();
    });
  }

  function refreshFuturesTerminalData(force) {
    var ft = STATE.fut;
    var inst = ft.coin + '-USDT-SWAP';
    var bar = BAR_TO_OKX[ft.tf] || '1H';
    var cKey = 'FT:' + inst + ':' + bar;
    var now = Date.now();
    if (!force && _termCache[cKey] && (now - _termCache[cKey].ts) < 6000) return;
    _termCache[cKey] = { ts: now };

    Promise.all([
      fetchOkxJson('https://www.okx.com/api/v5/market/candles?instId=' + encodeURIComponent(inst) + '&bar=' + bar + '&limit=68'),
      fetchOkxJson('https://www.okx.com/api/v5/market/books?instId=' + encodeURIComponent(inst) + '&sz=10'),
      fetchOkxJson('https://www.okx.com/api/v5/public/open-interest?instType=SWAP&instId=' + encodeURIComponent(inst)),
      fetchOkxJson('https://www.okx.com/api/v5/public/funding-rate?instId=' + encodeURIComponent(inst)),
      fetchOkxJson('https://www.okx.com/api/v5/market/index-tickers?instId=' + encodeURIComponent(ft.coin + '-USDT')),
      fetchOkxJson('https://www.okx.com/api/v5/public/funding-rate-history?instId=' + encodeURIComponent(inst) + '&limit=12')
    ]).then(function (res) {
      if (STATE.fut.coin + '-USDT-SWAP' !== inst || (BAR_TO_OKX[STATE.fut.tf] || '1H') !== bar) return;
      var parsed = parseCandles(res[0]);
      if (parsed.length) {
        STATE.fut.candles = parsed;
        STATE.fut.markPx = parsed[parsed.length - 1].c;
      }
      var bk = (res[1] && res[1].data && res[1].data[0]) || null;
      if (bk) {
        STATE.fut.asks = (bk.asks || []).slice(0, 10).reverse().map(function (r) { return [parseFloat(r[0]), parseFloat(r[1])]; });
        STATE.fut.bids = (bk.bids || []).slice(0, 10).map(function (r) { return [parseFloat(r[0]), parseFloat(r[1])]; });
      }
      var oiD = (res[2] && res[2].data && res[2].data[0]) || null;
      if (oiD) STATE.fut.oiUsd = parseFloat(oiD.oiUsd || oiD.oiCcy || 0);
      var frD = (res[3] && res[3].data && res[3].data[0]) || null;
      if (frD) {
        STATE.fut.fundingRate = parseFloat(frD.fundingRate || 0);
        STATE.fut.nextFundingTs = parseInt(frD.nextFundingTime || 0, 10);
      }
      var ixD = (res[4] && res[4].data && res[4].data[0]) || null;
      if (ixD) STATE.fut.indexPx = parseFloat(ixD.idxPx || 0);
      var fHist = (res[5] && res[5].data) || [];
      if (fHist.length) {
        STATE.fut.fundingHist = fHist.map(function (f) {
          return { time: new Date(parseInt(f.fundingTime, 10)).toISOString().slice(0, 16).replace('T', ' '), rate: parseFloat(f.fundingRate || 0), realRate: parseFloat(f.realizedRate || f.fundingRate || 0) };
        });
      }
      if (STATE.open && STATE.tab === 'futures' && !isUserTyping()) renderModalContent();
    });
  }

  function formatCountdown(targetMs) {
    if (!targetMs || targetMs <= Date.now()) return '--:--:--';
    var sec = Math.max(0, Math.floor((targetMs - Date.now()) / 1000));
    var h = String(Math.floor(sec / 3600)).padStart(2, '0');
    var m = String(Math.floor((sec % 3600) / 60)).padStart(2, '0');
    var s = String(sec % 60).padStart(2, '0');
    return h + ':' + m + ':' + s;
  }

  function getSpotAvailableUsdt() {
    var bots = (STATE.suite && STATE.suite.algo_bots) || {};
    var sum = 0;
    ['bot_a', 'bot_b', 'bot_d'].forEach(function (bk) {
      if (bots[bk]) sum += Number(bots[bk].cash_usd || 0);
    });
    return sum > 0 ? sum : 3000;
  }

  function getFuturesAvailableUsdt() {
    var bots = (STATE.suite && STATE.suite.algo_bots) || {};
    var bc = bots.bot_c;
    if (bc && Array.isArray(bc.active_positions)) {
      var usdtRow = bc.active_positions.find(function (p) { return p.coin === 'USDT'; });
      if (usdtRow) return Number(usdtRow.notional_usd || bc.cash_usd || 1000);
    }
    return bc ? Number(bc.cash_usd || 1000) : 1000;
  }

  function renderOrderBookRows(asks, bids, lastPx, mode) {
    var showAsks = mode !== 'bids';
    var showBids = mode !== 'asks';
    var maxAsk = Math.max.apply(null, asks.map(function (r) { return r[1]; }).concat([1e-6]));
    var maxBid = Math.max.apply(null, bids.map(function (r) { return r[1]; }).concat([1e-6]));
    var askSum = 0, bidSum = 0;
    var askTotals = asks.slice().reverse().map(function (r) { askSum += r[1]; return askSum; }).reverse();

    var fmtObSz = function (v) { return v >= 100 ? v.toFixed(1) : (v >= 10 ? v.toFixed(2) : v.toFixed(3)); };
    var askHtml = showAsks ? asks.map(function (r, idx) {
      var w = Math.min(100, (r[1] / maxAsk) * 100);
      return '<div class="jbz-ob-row ask">' +
        '<div class="jbz-ob-bg" style="width:' + w.toFixed(0) + '%;"></div>' +
        '<span>' + fmtPxRaw(r[0]) + '</span><span>' + fmtObSz(r[1]) + '</span><span>' + fmtCompact(askTotals[idx] * r[0]).replace('$', '') + '</span></div>';
    }).join('') : '';

    var bidHtml = showBids ? bids.map(function (r) {
      bidSum += r[1];
      var w = Math.min(100, (r[1] / maxBid) * 100);
      return '<div class="jbz-ob-row bid">' +
        '<div class="jbz-ob-bg" style="width:' + w.toFixed(0) + '%;"></div>' +
        '<span>' + fmtPxRaw(r[0]) + '</span><span>' + fmtObSz(r[1]) + '</span><span>' + fmtCompact(bidSum * r[0]).replace('$', '') + '</span></div>';
    }).join('') : '';

    var spreadAbs = (asks.length && bids.length) ? Math.max(0, asks[asks.length - 1][0] - bids[0][0]) : 0;
    var spreadPct = lastPx > 0 ? (spreadAbs / lastPx) * 100 : 0;
    return askHtml +
      '<div class="jbz-ob-mid"><strong>' + fmtPx(lastPx) + '</strong><small>Spread ' + spreadAbs.toFixed(lastPx >= 100 ? 2 : 4) + ' (' + spreadPct.toFixed(3) + '%)</small></div>' +
      bidHtml;
  }

  function fmtSigned0(v) {
    var n = Number(v || 0);
    return (n >= 0 ? '+' : '') + n.toFixed(0);
  }

  function getSpotBotTicketTelemetry(coin, livePx) {
    var bots = (STATE.suite && STATE.suite.algo_bots) || {};
    var spotKeys = ['bot_a', 'bot_b', 'bot_d'];
    var activeBot = null, activePos = null;
    spotKeys.forEach(function (bk) {
      var b = bots[bk];
      if (!b || !Array.isArray(b.active_positions) || activePos) return;
      var found = b.active_positions.find(function (p) {
        return String(p.coin || '').toUpperCase() === coin && Math.abs(Number(p.units || 0)) > 1e-8;
      });
      if (found) {
        activeBot = b;
        activePos = found;
      }
    });

    var sm = (STATE.suite && STATE.suite.signal_matrix_now && STATE.suite.signal_matrix_now[coin]) || null;
    var scoresSummary = (sm && sm.scores)
      ? ('A ' + fmtSigned0(sm.scores.bot_a) + ' · B ' + fmtSigned0(sm.scores.bot_b) + ' · D ' + fmtSigned0(sm.scores.bot_d))
      : '—';

    if (activePos && activeBot) {
      var qtyA = Math.abs(Number(activePos.units || 0));
      var refPxA = Number(activePos.entry_price || livePx || 0);
      var stopPxA = activePos.sl_price ? Number(activePos.sl_price) : 0;
      var totA = qtyA * livePx;
      var bEq = Math.max(Number((activeBot.stats && activeBot.stats.final_usd) || 1000), 1);
      var wPct = (totA / bEq) * 100;
      var tiers = [25, 50, 75, 100];
      var allocTier = tiers.reduce(function (best, t) { return Math.abs(t - wPct) < Math.abs(best - wPct) ? t : best; }, 25);
      return {
        hasActive: true,
        side: 'buy',
        orderType: stopPxA > 0 ? 'Stop-Limit' : 'Market',
        refPrice: refPxA,
        stopPx: stopPxA,
        qty: qtyA,
        totalUsd: totA,
        feeUsd: totA * 0.0010,
        allocTier: allocTier,
        scoresSummary: scoresSummary,
        statusBtnCls: 'buy',
        statusBtnTxt: '● Posición Activa · ' + String(activeBot.code || 'BOT')
      };
    }

    var bestScore = 0;
    if (sm && sm.scores) {
      spotKeys.forEach(function (bk) {
        var sc = Number(sm.scores[bk] || 0);
        if (Math.abs(sc) > Math.abs(bestScore)) bestScore = sc;
      });
    }
    return {
      hasActive: false,
      side: bestScore < -15 ? 'sell' : 'buy',
      orderType: Math.abs(bestScore) >= 40 ? 'Market' : 'Limit',
      refPrice: livePx,
      stopPx: 0,
      qty: 0,
      totalUsd: 0,
      feeUsd: 0,
      allocTier: 25,
      scoresSummary: scoresSummary,
      statusBtnCls: 'bot-idle',
      statusBtnTxt: sm
        ? ('En Espera · Score ' + fmtSigned0(bestScore))
        : 'En Espera'
    };
  }

  function getFuturesBotTicketTelemetry(coin, markPx, botCPos, availMargin) {
    var activePos = (botCPos || []).find(function (p) {
      return String(p.coin || '').toUpperCase() === coin;
    }) || null;

    if (activePos) {
      var botC = (STATE.suite && STATE.suite.algo_bots && STATE.suite.algo_bots.bot_c) || {};
      var bEq = Number((botC.stats && botC.stats.final_usd) || 1000);
      var totCNot = (botCPos || []).reduce(function (s, p) {
        var q = STATE.book[p.coin] || {};
        var cp = Number(q.perp_price || q.price || p.market_price || p.entry_price || 0);
        return s + (Math.abs(Number(p.units || 0)) * cp || Math.abs(Number(p.notional_usd || 0)));
      }, 0);
      var usedMarginC = Math.max(totCNot / 3, bEq - availMargin);
      var absUnits = Math.abs(Number(activePos.units || 0));
      var liveNot = (absUnits > 0 && markPx > 0) ? (absUnits * markPx) : Math.abs(Number(activePos.notional_usd || 0));
      var legMargin = totCNot > 0 ? (usedMarginC * (liveNot / totCNot)) : (liveNot / 3);
      var effLev = Math.max(1, Math.min(50, liveNot / Math.max(legMargin, 1)));
      var isShort = String(activePos.side || 'LONG').toUpperCase() === 'SHORT';
      var sideLbl = isShort ? 'Short' : 'Long';
      var entryPx = Number(activePos.entry_price || markPx || 0);
      var estLiq = entryPx > 0
        ? (isShort ? entryPx * (1 + Math.min(0.95, 0.9 / effLev)) : entryPx * (1 - Math.min(0.95, 0.9 / effLev)))
        : 0;
      return {
        hasActive: true,
        marginMode: 'Isolated',
        orderType: 'Market',
        leverage: effLev,
        side: isShort ? 'short' : 'long',
        priceVal: entryPx,
        sizeVal: absUnits,
        allocTier: 25,
        tpTxt: activePos.tp_price ? fmtPxRaw(activePos.tp_price) : 'ATR Trail',
        slTxt: activePos.sl_price ? fmtPxRaw(activePos.sl_price) : 'ATR Stop',
        notional: liveNot,
        marginReq: legMargin,
        estLiq: estLiq,
        feeEst: liveNot * 0.0005,
        statusBtnCls: isShort ? 'sell' : 'buy',
        statusBtnTxt: '● Posición ' + sideLbl + ' · BOT C'
      };
    }

    var sm = (STATE.suite && STATE.suite.signal_matrix_now && STATE.suite.signal_matrix_now[coin]) || null;
    var scoreC = (sm && sm.scores) ? Number(sm.scores.bot_c || 0) : 0;
    return {
      hasActive: false,
      marginMode: 'Isolated',
      orderType: 'Limit',
      leverage: 3.0,
      side: scoreC < -15 ? 'short' : 'long',
      priceVal: markPx,
      sizeVal: 0,
      allocTier: 25,
      tpTxt: 'Auto ATR',
      slTxt: 'Auto ATR',
      notional: 0,
      marginReq: 0,
      estLiq: 0,
      feeEst: 0,
      statusBtnCls: 'bot-idle',
      statusBtnTxt: 'En Espera · BOT C / BOT E'
    };
  }

  /* =========================================================================
     MÓDULO 06: TERMINAL SPOT (SOLO LECTURA ALGORÍTMICA)
     ========================================================================= */
  function renderSpotModalHtml() {
    var sp = STATE.spot;
    var a = findAsset(sp.coin);
    var livePx = Number(a.price || (sp.candles.length ? sp.candles[sp.candles.length - 1].c : 0));
    var up = Number(a.change_24h_pct) >= 0;
    var pinned = STATE.watchlist.indexOf(sp.coin) >= 0;
    var volBase = livePx > 0 ? (Number(a.volume_24h_usd || 0) / livePx) : 0;

    var lastC = sp.candles.length ? sp.candles[sp.candles.length - 1] : null;
    var ohlcTxt = lastC
      ? '<span id="jbzSpotOhlc">O <strong style="color:#FFF;">' + fmtPxRaw(lastC.o) + '</strong> &nbsp;H <strong style="color:#FFF;">' + fmtPxRaw(lastC.h) + '</strong> &nbsp;L <strong style="color:#FFF;">' + fmtPxRaw(lastC.l) + '</strong> &nbsp;C <strong class="' + (lastC.c >= lastC.o ? 'txt-emerald' : 'txt-coral') + '">' + fmtPxRaw(lastC.c) + '</strong> &nbsp;Vol <strong class="txt-gold">' + fmtCompact(lastC.vq) + '</strong></span>'
      : '<span id="jbzSpotOhlc">Cargando serie OHLCV...</span>';

    var tradesHtml = (sp.trades || []).slice(0, 8).map(function (t) {
      return '<div style="display:grid;grid-template-columns:1fr 0.8fr 0.8fr;font-family:JetBrains Mono,monospace;font-size:0.66rem;padding:0.13rem 0.2rem;">' +
        '<span class="' + (t.side === 'buy' ? 'txt-emerald' : 'txt-coral') + '" style="font-weight:700;">' + fmtPxRaw(t.px) + '</span>' +
        '<span style="text-align:right;color:#E2E8F0;">' + t.sz.toFixed(4) + '</span>' +
        '<span style="text-align:right;color:#94A3B8;">' + esc(t.time) + '</span></div>';
    }).join('') || '<div class="txt-muted" style="font-size:0.67rem;padding:0.35rem 0;">Sincronizando operaciones...</div>';

    var availUsdt = getSpotAvailableUsdt();
    var tk = getSpotBotTicketTelemetry(sp.coin, livePx);
    var marketsMini = ['BTC', 'ETH', 'SOL', 'BNB', 'XRP', 'ADA', 'LINK'].map(function (sym) {
      var m = findAsset(sym);
      var mUp = Number(m.change_24h_pct) >= 0;
      return '<div class="jbz-mkt-item ' + (sp.coin === sym ? 'active' : '') + '" data-spcoin="' + sym + '">' +
        '<span style="display:inline-flex;align-items:center;gap:0.35rem;color:#FFF;font-weight:700;">' + coinIconHtml(sym, 18, m.color) + sym + '<span class="txt-muted">/USDT</span></span>' +
        '<span style="color:#E2E8F0;">' + fmtPxRaw(m.price) + '</span>' +
        '<span class="' + (mUp ? 'txt-emerald' : 'txt-coral') + '">' + (mUp ? '+' : '') + Number(m.change_24h_pct).toFixed(2) + '%</span></div>';
    }).join('');

    // Bottom tabs data (solo posiciones/órdenes reales de bots A, B, D)
    var bots = (STATE.suite && STATE.suite.algo_bots) || {};
    var spotBotPos = [];
    ['bot_a', 'bot_b', 'bot_d'].forEach(function (bk) {
      var b = bots[bk];
      if (!b || !Array.isArray(b.active_positions)) return;
      b.active_positions.forEach(function (p) {
        if (p.coin !== 'USDT' && Math.abs(Number(p.units || 0)) > 1e-8) {
          spotBotPos.push({ botCode: b.code || bk.toUpperCase(), pos: p });
        }
      });
    });

    var allOrders = ((STATE.suite && STATE.suite.ledger_chain && STATE.suite.ledger_chain.orders) || []).filter(function (o) {
      return o.bot_id !== 'bot_c';
    });
    var bottomHtml = '';
    if (sp.bottomTab === 'open') {
      var spRows = spotBotPos.map(function (item) {
        var p = item.pos;
        var q = STATE.book[p.coin] || {};
        var curPx = Number(q.price || p.market_price || p.entry_price || 0);
        var qty = Math.abs(Number(p.units || 0));
        var upnl = qty * (curPx - Number(p.entry_price || curPx));
        return '<tr><td><span class="jbz-pill-badge">' + esc(item.botCode) + '</span></td><td><strong>' + esc(p.coin) + '/USDT</strong></td>' +
          '<td class="txt-emerald" style="font-weight:800;">LONG</td><td class="r">' + qty.toFixed(4) + '</td>' +
          '<td class="r">' + fmtPx(p.entry_price) + '</td><td class="r">' + fmtPx(curPx) + '</td>' +
          '<td class="r ' + (upnl >= 0 ? 'txt-emerald' : 'txt-coral') + '"><strong>' + fmtSignedUsd(upnl) + '</strong></td>' +
          '<td class="r"><span class="txt-gold">Activa</span></td></tr>';
      }).join('');
      bottomHtml = '<table class="jbz-table"><thead><tr><th>Bot</th><th>Par</th><th>Lado</th><th class="r">Cantidad</th><th class="r">Entrada</th><th class="r">Actual</th><th class="r">PnL No Realiz.</th><th class="r">Estado</th></tr></thead><tbody>' +
        (spRows || '<tr><td colspan="8" style="text-align:center;color:#94A3B8 !important;">Sin posiciones abiertas.</td></tr>') + '</tbody></table>';
    } else if (sp.bottomTab === 'history' || sp.bottomTab === 'trades') {
      var coinOrders = allOrders.filter(function (o) { return o.coin === sp.coin; });
      var srcOrders = coinOrders.length ? coinOrders : allOrders;
      var hRows = srcOrders.slice(0, 14).map(function (o) {
        var sideLbl = o.side_type === 'BUY' ? 'Compra' : 'Venta';
        return '<tr><td>' + esc((o.time_utc || '').slice(5, 16)) + '</td><td><strong>' + esc(o.coin) + '/USDT</strong></td><td>' + esc(o.bot_code) + '</td>' +
          '<td class="' + (sideLbl === 'Compra' ? 'txt-emerald' : 'txt-coral') + '">' + sideLbl + '</td>' +
          '<td class="r">' + fmtPx(o.price) + '</td><td class="r">' + Number(o.units).toFixed(4) + '</td>' +
          '<td class="r">' + fmtUsd(o.notional_usd) + '</td><td class="r">' + (o.realized_pnl_usd != null ? fmtSignedUsd(o.realized_pnl_usd) : '—') + '</td></tr>';
      }).join('');
      bottomHtml = '<table class="jbz-table"><thead><tr><th>Fecha</th><th>Par</th><th>Origen</th><th>Lado</th><th class="r">Precio</th><th class="r">Cantidad</th><th class="r">Total</th><th class="r">PnL</th></tr></thead><tbody>' + (hRows || '<tr><td colspan="8" style="text-align:center;">Sin registros.</td></tr>') + '</tbody></table>';
    } else {
      var balRows = ['bot_a', 'bot_b', 'bot_d'].map(function (bk) {
        var b = bots[bk];
        if (!b) return '';
        return '<tr><td><strong>' + esc(b.code) + '</strong></td><td>USDT</td><td class="r">' + fmtUsd(b.cash_usd) + '</td><td class="r">' + fmtUsd(b.stats.final_usd) + '</td><td class="r">' + (b.stats.total_return_pct >= 0 ? '+' : '') + Number(b.stats.total_return_pct).toFixed(2) + '%</td></tr>';
      }).join('');
      bottomHtml = '<table class="jbz-table"><thead><tr><th>Cartera</th><th>Activo Base</th><th class="r">USDT Disponible</th><th class="r">Patrimonio Total</th><th class="r">Retorno</th></tr></thead><tbody>' + balRows + '</tbody></table>';
    }

    return '' +
      '<div class="jbz-term-topbar">' +
        '<div class="jbz-term-pair-wrap">' +
          coinIconHtml(sp.coin, 32, a.color) +
          '<div>' +
            '<select id="jbzSpotCoinSel" class="jbz-term-pair-sel">' + TERMINAL_COINS.map(function (c) { return '<option value="' + c + '"' + (sp.coin === c ? ' selected' : '') + '>' + c + '/USDT</option>'; }).join('') + '</select>' +
            '<div class="txt-muted" style="font-size:0.64rem;margin-top:2px;">' + esc(a.name) + ' · Spot</div>' +
          '</div>' +
          '<button type="button" class="jbz-star-btn ' + (pinned ? 'pinned' : '') + '" data-star="' + esc(sp.coin) + '" title="Watchlist">★</button>' +
        '</div>' +
        '<div><div class="jbz-term-mark ' + (up ? '' : 'down') + '">' + fmtPx(livePx) + '</div><div class="txt-muted" style="font-family:JetBrains Mono,monospace;font-size:0.63rem;">Spread ' + Number(a.spread_bps || 0).toFixed(2) + ' bps</div></div>' +
        '<div class="jbz-term-stat"><span>Cambio 24h</span><strong class="' + (up ? 'txt-emerald' : 'txt-coral') + '">' + (up ? '▲ +' : '▼ ') + Number(a.change_24h_pct).toFixed(2) + '%</strong></div>' +
        '<div class="jbz-term-stat"><span>Máx 24h</span><strong>' + fmtPx(a.high_24h) + '</strong></div>' +
        '<div class="jbz-term-stat"><span>Mín 24h</span><strong>' + fmtPx(a.low_24h) + '</strong></div>' +
        '<div class="jbz-term-stat"><span>Vol. 24h (' + esc(sp.coin) + ')</span><strong>' + volBase.toLocaleString('en-US', { maximumFractionDigits: 1 }) + '</strong></div>' +
        '<div class="jbz-term-stat"><span>Vol. 24h (USDT)</span><strong>' + fmtCompact(a.volume_24h_usd) + '</strong></div>' +
      '</div>' +
      '<div class="jbz-term-grid-spot">' +
        '<div class="jbz-term-panel">' +
          '<div class="jbz-term-chart-tools">' +
            '<div class="jbz-ctrl-pills">' + ['1m', '5m', '15m', '1h', '4h', '1D'].map(function (tf) { return '<button type="button" class="jbz-ctrl-pill ' + (sp.tf === tf ? 'active' : '') + '" data-sptf="' + tf + '">' + tf + '</button>'; }).join('') + '</div>' +
            '<div class="jbz-ctrl-pills">' +
              '<button type="button" class="jbz-ctrl-pill gold ' + (sp.showMa20 ? 'active' : '') + '" data-spind="ma20">● MA 20</button>' +
              '<button type="button" class="jbz-ctrl-pill ' + (sp.showEma50 ? 'active' : '') + '" data-spind="ema50">● EMA 50</button>' +
              '<button type="button" class="jbz-ctrl-pill ' + (sp.showVol ? 'active' : '') + '" data-spind="vol">● Vol</button>' +
            '</div>' +
          '</div>' +
          '<div class="jbz-ohlc-bar">' + ohlcTxt + '</div>' +
          buildCandlesSvg(sp.candles, { scope: 'spot', showMa20: sp.showMa20, showEma50: sp.showEma50, showVol: sp.showVol, lines: [] }) +
        '</div>' +
        '<div class="jbz-term-panel">' +
          '<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:0.35rem;">' +
            '<strong style="font-size:0.80rem;color:#FFFFFF;">Order Book</strong>' +
            '<div class="jbz-ctrl-pills">' +
              '<button type="button" class="jbz-ctrl-pill ' + (sp.obMode === 'both' ? 'active' : '') + '" data-spob="both" title="Asks + Bids">⇅</button>' +
              '<button type="button" class="jbz-ctrl-pill ' + (sp.obMode === 'bids' ? 'active' : '') + '" data-spob="bids" title="Bids">▲</button>' +
              '<button type="button" class="jbz-ctrl-pill ' + (sp.obMode === 'asks' ? 'active' : '') + '" data-spob="asks" title="Asks">▼</button>' +
            '</div>' +
          '</div>' +
          '<div class="jbz-ob-head"><span>Precio</span><span style="text-align:right;">Cant.</span><span style="text-align:right;">Total</span></div>' +
          renderOrderBookRows(sp.asks, sp.bids, livePx, sp.obMode) +
          '<div class="jbz-trades-list">' +
            '<div style="font-size:0.74rem;font-weight:800;color:#FFFFFF;margin-bottom:0.25rem;">Operaciones Recientes</div>' +
            tradesHtml +
          '</div>' +
        '</div>' +
        '<div class="jbz-term-panel jbz-ticket-readonly">' +
          '<div class="jbz-ticket-sides">' +
            '<div class="jbz-side-btn buy ' + (tk.side === 'buy' ? 'active' : '') + '">Comprar</div>' +
            '<div class="jbz-side-btn sell ' + (tk.side === 'sell' ? 'active' : '') + '">Vender</div>' +
          '</div>' +
          '<div class="jbz-ticket-types">' +
            ['Limit', 'Market', 'Stop-Limit'].map(function (tp) {
              var lbl = tp === 'Limit' ? 'Límite' : (tp === 'Market' ? 'Mercado' : 'Stop-Límite');
              return '<div class="jbz-type-tab ' + (tk.orderType === tp ? 'active' : '') + '">' + lbl + '</div>';
            }).join('') +
          '</div>' +
          '<div class="jbz-ticket-meta"><span>Disponible</span><strong style="color:#FFFFFF;">' + fmtUsd(availUsdt) + '</strong></div>' +
          (tk.stopPx > 0 ? '<div class="jbz-field-box"><span>Stop</span><strong class="jbz-ro-val">' + fmtPxRaw(tk.stopPx) + '</strong><span>USDT</span></div>' : '') +
          '<div class="jbz-field-box"><span>' + (tk.hasActive ? 'Entrada' : 'Precio') + '</span><strong class="jbz-ro-val">' + fmtPxRaw(tk.refPrice) + '</strong><span>USDT</span></div>' +
          '<div class="jbz-field-box"><span>Cantidad</span><strong class="jbz-ro-val">' + tk.qty.toFixed(tk.refPrice >= 100 ? 4 : 2) + '</strong><span>' + esc(sp.coin) + '</span></div>' +
          '<div class="jbz-pct-row">' + [25, 50, 75, 100].map(function (pc) { return '<div class="jbz-pct-btn ' + (tk.allocTier === pc ? 'active' : '') + '">' + pc + '%</div>'; }).join('') + '</div>' +
          '<div class="jbz-ticket-meta"><span>Total</span><strong style="color:#FFFFFF;">' + fmtUsd(tk.totalUsd) + '</strong></div>' +
          '<div class="jbz-ticket-meta"><span>Comisión (0.10%)</span><span>' + fmtUsd(tk.feeUsd) + '</span></div>' +
          '<div class="jbz-ticket-meta"><span>Total neto</span><strong class="txt-gold">' + fmtUsd(tk.totalUsd + tk.feeUsd) + '</strong></div>' +
          '<div class="jbz-ticket-meta"><span>Señal Bots</span><span class="txt-cyan">' + esc(tk.scoresSummary) + '</span></div>' +
          '<div class="jbz-submit-btn ' + tk.statusBtnCls + '">' + esc(tk.statusBtnTxt) + '</div>' +
          '<div class="jbz-markets-mini"><div style="display:flex;justify-content:space-between;font-size:0.70rem;font-weight:800;color:#FFFFFF;margin-bottom:0.25rem;"><span>Mercados</span><span class="txt-muted">USDT</span></div>' + marketsMini + '</div>' +
        '</div>' +
      '</div>' +
      '<div class="jbz-term-bottom">' +
        '<div class="jbz-sub-tabs">' +
          [['open', 'Posiciones Bots (' + spotBotPos.length + ')'], ['history', 'Historial de Órdenes'], ['trades', 'Operaciones'], ['balances', 'Saldos']].map(function (tb) {
            return '<button type="button" class="jbz-sub-tab ' + (sp.bottomTab === tb[0] ? 'active' : '') + '" data-spbt="' + tb[0] + '">' + esc(tb[1]) + '</button>';
          }).join('') +
        '</div>' +
        '<div class="jbz-table-wrap">' + bottomHtml + '</div>' +
      '</div>';
  }

  /* =========================================================================
     MÓDULO 07: TERMINAL FUTUROS (USDT-SWAP PERPETUOS · SOLO LECTURA)
     ========================================================================= */
  function renderFuturesModalHtml() {
    var ft = STATE.fut;
    var a = findAsset(ft.coin);
    var markPx = ft.markPx > 0 ? ft.markPx : Number((STATE.book[ft.coin] && STATE.book[ft.coin].perp_price) || a.price || 0);
    var indexPx = ft.indexPx > 0 ? ft.indexPx : Number(a.price || markPx);
    var up = Number(a.change_24h_pct) >= 0;

    // Gather live BOT C open positions for this contract chart overlay & bottom table
    var botC = (STATE.suite && STATE.suite.algo_bots && STATE.suite.algo_bots.bot_c) || {};
    var botCPos = (botC.active_positions || []).filter(function (p) { return p.coin !== 'USDT' && Math.abs(Number(p.units || 0)) > 1e-8; });
    var activeChartLines = [];
    botCPos.forEach(function (p) {
      if (p.coin === ft.coin) {
        if (p.entry_price) activeChartLines.push({ price: Number(p.entry_price), color: '#D9C29A', label: 'Entrada' });
        if (p.sl_price) activeChartLines.push({ price: Number(p.sl_price), color: '#F43F5E', label: 'SL' });
        if (p.tp_price) activeChartLines.push({ price: Number(p.tp_price), color: '#10B981', label: 'TP' });
      }
    });

    var lastC = ft.candles.length ? ft.candles[ft.candles.length - 1] : null;
    var ohlcTxt = lastC
      ? '<span id="jbzFutOhlc">O <strong style="color:#FFF;">' + fmtPxRaw(lastC.o) + '</strong> &nbsp;H <strong style="color:#FFF;">' + fmtPxRaw(lastC.h) + '</strong> &nbsp;L <strong style="color:#FFF;">' + fmtPxRaw(lastC.l) + '</strong> &nbsp;C <strong class="' + (lastC.c >= lastC.o ? 'txt-emerald' : 'txt-coral') + '">' + fmtPxRaw(lastC.c) + '</strong> &nbsp;Vol <strong class="txt-gold">' + fmtCompact(lastC.vq) + '</strong></span>'
      : '<span id="jbzFutOhlc">Cargando serie SWAP...</span>';

    var availMargin = getFuturesAvailableUsdt();
    var tk = getFuturesBotTicketTelemetry(ft.coin, markPx, botCPos, availMargin);
    var levBarPct = Math.max(2, Math.min(100, (tk.leverage / 50) * 100));

    // Bottom tabs (solo lectura sobre BOT C)
    var totalPosCnt = botCPos.length;
    var bottomHtml = '';
    if (ft.bottomTab === 'positions') {
      var botCRows = botCPos.map(function (p) {
        var q = STATE.book[p.coin] || {};
        var curM = Number(q.perp_price || p.market_price || p.entry_price);
        var sgn = p.side === 'SHORT' ? -1 : 1;
        var upnl = Number(p.units || 0) * (curM - Number(p.entry_price));
        var upct = p.entry_price > 0 ? sgn * ((curM / p.entry_price) - 1) * 100 : 0;
        var marginEst = Math.abs(Number(p.notional_usd || 0)) * 0.35;
        return '<tr><td><div class="jbz-coin-cell">' + coinIconHtml(p.coin, 20) + '<strong>' + esc(p.coin) + 'USDT</strong> <span class="jbz-pill-badge">BOT C</span></div></td>' +
          '<td class="' + (p.side === 'LONG' ? 'txt-emerald' : 'txt-coral') + '" style="font-weight:800;">' + esc(p.side) + '</td>' +
          '<td class="r">' + Math.abs(Number(p.units)).toFixed(4) + '</td><td class="r">' + fmtPx(p.entry_price) + '</td>' +
          '<td class="r">' + fmtPx(curM) + '</td><td class="r">' + fmtUsd(marginEst) + '</td>' +
          '<td class="r ' + (upnl >= 0 ? 'txt-emerald' : 'txt-coral') + '"><strong>' + fmtSignedUsd(upnl) + ' (' + (upct >= 0 ? '+' : '') + upct.toFixed(2) + '%)</strong></td>' +
          '<td class="r">' + (p.tp_price ? fmtPxRaw(p.tp_price) : '—') + ' / ' + (p.sl_price ? fmtPxRaw(p.sl_price) : '—') + '</td>' +
          '<td class="r"><span class="txt-gold">Activa</span></td></tr>';
      }).join('');
      bottomHtml = '<table class="jbz-table"><thead><tr><th>Contrato</th><th>Lado</th><th class="r">Tamaño</th><th class="r">Entrada</th><th class="r">Mark</th><th class="r">Margen</th><th class="r">PnL No Realiz.</th><th class="r">TP / SL</th><th class="r">Estado</th></tr></thead><tbody>' +
        (botCRows || '<tr><td colspan="9" style="text-align:center;">Sin posiciones abiertas.</td></tr>') + '</tbody></table>';
    } else if (ft.bottomTab === 'orders') {
      bottomHtml = '<table class="jbz-table"><thead><tr><th>Hora</th><th>Contrato</th><th>Lado</th><th class="r">Lev.</th><th class="r">Precio</th><th class="r">Tamaño</th><th class="r">Estado</th></tr></thead><tbody>' +
        '<tr><td colspan="7" style="text-align:center;color:#94A3B8 !important;">Sin órdenes en cola.</td></tr></tbody></table>';
    } else if (ft.bottomTab === 'history') {
      var botCHist = ((STATE.suite && STATE.suite.ledger_chain && STATE.suite.ledger_chain.orders) || []).filter(function (o) { return o.bot_id === 'bot_c'; }).slice(0, 15);
      var fRows = botCHist.map(function (o) {
        return '<tr><td>' + esc((o.time_utc || '').slice(5, 16)) + '</td><td><strong>' + esc(o.coin) + 'USDT</strong></td><td>' + esc(o.action) + '</td>' +
          '<td class="r">' + Number(o.units).toFixed(4) + '</td><td class="r">' + fmtPx(o.price) + '</td><td class="r">' + fmtUsd(o.notional_usd) + '</td>' +
          '<td class="r ' + (Number(o.realized_pnl_usd || 0) >= 0 ? 'txt-emerald' : 'txt-coral') + '">' + (o.realized_pnl_usd != null ? fmtSignedUsd(o.realized_pnl_usd) : '—') + '</td></tr>';
      }).join('');
      bottomHtml = '<table class="jbz-table"><thead><tr><th>Fecha</th><th>Contrato</th><th>Acción</th><th class="r">Unidades</th><th class="r">Precio</th><th class="r">Nocional</th><th class="r">PnL</th></tr></thead><tbody>' +
        (fRows || '<tr><td colspan="7" style="text-align:center;">Sin operaciones.</td></tr>') + '</tbody></table>';
    } else {
      var frRows = (ft.fundingHist || []).map(function (f) {
        var rPct = f.realRate * 100;
        return '<tr><td>' + esc(f.time) + ' UTC</td><td><strong>' + esc(ft.coin) + 'USDT-SWAP</strong></td><td class="r ' + (rPct >= 0 ? 'txt-emerald' : 'txt-coral') + '">' + (rPct >= 0 ? '+' : '') + rPct.toFixed(4) + '%</td><td class="r">' + (rPct * 3 * 365).toFixed(2) + '% APR</td></tr>';
      }).join('');
      bottomHtml = '<table class="jbz-table"><thead><tr><th>Liquidación UTC</th><th>Contrato</th><th class="r">Tasa 8h</th><th class="r">Anualizado</th></tr></thead><tbody>' +
        (frRows || '<tr><td colspan="4" style="text-align:center;">Cargando histórico de funding...</td></tr>') + '</tbody></table>';
    }

    return '' +
      '<div class="jbz-term-topbar">' +
        '<div class="jbz-term-pair-wrap">' +
          coinIconHtml(ft.coin, 32, a.color) +
          '<div>' +
            '<select id="jbzFutCoinSel" class="jbz-term-pair-sel">' + TERMINAL_COINS.map(function (c) { return '<option value="' + c + '"' + (ft.coin === c ? ' selected' : '') + '>' + c + 'USDT</option>'; }).join('') + '</select>' +
            '<div class="txt-muted" style="font-size:0.64rem;margin-top:2px;">Perpetuo USDT-SWAP</div>' +
          '</div>' +
        '</div>' +
        '<div><div class="jbz-term-mark ' + (up ? '' : 'down') + '">' + fmtPx(markPx) + '</div><div class="txt-muted" style="font-family:JetBrains Mono,monospace;font-size:0.63rem;">Mark price</div></div>' +
        '<div class="jbz-term-stat"><span>Cambio 24h</span><strong class="' + (up ? 'txt-emerald' : 'txt-coral') + '">' + (up ? '▲ +' : '▼ ') + Number(a.change_24h_pct).toFixed(2) + '%</strong></div>' +
        '<div class="jbz-term-stat"><span>Index Price</span><strong>' + fmtPx(indexPx) + '</strong></div>' +
        '<div class="jbz-term-stat"><span>Funding / Cuenta reg.</span><strong class="txt-emerald">' + (ft.fundingRate * 100 >= 0 ? '+' : '') + (ft.fundingRate * 100).toFixed(4) + '% <span class="txt-muted" id="jbzFutCountdown">' + formatCountdown(ft.nextFundingTs) + '</span></strong></div>' +
        '<div class="jbz-term-stat"><span>Máx / Mín 24h</span><strong>' + fmtPxRaw(a.high_24h) + ' / ' + fmtPxRaw(a.low_24h) + '</strong></div>' +
        '<div class="jbz-term-stat"><span>Open Interest</span><strong class="txt-gold">' + (ft.oiUsd > 0 ? fmtCompact(ft.oiUsd) : 'Cargando...') + '</strong></div>' +
      '</div>' +
      '<div class="jbz-term-grid-fut">' +
        '<div class="jbz-term-panel">' +
          '<div class="jbz-term-chart-tools">' +
            '<div class="jbz-ctrl-pills">' + ['1m', '5m', '15m', '1h', '4h', '1D'].map(function (tf) { return '<button type="button" class="jbz-ctrl-pill ' + (ft.tf === tf ? 'active' : '') + '" data-fttf="' + tf + '">' + tf + '</button>'; }).join('') + '</div>' +
            '<div class="jbz-ctrl-pills">' +
              '<button type="button" class="jbz-ctrl-pill gold ' + (ft.showMa20 ? 'active' : '') + '" data-ftind="ma20">● MA 20</button>' +
              '<button type="button" class="jbz-ctrl-pill ' + (ft.showEma50 ? 'active' : '') + '" data-ftind="ema50">● EMA 50</button>' +
              '<button type="button" class="jbz-ctrl-pill ' + (ft.showVol ? 'active' : '') + '" data-ftind="vol">● Vol</button>' +
            '</div>' +
          '</div>' +
          '<div class="jbz-ohlc-bar">' + ohlcTxt + '</div>' +
          buildCandlesSvg(ft.candles, { scope: 'fut', showMa20: ft.showMa20, showEma50: ft.showEma50, showVol: ft.showVol, lines: activeChartLines }) +
        '</div>' +
        '<div class="jbz-term-panel">' +
          '<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:0.35rem;"><strong style="font-size:0.80rem;color:#FFFFFF;">Order Book</strong><span class="txt-muted" style="font-family:JetBrains Mono,monospace;font-size:0.65rem;">USDT-SWAP</span></div>' +
          '<div class="jbz-ob-head"><span>Precio</span><span style="text-align:right;">Tam.</span><span style="text-align:right;">Total</span></div>' +
          renderOrderBookRows(ft.asks, ft.bids, markPx, 'both') +
        '</div>' +
        '<div class="jbz-term-panel jbz-ticket-readonly">' +
          '<div style="display:flex;justify-content:space-between;align-items:center;gap:0.4rem;margin-bottom:0.5rem;">' +
            '<div class="jbz-ctrl-pills">' +
              ['Isolated', 'Cross'].map(function (md) { return '<div class="jbz-ctrl-pill ' + (tk.marginMode === md ? 'active' : '') + '">' + (md === 'Isolated' ? 'Aislado' : 'Cruzado') + '</div>'; }).join('') +
            '</div>' +
            '<div class="jbz-ctrl-pills">' +
              ['Limit', 'Market'].map(function (tp) { return '<div class="jbz-ctrl-pill gold ' + (tk.orderType === tp ? 'active' : '') + '">' + (tp === 'Limit' ? 'Límite' : 'Mercado') + '</div>'; }).join('') +
            '</div>' +
          '</div>' +
          '<div class="jbz-ticket-meta"><span>Apalancamiento</span><strong class="txt-gold">' + tk.leverage.toFixed(2).replace(/\.00$/, '.0') + 'x</strong></div>' +
          '<div class="jbz-lev-bar-ro"><i style="width:' + levBarPct.toFixed(1) + '%;"></i></div>' +
          '<div style="display:flex;justify-content:space-between;font-family:JetBrains Mono,monospace;font-size:0.60rem;color:#94A3B8;margin-bottom:0.5rem;"><span>1x</span><span>10x</span><span>25x</span><span>50x</span></div>' +
          '<div class="jbz-ticket-sides">' +
            '<div class="jbz-side-btn buy ' + (tk.side === 'long' ? 'active' : '') + '">Long</div>' +
            '<div class="jbz-side-btn sell ' + (tk.side === 'short' ? 'active' : '') + '">Short</div>' +
          '</div>' +
          '<div class="jbz-ticket-meta"><span>Margen disponible</span><strong style="color:#FFFFFF;">' + fmtUsd(availMargin) + '</strong></div>' +
          '<div class="jbz-field-box"><span>' + (tk.hasActive ? 'Entrada' : 'Precio') + '</span><strong class="jbz-ro-val">' + fmtPxRaw(tk.priceVal) + '</strong><span>USDT</span></div>' +
          '<div class="jbz-field-box"><span>Tamaño</span><strong class="jbz-ro-val">' + tk.sizeVal.toFixed(4) + '</strong><span>' + esc(ft.coin) + '</span></div>' +
          '<div class="jbz-pct-row">' + [25, 50, 75, 100].map(function (pc) { return '<div class="jbz-pct-btn ' + (tk.allocTier === pc ? 'active' : '') + '">' + pc + '%</div>'; }).join('') + '</div>' +
          '<div style="display:grid;grid-template-columns:1fr 1fr;gap:0.35rem;">' +
            '<div class="jbz-field-box"><span>TP</span><strong class="jbz-ro-val" style="font-size:0.70rem;">' + esc(tk.tpTxt) + '</strong></div>' +
            '<div class="jbz-field-box"><span>SL</span><strong class="jbz-ro-val" style="font-size:0.70rem;">' + esc(tk.slTxt) + '</strong></div>' +
          '</div>' +
          '<div class="jbz-ticket-meta"><span>Valor nocional</span><strong style="color:#FFFFFF;">' + fmtUsd(tk.notional) + '</strong></div>' +
          '<div class="jbz-ticket-meta"><span>Margen requerido</span><span>' + fmtUsd(tk.marginReq) + '</span></div>' +
          '<div class="jbz-ticket-meta"><span>Liq. estimada</span><span class="txt-gold">' + (tk.estLiq > 0 ? fmtPx(tk.estLiq) : '—') + '</span></div>' +
          '<div class="jbz-ticket-meta"><span>Comisión (0.05% taker)</span><span>' + fmtUsd(tk.feeEst) + '</span></div>' +
          '<div class="jbz-submit-btn ' + tk.statusBtnCls + '">' + esc(tk.statusBtnTxt) + '</div>' +
        '</div>' +
      '</div>' +
      '<div class="jbz-term-bottom">' +
        '<div class="jbz-sub-tabs">' +
          [['positions', 'Posiciones (' + totalPosCnt + ')'], ['orders', 'Órdenes en Cola (0)'], ['history', 'Historial de Operaciones'], ['funding', 'Historial de Funding']].map(function (tb) {
            return '<button type="button" class="jbz-sub-tab ' + (ft.bottomTab === tb[0] ? 'active' : '') + '" data-ftbt="' + tb[0] + '">' + esc(tb[1]) + '</button>';
          }).join('') +
        '</div>' +
        '<div class="jbz-table-wrap">' + bottomHtml + '</div>' +
      '</div>';
  }

  /* =========================================================================
     MÓDULO 08: CONTROL DE RIESGO & EXPOSICIÓN
     ========================================================================= */
  function calcSampleStd(arr) {
    if (!arr || arr.length < 2) return 0;
    var mean = 0;
    for (var i = 0; i < arr.length; i++) mean += arr[i];
    mean /= arr.length;
    var sumSq = 0;
    for (var j = 0; j < arr.length; j++) {
      var d = arr[j] - mean;
      sumSq += d * d;
    }
    return Math.sqrt(sumSq / (arr.length - 1));
  }

  function computeRiskAnalytics(scope, range) {
    var bots = (STATE.suite && STATE.suite.algo_bots) || {};
    var keys = scope === 'ALL' ? ['bot_a', 'bot_b', 'bot_c', 'bot_d'] : [scope];
    var totalEquity = 0;
    var cryptoMap = {};
    var totalCryptoNotional = 0;
    var futRows = [];

    keys.forEach(function (bk) {
      var b = bots[bk];
      if (!b) {
        totalEquity += 1000;
        return;
      }
      var st = b.stats || {};
      var bEq = Number(st.final_usd != null ? st.final_usd : (st.base_usd || 1000));
      totalEquity += bEq;

      var isBotFut = !!b.is_futures || bk === 'bot_c';
      var botFreeUsdt = 0;
      var botCItems = [];
      var botCNotionalSum = 0;

      (b.active_positions || []).forEach(function (p) {
        var coin = String(p.coin || '').toUpperCase();
        if (!coin) return;
        if (coin === 'USDT') {
          botFreeUsdt += Math.abs(Number(p.notional_usd != null ? p.notional_usd : p.units) || 0);
          return;
        }
        var q = STATE.book[coin] || {};
        var isSwap = isBotFut || String(p.instrument || '').indexOf('SWAP') !== -1;
        var curPx = Number(isSwap ? (q.perp_price || q.price || p.market_price || p.entry_price || 0) : (q.price || p.market_price || p.entry_price || 0));
        var absUnits = Math.abs(Number(p.units || 0));
        var liveNotional = (absUnits > 0 && curPx > 0) ? (absUnits * curPx) : Math.abs(Number(p.notional_usd || 0));
        if (liveNotional <= 0.01) return;

        cryptoMap[coin] = (cryptoMap[coin] || 0) + liveNotional;
        totalCryptoNotional += liveNotional;

        if (bk === 'bot_c' && (scope === 'ALL' || scope === 'bot_c')) {
          var sideRaw = String(p.side || 'LONG').toUpperCase();
          var dir = sideRaw === 'SHORT' ? -1 : 1;
          var entryPx = Number(p.entry_price || curPx || 0);
          var upnl = (absUnits > 0 && entryPx > 0) ? (dir * absUnits * (curPx - entryPx)) : Number(p.unrealized_pnl_usd || 0);
          botCNotionalSum += liveNotional;
          botCItems.push({
            coin: coin,
            contract: coin + 'USDT',
            side: sideRaw === 'SHORT' ? 'Short' : 'Long',
            notional: liveNotional,
            upnl: upnl,
            source: 'BOT C',
            lev: null
          });
        }
      });

      if (bk === 'bot_c' && botCItems.length) {
        var usedMarginC = Math.max(botCNotionalSum / 3, bEq - botFreeUsdt);
        botCItems.forEach(function (it) {
          var legMargin = botCNotionalSum > 0 ? (usedMarginC * (it.notional / botCNotionalSum)) : (it.notional / 3);
          it.lev = it.notional / Math.max(legMargin, 1);
          futRows.push(it);
        });
      }
    });

    var futuresNotional = futRows.reduce(function (s, r) { return s + r.notional; }, 0);
    var leverageRatio = totalEquity > 0 ? (futuresNotional / totalEquity) : 0;

    var freeUsdt = Math.max(0, totalEquity - totalCryptoNotional);
    var denom = Math.max(totalEquity, totalCryptoNotional + freeUsdt, 1);
    var sharesList = [];
    Object.keys(cryptoMap).forEach(function (c) {
      sharesList.push({
        coin: c,
        usd: cryptoMap[c],
        pct: (cryptoMap[c] / denom) * 100,
        isCash: false,
        color: PALETTE_COINS[c] || '#38BDF8'
      });
    });
    if (freeUsdt > 0.5) {
      sharesList.push({
        coin: 'USDT',
        usd: freeUsdt,
        pct: (freeUsdt / denom) * 100,
        isCash: true,
        color: '#10B981'
      });
    }
    sharesList.sort(function (a, b) { return b.pct - a.pct; });

    var cryptoShares = sharesList.filter(function (x) { return !x.isCash; });
    var largestCryptoPct = cryptoShares.length ? cryptoShares[0].pct : 0;
    var largestCryptoCoin = cryptoShares.length ? cryptoShares[0].coin : 'USDT';
    var riskHhi = Math.round(cryptoShares.reduce(function (s, x) { return s + Math.pow(x.pct / 100, 2); }, 0) * 10000);

    // Serie cronológica Patrimonio & Drawdown
    var eqSeries = [];
    var ddSeries = [];
    var labels = [];
    var maxDrawdownPct = 0;
    var annualVolPct = 0;
    var barsPerYearMap = { bot_a: 35040, bot_b: 365, bot_c: 2190, bot_d: 2190 };

    if (keys.length === 1) {
      var bk1 = keys[0];
      var b1 = bots[bk1] || {};
      var rawEc = Array.isArray(b1.equity_curve) ? b1.equity_curve : [];
      var rawDt = Array.isArray(b1.dates) ? b1.dates : [];
      var nRaw = Math.min(rawEc.length, rawDt.length);
      var pairs = [];
      for (var ri = 0; ri < nRaw; ri++) {
        var ev = Number(rawEc[ri]);
        if (isFinite(ev) && ev > 0) pairs.push({ dt: String(rawDt[ri] || ''), eq: ev });
      }
      if (!pairs.length) {
        pairs.push({ dt: new Date().toISOString().slice(0, 10), eq: totalEquity || 1000 });
      }
      var lastDayStr = pairs[pairs.length - 1].dt.slice(0, 10);
      var lastDayMs = Date.parse(lastDayStr + 'T00:00:00Z');
      var filtered = pairs;
      if (range !== 'ALL' && isFinite(lastDayMs)) {
        var winDays = range === '30D' ? 30 : 90;
        var cutMs = lastDayMs - winDays * 86400000;
        var sub = pairs.filter(function (pt) {
          var pm = Date.parse(pt.dt.slice(0, 10) + 'T00:00:00Z');
          return !isFinite(pm) || pm >= cutMs;
        });
        if (sub.length >= 2) filtered = sub;
      }
      if (filtered.length) filtered[filtered.length - 1] = { dt: filtered[filtered.length - 1].dt, eq: totalEquity || filtered[filtered.length - 1].eq };

      var eqFull = filtered.map(function (x) { return x.eq; });
      var dtFull = filtered.map(function (x) { return x.dt; });
      var peak = -1e12;
      var peakIdx = 0;
      var troughIdx = 0;
      var ddFull = [];
      for (var i1 = 0; i1 < eqFull.length; i1++) {
        if (eqFull[i1] > peak) { peak = eqFull[i1]; peakIdx = i1; }
        var ddVal = peak > 0 ? ((eqFull[i1] / peak) - 1) * 100 : 0;
        ddFull.push(ddVal);
        if (ddVal <= maxDrawdownPct) { maxDrawdownPct = ddVal; troughIdx = i1; }
      }
      var rets1 = [];
      for (var r1 = 1; r1 < eqFull.length; r1++) {
        if (eqFull[r1 - 1] > 0) rets1.push((eqFull[r1] / eqFull[r1 - 1]) - 1);
      }
      var bpy = barsPerYearMap[bk1] || 365;
      annualVolPct = calcSampleStd(rets1) * Math.sqrt(bpy) * 100;

      // Submuestrear preservando primero, pico, trough y último
      var maxPts = 110;
      if (eqFull.length <= maxPts) {
        eqSeries = eqFull;
        ddSeries = ddFull;
        labels = dtFull.map(function (d) { return d.slice(5, 10); });
      } else {
        var keepSet = { 0: true };
        keepSet[eqFull.length - 1] = true;
        keepSet[peakIdx] = true;
        keepSet[troughIdx] = true;
        var step = (eqFull.length - 1) / (maxPts - 1);
        for (var si = 1; si < maxPts - 1; si++) keepSet[Math.round(si * step)] = true;
        var idxs = Object.keys(keepSet).map(Number).sort(function (a, b) { return a - b; });
        idxs.forEach(function (ix) {
          eqSeries.push(eqFull[ix]);
          ddSeries.push(ddFull[ix]);
          labels.push(dtFull[ix].slice(5, 10));
        });
      }
    } else {
      // Consolidada ($4k): alineación por día calendario con carry-forward
      var dayMaps = {};
      var allDaysMap = {};
      keys.forEach(function (k) {
        var b = bots[k] || {};
        var dm = {};
        var ec = Array.isArray(b.equity_curve) ? b.equity_curve : [];
        var dt = Array.isArray(b.dates) ? b.dates : [];
        var lim = Math.min(ec.length, dt.length);
        for (var j = 0; j < lim; j++) {
          var day = String(dt[j] || '').slice(0, 10);
          var ev = Number(ec[j]);
          if (day.length === 10 && isFinite(ev) && ev > 0) {
            dm[day] = ev;
            allDaysMap[day] = true;
          }
        }
        dayMaps[k] = dm;
      });
      var allDays = Object.keys(allDaysMap).sort();
      var days = range === '30D' ? allDays.slice(-30) : (range === '90D' ? allDays.slice(-90) : allDays);
      if (!days.length) days = [new Date().toISOString().slice(0, 10)];

      var lastVal = {};
      keys.forEach(function (k) {
        var baseV = Number((bots[k] && bots[k].stats && bots[k].stats.base_usd) || 1000);
        var sortedD = Object.keys(dayMaps[k]).sort();
        var val0 = baseV;
        for (var p = 0; p < sortedD.length; p++) {
          if (sortedD[p] < days[0]) val0 = dayMaps[k][sortedD[p]];
          else break;
        }
        lastVal[k] = val0;
      });

      days.forEach(function (day) {
        var tot = 0;
        keys.forEach(function (k) {
          if (dayMaps[k][day] != null) lastVal[k] = dayMaps[k][day];
          tot += lastVal[k];
        });
        eqSeries.push(tot);
        labels.push(day.slice(5, 10));
      });
      if (eqSeries.length && totalEquity > 0) eqSeries[eqSeries.length - 1] = totalEquity;

      var peakC = -1e12;
      for (var ic = 0; ic < eqSeries.length; ic++) {
        if (eqSeries[ic] > peakC) peakC = eqSeries[ic];
        var ddC = peakC > 0 ? ((eqSeries[ic] / peakC) - 1) * 100 : 0;
        ddSeries.push(ddC);
        if (ddC < maxDrawdownPct) maxDrawdownPct = ddC;
      }
      var dailyRets = [];
      for (var rc = 1; rc < eqSeries.length; rc++) {
        if (eqSeries[rc - 1] > 0) dailyRets.push((eqSeries[rc] / eqSeries[rc - 1]) - 1);
      }
      annualVolPct = calcSampleStd(dailyRets) * Math.sqrt(365) * 100;
    }

    // Score Compuesto de Riesgo (30% conc · 25% vol · 25% dd · 20% lev)
    var sConc = Math.min(100, Math.max(0, 0.70 * (largestCryptoPct / 50) * 100 + 0.30 * (riskHhi / 5000) * 100));
    var sVol = Math.min(100, Math.max(0, (annualVolPct / 60) * 100));
    var sDd = Math.min(100, Math.max(0, (Math.abs(maxDrawdownPct) / 25) * 100));
    var sLev = Math.min(100, Math.max(0, (leverageRatio / 2.0) * 100));
    var riskScore = Math.round(0.30 * sConc + 0.25 * sVol + 0.25 * sDd + 0.20 * sLev);

    var level = 'Bajo', badgeCls = 'emerald', gaugeCol = '#10B981';
    if (riskScore >= 80) { level = 'Crítico'; badgeCls = 'coral'; gaugeCol = '#F43F5E'; }
    else if (riskScore >= 60) { level = 'Elevado'; badgeCls = 'amber'; gaugeCol = '#F59E0B'; }
    else if (riskScore >= 30) { level = 'Moderado'; badgeCls = 'amber'; gaugeCol = '#D9C29A'; }

    // Alertas dinámicas
    var windowLbl = range === 'ALL' ? 'TODO' : range;
    var alerts = [];
    if (largestCryptoPct > 35) {
      alerts.push({
        cls: 'warn',
        icon: '⚠',
        title: 'Concentración',
        desc: largestCryptoCoin + ' representa el ' + largestCryptoPct.toFixed(1) + '% de la cartera — por encima del umbral de referencia del 35% (HHI ' + riskHhi + ').'
      });
    } else if (cryptoShares.length > 0) {
      alerts.push({
        cls: 'ok',
        icon: '●',
        title: 'Diversificación',
        desc: 'Mayor posición cripto (' + largestCryptoCoin + ') acotada en ' + largestCryptoPct.toFixed(1) + '% (bajo el umbral del 35%). HHI direccional: ' + riskHhi + '.'
      });
    } else {
      alerts.push({
        cls: 'info',
        icon: '●',
        title: 'Exposición Defensiva',
        desc: '100% del patrimonio seleccionado se mantiene en reserva de liquidez USDT, sin concentración direccional abierta.'
      });
    }

    if (Math.abs(maxDrawdownPct) >= 10) {
      alerts.push({
        cls: 'danger',
        icon: '▲',
        title: 'Drawdown',
        desc: 'Caída máxima de ' + maxDrawdownPct.toFixed(2) + '% en la ventana ' + windowLbl + '. Supera la zona preventiva del -10%.'
      });
    } else {
      alerts.push({
        cls: 'ok',
        icon: '●',
        title: 'Drawdown Contenido',
        desc: 'Caída máxima de ' + maxDrawdownPct.toFixed(2) + '% en la ventana ' + windowLbl + ', dentro del rango operativo controlado.'
      });
    }

    if (leverageRatio >= 1.0) {
      alerts.push({
        cls: 'danger',
        icon: '⚠',
        title: 'Exposición Apalancada',
        desc: 'Nocional SWAP de ' + fmtUsd(futuresNotional) + ' (' + leverageRatio.toFixed(2) + 'x sobre patrimonio). Vigilar margen y liquidaciones.'
      });
    } else if (annualVolPct >= 25) {
      alerts.push({
        cls: 'warn',
        icon: '▲',
        title: 'Volatilidad Elevada',
        desc: 'Volatilidad anualizada de ' + annualVolPct.toFixed(1) + '% en la ventana ' + windowLbl + '. Mantener control de tamaño por operación.'
      });
    } else if (futRows.length > 0) {
      alerts.push({
        cls: 'info',
        icon: '●',
        title: 'Posiciones SWAP Activas',
        desc: futRows.length + ' contratos perpetuos abiertos (' + fmtUsd(futuresNotional) + ' nocional · ' + leverageRatio.toFixed(2) + 'x). Volatilidad anualizada: ' + annualVolPct.toFixed(1) + '%.'
      });
    }

    return {
      totalEquity: totalEquity,
      futuresNotional: futuresNotional,
      leverageRatio: leverageRatio,
      sharesList: sharesList,
      cryptoShares: cryptoShares,
      largestCryptoPct: largestCryptoPct,
      largestCryptoCoin: largestCryptoCoin,
      riskHhi: riskHhi,
      futRows: futRows,
      eqSeries: eqSeries,
      ddSeries: ddSeries,
      labels: labels,
      maxDrawdownPct: maxDrawdownPct,
      annualVolPct: annualVolPct,
      riskScore: riskScore,
      level: level,
      badgeCls: badgeCls,
      gaugeCol: gaugeCol,
      windowLbl: windowLbl,
      alerts: alerts
    };
  }

  function renderRiskModalHtml() {
    var rk = computeRiskAnalytics(STATE.riskScope, STATE.riskRange);
    var arcLen = 226.2;
    var arcDash = (Math.max(0, Math.min(100, rk.riskScore)) / 100) * arcLen;
    var concPctBar = Math.min(100, (rk.largestCryptoPct / 50) * 100);
    var volPctBar = Math.min(100, (rk.annualVolPct / 60) * 100);
    var ddPctBar = Math.min(100, (Math.abs(rk.maxDrawdownPct) / 25) * 100);
    var levPctBar = Math.min(100, (rk.leverageRatio / 2.0) * 100);

    var concSub = rk.cryptoShares.length
      ? (rk.largestCryptoCoin + ' · HHI ' + rk.riskHhi)
      : '100% USDT · HHI 0';

    // Gráfico SVG doble eje: Patrimonio (USD) & Drawdown %
    var cw = 700, ch = 238, padL = 56, padR = 46, padT = 18, padB = 30;
    var plotW = cw - padL - padR, plotH = ch - padT - padB;
    var nP = rk.eqSeries.length;
    var eqMin = nP ? Math.min.apply(null, rk.eqSeries) : 950;
    var eqMax = nP ? Math.max.apply(null, rk.eqSeries) : 1050;
    var eqPad = Math.max((eqMax - eqMin) * 0.14, eqMax * 0.008, 1);
    eqMin -= eqPad; eqMax += eqPad;
    var eqSpan = Math.max(eqMax - eqMin, 1);

    var ddMinData = nP ? Math.min(0, Math.min.apply(null, rk.ddSeries)) : 0;
    var ddMinAxis = Math.min(-5, Math.floor((ddMinData * 1.25) / 5) * 5);

    var fmtEqTick = function (v) { return '$' + Math.round(v).toLocaleString('en-US'); };
    var gridSvg = '';
    for (var gi = 0; gi <= 4; gi++) {
      var gy = padT + (gi / 4) * plotH;
      var eqTick = eqMax - (gi / 4) * eqSpan;
      var ddTick = (gi / 4) * ddMinAxis;
      gridSvg += '<line x1="' + padL + '" y1="' + gy.toFixed(1) + '" x2="' + (cw - padR) + '" y2="' + gy.toFixed(1) + '" stroke="rgba(199,210,227,0.09)" stroke-dasharray="3,4"></line>';
      gridSvg += '<text x="' + (padL - 8) + '" y="' + (gy + 3.5).toFixed(1) + '" fill="#94A3B8" font-size="9.5" text-anchor="end" font-family="JetBrains Mono,monospace">' + fmtEqTick(eqTick) + '</text>';
      gridSvg += '<text x="' + (cw - padR + 8) + '" y="' + (gy + 3.5).toFixed(1) + '" fill="#FDA4AF" font-size="9.5" text-anchor="start" font-family="JetBrains Mono,monospace">' + ddTick.toFixed(0) + '%</text>';
    }

    var eqPts = [], ddPts = [], hitsSvg = '';
    var slotW = nP > 1 ? (plotW / nP) : plotW;
    var xStep = Math.max(1, Math.floor(Math.max(1, nP) / 6));
    for (var i = 0; i < nP; i++) {
      var x = padL + (nP > 1 ? (i / (nP - 1)) * plotW : plotW / 2);
      var yEq = padT + ((eqMax - rk.eqSeries[i]) / eqSpan) * plotH;
      var ddClamped = Math.max(ddMinAxis, Math.min(0, rk.ddSeries[i]));
      var yDd = padT + (ddClamped / ddMinAxis) * plotH;
      eqPts.push(x.toFixed(1) + ',' + yEq.toFixed(1));
      ddPts.push(x.toFixed(1) + ',' + yDd.toFixed(1));
      if ((i % xStep === 0 && (nP - 1 - i) >= Math.max(4, Math.floor(xStep * 0.6))) || i === nP - 1) {
        gridSvg += '<text x="' + x.toFixed(1) + '" y="' + (ch - 8) + '" fill="#94A3B8" font-size="9.5" text-anchor="middle" font-family="JetBrains Mono,monospace">' + esc(rk.labels[i] || '') + '</text>';
      }
      hitsSvg += '<rect class="jbz-rk-hit" data-date="' + esc(rk.labels[i] || '') + '" data-eq="' + rk.eqSeries[i].toFixed(2) + '" data-dd="' + rk.ddSeries[i].toFixed(2) + '" x="' + Math.max(padL, x - slotW / 2).toFixed(1) + '" y="' + padT + '" width="' + Math.max(6, slotW).toFixed(1) + '" height="' + plotH + '" fill="transparent"></rect>';
    }

    var ddAreaSvg = ddPts.length >= 2
      ? '<polygon points="' + padL + ',' + padT + ' ' + ddPts.join(' ') + ' ' + (cw - padR) + ',' + padT + '" fill="url(#jbzRiskDdArea)"></polygon>' +
        '<polyline points="' + ddPts.join(' ') + '" fill="none" stroke="#FB7185" stroke-width="1.5" stroke-opacity="0.9"></polyline>'
      : '';
    var eqLineSvg = eqPts.length >= 2
      ? '<polyline points="' + eqPts.join(' ') + '" fill="none" stroke="#38BDF8" stroke-width="2.2" stroke-linejoin="round" stroke-linecap="round"></polyline>'
      : (eqPts.length === 1 ? '<circle cx="' + eqPts[0].split(',')[0] + '" cy="' + eqPts[0].split(',')[1] + '" r="4" fill="#38BDF8"></circle>' : '');

    var concRowsHtml = rk.sharesList.map(function (item) {
      return '<div class="jbz-risk-conc-row">' +
        '<div class="jbz-risk-conc-head">' +
          '<div class="jbz-coin-cell">' +
            coinIconHtml(item.coin, 22, item.color) +
            '<strong>' + esc(item.coin) + '</strong>' +
            (item.isCash ? '<span class="txt-muted" style="font-size:0.65rem;">Liquidez</span>' : '') +
          '</div>' +
          '<div><span class="txt-muted" style="margin-right:0.45rem;">' + fmtUsd(item.usd) + '</span><strong>' + item.pct.toFixed(1) + '%</strong></div>' +
        '</div>' +
        '<div class="jbz-bar-track"><div class="jbz-bar-fill" style="width:' + Math.min(100, item.pct).toFixed(1) + '%;background:' + esc(item.color) + ';"></div></div>' +
      '</div>';
    }).join('');

    var futTableRows = rk.futRows.map(function (r) {
      return '<tr class="jbz-risk-row-link" data-open-fut="' + esc(r.coin) + '" title="Abrir ' + esc(r.contract) + ' en Terminal Futuros">' +
        '<td><div class="jbz-coin-cell">' + coinIconHtml(r.coin, 20) + '<strong>' + esc(r.contract) + '</strong> <span class="jbz-pill-badge ' + (r.source === 'BOT C' ? '' : 'cyan') + '" style="margin-left:4px;">' + esc(r.source) + '</span></div></td>' +
        '<td class="' + (r.side === 'Long' ? 'txt-emerald' : 'txt-coral') + '" style="font-weight:800;">' + esc(r.side) + '</td>' +
        '<td class="r" style="color:#FFFFFF;font-weight:700;">' + fmtUsd(r.notional) + '</td>' +
        '<td class="r">' + Number(r.lev || 1).toFixed(2) + 'x</td>' +
        '<td class="r ' + (r.upnl >= 0 ? 'txt-emerald' : 'txt-coral') + '"><strong>' + fmtSignedUsd(r.upnl) + '</strong></td>' +
      '</tr>';
    }).join('');

    var alertsHtml = rk.alerts.map(function (al) {
      return '<div class="jbz-risk-alert ' + esc(al.cls) + '">' +
        '<div class="jbz-risk-alert-title"><span>' + esc(al.icon) + '</span><span>' + esc(al.title) + '</span></div>' +
        '<p>' + esc(al.desc) + '</p>' +
      '</div>';
    }).join('');

    return '' +
      '<div style="display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:0.6rem;margin-bottom:0.8rem;">' +
        '<div class="jbz-ctrl-pills">' +
          ['ALL', 'bot_a', 'bot_b', 'bot_c', 'bot_d'].map(function (sc) {
            return '<button type="button" class="jbz-ctrl-pill gold ' + (STATE.riskScope === sc ? 'active' : '') + '" data-rkscope="' + sc + '">' + (sc === 'ALL' ? 'Consolidada ($4k)' : sc.toUpperCase().replace('_', ' ')) + '</button>';
          }).join('') +
        '</div>' +
        '<div class="jbz-ctrl-pills">' +
          ['30D', '90D', 'ALL'].map(function (rg) {
            return '<button type="button" class="jbz-ctrl-pill ' + (STATE.riskRange === rg ? 'active' : '') + '" data-rkrange="' + rg + '">' + (rg === 'ALL' ? 'TODO' : rg) + '</button>';
          }).join('') +
        '</div>' +
      '</div>' +
      '<div class="jbz-risk-top-grid">' +
        '<div class="jbz-card gold-top jbz-risk-score-card">' +
          '<div class="jbz-card-label"><span>Score de Riesgo de Cartera</span><span class="jbz-pill-badge ' + esc(rk.badgeCls) + '">' + esc(rk.level) + '</span></div>' +
          '<div style="text-align:center;margin:0.35rem 0;">' +
            '<svg viewBox="0 0 180 108" width="194" height="114">' +
              '<path d="M 18 96 A 72 72 0 0 1 162 96" fill="none" stroke="rgba(199,210,227,0.14)" stroke-width="11" stroke-linecap="round"></path>' +
              '<path d="M 18 96 A 72 72 0 0 1 162 96" fill="none" stroke="' + esc(rk.gaugeCol) + '" stroke-width="11" stroke-linecap="round" stroke-dasharray="' + arcDash.toFixed(1) + ' ' + arcLen.toFixed(1) + '"></path>' +
              '<text x="90" y="88" text-anchor="middle" fill="#FFFFFF" font-family="JetBrains Mono,monospace" font-size="32" font-weight="800">' + rk.riskScore + '<tspan font-size="13" fill="#94A3B8">/100</tspan></text>' +
            '</svg>' +
          '</div>' +
        '</div>' +
        '<div class="jbz-card jbz-risk-metric-card">' +
          '<div class="jbz-card-label"><span>Concentración</span></div>' +
          '<div class="jbz-kpi-num">' + rk.largestCryptoPct.toFixed(1) + '%</div>' +
          '<div class="jbz-bar-track"><div class="jbz-bar-fill" style="width:' + concPctBar.toFixed(1) + '%;background:' + (rk.largestCryptoPct > 35 ? '#F59E0B' : '#38BDF8') + ';"></div></div>' +
          '<div class="jbz-risk-metric-sub">' + esc(concSub) + '</div>' +
        '</div>' +
        '<div class="jbz-card jbz-risk-metric-card">' +
          '<div class="jbz-card-label"><span>Volatilidad</span></div>' +
          '<div class="jbz-kpi-num">' + rk.annualVolPct.toFixed(1) + '%</div>' +
          '<div class="jbz-bar-track"><div class="jbz-bar-fill" style="width:' + volPctBar.toFixed(1) + '%;background:' + (rk.annualVolPct >= 25 ? '#F59E0B' : '#38BDF8') + ';"></div></div>' +
          '<div class="jbz-risk-metric-sub">Anualizada (' + esc(rk.windowLbl) + ')</div>' +
        '</div>' +
        '<div class="jbz-card jbz-risk-metric-card">' +
          '<div class="jbz-card-label"><span>Max Drawdown</span></div>' +
          '<div class="jbz-kpi-num" style="color:' + (Math.abs(rk.maxDrawdownPct) >= 10 ? '#FDA4AF' : '#FFFFFF') + ' !important;">' + rk.maxDrawdownPct.toFixed(2) + '%</div>' +
          '<div class="jbz-bar-track"><div class="jbz-bar-fill" style="width:' + ddPctBar.toFixed(1) + '%;background:' + (Math.abs(rk.maxDrawdownPct) >= 10 ? '#F43F5E' : '#D9C29A') + ';"></div></div>' +
          '<div class="jbz-risk-metric-sub">Ventana ' + esc(rk.windowLbl) + '</div>' +
        '</div>' +
        '<div class="jbz-card jbz-risk-metric-card">' +
          '<div class="jbz-card-label"><span>Exposición Apalancada</span></div>' +
          '<div class="jbz-kpi-num">' + rk.leverageRatio.toFixed(2) + 'x</div>' +
          '<div class="jbz-bar-track"><div class="jbz-bar-fill" style="width:' + levPctBar.toFixed(1) + '%;background:' + (rk.leverageRatio >= 1.0 ? '#F59E0B' : '#10B981') + ';"></div></div>' +
          '<div class="jbz-risk-metric-sub">' + fmtUsd(rk.futuresNotional) + ' nocional</div>' +
        '</div>' +
      '</div>' +
      '<div class="jbz-split-65-35">' +
        '<div class="jbz-card" id="jbzRiskChartCard">' +
          '<div style="display:flex;justify-content:space-between;align-items:center;gap:0.5rem;margin-bottom:0.45rem;">' +
            '<div style="font-size:0.95rem;font-weight:800;color:#FFFFFF;">Patrimonio &amp; Drawdown</div>' +
            '<span class="jbz-pill-badge cyan">' + fmtUsd(rk.totalEquity) + '</span>' +
          '</div>' +
          '<div class="jbz-chart-tooltip" id="jbzRiskTooltip"></div>' +
          '<svg viewBox="0 0 ' + cw + ' ' + ch + '" style="width:100%;height:auto;display:block;">' +
            '<defs><linearGradient id="jbzRiskDdArea" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="#F43F5E" stop-opacity="0.26"></stop><stop offset="100%" stop-color="#F43F5E" stop-opacity="0.04"></stop></linearGradient></defs>' +
            gridSvg + ddAreaSvg + eqLineSvg + hitsSvg +
          '</svg>' +
          '<div class="jbz-risk-legend">' +
            '<span><i class="jbz-dot-sw" style="background:#38BDF8;"></i>Patrimonio (USD)</span>' +
            '<span><i class="jbz-dot-sw" style="background:#FB7185;"></i>Drawdown %</span>' +
          '</div>' +
        '</div>' +
        '<div class="jbz-card">' +
          '<div style="margin-bottom:0.72rem;font-size:0.95rem;font-weight:800;color:#FFFFFF;">Concentración</div>' +
          (concRowsHtml || '<div class="txt-muted" style="font-size:0.78rem;">Sin activos en cartera.</div>') +
        '</div>' +
      '</div>' +
      '<div class="jbz-split-60-40">' +
        '<div class="jbz-card">' +
          '<div style="display:flex;justify-content:space-between;align-items:center;gap:0.5rem;margin-bottom:0.65rem;">' +
            '<div style="font-size:0.95rem;font-weight:800;color:#FFFFFF;">Exposición Apalancada</div>' +
            '<button type="button" class="jbz-link-pill" data-goto-tab="futures">Terminal Futuros ↗</button>' +
          '</div>' +
          '<div class="jbz-table-wrap">' +
            '<table class="jbz-table"><thead><tr><th>Contrato</th><th>Lado</th><th class="r">Nocional</th><th class="r">Apalancamiento</th><th class="r">P&amp;L No Realizado</th></tr></thead><tbody>' +
              (futTableRows || '<tr><td colspan="5" style="text-align:center;color:#94A3B8;">Sin posiciones abiertas.</td></tr>') +
            '</tbody></table>' +
          '</div>' +
        '</div>' +
        '<div class="jbz-card">' +
          '<div style="margin-bottom:0.65rem;font-size:0.95rem;font-weight:800;color:#FFFFFF;">⚠ Alertas de Riesgo</div>' +
          '<div class="jbz-risk-alert-list">' + alertsHtml + '</div>' +
        '</div>' +
      '</div>';
  }

  function isUserTyping() {
    var ae = document.activeElement;
    return !!(ae && (ae.tagName === 'INPUT' || ae.tagName === 'SELECT' || ae.tagName === 'TEXTAREA'));
  }

  function renderModalContent() {
    var root = document.getElementById('jbzIntelModalRoot');
    if (!root) return;
    var body = document.getElementById('jbzIntelModalBody');
    var tabsEl = document.getElementById('jbzIntelModalTabs');
    var titleEl = document.getElementById('jbzIntelModalTitle');
    var subEl = document.getElementById('jbzIntelModalSub');
    if (!body) return;

    root.classList.toggle('open', STATE.open);
    document.body.classList.toggle('jbz-modal-open', STATE.open);
    if (!STATE.open) return;
    STATE.lastModalRenderTs = Date.now();

    if (tabsEl) {
      tabsEl.innerHTML = MODAL_TABS.map(function (t) {
        return '<button type="button" class="jbz-modal-tab ' + (STATE.tab === t.id ? 'active' : '') + '" data-mtab="' + t.id + '">' + esc(t.label) + '</button>';
      }).join('');
      tabsEl.querySelectorAll('[data-mtab]').forEach(function (btn) {
        btn.addEventListener('click', function () {
          STATE.tab = btn.getAttribute('data-mtab');
          if (STATE.tab === 'spot') refreshSpotTerminalData(false);
          if (STATE.tab === 'futures') refreshFuturesTerminalData(false);
          if (STATE.tab === 'insights') refreshBotELiveSnapshot();
          renderModalContent();
        });
      });
    }

    var metaMap = {
      macro: ['Pulso Macro & AI Market Pulse', ''],
      portfolio: ['Rendimiento & Asignación de Cartera', ''],
      trending: ['Activos en Tendencia & Watchlist', ''],
      insights: ['Líderes 24h, AI Insights & Reglas del BOT E', ''],
      flow: ['Flujo Horario 24h & Grandes Bloques', ''],
      spot: ['Terminal Spot', ''],
      futures: ['Terminal Futuros Perpetuos', ''],
      risk: ['Resumen de Riesgo & Exposición', '']
    };
    var mm = metaMap[STATE.tab] || metaMap.macro;
    if (titleEl) titleEl.textContent = mm[0];
    if (subEl) subEl.textContent = mm[1];

    var scrollY = body.scrollTop;
    if (STATE.tab === 'macro') body.innerHTML = renderMacroModalHtml();
    else if (STATE.tab === 'portfolio') body.innerHTML = renderPortfolioModalHtml();
    else if (STATE.tab === 'trending') body.innerHTML = renderTrendingModalHtml();
    else if (STATE.tab === 'insights') body.innerHTML = renderInsightsModalHtml();
    else if (STATE.tab === 'flow') body.innerHTML = renderFlowModalHtml();
    else if (STATE.tab === 'spot') body.innerHTML = renderSpotModalHtml();
    else if (STATE.tab === 'futures') body.innerHTML = renderFuturesModalHtml();
    else if (STATE.tab === 'risk') body.innerHTML = renderRiskModalHtml();
    body.scrollTop = scrollY;

    bindDynamicBodyEvents(body);
  }

  function bindDynamicBodyEvents(body) {
    // Modal 1
    body.querySelectorAll('[data-toggle]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        var tg = btn.getAttribute('data-toggle');
        if (tg === 'mcap') STATE.showMcap = !STATE.showMcap;
        if (tg === 'vol') STATE.showVol = !STATE.showVol;
        renderModalContent();
      });
    });
    var mpTip = document.getElementById('jbzMpTooltip'), mpCard = document.getElementById('jbzMacroPerfCard');
    if (mpTip && mpCard) {
      body.querySelectorAll('.jbz-mp-hit').forEach(function (rect) {
        rect.addEventListener('mouseenter', function (ev) {
          mpTip.innerHTML = '<div class="txt-gold" style="font-weight:800;margin-bottom:2px;">' + esc(rect.getAttribute('data-date')) + '</div>' +
            '<div>Market cap: <strong>$' + Number(rect.getAttribute('data-mcap')).toFixed(2) + 'T</strong></div>' +
            '<div>Volumen: <strong class="txt-cyan">$' + Number(rect.getAttribute('data-vol')).toFixed(1) + 'B</strong></div>';
          var cr = mpCard.getBoundingClientRect();
          mpTip.style.left = Math.max(12, Math.min(cr.width - 170, ev.clientX - cr.left + 12)) + 'px';
          mpTip.style.top = Math.max(48, ev.clientY - cr.top - 58) + 'px';
          mpTip.style.display = 'block';
        });
        rect.addEventListener('mouseleave', function () { mpTip.style.display = 'none'; });
      });
    }

    // Modal 2
    body.querySelectorAll('[data-pfscope]').forEach(function (btn) {
      btn.addEventListener('click', function () { STATE.portfolioScope = btn.getAttribute('data-pfscope'); renderModalContent(); });
    });
    body.querySelectorAll('[data-pfmode]').forEach(function (btn) {
      btn.addEventListener('click', function () { STATE.portfolioChartMode = btn.getAttribute('data-pfmode'); renderModalContent(); });
    });
    body.querySelectorAll('[data-pfrange]').forEach(function (btn) {
      btn.addEventListener('click', function () { STATE.portfolioRange = btn.getAttribute('data-pfrange'); renderModalContent(); });
    });
    body.querySelectorAll('[data-pfbotrow]').forEach(function (row) {
      row.addEventListener('click', function () {
        var bk = row.getAttribute('data-pfbotrow');
        STATE.portfolioScope = (STATE.portfolioScope === bk) ? 'ALL' : bk;
        renderModalContent();
      });
    });
    var pfTip = document.getElementById('jbzPfTooltip');
    var pfCard = document.getElementById('jbzPfChartCard');
    var pfCross = document.getElementById('jbzPfCrosshair');
    var pfDot = document.getElementById('jbzPfHoverDot');
    if (pfTip && pfCard) {
      body.querySelectorAll('.jbz-pf-hit').forEach(function (rect) {
        rect.addEventListener('mouseenter', function (ev) {
          var cx = rect.getAttribute('data-cx');
          if (pfCross && cx) {
            pfCross.setAttribute('x1', cx);
            pfCross.setAttribute('x2', cx);
            pfCross.style.display = 'block';
          }
          if (rect.getAttribute('data-mode') === 'bots') {
            if (pfDot) pfDot.style.display = 'none';
            var fmtR = function (v) { var n = Number(v || 0); return '<strong style="color:' + (n >= 0 ? '#6EE7B7' : '#FDA4AF') + ';">' + (n >= 0 ? '+' : '') + n.toFixed(2) + '%</strong>'; };
            pfTip.innerHTML = '<div class="txt-gold" style="font-weight:800;margin-bottom:2px;">' + esc(rect.getAttribute('data-date')) + '</div>' +
              '<div><span style="color:#38BDF8;">●</span> BOT A: ' + fmtR(rect.getAttribute('data-ba')) + '</div>' +
              '<div><span style="color:#D9C29A;">●</span> BOT B: ' + fmtR(rect.getAttribute('data-bb')) + '</div>' +
              '<div><span style="color:#10B981;">●</span> BOT C: ' + fmtR(rect.getAttribute('data-bc')) + '</div>' +
              '<div><span style="color:#A78BFA;">●</span> BOT D: ' + fmtR(rect.getAttribute('data-bd')) + '</div>';
          } else {
            var cy = rect.getAttribute('data-cy');
            if (pfDot && cx && cy) {
              pfDot.setAttribute('cx', cx);
              pfDot.setAttribute('cy', cy);
              pfDot.style.display = 'block';
            }
            var eqV = Number(rect.getAttribute('data-eq') || 0);
            var pnlV = Number(rect.getAttribute('data-pnl') || 0);
            var retV = Number(rect.getAttribute('data-ret') || 0);
            var delV = Number(rect.getAttribute('data-delta') || 0);
            pfTip.innerHTML = '<div class="txt-gold" style="font-weight:800;margin-bottom:2px;">' + esc(rect.getAttribute('data-date')) + '</div>' +
              '<div>Patrimonio: <strong style="color:#FFFFFF;">' + fmtUsd(eqV) + '</strong></div>' +
              '<div>P&amp;L Acum.: <strong style="color:' + (pnlV >= 0 ? '#6EE7B7' : '#FDA4AF') + ';">' + fmtSignedUsd(pnlV) + ' (' + (retV >= 0 ? '+' : '') + retV.toFixed(2) + '%)</strong></div>' +
              '<div>Var. período: <strong style="color:' + (delV >= 0 ? '#6EE7B7' : '#FDA4AF') + ';">' + fmtSignedUsd(delV) + '</strong></div>';
          }
          var wr = pfCard.querySelector('.jbz-pf-chart-wrap');
          var baseRect = (wr || pfCard).getBoundingClientRect();
          pfTip.style.display = 'block';
          var tipW = pfTip.offsetWidth || 180;
          var tipH = pfTip.offsetHeight || 72;
          var leftPx = ev.clientX - baseRect.left + 14;
          if (leftPx + tipW > baseRect.width - 6) leftPx = ev.clientX - baseRect.left - tipW - 14;
          pfTip.style.left = Math.max(8, Math.min(baseRect.width - tipW - 6, leftPx)) + 'px';
          pfTip.style.top = Math.max(6, Math.min(baseRect.height - tipH - 6, ev.clientY - baseRect.top - tipH / 2)) + 'px';
        });
        rect.addEventListener('mouseleave', function () {
          pfTip.style.display = 'none';
          if (pfCross) pfCross.style.display = 'none';
          if (pfDot) pfDot.style.display = 'none';
        });
      });
    }

    // Modal 3
    var srch = document.getElementById('jbzTrendSearch');
    if (srch) {
      srch.addEventListener('input', function () {
        STATE.searchQuery = srch.value;
        var pos = srch.selectionStart;
        renderModalContent();
        var s2 = document.getElementById('jbzTrendSearch');
        if (s2) { s2.focus(); try { s2.setSelectionRange(pos, pos); } catch (e) {} }
      });
    }
    body.querySelectorAll('[data-star]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        var sym = btn.getAttribute('data-star');
        var ix = STATE.watchlist.indexOf(sym);
        if (ix >= 0) STATE.watchlist.splice(ix, 1); else STATE.watchlist.push(sym);
        saveJson(WATCHLIST_KEY, STATE.watchlist);
        renderDockSummary();
        renderModalContent();
      });
    });
    var btnAddW = document.getElementById('jbzToggleAddWatch');
    if (btnAddW) btnAddW.addEventListener('click', function () { STATE.showAddWatch = !STATE.showAddWatch; renderModalContent(); });
    var selAdd = document.getElementById('jbzAddWatchSelect');
    if (selAdd) selAdd.addEventListener('change', function () {
      var val = selAdd.value;
      if (val && STATE.watchlist.indexOf(val) < 0) { STATE.watchlist.push(val); saveJson(WATCHLIST_KEY, STATE.watchlist); }
      STATE.showAddWatch = false;
      renderDockSummary();
      renderModalContent();
    });
    body.querySelectorAll('[data-analyze]').forEach(function (btn) {
      btn.addEventListener('click', function () { openPair(btn.getAttribute('data-analyze'), 'spot'); });
    });

    // Modal 4
    body.querySelectorAll('[data-insight]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        var id = btn.getAttribute('data-insight');
        STATE.expandedInsightId = (STATE.expandedInsightId === id) ? null : id;
        renderModalContent();
      });
    });
    body.querySelectorAll('[data-m4view]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        STATE.m4View = btn.getAttribute('data-m4view');
        renderModalContent();
      });
    });
    body.querySelectorAll('[data-betab]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        STATE.botETab = btn.getAttribute('data-betab');
        renderModalContent();
      });
    });

    // Shared Candle hover OHLCV
    body.querySelectorAll('.jbz-candle-hit').forEach(function (hit) {
      hit.addEventListener('mouseenter', function () {
        var el = document.getElementById(hit.getAttribute('data-scope') === 'fut' ? 'jbzFutOhlc' : 'jbzSpotOhlc');
        if (!el) return;
        var cls = hit.getAttribute('data-up') === '1' ? 'txt-emerald' : 'txt-coral';
        el.innerHTML = '<span class="txt-muted">' + esc(hit.getAttribute('data-t')) + '</span> &nbsp;O <strong style="color:#FFF;">' + esc(hit.getAttribute('data-o')) + '</strong> &nbsp;H <strong style="color:#FFF;">' + esc(hit.getAttribute('data-h')) + '</strong> &nbsp;L <strong style="color:#FFF;">' + esc(hit.getAttribute('data-l')) + '</strong> &nbsp;C <strong class="' + cls + '">' + esc(hit.getAttribute('data-c')) + '</strong> &nbsp;Vol <strong class="txt-gold">' + esc(hit.getAttribute('data-v')) + '</strong>';
      });
    });

    // Modal 6 (Spot Terminal — solo visualización)
    var spSel = document.getElementById('jbzSpotCoinSel');
    if (spSel) spSel.addEventListener('change', function () { openPair(spSel.value, 'spot'); });
    body.querySelectorAll('[data-spcoin]').forEach(function (el) {
      el.addEventListener('click', function () { openPair(el.getAttribute('data-spcoin'), 'spot'); });
    });
    body.querySelectorAll('[data-sptf]').forEach(function (btn) {
      btn.addEventListener('click', function () { STATE.spot.tf = btn.getAttribute('data-sptf'); refreshSpotTerminalData(true); renderModalContent(); });
    });
    body.querySelectorAll('[data-spind]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        var k = btn.getAttribute('data-spind');
        if (k === 'ma20') STATE.spot.showMa20 = !STATE.spot.showMa20;
        if (k === 'ema50') STATE.spot.showEma50 = !STATE.spot.showEma50;
        if (k === 'vol') STATE.spot.showVol = !STATE.spot.showVol;
        renderModalContent();
      });
    });
    body.querySelectorAll('[data-spob]').forEach(function (btn) {
      btn.addEventListener('click', function () { STATE.spot.obMode = btn.getAttribute('data-spob'); renderModalContent(); });
    });
    body.querySelectorAll('[data-spbt]').forEach(function (btn) {
      btn.addEventListener('click', function () { STATE.spot.bottomTab = btn.getAttribute('data-spbt'); renderModalContent(); });
    });

    // Modal 7 (Futures Terminal — solo visualización)
    var ftSel = document.getElementById('jbzFutCoinSel');
    if (ftSel) ftSel.addEventListener('change', function () { openPair(ftSel.value, 'futures'); });
    body.querySelectorAll('[data-fttf]').forEach(function (btn) {
      btn.addEventListener('click', function () { STATE.fut.tf = btn.getAttribute('data-fttf'); refreshFuturesTerminalData(true); renderModalContent(); });
    });
    body.querySelectorAll('[data-ftind]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        var k = btn.getAttribute('data-ftind');
        if (k === 'ma20') STATE.fut.showMa20 = !STATE.fut.showMa20;
        if (k === 'ema50') STATE.fut.showEma50 = !STATE.fut.showEma50;
        if (k === 'vol') STATE.fut.showVol = !STATE.fut.showVol;
        renderModalContent();
      });
    });
    body.querySelectorAll('[data-ftbt]').forEach(function (btn) {
      btn.addEventListener('click', function () { STATE.fut.bottomTab = btn.getAttribute('data-ftbt'); renderModalContent(); });
    });

    // Modal 8 (Risk Overview)
    body.querySelectorAll('[data-rkscope]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        STATE.riskScope = btn.getAttribute('data-rkscope');
        renderModalContent();
      });
    });
    body.querySelectorAll('[data-rkrange]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        STATE.riskRange = btn.getAttribute('data-rkrange');
        renderModalContent();
      });
    });
    var rkTip = document.getElementById('jbzRiskTooltip'), rkCard = document.getElementById('jbzRiskChartCard');
    if (rkTip && rkCard) {
      body.querySelectorAll('.jbz-rk-hit').forEach(function (rect) {
        rect.addEventListener('mouseenter', function (ev) {
          rkTip.innerHTML = '<div class="txt-gold" style="font-weight:800;margin-bottom:2px;">' + esc(rect.getAttribute('data-date')) + '</div>' +
            '<div>Patrimonio: <strong class="txt-cyan">' + fmtUsd(Number(rect.getAttribute('data-eq'))) + '</strong></div>' +
            '<div>Drawdown: <strong class="txt-coral">' + Number(rect.getAttribute('data-dd')).toFixed(2) + '%</strong></div>';
          var cr = rkCard.getBoundingClientRect();
          rkTip.style.left = Math.max(12, Math.min(cr.width - 175, ev.clientX - cr.left + 12)) + 'px';
          rkTip.style.top = Math.max(46, ev.clientY - cr.top - 58) + 'px';
          rkTip.style.display = 'block';
        });
        rect.addEventListener('mouseleave', function () { rkTip.style.display = 'none'; });
      });
    }
    body.querySelectorAll('[data-goto-tab]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        var target = btn.getAttribute('data-goto-tab');
        if (target === 'futures') refreshFuturesTerminalData(false);
        if (target === 'spot') refreshSpotTerminalData(false);
        STATE.tab = target;
        renderModalContent();
      });
    });
    body.querySelectorAll('[data-open-fut]').forEach(function (row) {
      row.addEventListener('click', function () {
        openPair(row.getAttribute('data-open-fut'), 'futures');
      });
    });
  }

  function startTerminalLoop() {
    if (_termTimer) clearInterval(_termTimer);
    _termTimer = setInterval(function () {
      if (!STATE.open || document.hidden) return;
      if (STATE.tab === 'spot') refreshSpotTerminalData(true);
      if (STATE.tab === 'futures') refreshFuturesTerminalData(true);
      if (STATE.tab === 'insights') refreshBotELiveSnapshot();
    }, 8000);
    if (_countdownTimer) clearInterval(_countdownTimer);
    _countdownTimer = setInterval(function () {
      if (!STATE.open || STATE.tab !== 'futures') return;
      var el = document.getElementById('jbzFutCountdown');
      if (el) el.textContent = formatCountdown(STATE.fut.nextFundingTs);
    }, 1000);
  }

  function openModal(tabId) {
    STATE.tab = tabId || 'macro';
    STATE.open = true;
    document.body.style.overflow = 'hidden';
    if (STATE.tab === 'spot') refreshSpotTerminalData(false);
    if (STATE.tab === 'futures') refreshFuturesTerminalData(false);
    if (STATE.tab === 'insights') refreshBotELiveSnapshot();
    renderModalContent();
    startTerminalLoop();
  }

  function openPair(coin, targetTab) {
    var sym = String(coin || 'BTC').toUpperCase();
    if (TERMINAL_COINS.indexOf(sym) < 0) sym = 'BTC';
    if (targetTab === 'futures') {
      STATE.fut.coin = sym;
      openModal('futures');
    } else {
      STATE.spot.coin = sym;
      openModal('spot');
    }
  }

  function closeModal() {
    STATE.open = false;
    document.body.style.overflow = '';
    document.body.classList.remove('jbz-modal-open');
    var root = document.getElementById('jbzIntelModalRoot');
    if (root) root.classList.remove('open');
    if (_termTimer) { clearInterval(_termTimer); _termTimer = null; }
    if (_countdownTimer) { clearInterval(_countdownTimer); _countdownTimer = null; }
  }

  function initBindings() {
    document.querySelectorAll('[data-open-modal]').forEach(function (btn) {
      btn.addEventListener('click', function () { openModal(btn.getAttribute('data-open-modal')); });
    });
    var fab = document.getElementById('jbzIntelFab');
    if (fab) fab.addEventListener('click', function () { openModal(STATE.tab || 'macro'); });
    var badgeE = document.getElementById('jbzDockStandbyBadge');
    if (badgeE) badgeE.addEventListener('click', function () { STATE.m4View = 'bote'; openModal('insights'); });
    var closeBtn = document.getElementById('jbzIntelModalClose');
    if (closeBtn) closeBtn.addEventListener('click', closeModal);
    var root = document.getElementById('jbzIntelModalRoot');
    if (root) {
      root.addEventListener('click', function (ev) { if (ev.target === root) closeModal(); });
      root.addEventListener('error', function (ev) {
        var img = ev.target;
        if (!img || img.tagName !== 'IMG') return;
        var wrap = img.closest ? img.closest('.jbz-coin-ico') : null;
        if (!wrap) return;
        if (!img.getAttribute('data-fb-tried')) {
          img.setAttribute('data-fb-tried', '1');
          var sym = wrap.getAttribute('data-fb-sym') || '';
          if (sym) {
            img.src = 'https://static.okx.com/cdn/oksupport/asset/currency/icon/' + encodeURIComponent(sym) + '.png';
            return;
          }
        }
        wrap.classList.remove('has-img');
        wrap.style.background = wrap.getAttribute('data-fb-col') || '#B8955A';
        wrap.textContent = wrap.getAttribute('data-fb-txt') || '?';
      }, true);
    }
    document.addEventListener('keydown', function (ev) { if (ev.key === 'Escape' && STATE.open) closeModal(); });
  }

  var _miStaticTried = false;

  window.JBZIntelModals = {
    open: openModal,
    openPair: openPair,
    close: closeModal,
    isOpen: function () { return !!STATE.open; },
    update: function (suiteObj, bookObj) {
      if (suiteObj) {
        if (!suiteObj.market_intel && STATE.suite && STATE.suite.market_intel) {
          suiteObj.market_intel = STATE.suite.market_intel;
        }
        STATE.suite = suiteObj;
        if (!STATE.suite.market_intel && !_miStaticTried) {
          _miStaticTried = true;
          fetch('market_intel.json?v=' + Date.now(), { cache: 'no-store' })
            .then(function (r) { return r.ok ? r.json() : null; })
            .then(function (miData) {
              if (miData && miData.macro_overview && STATE.suite && !STATE.suite.market_intel) {
                STATE.suite.market_intel = miData;
                renderDockSummary();
                if (STATE.open && !isUserTyping()) renderModalContent();
              }
            })
            .catch(function () {});
        }
      }
      if (bookObj) STATE.book = bookObj;
      if (!_botEBootFetched) {
        _botEBootFetched = true;
        refreshBotELiveSnapshot();
      }
      renderDockSummary();
      if (STATE.open && !isUserTyping() && (Date.now() - STATE.lastModalRenderTs) >= 3500 && STATE.tab !== 'spot' && STATE.tab !== 'futures') {
        renderModalContent();
      }
    }
  };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', initBindings);
  else initBindings();
})();
