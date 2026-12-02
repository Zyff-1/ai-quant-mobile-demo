const BASE = "https://api.gateio.ws/api/v4";
const cache = new Map();

async function get(path, ttlMs = 5000) {
  const now = Date.now();
  const cached = cache.get(path);
  if (cached && now - cached.at < ttlMs) return cached.value;

  const response = await fetch(`${BASE}${path}`, {
    headers: { Accept: "application/json", "User-Agent": "QuantDesk-PaperBot/3.2" },
    signal: AbortSignal.timeout(10000)
  });
  if (!response.ok) throw new Error(`Gate API ${response.status}: ${path}`);
  const value = await response.json();
  cache.set(path, { at: now, value });
  return value;
}

export async function getTickers() {
  return get("/futures/usdt/tickers", 5000);
}

export async function getCandles(contract, interval = "5m", limit = 100) {
  const path = `/futures/usdt/candlesticks?contract=${encodeURIComponent(contract)}&interval=${interval}&limit=${limit}`;
  const rows = await get(path, 15000);
  return rows.map(r => ({
    t: Number(r.t), v: Number(r.v), c: Number(r.c),
    h: Number(r.h), l: Number(r.l), o: Number(r.o)
  })).filter(x => [x.t, x.c, x.h, x.l, x.o].every(Number.isFinite)).sort((a, b) => a.t - b.t);
}

export function normalizeTicker(t) {
  return {
    contract: t.contract,
    last: Number(t.last),
    volumeUsd: Number(t.volume_24h_quote || t.volume_24h) || 0,
    changePct: Number(t.change_percentage) || 0,
    fundingRate: Number(t.funding_rate) || 0,
    fundingNextApply: Number(t.funding_next_apply) || 0,
    fundingInterval: Number(t.funding_interval) || 28800,
    markPrice: Number(t.mark_price) || Number(t.last)
  };
}
