import express from "express";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { getTickers, getCandles, normalizeTicker } from "./lib/gate.js";
import { evaluate } from "./lib/strategy.js";

const app=express();
app.use(express.json({limit:"64kb"}));
const PORT=Number(process.env.PORT||8080);
const TOKEN=process.env.CONTROL_TOKEN||"";
const DATA_DIR=process.env.DATA_DIR||"./data";
const STATE_FILE=path.join(DATA_DIR,"state.json");
const POLL_MS=Math.max(30,Number(process.env.POLL_SECONDS||60))*1000;
const DEFAULTS={
  running:false, initialEquity:10000, cash:10000, realizedPnl:0,
  feeRate:0.0005, slippageRate:0.0002, riskPerTrade:0.005,
  maxOpenPositions:3, maxDailyLoss:0.03, dailyStartEquity:10000,
  dailyDate:new Date().toISOString().slice(0,10), positions:[], trades:[],
  lastSignals:[], lastCycle:null, lastError:null, version:3
};
let state={...DEFAULTS}, cycleBusy=false, lastProcessed={};

async function persist(){
  await fs.mkdir(DATA_DIR,{recursive:true});
  const tmp=STATE_FILE+".tmp";
  await fs.writeFile(tmp,JSON.stringify(state,null,2));
  await fs.rename(tmp,STATE_FILE);
}
async function load(){
  try { state={...DEFAULTS,...JSON.parse(await fs.readFile(STATE_FILE,"utf8"))}; }
  catch { await persist(); }
  // Safe restart: never resume autonomous execution without explicit user start.
  state.running=false;
  await persist();
}
function auth(req,res,next){
  if(!TOKEN) return res.status(503).json({error:"服务端未设置 CONTROL_TOKEN，控制接口已锁定"});
  const token=(req.headers.authorization||"").replace(/^Bearer\s+/i,"");
  if(token!==TOKEN) return res.status(401).json({error:"控制令牌无效"});
  next();
}
function dayKey(){return new Date().toISOString().slice(0,10);}
function markEquity(prices={}){
  return state.cash + state.positions.reduce((sum,p)=>{
    const px=prices[p.contract]||p.lastPrice||p.entryPrice;
    return sum + p.margin + p.unrealized;
  },0);
}
function closePosition(p,price,reason){
  const exit=price*(p.side==="long"?1-state.slippageRate:1+state.slippageRate);
  const gross=(exit-p.entryPrice)*p.qty*(p.side==="long"?1:-1);
  const fee=exit*p.qty*state.feeRate;
  const net=gross-fee;
  state.cash+=p.margin+net;
  state.realizedPnl+=net;
  state.trades.unshift({id:crypto.randomUUID(),contract:p.contract,side:p.side,entry:p.entryPrice,exit,qty:p.qty,netPnl:net,fee:p.entryFee+fee,reason,closedAt:new Date().toISOString()});
  state.positions=state.positions.filter(x=>x.id!==p.id);
}
async function processCycle(){
  if(cycleBusy||!state.running) return;
  cycleBusy=true;
  try{
    const raw=await getTickers();
    const tickers=raw.map(normalizeTicker).filter(t=>t.contract?.endsWith("_USDT")&&t.last>0&&t.volumeUsd>2_000_000)
      .sort((a,b)=>b.volumeUsd-a.volumeUsd).slice(0,12);
    const signals=[];
    for(const t of tickers){
      const candles=await getCandles(t.contract,"5m",100);
      if(candles.length<60) continue;
      const closed=candles.slice(0,-1);
      const latest=closed.at(-1);
      if(!latest) continue;
      const signal=evaluate(closed,t.fundingRate);
      signals.push({...signal,contract:t.contract,last:t.last,volumeUsd:t.volumeUsd,fundingRate:t.fundingRate,candleTime:latest.t});
      const held=state.positions.find(p=>p.contract===t.contract);
      if(held){
        const px=t.markPrice||t.last;
        const pnlPct=(px-held.entryPrice)/held.entryPrice*(held.side==="long"?1:-1);
        held.unrealized=pnlPct*held.margin*held.leverage;
        held.lastPrice=px;
        if(pnlPct<=-0.015) closePosition(held,px,"自动止损");
        else if(pnlPct>=0.03) closePosition(held,px,"自动止盈");
        else if(signal.side!=="flat"&&signal.side!==held.side) closePosition(held,px,"反向信号平仓");
      }
      if(signal.side!=="flat"&&!state.positions.some(p=>p.contract===t.contract)&&state.positions.length<state.maxOpenPositions){
        if(lastProcessed[t.contract]===latest.t) continue;
        lastProcessed[t.contract]=latest.t;
        const equity=markEquity();
        const dayLoss=(state.dailyStartEquity-equity)/state.dailyStartEquity;
        if(dayLoss>=state.maxDailyLoss) { state.running=false; state.lastError="触发每日亏损熔断，机器人已停止"; break; }
        const riskBudget=equity*state.riskPerTrade;
        const stopDistance=Math.max((signal.atr||t.last*0.01)*1.8,t.last*0.004);
        const qty=riskBudget/stopDistance;
        const leverage=2;
        const margin=qty*t.last/leverage;
        if(margin>state.cash*0.30||margin<=0) continue;
        const entry=t.last*(signal.side==="long"?1+state.slippageRate:1-state.slippageRate);
        const entryFee=entry*qty*state.feeRate;
        if(margin+entryFee>state.cash) continue;
        state.cash-=margin+entryFee;
        state.positions.push({id:crypto.randomUUID(),contract:t.contract,side:signal.side,entryPrice:entry,lastPrice:t.last,qty,margin,leverage,entryFee,unrealized:0,openedAt:new Date().toISOString(),stopDistance});
        state.trades.unshift({id:crypto.randomUUID(),contract:t.contract,side:signal.side,entry,qty,netPnl:null,reason:signal.reason,openedAt:new Date().toISOString(),status:"open"});
      }
    }
    const today=dayKey();
    if(today!==state.dailyDate){state.dailyDate=today;state.dailyStartEquity=markEquity();state.dailyDate=today;}
    state.lastSignals=signals.slice(0,12);
    state.lastCycle=new Date().toISOString();
    state.lastError=null;
    await persist();
  }catch(e){state.lastError=String(e.message||e);await persist();}
  finally{cycleBusy=false;}
}
app.get("/health",(req,res)=>res.json({ok:true,service:"gate-paper-engine",running:state.running}));
app.get("/api/status",(req,res)=>res.json({running:state.running,equity:markEquity(),cash:state.cash,realizedPnl:state.realizedPnl,positions:state.positions.length,lastCycle:state.lastCycle,lastError:state.lastError,lastSignals:state.lastSignals,mode:"PAPER_ONLY"}));
app.get("/api/markets",async(req,res)=>{try{const t=(await getTickers()).map(normalizeTicker).filter(x=>x.contract?.endsWith("_USDT")).sort((a,b)=>b.volumeUsd-a.volumeUsd).slice(0,30);res.json(t);}catch(e){res.status(502).json({error:e.message});}});
app.get("/api/positions",(req,res)=>res.json(state.positions));
app.get("/api/trades",(req,res)=>res.json(state.trades.slice(0,300)));
app.post("/api/control/start",auth,async(req,res)=>{state.running=true;state.lastError=null;await persist();processCycle();res.json({ok:true,running:true,mode:"PAPER_ONLY"});});
app.post("/api/control/stop",auth,async(req,res)=>{state.running=false;await persist();res.json({ok:true,running:false});});
app.post("/api/control/reset",auth,async(req,res)=>{if(state.running)return res.status(409).json({error:"请先停止机器人"});state={...DEFAULTS};lastProcessed={};await persist();res.json({ok:true});});
app.get("/",(req,res)=>res.type("text").send("Gate Auto Paper Engine V3 is running."));
await load();
setInterval(()=>{if(state.running)processCycle();},POLL_MS);
app.listen(PORT,"0.0.0.0",()=>console.log(`paper engine listening on ${PORT}`));
