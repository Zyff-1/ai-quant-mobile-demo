import express from "express";
import fs from "node:fs/promises";
import path from "node:path";
import { getTickers, getCandles, normalizeTicker } from "./lib/gate.js";
import { evaluate } from "./lib/strategy.js";

const app = express();
app.use(express.json({ limit: "64kb" }));
const PORT = Number(process.env.PORT || 8080);
const TOKEN = process.env.CONTROL_TOKEN || "";
const DATA_DIR = process.env.DATA_DIR || "./data";
const STATE_FILE = path.join(DATA_DIR, "state.json");
const POLL_MS = Math.max(30, Number(process.env.POLL_SECONDS || 60)) * 1000;
const INITIAL_CAPITAL = Math.max(1, Number(process.env.INITIAL_CAPITAL || 1000));
const FEE_RATE = Math.max(0, Number(process.env.FEE_RATE || 0.0005));
const SLIPPAGE_RATE = Math.max(0, Number(process.env.SLIPPAGE_RATE || 0.0002));

const DEFAULTS = {
  running: false, initialEquity: INITIAL_CAPITAL, cash: INITIAL_CAPITAL,
  realizedPnl: 0, fundingPaidTotal: 0, feeRate: FEE_RATE,
  slippageRate: SLIPPAGE_RATE, riskPerTrade: 0.005,
  maxOpenPositions: 3, maxDailyLoss: 0.03,
  dailyStartEquity: INITIAL_CAPITAL, dailyDate: new Date().toISOString().slice(0, 10),
  positions: [], trades: [], lastSignals: [], lastCycle: null,
  lastError: null, version: 4
};

let state = { ...DEFAULTS };
let cycleBusy = false;
const lastProcessed = Object.create(null);

async function persist() {
  await fs.mkdir(DATA_DIR, { recursive: true });
  const tmp = STATE_FILE + ".tmp";
  await fs.writeFile(tmp, JSON.stringify(state, null, 2));
  await fs.rename(tmp, STATE_FILE);
}

async function load() {
  try {
    const saved = JSON.parse(await fs.readFile(STATE_FILE, "utf8"));
    state = { ...DEFAULTS, ...saved };
    // 只迁移没有任何交易的旧默认账户，避免覆盖用户已有模拟记录。
    if ((saved.version || 0) < 4 && saved.initialEquity === 10000 &&
        saved.cash === 10000 && !(saved.positions || []).length &&
        !(saved.trades || []).length) {
      state.initialEquity = INITIAL_CAPITAL;
      state.cash = INITIAL_CAPITAL;
      state.dailyStartEquity = INITIAL_CAPITAL;
      state.realizedPnl = 0;
    }
    state.version = 4;
  } catch {
    await persist();
  }
  // 服务重启后默认停止，必须由用户明确启动。
  state.running = false;
  await persist();
}

function auth(req, res, next) {
  if (!TOKEN) return res.status(503).json({ error: "服务端未设置 CONTROL_TOKEN，控制接口已锁定" });
  const token = (req.headers.authorization || "").replace(/^Bearer\s+/i, "");
  if (token !== TOKEN) return res.status(401).json({ error: "控制令牌无效" });
  next();
}

function dayKey() {
  return new Date().toISOString().slice(0, 10);
}

function markEquity() {
  return state.cash + state.positions.reduce(
    (sum, p) => sum + p.margin + (p.unrealized || 0) + (p.fundingAccrued || 0), 0
  );
}

function settleFunding(position, ticker, now) {
  const nextMs = Number(position.nextFundingTs || 0) * 1000;
  if (!nextMs || now < nextMs) return;

  const intervalSec = Math.max(3600, Number(position.fundingInterval || ticker?.fundingInterval || 28800));
  const rate = Number(ticker?.fundingRate || 0);
  const notional = (Number(position.lastPrice) || position.entryPrice) * position.qty;
  let settled = 0;

  while (now >= Number(position.nextFundingTs) * 1000 && settled < 4) {
    // 正资金费率：多头支付、空头收取；负费率反之。
    const payment = notional * rate * (position.side === "long" ? -1 : 1);
    position.fundingAccrued = (position.fundingAccrued || 0) + payment;
    state.fundingPaidTotal = (state.fundingPaidTotal || 0) + payment;
    position.nextFundingTs += intervalSec;
    settled += 1;
  }

  const trade = state.trades.find(x => x.id === position.openTradeId);
  if (trade) trade.fundingPayment = position.fundingAccrued || 0;
}

