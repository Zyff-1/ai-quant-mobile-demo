(() => {
  "use strict";

  const API = "https://api.gateio.ws/api/v4";
  const $ = (id) => document.getElementById(id);
  const fmt = (n, d = 2) =>
    Number.isFinite(Number(n))
      ? Number(n).toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d })
      : "--";
  const money = (n) => `${n < 0 ? "-" : ""}$${fmt(Math.abs(n))}`;
  const pct = (n, d = 2) => `${n >= 0 ? "+" : ""}${fmt(n, d)}%`;

  const SYMBOLS = [
    "BTC_USDT", "ETH_USDT", "SOL_USDT", "XRP_USDT", "DOGE_USDT", "BNB_USDT",
    "ADA_USDT", "LINK_USDT", "LTC_USDT", "BCH_USDT", "DOT_USDT", "AVAX_USDT", "TRX_USDT"
  ];

  const state = {
    symbol: "BTC_USDT",
    interval: "5m",
    ticker: null,
    tickers: {},
    candles: [],
    book: null,
    side: "long",
    tab: "market",
    bot: false,
    botTimer: null,
    lastBotCandle: null,
    allocations: {},
    account: { initial: 10000, realized: 0, positions: [], history: [], fundingPaid: 0 },
    // 成本模型
    fee: 0.0005,          // 单边 taker 0.05%
    slippage: 0.0002,     // 0.02%
    feeGuardMult: 1.5,    // 放宽：ATR 覆盖 1.5 倍往返费即可（模拟盘优先出单）
    // 策略：默认全部开启，机器人自己决策，用户无需勾选
    activeStrategies: { ema_rsi: true, funding_fade: true, momentum: true, trend: true },
    strategy: "auto",
    // 锁定收益参数
    trailPct: 1.2,
    tier1Pct: 1.5,
    tier1Close: 0.5,
    tier2Pct: 3.0,
    lastFundingCheck: 0,
    lastTradeTs: 0,       // 开仓冷却，避免同一根 K 线反复开
    autoStarted: false,
    noTradeReason: "等待行情加载…"
  };

  const SETTINGS_KEY = "quantDeskSettingsV31";
  const defaults = {
    marginInput: "100",
    leverageInput: "3",
    tpInput: "3",
    slInput: "1.5",
    manualMargin: "100",
    manualLeverage: "3",
    trailInput: "1.2",
    tier1Input: "1.5",
    feeGuardInput: "1.5"
  };

  // ---------- 持久化 ----------
  const loadSettings = () => {
    try {
      const s = JSON.parse(localStorage.getItem(SETTINGS_KEY) || "{}");
      if (SYMBOLS.includes(s.symbol)) state.symbol = s.symbol;
      if (["1m", "5m", "15m", "1h", "4h"].includes(s.interval)) state.interval = s.interval;
      if (["market", "strategy", "backtest", "trading"].includes(s.tab)) state.tab = s.tab;
      if (["long", "short"].includes(s.side)) state.side = s.side;
      if (s.allocations && typeof s.allocations === "object") state.allocations = s.allocations;
      if (s.activeStrategies) state.activeStrategies = { ...state.activeStrategies, ...s.activeStrategies };
      Object.entries(defaults).forEach(([k, v]) => {
        if ($(k) && s[k] != null) $(k).value = s[k];
      });
      if (s.trailPct != null) state.trailPct = Number(s.trailPct) || 1.2;
      if (s.tier1Pct != null) state.tier1Pct = Number(s.tier1Pct) || 1.5;
      if (s.feeGuardMult != null) state.feeGuardMult = Number(s.feeGuardMult) || 3;
    } catch (e) {}
  };

  const saveSettings = () => {
    try {
      const s = {
        symbol: state.symbol,
        interval: state.interval,
        tab: state.tab,
        side: state.side,
        allocations: state.allocations,
        activeStrategies: state.activeStrategies,
        trailPct: state.trailPct,
        tier1Pct: state.tier1Pct,
        feeGuardMult: state.feeGuardMult
      };
      Object.keys(defaults).forEach((k) => {
        if ($(k)) s[k] = $(k).value;
      });
      localStorage.setItem(SETTINGS_KEY, JSON.stringify(s));
    } catch (e) {}
  };

  const loadAccount = () => {
    try {
      const saved = JSON.parse(localStorage.getItem("quantDeskAccountV30"));
      if (saved && saved.initial && Array.isArray(saved.positions) && Array.isArray(saved.history)) {
        state.account = { fundingPaid: 0, ...saved };
      }
    } catch (e) {}
  };

  const saveAccount = () => {
    try {
      localStorage.setItem("quantDeskAccountV30", JSON.stringify(state.account));
    } catch (e) {}
  };

  const num = (id, fallback) => {
    const v = Number($(id)?.value);
    return Number.isFinite(v) && v > 0 ? v : fallback;
  };

  const allocationFor = (symbol = state.symbol) =>
    Math.max(0, Number(state.allocations[symbol] ?? 2000) || 0);

  // ---------- UI 注入（移动端友好） ----------
  function ensureSettingsUI() {
    const panel = document.querySelector(".order-panel");
    if (panel && !$("symbolAllocation")) {
      const wrap = document.createElement("label");
      wrap.className = "field-label allocation-field";
      wrap.innerHTML =
        '本币种资金分配上限<input id="symbolAllocation" type="number" min="0" max="10000000" step="50"><small class="allocation-hint">该额度限制此合约所有持仓占用的保证金</small>';
      const tabs = panel.querySelector(".side-tabs");
      tabs?.after(wrap);
    }

    // 策略面板增加锁定收益与费用门槛
    const stratPanel = document.querySelector(".strategy-panel .strategy-controls");
    if (stratPanel && !$("trailInput")) {
      const extra = document.createElement("div");
      extra.className = "strategy-controls extra-risk";
      extra.innerHTML = `
        <label>移动止损 <div class="input-wrap"><input id="trailInput" type="number" min="0.3" max="10" step="0.1" value="${state.trailPct}"> <span>%</span></div></label>
        <label>阶梯止盈1 <div class="input-wrap"><input id="tier1Input" type="number" min="0.5" max="20" step="0.1" value="${state.tier1Pct}"> <span>%</span></div></label>
        <label>费用门槛 <div class="input-wrap"><input id="feeGuardInput" type="number" min="1" max="10" step="0.5" value="${state.feeGuardMult}"> <span>x</span></div></label>
        <label>策略组合 <div class="strat-toggles" id="stratToggles"></div></label>
      `;
      stratPanel.parentNode.insertBefore(extra, stratPanel.nextSibling);

      // 策略开关（默认全开，机器人自己综合决策；仍可手动关）
      const toggles = $("stratToggles");
      if (toggles) {
        toggles.innerHTML = `
          <label class="chk"><input type="checkbox" data-strat="trend" ${state.activeStrategies.trend !== false ? "checked" : ""}> 趋势</label>
          <label class="chk"><input type="checkbox" data-strat="ema_rsi" ${state.activeStrategies.ema_rsi ? "checked" : ""}> EMA交叉</label>
          <label class="chk"><input type="checkbox" data-strat="funding_fade" ${state.activeStrategies.funding_fade ? "checked" : ""}> 资金费率</label>
          <label class="chk"><input type="checkbox" data-strat="momentum" ${state.activeStrategies.momentum ? "checked" : ""}> 动量</label>
        `;
        toggles.querySelectorAll("input").forEach((inp) => {
          inp.addEventListener("change", () => {
            state.activeStrategies[inp.dataset.strat] = inp.checked;
            saveSettings();
            renderStrategyDiagnostics();
            if (state.bot) evaluateBot();
          });
        });
      }

      ["trailInput", "tier1Input", "feeGuardInput"].forEach((id) => {
        $(id)?.addEventListener("change", () => {
          state.trailPct = num("trailInput", 1.2);
          state.tier1Pct = num("tier1Input", 1.5);
          state.feeGuardMult = num("feeGuardInput", 3);
          saveSettings();
        });
      });
    }

    if (!document.getElementById("v30-style")) {
      const st = document.createElement("style");
      st.id = "v30-style";
      st.textContent = `
        .allocation-field input,.extra-risk input{background:var(--panel2);border:1px solid var(--line);border-radius:6px;color:var(--text);padding:9px;outline:0}
        .allocation-hint{font-size:10px;color:var(--muted)}
        .extra-risk{display:grid;grid-template-columns:repeat(2,1fr);gap:9px;margin:10px 0}
        .strat-toggles{display:flex;flex-wrap:wrap;gap:8px;padding:6px 0}
        .strat-toggles .chk{display:flex;align-items:center;gap:4px;font-size:11px;color:var(--text);background:var(--panel2);padding:6px 10px;border-radius:6px;border:1px solid var(--line)}
        .strat-toggles input{accent-color:var(--yellow)}
        .ai-panel{margin-top:10px;padding:12px;background:var(--panel2);border-radius:8px;border:1px solid var(--line);font-size:12px;line-height:1.55;color:var(--muted)}
        .ai-panel strong{color:var(--text)}
        .ai-panel .tag{display:inline-block;padding:2px 7px;border-radius:4px;font-size:10px;margin-right:4px}
        .tag-long{background:#123c35;color:var(--green)}
        .tag-short{background:#45252d;color:var(--red)}
        .tag-hold{background:#263447;color:var(--muted)}
        .cost-row{display:flex;justify-content:space-between;font-size:11px;color:var(--muted);margin:4px 0}
        .cost-row b{color:var(--text)}
        @media(max-width:620px){
          body{padding-bottom:calc(76px + env(safe-area-inset-bottom))}
          .feature-tabs{position:fixed;z-index:1000;left:0;right:0;bottom:0;margin:0;padding:8px 9px calc(8px + env(safe-area-inset-bottom));background:rgba(11,18,32,.97);border-top:1px solid var(--line);border-bottom:0;backdrop-filter:blur(14px);gap:6px}
          .feature-tab{min-width:0;padding:11px 5px;font-size:11px}
          .extra-risk{grid-template-columns:1fr 1fr}
        }
      `;
      document.head.appendChild(st);
    }

    if ($("symbolAllocation")) {
      $("symbolAllocation").value = allocationFor();
      $("symbolAllocation").onchange = () => {
        state.allocations[state.symbol] = Math.max(0, Number($("symbolAllocation").value) || 0);
        saveSettings();
        renderAccount();
      };
    }

    // AI 诊断区域
    const stratActions = document.querySelector(".strategy-actions");
    if (stratActions && !$("aiDiagnose")) {
      const box = document.createElement("div");
      box.id = "aiDiagnose";
      box.className = "ai-panel";
      box.innerHTML = "<strong>AI 自主决策</strong> · 行情就绪后自动启动，无需手动选策略";
      stratActions.parentNode.appendChild(box);
    }
    // 改写策略说明
    const desc = document.querySelector(".strategy-description");
    if (desc) {
      desc.textContent =
        "机器人自动综合：趋势跟随、EMA 交叉、资金费率、动量。多数同向则开仓；持仓后自动阶梯止盈 + 移动止损。页面打开后自动运行，无需你点选。";
    }
  }

  // ---------- API ----------
  async function api(path) {
    const r = await fetch(API + path, { headers: { Accept: "application/json" }, cache: "no-store" });
    if (!r.ok) throw new Error(`Gate API ${r.status}`);
    return r.json();
  }

  function setConnection(ok, msg) {
    $("connectionText").textContent = msg;
    $("connectionText").style.color = ok ? "#16c784" : "#ea5455";
  }

  async function refreshTicker() {
    const rows = await api(`/futures/usdt/tickers?contract=${state.symbol}`);
    const t = Array.isArray(rows) ? rows[0] : null;
    if (!t) throw new Error("未取得合约行情");
    state.ticker = t;
    state.tickers[state.symbol] = t;
    renderTicker();
    renderAccount();
    renderPositions();
  }

  async function refreshPositionTickers() {
    const symbols = [...new Set(state.account.positions.map((p) => p.symbol).filter((s) => s !== state.symbol))];
    await Promise.all(
      symbols.map(async (symbol) => {
        try {
          const rows = await api(`/futures/usdt/tickers?contract=${symbol}`);
          if (rows?.[0]) state.tickers[symbol] = rows[0];
        } catch (e) {
          console.warn("持仓行情更新失败", symbol, e);
        }
      })
    );
    renderAccount();
    renderPositions();
    checkRisk();
  }

  async function refreshCandles() {
    const rows = await api(`/futures/usdt/candlesticks?contract=${state.symbol}&interval=${state.interval}&limit=500`);
    state.candles = (rows || [])
      .map((x) => ({
        t: Number(x.t),
        o: Number(x.o),
        h: Number(x.h),
        l: Number(x.l),
        c: Number(x.c),
        v: Number(x.v || 0)
      }))
      .filter((x) => x.t && x.c > 0)
      .sort((a, b) => a.t - b.t);
    if (!chart) await initInteractiveChart();
    drawChart();
    renderStrategyDiagnostics();
    renderAIDiagnose();
  }

  async function refreshBook() {
    const b = await api(`/futures/usdt/order_book?contract=${state.symbol}&limit=8`);
    state.book = b;
    renderBook();
  }

  async function refreshAll() {
    try {
      await Promise.all([refreshTicker(), refreshCandles(), refreshBook()]);
      await refreshPositionTickers();
      applyFundingAccrual();
      setConnection(true, "Gate 行情已连接");
      $("chartMessage").style.display = state.candles.length ? "none" : "grid";
      tryAutoStart();
      if (state.bot) evaluateBot();
    } catch (e) {
      setConnection(false, "行情连接失败");
      $("chartMessage").textContent = "行情加载失败，请稍后刷新";
      $("chartMessage").style.display = "grid";
      console.error(e);
    }
  }

  // ---------- 资金费率累计（模拟） ----------
  function applyFundingAccrual() {
    const now = Date.now();
    // 约每 8 小时结算一次；这里用时间差近似累计
    if (now - state.lastFundingCheck < 60_000) return; // 每分钟最多算一次
    state.lastFundingCheck = now;

    state.account.positions.forEach((p) => {
      const t = state.tickers[p.symbol] || (p.symbol === state.symbol ? state.ticker : null);
      if (!t) return;
      const rate = Number(t.funding_rate) || 0; // 每 8h 的费率
      // 简化：按持仓时间比例分摊（真实应按结算时刻）
      if (!p.lastFundingTs) p.lastFundingTs = p.openTime || now;
      const hours = (now - p.lastFundingTs) / 3_600_000;
      if (hours < 0.1) return;
      const periods = hours / 8;
      const notional = p.entry * p.qty;
      // 多头付正费率，空头收正费率
      const payment = notional * rate * periods * (p.side === "long" ? -1 : 1);
      if (Math.abs(payment) > 0.0001) {
        p.fundingAccrued = (p.fundingAccrued || 0) + payment;
        state.account.fundingPaid = (state.account.fundingPaid || 0) + payment;
        p.lastFundingTs = now;
      }
    });
    saveAccount();
  }

  // ---------- 渲染行情 ----------
  function renderTicker() {
    const t = state.ticker;
    if (!t) return;
    const last = Number(t.last);
    const change = Number(t.change_percentage);
    $("symbolName").textContent = state.symbol;
    $("lastPrice").textContent = fmt(last, last > 100 ? 2 : 4);
    $("change24").textContent = `${change >= 0 ? "+" : ""}${fmt(change, 2)}%`;
    $("change24").className = `change ${change >= 0 ? "positive" : "negative"}`;
    $("markPrice").textContent = fmt(t.mark_price, last > 100 ? 2 : 4);
    $("indexPrice").textContent = fmt(t.index_price, last > 100 ? 2 : 4);
    const fr = Number(t.funding_rate) * 100;
    $("fundingRate").textContent = `${fmt(fr, 4)}%`;
    $("fundingRate").className = fr > 0.01 ? "negative" : fr < -0.01 ? "positive" : "";
    $("volume24").textContent = compact(Number(t.volume_24h_quote || t.volume_24h || 0));
    $("depthMid").textContent = fmt(last, last > 100 ? 2 : 4);
  }

  function compact(n) {
    if (!Number.isFinite(n)) return "--";
    if (n >= 1e9) return (n / 1e9).toFixed(2) + "B";
    if (n >= 1e6) return (n / 1e6).toFixed(2) + "M";
    if (n >= 1e3) return (n / 1e3).toFixed(2) + "K";
    return fmt(n);
  }

  function renderBook() {
    const b = state.book;
    if (!b) return;
    const asks = (b.asks || []).slice(0, 8).reverse();
    const bids = (b.bids || []).slice(0, 8);
    const max = Math.max(1, ...asks.map((x) => Number(x.s)), ...bids.map((x) => Number(x.s)));
    $("asks").innerHTML = asks.map((x) => depthRow(x, max, "ask")).join("");
    $("bids").innerHTML = bids.map((x) => depthRow(x, max, "bid")).join("");
  }

  function depthRow(x, max, cls) {
    return `<div class="depth-row ${cls}" style="--depth:${Math.max(2, (Number(x.s) / max) * 100)}%"><span>${fmt(Number(x.p), 2)}</span><span>${fmt(Number(x.s), 3)}</span></div>`;
  }

  // ---------- 图表 ----------
  let chart = null,
    candleSeries = null,
    volumeSeries = null,
    chartReady = null;

  function loadChartLibrary() {
    if (window.LightweightCharts) return Promise.resolve();
    if (chartReady) return chartReady;
    chartReady = (async () => {
      const urls = [
        "https://unpkg.com/lightweight-charts@4.2.2/dist/lightweight-charts.standalone.production.js",
        "https://cdn.jsdelivr.net/npm/lightweight-charts@4.2.2/dist/lightweight-charts.standalone.production.js"
      ];
      for (const url of urls) {
        try {
          await new Promise((resolve, reject) => {
            const s = document.createElement("script");
            s.src = url;
            s.async = true;
            s.onload = resolve;
            s.onerror = () => {
              s.remove();
              reject(new Error("chart CDN unavailable"));
            };
            document.head.appendChild(s);
          });
          if (window.LightweightCharts) return;
        } catch (e) {}
      }
      throw new Error("交互式图表组件加载失败");
    })();
    return chartReady;
  }

  async function initInteractiveChart() {
    const host = $("priceChart");
    if (!host) return;
    try {
      await loadChartLibrary();
      if (chart) return;
      const holder = document.createElement("div");
      holder.id = "priceChartLive";
      holder.style.cssText = "width:100%;height:100%;touch-action:pan-y;";
      host.replaceWith(holder);
      chart = LightweightCharts.createChart(holder, {
        width: Math.max(300, holder.clientWidth),
        height: Math.max(220, holder.clientHeight),
        layout: {
          background: { type: "solid", color: "#111c2e" },
          textColor: "#8b9bb3",
          fontFamily: "-apple-system,BlinkMacSystemFont,Segoe UI,sans-serif"
        },
        grid: { vertLines: { color: "#1c2a3e" }, horzLines: { color: "#1c2a3e" } },
        crosshair: {
          mode: LightweightCharts.CrosshairMode.Normal,
          vertLine: { color: "#8294ad", width: 1, style: 2 },
          horzLine: { color: "#8294ad", width: 1, style: 2 }
        },
        rightPriceScale: { borderColor: "#26364d" },
        timeScale: {
          borderColor: "#26364d",
          timeVisible: true,
          secondsVisible: false,
          rightOffset: 5,
          barSpacing: 8,
          minBarSpacing: 2
        },
        handleScroll: { mouseWheel: true, pressedMouseMove: true, horzTouchDrag: true, vertTouchDrag: false },
        handleScale: { axisPressedMouseMove: true, mouseWheel: true, pinch: true }
      });
      candleSeries = chart.addCandlestickSeries({
        upColor: "#16c784",
        downColor: "#ea5455",
        borderUpColor: "#16c784",
        borderDownColor: "#ea5455",
        wickUpColor: "#16c784",
        wickDownColor: "#ea5455",
        priceLineVisible: true
      });
      volumeSeries = chart.addHistogramSeries({
        color: "#16c784",
        priceFormat: { type: "volume" },
        priceScaleId: "volume",
        scaleMargins: { top: 0.82, bottom: 0 }
      });
      chart.subscribeCrosshairMove((param) => {
        if (!param || !param.time) return;
        const c = param.seriesData.get(candleSeries);
        const v = param.seriesData.get(volumeSeries);
        if (c) showCandleDetail(c, param.time, v?.value);
      });
      chart.subscribeClick((param) => {
        if (!param || !param.time) return;
        const c = param.seriesData.get(candleSeries);
        const v = param.seriesData.get(volumeSeries);
        if (c) showCandleDetail(c, param.time, v?.value, true);
      });
      const ro = new ResizeObserver((entries) => {
        const r = entries[0]?.contentRect;
        if (r && chart) chart.applyOptions({ width: Math.max(300, r.width), height: Math.max(220, r.height) });
      });
      ro.observe(holder);
      window.__quantChartResizeObserver = ro;
      holder.addEventListener("dblclick", () => chart.timeScale().fitContent());
      const msg = $("chartMessage");
      if (msg) msg.style.display = "none";
    } catch (e) {
      console.error(e);
      const msg = $("chartMessage");
      if (msg) {
        msg.textContent = "交互图表加载失败，请检查网络后刷新";
        msg.style.display = "grid";
      }
    }
  }

  function candleTimeLabel(t) {
    const d = new Date(Number(t) * 1000);
    return d.toLocaleString("zh-CN", { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" });
  }

  function showCandleDetail(c, time, volume, clicked = false) {
    const ts = typeof time === "number" ? time : time?.timestamp;
    const text = `${candleTimeLabel(ts)}  开 ${fmt(c.open, 2)}  高 ${fmt(c.high, 2)}  低 ${fmt(c.low, 2)}  收 ${fmt(c.close, 2)}  成交量 ${fmt(Number(volume || 0), 3)}`;
    const info = $("candleInfo");
    if (info) info.textContent = (clicked ? "已选K线 · " : "") + text;
  }

  function drawChart() {
    if (!candleSeries || !state.candles.length) return;
    const candles = state.candles.map((c) => ({ time: c.t, open: c.o, high: c.h, low: c.l, close: c.c }));
    const volumes = state.candles.map((c) => ({
      time: c.t,
      value: Math.max(0, Number(c.v) || 0),
      color: c.c >= c.o ? "rgba(22,199,132,.45)" : "rgba(234,84,85,.45)"
    }));
    const scale = chart.timeScale();
    const priorRange = scale.getVisibleLogicalRange();
    candleSeries.setData(candles);
    volumeSeries.setData(volumes);
    if (priorRange) {
      try {
        scale.setVisibleLogicalRange(priorRange);
      } catch (e) {
        scale.fitContent();
      }
    } else scale.fitContent();
    const latest = state.candles[state.candles.length - 1];
    showCandleDetail({ open: latest.o, high: latest.h, low: latest.l, close: latest.c }, latest.t, latest.v);
  }

  // ---------- 指标 ----------
  function ema(values, period) {
    const k = 2 / (period + 1);
    const out = [];
    let prev = values[0];
    values.forEach((v, i) => {
      prev = i === 0 ? v : v * k + prev * (1 - k);
      out.push(prev);
    });
    return out;
  }

  function rsi(values, period = 14) {
    const out = Array(values.length).fill(50);
    let gains = 0,
      losses = 0;
    for (let i = 1; i <= period && i < values.length; i++) {
      const d = values[i] - values[i - 1];
      gains += Math.max(0, d);
      losses += Math.max(0, -d);
    }
    let ag = gains / period,
      al = losses / period;
    for (let i = period; i < values.length; i++) {
      if (i > period) {
        const d = values[i] - values[i - 1];
        ag = (ag * (period - 1) + Math.max(0, d)) / period;
        al = (al * (period - 1) + Math.max(0, -d)) / period;
      }
      out[i] = al === 0 ? 100 : 100 - 100 / (1 + ag / al);
    }
    return out;
  }

  function atr(data, period = 14) {
    const out = Array(data.length).fill(0);
    if (data.length < 2) return out;
    const trs = data.map((c, i) => {
      if (i === 0) return c.h - c.l;
      const prev = data[i - 1].c;
      return Math.max(c.h - c.l, Math.abs(c.h - prev), Math.abs(c.l - prev));
    });
    let sum = 0;
    for (let i = 0; i < data.length; i++) {
      sum += trs[i];
      if (i >= period) sum -= trs[i - period];
      if (i >= period - 1) out[i] = sum / period;
    }
    return out;
  }

  function indicators(data) {
    const c = data.map((x) => x.c);
    return {
      fast: ema(c, 9),
      slow: ema(c, 21),
      rsi: rsi(c, 14),
      atr: atr(data, 14),
      mom: c.map((v, i) => (i >= 10 ? ((v - c[i - 10]) / c[i - 10]) * 100 : 0))
    };
  }

  // ---------- 多策略信号（更积极，机器人自己决策） ----------
  function signalEmaRsi(data, idx, ind) {
    if (idx < 22) return null;
    const p = idx - 1, i = idx;
    const up = ind.fast[p] <= ind.slow[p] && ind.fast[i] > ind.slow[i];
    const down = ind.fast[p] >= ind.slow[p] && ind.fast[i] < ind.slow[i];
    if (up && ind.rsi[i] < 75) return { side: "long", strategy: "ema交叉", conf: 0.75 };
    if (down && ind.rsi[i] > 25) return { side: "short", strategy: "ema交叉", conf: 0.75 };
    return null;
  }

  /** 趋势跟随：快线在慢线上方且 RSI 健康 → 做多（不必等交叉，更容易出单） */
  function signalTrend(data, idx, ind) {
    if (idx < 25) return null;
    const i = idx;
    const spread = (ind.fast[i] - ind.slow[i]) / ind.slow[i] * 100;
    const r = ind.rsi[i];
    // 快线明显高于慢线，RSI 在 45-72
    if (spread > 0.08 && r >= 45 && r <= 72) return { side: "long", strategy: "趋势多", conf: 0.55 + Math.min(0.2, spread) };
    if (spread < -0.08 && r >= 28 && r <= 55) return { side: "short", strategy: "趋势空", conf: 0.55 + Math.min(0.2, -spread) };
    return null;
  }

  function signalFundingFade() {
    const t = state.ticker;
    if (!t) return null;
    const rate = Number(t.funding_rate) || 0;
    // 放宽阈值：|费率| >= 0.01% 即可参与（正常市场约 0.005%~0.01%）
    if (rate >= 0.0001) return { side: "short", strategy: "费率空", conf: Math.min(0.85, 0.45 + rate * 400) };
    if (rate <= -0.0001) return { side: "long", strategy: "费率多", conf: Math.min(0.85, 0.45 + Math.abs(rate) * 400) };
    return null;
  }

  function signalMomentum(data, idx, ind) {
    if (idx < 20) return null;
    const mom = ind.mom[idx];
    const r = ind.rsi[idx];
    // 放宽：10 根涨跌 > 0.6% 即可
    if (mom > 0.6 && r < 72 && ind.fast[idx] >= ind.slow[idx] * 0.998)
      return { side: "long", strategy: "动量多", conf: 0.55 };
    if (mom < -0.6 && r > 28 && ind.fast[idx] <= ind.slow[idx] * 1.002)
      return { side: "short", strategy: "动量空", conf: 0.55 };
    return null;
  }

  function collectSignals(data, idx) {
    const ind = indicators(data);
    const signals = [];
    if (state.activeStrategies.ema_rsi) {
      const s = signalEmaRsi(data, idx, ind);
      if (s) signals.push(s);
    }
    if (state.activeStrategies.trend !== false) {
      const s = signalTrend(data, idx, ind);
      if (s) signals.push(s);
    }
    if (state.activeStrategies.funding_fade) {
      const s = signalFundingFade();
      if (s) signals.push(s);
    }
    if (state.activeStrategies.momentum) {
      const s = signalMomentum(data, idx, ind);
      if (s) signals.push(s);
    }
    return { signals, ind };
  }

  /** 综合信号：多数表决，同向叠加；冲突时取置信度更高的一侧（不再完全观望） */
  function resolveSignal(data, idx) {
    const { signals, ind } = collectSignals(data, idx);
    if (!signals.length) return { signal: null, ind, signals };
    const longs = signals.filter((s) => s.side === "long");
    const shorts = signals.filter((s) => s.side === "short");
    const longScore = longs.reduce((a, s) => a + s.conf, 0);
    const shortScore = shorts.reduce((a, s) => a + s.conf, 0);
    // 冲突时选分数更高的一边，两边接近则观望
    if (longs.length && shorts.length) {
      if (Math.abs(longScore - shortScore) < 0.15)
        return { signal: null, ind, signals, conflict: true };
      const list = longScore > shortScore ? longs : shorts;
      const conf = Math.min(0.9, list.reduce((a, s) => a + s.conf, 0) / list.length);
      return {
        signal: { side: list[0].side, strategies: list.map((s) => s.strategy), conf },
        ind,
        signals,
        conflict: false
      };
    }
    const list = longs.length ? longs : shorts;
    const conf = Math.min(0.95, list.reduce((a, s) => a + s.conf, 0) / list.length + (list.length - 1) * 0.08);
    return {
      signal: { side: list[0].side, strategies: list.map((s) => s.strategy), conf },
      ind,
      signals
    };
  }

  // ---------- 费用门槛（Fee Guardian）——模拟盘放宽，避免长期零成交 ----------
  function roundTripFeePct() {
    return (state.fee * 2 + state.slippage * 2) * 100;
  }

  function passesFeeGuard(data, idx, ind) {
    const mult = state.feeGuardMult || 1.5;
    const need = roundTripFeePct() * mult;
    const price = data[idx]?.c || 0;
    const a = ind.atr[idx] || 0;
    const atrPct = price > 0 ? (a / price) * 100 : 0;
    // 模拟盘：若 ATR 数据不足，默认放行，避免卡死
    if (!(a > 0) || idx < 20) return { ok: true, atrPct, need, soft: true };
    return { ok: atrPct >= need * 0.6 || atrPct >= 0.12, atrPct, need }; // 最低 0.12% 波动或达到门槛的 60%
  }

  // ---------- 账户 / 持仓 ----------
  function markFor(symbol, entry = 0) {
    const t = state.tickers[symbol] || (symbol === state.symbol ? state.ticker : null);
    const p = Number(t?.mark_price || t?.last);
    return p > 0 ? p : entry;
  }

  function pnl(pos, price) {
    return (price - pos.entry) * pos.qty * (pos.side === "long" ? 1 : -1);
  }

  function calcUnrealized() {
    return state.account.positions.reduce((s, p) => s + pnl(p, markFor(p.symbol, p.entry)) + (p.fundingAccrued || 0), 0);
  }

  function renderAccount() {
    const a = state.account;
    const un = calcUnrealized();
    const used = a.positions.reduce((s, p) => s + p.margin, 0);
    const equity = a.initial + a.realized + un;
    $("equity").textContent = money(equity);
    $("available").textContent = money(equity - used);
    $("unrealized").textContent = money(un);
    $("realized").textContent = money(a.realized);
    $("unrealized").className = un >= 0 ? "positive" : "negative";
    $("realized").className = a.realized >= 0 ? "positive" : "negative";
  }

  function renderPositions() {
    const ps = state.account.positions;
    $("positionCount").textContent = `${ps.length} 个仓位`;
    if (!ps.length) {
      $("positionsBody").innerHTML = '<tr><td colspan="8" class="empty">暂无持仓</td></tr>';
      renderAccount();
      return;
    }
    $("positionsBody").innerHTML = ps
      .map((p) => {
        const mark = markFor(p.symbol, p.entry);
        const u = pnl(p, mark) + (p.fundingAccrued || 0);
        const peak = p.side === "long" ? p.peak || p.entry : p.trough || p.entry;
        return `<tr>
          <td>${p.symbol}<br><small style="color:var(--muted)">${p.strategies?.join("+") || p.source || ""}</small></td>
          <td class="${p.side === "long" ? "direction-long" : "direction-short"}">${p.side === "long" ? "做多" : "做空"}</td>
          <td>${fmt(p.qty, 5)}</td>
          <td>${fmt(p.entry, 2)}</td>
          <td>${fmt(mark, 2)}</td>
          <td>${p.leverage}x</td>
          <td class="${u >= 0 ? "positive" : "negative"}">${money(u)}</td>
          <td><button class="close-btn" data-close="${p.id}">平仓</button></td>
        </tr>`;
      })
      .join("");
    renderAccount();
  }

  function renderHistory() {
    const h = state.account.history.slice(0, 50);
    $("historyBody").innerHTML = h.length
      ? h
          .map(
            (x) =>
              `<tr><td>${new Date(x.time).toLocaleString()}</td><td>${x.symbol}</td><td class="${x.action.includes("多") ? "direction-long" : x.action.includes("空") ? "direction-short" : ""}">${x.action}</td><td>${fmt(x.price, 2)}</td><td>${money(x.margin)}</td><td class="${x.pnl >= 0 ? "positive" : "negative"}">${money(x.pnl)}</td><td>${x.source}</td></tr>`
          )
          .join("")
      : '<tr><td colspan="7" class="empty">暂无成交记录</td></tr>';
  }

  function log(action, price, margin, pnlValue, source, symbol = state.symbol) {
    state.account.history.unshift({
      time: Date.now(),
      symbol,
      action,
      price,
      margin,
      pnl: pnlValue,
      source
    });
    state.account.history = state.account.history.slice(0, 500);
    saveAccount();
    renderHistory();
  }

  // ---------- 开平仓 ----------
  function openPosition(side, margin, leverage, source, meta = {}) {
    const price = Number(state.ticker?.last);
    if (!(price > 0)) {
      alert("当前行情不可用，无法模拟下单");
      return false;
    }
    const equity = state.account.initial + state.account.realized + calcUnrealized();
    const used = state.account.positions.reduce((s, p) => s + p.margin, 0);
    const symbolUsed = state.account.positions
      .filter((p) => p.symbol === state.symbol)
      .reduce((s, p) => s + p.margin, 0);
    const cap = allocationFor();
    if (margin > equity - used) {
      alert("可用余额不足，请降低保证金或杠杆");
      return false;
    }
    if (symbolUsed + margin > cap) {
      alert(`超过 ${state.symbol} 的资金分配上限（${fmt(cap)} USDT）。请降低保证金或调整本币种额度。`);
      return false;
    }

    // Fee Guard：AI 自动开仓时检查（已在 evaluateBot 拦过一次，这里再兜底）
    if ((source === "自动策略" || source === "AI自动") && state.candles.length > 30) {
      const idx = state.candles.length - 2;
      const ind = indicators(state.candles);
      const g = passesFeeGuard(state.candles, idx, ind);
      if (!g.ok) {
        console.info(`费用门槛未过：ATR% ${g.atrPct.toFixed(2)} < 需要 ${g.need.toFixed(2)}`);
        state.noTradeReason = `费用门槛拦截 ATR ${fmt(g.atrPct, 2)}%`;
        return false;
      }
    }

    const fill = price * (side === "long" ? 1 + state.slippage : 1 - state.slippage);
    const qty = (margin * leverage) / fill;
    const fee = margin * leverage * state.fee;
    state.account.realized -= fee;
    const pos = {
      id: Date.now() + Math.random(),
      symbol: state.symbol,
      side,
      entry: fill,
      qty,
      margin,
      leverage,
      fee,
      tp: num("tpInput", 3),
      sl: num("slInput", 1.5),
      trailPct: state.trailPct,
      tier1Pct: state.tier1Pct,
      tier1Close: state.tier1Close,
      tier1Done: false,
      peak: fill,
      trough: fill,
      fundingAccrued: 0,
      lastFundingTs: Date.now(),
      openTime: Date.now(),
      source,
      strategies: meta.strategies || [source]
    };
    state.account.positions.push(pos);
    log(side === "long" ? "开多" : "开空", fill, margin, -fee, source);
    renderPositions();
    return true;
  }

  function closePosition(id, source = "手动平仓", partialQty = null) {
    const idx = state.account.positions.findIndex((p) => String(p.id) === String(id));
    if (idx < 0) return;
    const p = state.account.positions[idx];
    const raw = markFor(p.symbol, p.entry);
    const price = raw * (p.side === "long" ? 1 - state.slippage : 1 + state.slippage);

    const closeQty = partialQty && partialQty < p.qty ? partialQty : p.qty;
    const ratio = closeQty / p.qty;
    const gross = (price - p.entry) * closeQty * (p.side === "long" ? 1 : -1);
    const fee = price * closeQty * state.fee;
    const fundingPart = (p.fundingAccrued || 0) * ratio;
    const net = gross - fee + fundingPart;

    state.account.realized += net;

    if (closeQty >= p.qty - 1e-12) {
      state.account.positions.splice(idx, 1);
      log(p.side === "long" ? "平多" : "平空", price, p.margin * ratio, net, source, p.symbol);
    } else {
      // 部分平仓
      p.qty -= closeQty;
      p.margin *= 1 - ratio;
      p.fundingAccrued = (p.fundingAccrued || 0) * (1 - ratio);
      log(p.side === "long" ? "减多" : "减空", price, p.margin * ratio, net, source, p.symbol);
    }
    saveAccount();
    renderPositions();
  }

  // ---------- 风控：止盈 / 止损 / 移动止损 / 阶梯止盈 ----------
  function checkRisk() {
    [...state.account.positions].forEach((p) => {
      const mark = markFor(p.symbol, p.entry);
      // 更新峰值/谷值
      if (p.side === "long") p.peak = Math.max(p.peak || p.entry, mark);
      else p.trough = Math.min(p.trough || p.entry, mark);

      const pctMove = ((mark - p.entry) / p.entry) * (p.side === "long" ? 1 : -1) * 100;

      // 阶梯止盈 1：到达后平掉一部分
      if (!p.tier1Done && p.tier1Pct > 0 && pctMove >= p.tier1Pct) {
        const part = p.qty * (p.tier1Close || 0.5);
        closePosition(p.id, "阶梯止盈1", part);
        p.tier1Done = true;
        // 阶梯后把移动止损收紧到保本附近
        p.trailPct = Math.min(p.trailPct || 1.2, 0.8);
        return;
      }

      // 固定止盈
      if (p.tp > 0 && pctMove >= p.tp) {
        closePosition(p.id, "止盈");
        return;
      }

      // 固定止损
      if (p.sl > 0 && pctMove <= -p.sl) {
        closePosition(p.id, "止损");
        return;
      }

      // 移动止损：从峰值回撤
      const trail = p.trailPct || state.trailPct || 1.2;
      if (p.side === "long" && p.peak > p.entry) {
        const dd = ((p.peak - mark) / p.peak) * 100;
        if (dd >= trail && pctMove > 0) {
          closePosition(p.id, "移动止损");
          return;
        }
      }
      if (p.side === "short" && p.trough < p.entry) {
        const dd = ((mark - p.trough) / p.trough) * 100;
        if (dd >= trail && pctMove > 0) {
          closePosition(p.id, "移动止损");
          return;
        }
      }
    });
  }

  // ---------- 策略诊断 & AI 面板 ----------
  function renderStrategyDiagnostics() {
    const el = $("lastSignal");
    if (!el || state.candles.length < 30) return;
    const idx = state.candles.length - 2;
    const { signal, ind, signals, conflict } = resolveSignal(state.candles, idx);
    const c = state.candles[idx];
    const r = ind.rsi[idx];
    const g = passesFeeGuard(state.candles, idx, ind);
    const fr = Number(state.ticker?.funding_rate || 0) * 100;

    let reason = "";
    if (conflict) reason = "多空信号冲突，观望";
    else if (signal)
      reason = `${signal.side === "long" ? "做多" : "做空"} · ${signal.strategies.join("+")} · 置信 ${fmt(signal.conf * 100, 0)}%`;
    else reason = "暂无有效信号";

    const running = state.bot ? "策略运行中" : "策略未启动";
    el.textContent = `${running} · ${candleTimeLabel(c.t)} · RSI ${fmt(r, 1)} · 费率 ${fmt(fr, 4)}% · ${reason}`;
  }

  function renderAIDiagnose() {
    const box = $("aiDiagnose");
    if (!box || state.candles.length < 30) return;
    const idx = state.candles.length - 2;
    const { signal, ind, signals, conflict } = resolveSignal(state.candles, idx);
    const g = passesFeeGuard(state.candles, idx, ind);
    const fr = Number(state.ticker?.funding_rate || 0) * 100;
    const atrPct = g.atrPct;
    const posCount = state.account.positions.filter((p) => p.symbol === state.symbol).length;

    let actionTag = '<span class="tag tag-hold">观望</span>';
    let advice = state.noTradeReason || "正在分析行情…";

    if (conflict) {
      actionTag = '<span class="tag tag-hold">冲突</span>';
      advice = "多空分数接近，本根观望，等待下一根 K 线。";
    } else if (signal) {
      actionTag =
        signal.side === "long"
          ? '<span class="tag tag-long">决策做多</span>'
          : '<span class="tag tag-short">决策做空</span>';
      if (posCount > 0) {
        advice = `已有持仓，由止盈/止损/移动止损自动管理。信号：${signal.strategies.join(" + ")}`;
      } else if (!g.ok) {
        advice = `有信号（${signal.strategies.join("+")}），但波动不足以覆盖费用，暂缓开仓。`;
      } else {
        advice = `综合 ${signal.strategies.join(" + ")}，置信 ${fmt(signal.conf * 100, 0)}%。机器人将自动开仓并锁定收益。`;
      }
    }

    const runState = state.bot ? "🟢 自动交易中（无需手动选择）" : "🔴 已停止";
    const feeInfo = `往返约 ${fmt(roundTripFeePct(), 3)}% · 门槛×${state.feeGuardMult} · ATR ${fmt(atrPct, 2)}%`;
    const fundInfo = `当前 ${fmt(fr, 4)}%`;

    box.innerHTML = `
      <div style="margin-bottom:6px">${actionTag}<strong>AI 自主决策</strong> · ${runState}</div>
      <div>${advice}</div>
      <div class="cost-row"><span>费用/波动</span><b>${feeInfo}</b></div>
      <div class="cost-row"><span>资金费率</span><b>${fundInfo}</b></div>
      <div class="cost-row"><span>锁定收益</span><b>阶梯 ${state.tier1Pct}% → 移动止损 ${state.trailPct}%</b></div>
      <div class="cost-row"><span>无交易原因</span><b>${state.noTradeReason || "—"}</b></div>
    `;
  }

  // ---------- 自动策略主循环（默认自动跑，自己决策） ----------
  function evaluateBot() {
    if (!state.bot || state.candles.length < 30) {
      state.noTradeReason = state.bot ? "K线不足，等待数据" : "策略未启动";
      return;
    }
    const idx = state.candles.length - 2;
    const candle = state.candles[idx];
    // 允许同一根 K 线在首次看到时处理；之后每根新 K 线一次
    const isNewBar = state.lastBotCandle !== candle.t;
    if (!isNewBar && Date.now() - state.lastTradeTs < 60_000) {
      // 同一根内仅做风控，不再重复开仓
      checkRisk();
      return;
    }
    if (isNewBar) state.lastBotCandle = candle.t;

    const { signal, ind, conflict } = resolveSignal(state.candles, idx);
    const g = passesFeeGuard(state.candles, idx, ind);
    renderStrategyDiagnostics();
    renderAIDiagnose();

    if (!signal) {
      state.noTradeReason = conflict
        ? "多空信号接近，暂时观望"
        : "当前无明确方向（趋势/动量/交叉均未触发）";
      if ($("lastSignal"))
        $("lastSignal").textContent = `自动运行中 · ${candleTimeLabel(candle.t)} · ${state.noTradeReason}`;
      return;
    }

    // 反向先平
    const existing = state.account.positions.filter((p) => p.symbol === state.symbol);
    existing.forEach((p) => {
      if (p.side !== signal.side) closePosition(p.id, "策略反向信号");
    });

    // 同向已有仓不再加仓
    if (state.account.positions.some((p) => p.symbol === state.symbol && p.side === signal.side)) {
      state.noTradeReason = `已有同向持仓，继续持有并执行止盈止损`;
      if ($("lastSignal"))
        $("lastSignal").textContent = `自动运行中 · 已持有${signal.side === "long" ? "多" : "空"}仓 · ${signal.strategies.join("+")}`;
      return;
    }

    if (!g.ok) {
      state.noTradeReason = `费用门槛：ATR ${fmt(g.atrPct, 2)}% < 需要约 ${fmt(g.need, 2)}%`;
      if ($("lastSignal"))
        $("lastSignal").textContent = `自动运行中 · 有信号但被费用门槛拦截 · ${state.noTradeReason}`;
      return;
    }

    // 开仓冷却：两次开仓至少间隔 2 根 K 线时间的一半，避免刷单
    if (Date.now() - state.lastTradeTs < 45_000) {
      state.noTradeReason = "开仓冷却中";
      return;
    }

    if ($("lastSignal"))
      $("lastSignal").textContent = `自动运行中 · 决策：${signal.side === "long" ? "开多" : "开空"} · ${signal.strategies.join("+")} · 置信 ${fmt(signal.conf * 100, 0)}%`;

    const ok = openPosition(
      signal.side,
      num("marginInput", 100),
      Math.min(50, num("leverageInput", 3)),
      "AI自动",
      { strategies: signal.strategies }
    );
    if (ok) {
      state.lastTradeTs = Date.now();
      state.noTradeReason = `已开${signal.side === "long" ? "多" : "空"} · ${signal.strategies.join("+")}`;
    }
  }

  function startBot() {
    if (state.bot) return;
    state.bot = true;
    state.lastBotCandle = null;
    if ($("botState")) {
      $("botState").textContent = "自动运行中";
      $("botState").className = "state-pill running";
    }
    if ($("startBot")) $("startBot").disabled = true;
    if ($("stopBot")) $("stopBot").disabled = false;
    evaluateBot();
    state.botTimer = setInterval(async () => {
      try {
        await refreshTicker();
        checkRisk();
        await refreshCandles();
        applyFundingAccrual();
        evaluateBot();
      } catch (e) {
        console.warn(e);
      }
    }, 12000); // 稍加快轮询
  }

  function stopBot() {
    state.bot = false;
    clearInterval(state.botTimer);
    if ($("botState")) {
      $("botState").textContent = "已停止";
      $("botState").className = "state-pill stopped";
    }
    if ($("startBot")) $("startBot").disabled = false;
    if ($("stopBot")) $("stopBot").disabled = true;
  }

  /** 行情就绪后自动启动，无需用户点选策略或点启动 */
  function tryAutoStart() {
    if (state.autoStarted || state.bot) return;
    if (state.candles.length < 30 || !state.ticker) return;
    state.autoStarted = true;
    startBot();
    if ($("lastSignal"))
      $("lastSignal").textContent = "AI 已自动启动 · 正在根据行情自主决策…";
  }

  // ---------- 回测（含费用 + 简化资金费率） ----------
  function backtest() {
    const data = state.candles;
    if (data.length < 40) {
      alert("K线数量不足，无法回测");
      return;
    }
    const margin = num("marginInput", 100);
    const lev = Math.min(50, num("leverageInput", 3));
    const initial = allocationFor();
    let pos = null,
      bal = initial,
      peak = bal,
      maxDD = 0,
      trades = 0,
      wins = 0;

    // 临时开启全部已选策略做回测
    for (let i = 22; i < data.length - 1; i++) {
      const price = data[i].c;
      const { signal, ind } = resolveSignal(data, i);
      const g = passesFeeGuard(data, i, ind);

      if (pos) {
        const pctMove = ((price - pos.entry) / pos.entry) * (pos.side === "long" ? 1 : -1) * 100;
        // 更新峰值
        if (pos.side === "long") pos.peak = Math.max(pos.peak, price);
        else pos.trough = Math.min(pos.trough, price);

        let exit = false;
        let reason = "";
        if (signal && signal.side !== pos.side) {
          exit = true;
          reason = "反向";
        } else if (num("tpInput", 3) > 0 && pctMove >= num("tpInput", 3)) {
          exit = true;
          reason = "止盈";
        } else if (num("slInput", 1.5) > 0 && pctMove <= -num("slInput", 1.5)) {
          exit = true;
          reason = "止损";
        } else if (i === data.length - 2) {
          exit = true;
          reason = "结束";
        } else {
          // 移动止损
          if (pos.side === "long" && pos.peak > pos.entry) {
            const dd = ((pos.peak - price) / pos.peak) * 100;
            if (dd >= state.trailPct && pctMove > 0) {
              exit = true;
              reason = "移动止损";
            }
          }
          if (pos.side === "short" && pos.trough < pos.entry) {
            const dd = ((price - pos.trough) / pos.trough) * 100;
            if (dd >= state.trailPct && pctMove > 0) {
              exit = true;
              reason = "移动止损";
            }
          }
        }

        if (exit) {
          const close = data[i + 1].o * (pos.side === "long" ? 1 - state.slippage : 1 + state.slippage);
          const gross = (close - pos.entry) * pos.qty * (pos.side === "long" ? 1 : -1);
          const fees = (pos.entry * pos.qty + close * pos.qty) * state.fee;
          // 简化资金费率：假设持仓期间平均费率
          const holdBars = i - pos.i;
          const fundEst = pos.entry * pos.qty * 0.0001 * (holdBars / 96); // 粗略
          const net = gross - fees + (pos.side === "short" ? fundEst : -fundEst);
          bal += net;
          trades++;
          if (net > 0) wins++;
          pos = null;
        }
      }

      if (!pos && signal && g.ok) {
        if (margin > initial) continue;
        const fill = data[i + 1].o * (signal.side === "long" ? 1 + state.slippage : 1 - state.slippage);
        const qty = (margin * lev) / fill;
        pos = { side: signal.side, entry: fill, qty, peak: fill, trough: fill, i };
      }

      peak = Math.max(peak, bal);
      maxDD = Math.max(maxDD, ((peak - bal) / peak) * 100);
    }

    const ret = (bal / initial - 1) * 100;
    $("btReturn").textContent = `${ret >= 0 ? "+" : ""}${fmt(ret, 2)}%`;
    $("btReturn").className = ret >= 0 ? "positive" : "negative";
    $("btWin").textContent = trades ? `${fmt((wins / trades) * 100, 1)}%` : "—";
    $("btTrades").textContent = trades;
    $("btDrawdown").textContent = `${fmt(maxDD, 2)}%`;
    $("btNote").textContent = `样本 ${data.length} 根 ${state.interval} K 线；初始 ${fmt(initial)} USDT；含双边手续费+滑点+简化资金费率；启用费用门槛与移动止损。不代表未来收益。`;
  }

  function updateOrderEstimate() {
    const v = num("manualMargin", 100) * num("manualLeverage", 3);
    $("orderValue").textContent = `${fmt(v)} USDT`;
    $("placeOrder").textContent = state.side === "long" ? "开多仓" : "开空仓";
    $("placeOrder").style.background = state.side === "long" ? "#16c784" : "#ea5455";
    $("placeOrder").style.color = "#07131d";
  }

  function switchSymbol(symbol) {
    if (state.symbol === symbol) return;
    state.symbol = symbol;
    $("coinSelect").value = symbol;
    state.lastBotCandle = null;
    ensureSettingsUI();
    saveSettings();
    refreshAll();
  }

  // ---------- 事件绑定 ----------
  $("coinSelect").addEventListener("change", (e) => switchSymbol(e.target.value));

  document.querySelectorAll(".feature-tab").forEach((b) =>
    b.addEventListener("click", () => {
      state.tab = b.dataset.tab;
      document.body.dataset.tab = state.tab;
      document.querySelectorAll(".feature-tab").forEach((x) => x.classList.toggle("active", x === b));
      saveSettings();
      if (state.tab === "market")
        setTimeout(() => {
          if (state.candles.length) drawChart();
        }, 30);
    })
  );

  document.querySelectorAll(".intervals button").forEach((b) =>
    b.addEventListener("click", () => {
      state.interval = b.dataset.interval;
      document.querySelectorAll(".intervals button").forEach((x) => x.classList.toggle("active", x === b));
      saveSettings();
      refreshCandles()
        .then(() => {
          if (state.bot) evaluateBot();
        })
        .catch(console.error);
    })
  );

  document.querySelectorAll(".side-tabs button").forEach((b) =>
    b.addEventListener("click", () => {
      state.side = b.dataset.side;
      document.querySelectorAll(".side-tabs button").forEach((x) => x.classList.toggle("active", x === b));
      saveSettings();
      updateOrderEstimate();
    })
  );

  ["marginInput", "leverageInput", "tpInput", "slInput", "manualMargin", "manualLeverage"].forEach((id) =>
    $(id)?.addEventListener("change", saveSettings)
  );
  $("manualMargin")?.addEventListener("input", updateOrderEstimate);
  $("manualLeverage")?.addEventListener("change", updateOrderEstimate);

  $("placeOrder").addEventListener("click", () =>
    openPosition(state.side, num("manualMargin", 100), Math.min(50, num("manualLeverage", 3)), "手动模拟")
  );
  $("startBot").addEventListener("click", startBot);
  $("stopBot").addEventListener("click", stopBot);
  $("runBacktest").addEventListener("click", backtest);
  $("refreshBtn").addEventListener("click", refreshAll);
  $("positionsBody").addEventListener("click", (e) => {
    const b = e.target.closest("[data-close]");
    if (b) closePosition(b.dataset.close);
  });
  $("resetAccount").addEventListener("click", () => {
    if (!confirm("确定清空模拟账户、持仓和成交记录？")) return;
    stopBot();
    state.account = { initial: 10000, realized: 0, positions: [], history: [], fundingPaid: 0 };
    saveAccount();
    renderAllLocal();
  });
  $("exportCsv").addEventListener("click", () => {
    const rows = [
      ["时间", "合约", "操作", "价格", "保证金", "已实现盈亏", "来源"],
      ...state.account.history.map((x) => [
        new Date(x.time).toISOString(),
        x.symbol,
        x.action,
        x.price,
        x.margin,
        x.pnl,
        x.source
      ])
    ];
    const csv =
      "\uFEFF" +
      rows.map((r) => r.map((v) => `"${String(v).replaceAll('"', '""')}"`).join(",")).join("\n");
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
    a.download = "quant-desk-trades.csv";
    a.click();
    URL.revokeObjectURL(a.href);
  });

  function renderAllLocal() {
    renderAccount();
    renderPositions();
    renderHistory();
  }

  window.addEventListener("resize", () => {
    if (chart && $("priceChartLive")) chart.applyOptions({ width: $("priceChartLive").clientWidth });
    else if (state.candles.length) drawChart();
  });

  // ---------- 启动 ----------
  loadAccount();
  loadSettings();
  $("coinSelect").value = state.symbol;
  document.body.dataset.tab = state.tab;
  document.querySelectorAll(".feature-tab").forEach((b) => b.classList.toggle("active", b.dataset.tab === state.tab));
  document.querySelectorAll(".intervals button").forEach((b) =>
    b.classList.toggle("active", b.dataset.interval === state.interval)
  );
  document.querySelectorAll(".side-tabs button").forEach((b) =>
    b.classList.toggle("active", b.dataset.side === state.side)
  );
  ensureSettingsUI();
  renderAllLocal();
  updateOrderEstimate();
  initInteractiveChart();
  refreshAll();
  setInterval(async () => {
    try {
      await refreshTicker();
      await refreshPositionTickers();
      applyFundingAccrual();
      checkRisk();
      renderAIDiagnose();
    } catch (e) {
      setConnection(false, "行情更新失败");
    }
  }, 5000);
})();
