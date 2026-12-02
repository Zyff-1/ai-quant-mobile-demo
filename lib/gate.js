const BASE = "https://api.gateio.ws/api/v4";

async function get(path) {
  const response = await fetch(`${BASE}${path}`, {
    headers: { "Accept": "application/json", "User-Agent": "QuantDesk-PaperBot/3.0" },
    signal: AbortSignal.timeout(12000)
  });
  if (!response.ok) throw new Error(`Gate API ${response.status}: ${path}`);
  return response.json();
}

export async function getTickers() {
  return get("/futures/usdt/tickers");
}

export async function getCandles(contract, interval = "5m", limit = 120) {
  const rows = await get(`/futures/usdt/candlesticks?contract=${encodeURIComponent(contract)}&interval=${interval}&limit=${limit}`);
  return rows.map(r => ({
    t: Number(r.t), v: Number(r.v), c: Number(r.c),
    h: Number(r.h), l: Number(r.l), o: Number(r.o)
  })).filter(x => [x.t,x.c,x.h,x.l,x.o].every(Number.isFinite)).sort((a,b) => a.t-b.t);
}

export function normalizeTicker(t) {
  return {
    contract: t.contract,
    last: Number(t.last),
    volumeUsd: Number(t.volume_24h) || 0,
    changePct: Number(t.change_percentage) || 0,
    fundingRate: Number(t.funding_rate) || 0,
    markPrice: Number(t.mark_price) || Number(t.last)
  };
}