function closePosition(position, rawPrice, reason) {
  const exit = rawPrice * (position.side === "long" ? 1 - state.slippageRate : 1 + state.slippageRate);
  const grossPnl = (exit - position.entryPrice) * position.qty * (position.side === "long" ? 1 : -1);
  const exitFee = exit * position.qty * state.feeRate;
  const entryFee = Number(position.entryFee || 0);
  const fundingPayment = Number(position.fundingAccrued || 0);
  const netPnl = grossPnl - entryFee - exitFee + fundingPayment;

  // 开仓时保证金与开仓费已从 cash 扣除；平仓归还保证金并结算毛盈亏、平仓费和资金费。
  state.cash += position.margin + grossPnl - exitFee + fundingPayment;
  state.realizedPnl += grossPnl - exitFee + fundingPayment;

  const trade = state.trades.find(x => x.id === position.openTradeId);
  if (trade) {
    Object.assign(trade, {
      status: "closed", exit, exitFee, grossPnl, fundingPayment,
      netPnl, totalFees: entryFee + exitFee, reason,
      closedAt: new Date().toISOString()
    });
  }
  state.positions = state.positions.filter(x => x.id !== position.id);
}

async function processCycle() {
  if (cycleBusy || !state.running) return;
  cycleBusy = true;

  try {
    const raw = await getTickers();
    const tickers = raw.map(normalizeTicker)
      .filter(t => t.contract?.endsWith("_USDT") && t.last > 0 && t.volumeUsd > 2_000_000)
      .sort((a, b) => b.volumeUsd - a.volumeUsd)
      .slice(0, 12);

    // 并发拉取 K 线，避免逐个等待造成一个周期过长。
    const snapshots = await Promise.all(tickers.map(async ticker => ({
      ticker,
      candles: await getCandles(ticker.contract, "5m", 100)
    })));

    for (const { ticker, candles } of snapshots) {
      if (candles.length < 60) continue;
      const closed = candles.slice(0, -1);
      const latest = closed.at(-1);
      if (!latest) continue;

      const signal = evaluate(closed, ticker.fundingRate);
      const held = state.positions.find(p => p.contract === ticker.contract);

      if (held) {
        const mark = ticker.markPrice || ticker.last;
        held.lastPrice = mark;
        settleFunding(held, ticker, Date.now());
        held.unrealized = (mark - held.entryPrice) * held.qty * (held.side === "long" ? 1 : -1);

        const move = (mark - held.entryPrice) / held.entryPrice * (held.side === "long" ? 1 : -1);
        if (move <= -0.015) closePosition(held, mark, "自动止损");
        else if (move >= 0.03) closePosition(held, mark, "自动止盈");
        else if (signal.side !== "flat" && signal.side !== held.side) closePosition(held, mark, "反向信号平仓");
      }

      if (signal.side === "flat" || state.positions.some(p => p.contract === ticker.contract) ||
          state.positions.length >= state.maxOpenPositions) continue;
      if (lastProcessed[ticker.contract] === latest.t) continue;
      lastProcessed[ticker.contract] = latest.t;

      if (dayKey() !== state.dailyDate) {
        state.dailyDate = dayKey();
        state.dailyStartEquity = markEquity();
      }

      const equity = markEquity();
      const dailyLoss = state.dailyStartEquity > 0
        ? (state.dailyStartEquity - equity) / state.dailyStartEquity : 0;
      if (dailyLoss >= state.maxDailyLoss) {
        state.running = false;
        state.lastError = "触发每日亏损熔断，机器人已停止";
        break;
      }

      const riskBudget = equity * state.riskPerTrade;
      const stopDistance = Math.max((signal.atr || ticker.last * 0.01) * 1.8, ticker.last * 0.004);
      const qty = riskBudget / stopDistance;
      const leverage = 2;
      const margin = qty * ticker.last / leverage;
      if (!(qty > 0 && margin > 0) || margin > state.cash * 0.30) continue;

      const entry = ticker.last * (signal.side === "long" ? 1 + state.slippageRate : 1 - state.slippageRate);
      const entryFee = entry * qty * state.feeRate;
      if (margin + entryFee > state.cash) continue;

      state.cash -= margin + entryFee;
      state.realizedPnl -= entryFee;
      const now = Date.now();
      const fundingInterval = Math.max(3600, Number(ticker.fundingInterval || 28800));
      const nextFundingTs = Number(ticker.fundingNextApply) || Math.floor(now / 1000) + fundingInterval;
      const id = crypto.randomUUID();

      state.trades.unshift({
        id, contract: ticker.contract, side: signal.side, entry, qty, margin, leverage,
        entryFee, exitFee: 0, totalFees: entryFee, grossPnl: 0,
        fundingPayment: 0, netPnl: null, status: "open",
        reason: signal.reason, openedAt: new Date(now).toISOString()
      });

      state.positions.push({
        id, openTradeId: id, contract: ticker.contract, side: signal.side,
        entryPrice: entry, lastPrice: ticker.last, qty, margin, leverage,
        entryFee, unrealized: 0, fundingAccrued: 0, nextFundingTs,
        fundingInterval, openedAt: new Date(now).toISOString()
      });
    }

    state.lastSignals = snapshots.slice(0, 12).map(({ ticker, candles }) => {
      const closed = candles.slice(0, -1);
      return { ...evaluate(closed, ticker.fundingRate), contract: ticker.contract,
        last: ticker.last, fundingRate: ticker.fundingRate };
    });
    state.trades = state.trades.slice(0, 500);
    state.lastCycle = new Date().toISOString();
    if (!state.lastError) state.lastError = null;
    await persist();
  } catch (error) {
    state.lastError = String(error?.message || error);
    await persist();
  } finally {
    cycleBusy = false;
  }
}

app.get("/health", (req, res) => res.json({ ok: true, service: "gate-paper-engine", running: state.running }));
app.get("/api/status", (req, res) => res.json({
  running: state.running, mode: "PAPER_ONLY", initialEquity: state.initialEquity,
  equity: markEquity(), cash: state.cash, realizedPnl: state.realizedPnl,
  fundingPaidTotal: state.fundingPaidTotal, positions: state.positions.length,
  lastCycle: state.lastCycle, lastError: state.lastError, lastSignals: state.lastSignals
}));
app.get("/api/markets", async (req, res) => {
  try {
    const markets = (await getTickers()).map(normalizeTicker)
      .filter(x => x.contract?.endsWith("_USDT"))
      .sort((a, b) => b.volumeUsd - a.volumeUsd).slice(0, 30);
    res.json(markets);
  } catch (error) { res.status(502).json({ error: error.message }); }
});
app.get("/api/positions", (req, res) => res.json(state.positions));
app.get("/api/trades", (req, res) => res.json(state.trades.slice(0, 300)));
app.post("/api/control/start", auth, async (req, res) => {
  state.running = true; state.lastError = null; await persist(); processCycle();
  res.json({ ok: true, running: true, mode: "PAPER_ONLY" });
});
app.post("/api/control/stop", auth, async (req, res) => {
  state.running = false; await persist(); res.json({ ok: true, running: false });
});
app.post("/api/control/reset", auth, async (req, res) => {
  if (state.running) return res.status(409).json({ error: "请先停止机器人" });
  state = { ...DEFAULTS }; await persist(); res.json({ ok: true, equity: markEquity() });
});
app.get("/", (req, res) => res.type("text").send("Gate Auto Paper Engine V3.2 is running."));

await load();
setInterval(() => { if (state.running) processCycle(); }, POLL_MS);
app.listen(PORT, "0.0.0.0", () => console.log("paper engine listening on " + PORT));
