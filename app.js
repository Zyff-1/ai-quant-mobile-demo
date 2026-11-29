(() => {
  "use strict";
  const API = "https://api.gateio.ws/api/v4";
  const $ = (id) => document.getElementById(id);
  const fmt = (n, d=2) => Number.isFinite(Number(n)) ? Number(n).toLocaleString("en-US",{minimumFractionDigits:d,maximumFractionDigits:d}) : "--";
  const money = (n) => `${n < 0 ? "-" : ""}$${fmt(Math.abs(n))}`;
  const state = {
    symbol:"BTC_USDT", interval:"5m", ticker:null, candles:[], book:null, side:"long",
    bot:false, botTimer:null, lastBotCandle:null,
    account: { initial:10000, realized:0, positions:[], history:[] },
    fee:0.0005, slippage:0.0002
  };
  const loadAccount = () => {
    try {
      const saved = JSON.parse(localStorage.getItem("quantDeskAccount"));
      if (saved && saved.initial && Array.isArray(saved.positions) && Array.isArray(saved.history)) state.account=saved;
    } catch(e) {}
  };
  const saveAccount = () => { try { localStorage.setItem("quantDeskAccount",JSON.stringify(state.account)); } catch(e) {} };
  const num = (id, fallback) => { const v=Number($(id).value); return Number.isFinite(v)&&v>0?v:fallback; };
  async function api(path) {
    const r = await fetch(API+path,{headers:{Accept:"application/json"},cache:"no-store"});
    if(!r.ok) throw new Error(`Gate API ${r.status}`);
    return r.json();
  }
  function setConnection(ok,msg) { $("connectionText").textContent=msg; $("connectionText").style.color=ok?"#16c784":"#ea5455"; }
  async function refreshTicker() {
    const rows=await api(`/futures/usdt/tickers?contract=${state.symbol}`);
    state.ticker=Array.isArray(rows)?rows[0]:null;
    if(!state.ticker) throw new Error("未取得合约行情");
    renderTicker(); renderAccount(); renderPositions();
  }
  async function refreshCandles() {
    const rows=await api(`/futures/usdt/candlesticks?contract=${state.symbol}&interval=${state.interval}&limit=300`);
    state.candles=(rows||[]).map(x=>({t:Number(x.t),o:Number(x.o),h:Number(x.h),l:Number(x.l),c:Number(x.c),v:Number(x.v||0)})).filter(x=>x.t&&x.c>0).sort((a,b)=>a.t-b.t);
    drawChart();
  }
  async function refreshBook() {
    const b=await api(`/futures/usdt/order_book?contract=${state.symbol}&limit=8`);
    state.book=b; renderBook();
  }
  async function refreshAll() {
    try {
      await Promise.all([refreshTicker(),refreshCandles(),refreshBook()]);
      setConnection(true,"Gate 行情已连接");
      $("chartMessage").style.display=state.candles.length?"none":"grid";
      if(state.bot) evaluateBot();
    } catch(e) {
      setConnection(false,"行情连接失败");
      $("chartMessage").textContent="行情加载失败，请稍后刷新";
      $("chartMessage").style.display="grid";
      console.error(e);
    }
  }
  function renderTicker() {
    const t=state.ticker, last=Number(t.last), change=Number(t.change_percentage);
    $("symbolName").textContent=state.symbol;
    $("lastPrice").textContent=fmt(last,last>100?2:4);
    $("change24").textContent=`${change>=0?"+":""}${fmt(change,2)}%`;
    $("change24").className=`change ${change>=0?"positive":"negative"}`;
    $("markPrice").textContent=fmt(t.mark_price,last>100?2:4);
    $("indexPrice").textContent=fmt(t.index_price,last>100?2:4);
    $("fundingRate").textContent=`${fmt(Number(t.funding_rate)*100,4)}%`;
    $("volume24").textContent=compact(Number(t.volume_24h_quote||t.volume_24h||0));
    $("depthMid").textContent=fmt(last,last>100?2:4);
  }
  function compact(n){if(!Number.isFinite(n))return "--";if(n>=1e9)return (n/1e9).toFixed(2)+"B";if(n>=1e6)return (n/1e6).toFixed(2)+"M";if(n>=1e3)return (n/1e3).toFixed(2)+"K";return fmt(n);}
  function renderBook() {
    const b=state.book;if(!b)return;
    const asks=(b.asks||[]).slice(0,8).reverse(), bids=(b.bids||[]).slice(0,8);
    const max=Math.max(1,...asks.map(x=>Number(x.s)),...bids.map(x=>Number(x.s)));
    $("asks").innerHTML=asks.map(x=>depthRow(x,max,"ask")).join("");
    $("bids").innerHTML=bids.map(x=>depthRow(x,max,"bid")).join("");
  }
  function depthRow(x,max,cls){return `<div class="depth-row ${cls}" style="--depth:${Math.max(2,Number(x.s)/max*100)}%"><span>${fmt(Number(x.p),2)}</span><span>${fmt(Number(x.s),3)}</span></div>`;}
  function drawChart() {
    const canvas=$("priceChart"),wrap=canvas.parentElement,rect=wrap.getBoundingClientRect(),dpr=window.devicePixelRatio||1;
    canvas.width=Math.max(1,rect.width*dpr);canvas.height=Math.max(1,rect.height*dpr);
    const ctx=canvas.getContext("2d");ctx.scale(dpr,dpr);
    const w=rect.width,h=rect.height, data=state.candles.slice(-100);
    ctx.clearRect(0,0,w,h);
    if(data.length<2)return;
    const min=Math.min(...data.map(x=>x.l)),max=Math.max(...data.map(x=>x.h)),pad=18,top=12,bottom=25;
    const y=p=>top+(max-p)/(max-min||1)*(h-top-bottom), step=(w-pad*2)/data.length,cw=Math.max(2,step*.58);
    ctx.strokeStyle="#24354c";ctx.lineWidth=1;ctx.fillStyle="#8192aa";ctx.font="10px sans-serif";
    for(let i=0;i<5;i++){const yy=top+i*(h-top-bottom)/4;ctx.beginPath();ctx.moveTo(0,yy);ctx.lineTo(w,yy);ctx.stroke();const p=max-i*(max-min)/4;ctx.fillText(fmt(p,p>100?0:3),4,Math.max(10,yy-3));}
    data.forEach((c,i)=>{const x=pad+i*step+step/2,up=c.c>=c.o,color=up?"#16c784":"#ea5455";ctx.strokeStyle=color;ctx.fillStyle=color;ctx.beginPath();ctx.moveTo(x,y(c.h));ctx.lineTo(x,y(c.l));ctx.stroke();const yo=y(Math.max(c.o,c.c)),hh=Math.max(1,Math.abs(y(c.o)-y(c.c)));ctx.fillRect(x-cw/2,yo,cw,hh);});
    ctx.fillStyle="#8192aa";ctx.fillText(new Date(data[0].t*1000).toLocaleTimeString(),pad,h-5);ctx.textAlign="right";ctx.fillText(new Date(data[data.length-1].t*1000).toLocaleTimeString(),w-3,h-5);ctx.textAlign="left";
  }
  function ema(values,period){const k=2/(period+1),out=[];let prev=values[0];values.forEach((v,i)=>{prev=i===0?v:v*k+prev*(1-k);out.push(prev);});return out;}
  function rsi(values,period=14){const out=Array(values.length).fill(50);let gains=0,losses=0;for(let i=1;i<=period&&i<values.length;i++){const d=values[i]-values[i-1];gains+=Math.max(0,d);losses+=Math.max(0,-d);}let ag=gains/period,al=losses/period;for(let i=period;i<values.length;i++){if(i>period){const d=values[i]-values[i-1];ag=(ag*(period-1)+Math.max(0,d))/period;al=(al*(period-1)+Math.max(0,-d))/period;}out[i]=al===0?100:100-100/(1+ag/al);}return out;}
  function indicators(data){const c=data.map(x=>x.c);return {fast:ema(c,9),slow:ema(c,21),rsi:rsi(c,14)};}
  function signalAt(data,idx,ind){if(idx<22)return null;const p=idx-1,i=idx;const up=ind.fast[p]<=ind.slow[p]&&ind.fast[i]>ind.slow[i],down=ind.fast[p]>=ind.slow[p]&&ind.fast[i]<ind.slow[i];if(up&&ind.rsi[i]<70)return "long";if(down&&ind.rsi[i]>30)return "short";return null;}
  function calcUnrealized(){const p=state.account.positions;return p.reduce((s,x)=>s+pnl(x,Number(state.ticker?.mark_price||state.ticker?.last||x.entry)),0);}
  function pnl(pos,price){return (price-pos.entry)*pos.qty*(pos.side==="long"?1:-1);}
  function renderAccount(){
    const a=state.account,un=calcUnrealized(),used=a.positions.reduce((s,p)=>s+p.margin,0),equity=a.initial+a.realized+un;
    $("equity").textContent=money(equity);$("available").textContent=money(equity-used);$("unrealized").textContent=money(un);$("realized").textContent=money(a.realized);
    $("unrealized").className=un>=0?"positive":"negative";$("realized").className=a.realized>=0?"positive":"negative";
  }
  function renderPositions(){
    const ps=state.account.positions;$("positionCount").textContent=`${ps.length} 个仓位`;
    if(!ps.length){$("positionsBody").innerHTML='<tr><td colspan="8" class="empty">暂无持仓</td></tr>';renderAccount();return;}
    $("positionsBody").innerHTML=ps.map(p=>{const mark=Number(state.ticker?.mark_price||state.ticker?.last||p.entry),u=pnl(p,mark);return `<tr><td>${p.symbol}</td><td class="${p.side==="long"?"direction-long":"direction-short"}">${p.side==="long"?"做多":"做空"}</td><td>${fmt(p.qty,5)}</td><td>${fmt(p.entry,2)}</td><td>${fmt(mark,2)}</td><td>${p.leverage}x</td><td class="${u>=0?"positive":"negative"}">${money(u)}</td><td><button class="close-btn" data-close="${p.id}">平仓</button></td></tr>`}).join("");
    renderAccount();
  }
  function renderHistory(){
    const h=state.account.history.slice(0,50);
    $("historyBody").innerHTML=h.length?h.map(x=>`<tr><td>${new Date(x.time).toLocaleString()}</td><td>${x.symbol}</td><td class="${x.action.includes("多")?"direction-long":x.action.includes("空")?"direction-short":""}">${x.action}</td><td>${fmt(x.price,2)}</td><td>${money(x.margin)}</td><td class="${x.pnl>=0?"positive":"negative"}">${money(x.pnl)}</td><td>${x.source}</td></tr>`).join(""):'<tr><td colspan="7" class="empty">暂无成交记录</td></tr>';
  }
  function log(action,price,margin,pnlValue,source,symbol=state.symbol){state.account.history.unshift({time:Date.now(),symbol,action,price,margin,pnl:pnlValue,source});state.account.history=state.account.history.slice(0,500);saveAccount();renderHistory();}
  function openPosition(side,margin,leverage,source){
    const price=Number(state.ticker?.last);if(!(price>0)){alert("当前行情不可用，无法模拟下单");return false;}
    const equity=state.account.initial+state.account.realized+calcUnrealized(),used=state.account.positions.reduce((s,p)=>s+p.margin,0);
    if(margin>equity-used){alert("可用余额不足，请降低保证金或杠杆");return false;}
    const fill=price*(side==="long"?1+state.slippage:1-state.slippage),qty=margin*leverage/fill,fee=margin*leverage*state.fee;
    state.account.realized-=fee;
    const pos={id:Date.now()+Math.random(),symbol:state.symbol,side,entry:fill,qty,margin,leverage,fee,tp:num("tpInput",3),sl:num("slInput",1.5),source};
    state.account.positions.push(pos);log(side==="long"?"开多":"开空",fill,margin,-fee,source);renderPositions();return true;
  }
  function closePosition(id,source="手动平仓"){
    const idx=state.account.positions.findIndex(p=>String(p.id)===String(id));if(idx<0)return;
    const p=state.account.positions[idx],raw=Number(state.ticker?.last||p.entry),price=raw*(p.side==="long"?1-state.slippage:1+state.slippage),gross=pnl(p,price),fee=price*p.qty*state.fee,net=gross-fee;
    state.account.realized+=net;state.account.positions.splice(idx,1);
    log(p.side==="long"?"平多":"平空",price,p.margin,net,source,p.symbol);saveAccount();renderPositions();
  }
  function checkRisk(){
    const mark=Number(state.ticker?.mark_price||state.ticker?.last);if(!(mark>0))return;
    [...state.account.positions].forEach(p=>{const pct=(mark-p.entry)/p.entry*(p.side==="long"?1:-1)*100;if(p.tp>0&&pct>=p.tp)closePosition(p.id,"止盈");else if(p.sl>0&&pct<=-p.sl)closePosition(p.id,"止损");});
  }
  function evaluateBot(){
    if(!state.bot||state.candles.length<30)return;
    const idx=state.candles.length-2, candle=state.candles[idx];if(state.lastBotCandle===candle.t)return;state.lastBotCandle=candle.t;
    const ind=indicators(state.candles),signal=signalAt(state.candles,idx,ind);
    $("lastSignal").textContent=`${new Date(candle.t*1000).toLocaleTimeString()} · RSI ${fmt(ind.rsi[idx],1)} · ${signal?signal==="long"?"出现做多信号":"出现做空信号":"无新信号"}`;
    if(!signal)return;
    const existing=state.account.positions.filter(p=>p.symbol===state.symbol);
    existing.forEach(p=>{if(p.side!==signal)closePosition(p.id,"策略反向信号");});
    if(!state.account.positions.some(p=>p.symbol===state.symbol&&p.side===signal))openPosition(signal,num("marginInput",100),Math.min(50,num("leverageInput",3)),"自动策略");
  }
  function startBot(){if(state.bot)return;state.bot=true;state.lastBotCandle=null;$("botState").textContent="运行中";$("botState").className="state-pill running";$("startBot").disabled=true;$("stopBot").disabled=false;evaluateBot();state.botTimer=setInterval(async()=>{try{await refreshTicker();checkRisk();await refreshCandles();evaluateBot();}catch(e){console.warn(e);}},15000);}
  function stopBot(){state.bot=false;clearInterval(state.botTimer);$("botState").textContent="已停止";$("botState").className="state-pill stopped";$("startBot").disabled=false;$("stopBot").disabled=true;}
  function backtest(){
    const data=state.candles;if(data.length<40){alert("K线数量不足，无法回测");return;}
    const ind=indicators(data),margin=num("marginInput",100),lev=Math.min(50,num("leverageInput",3));let pos=null,bal=10000,peak=bal,maxDD=0,trades=0,wins=0;
    for(let i=22;i<data.length-1;i++){
      const price=data[i].c,sig=signalAt(data,i,ind);
      if(pos){
        const pct=(price-pos.entry)/pos.entry*(pos.side==="long"?1:-1)*100;
        const exit=(pos.side==="long"&&sig==="short")||(pos.side==="short"&&sig==="long")||(num("tpInput",3)>0&&pct>=num("tpInput",3))||(num("slInput",1.5)>0&&pct<=-num("slInput",1.5))||i===data.length-2;
        if(exit){const close=data[i+1].o*(pos.side==="long"?1-state.slippage:1+state.slippage),gross=(close-pos.entry)*pos.qty*(pos.side==="long"?1:-1),fees=(pos.entry*pos.qty+close*pos.qty)*state.fee,net=gross-fees;bal+=net;trades++;if(net>0)wins++;pos=null;}
      }
      if(!pos&&sig){const fill=data[i+1].o*(sig==="long"?1+state.slippage:1-state.slippage),qty=margin*lev/fill;pos={side:sig,entry:fill,qty};}
      peak=Math.max(peak,bal);maxDD=Math.max(maxDD,(peak-bal)/peak*100);
    }
    const ret=(bal/10000-1)*100;$("btReturn").textContent=`${ret>=0?"+":""}${fmt(ret,2)}%`;$("btReturn").className=ret>=0?"positive":"negative";$("btWin").textContent=trades?`${fmt(wins/trades*100,1)}%`:"—";$("btTrades").textContent=trades;$("btDrawdown").textContent=`${fmt(maxDD,2)}%`;$("btNote").textContent=`样本 ${data.length} 根 ${state.interval} K 线；初始权益 10,000 USDT；单笔保证金 ${fmt(margin)} USDT、${lev}x；手续费按单边 0.05%估算，未模拟资金费率与强平机制。`;
  }
  function updateOrderEstimate(){const v=num("manualMargin",100)*num("manualLeverage",3);$("orderValue").textContent=`${fmt(v)} USDT`;$("placeOrder").textContent=state.side==="long"?"开多仓":"开空仓";$("placeOrder").style.background=state.side==="long"?"#16c784":"#ea5455";$("placeOrder").style.color="#07131d";}
  function switchSymbol(symbol){if(state.symbol===symbol)return;state.symbol=symbol;$("coinSelect").value=symbol;state.lastBotCandle=null;refreshAll();}
  $("coinSelect").addEventListener("change",e=>switchSymbol(e.target.value));
  document.querySelectorAll(".feature-tab").forEach(b=>b.addEventListener("click",()=>{
    document.body.dataset.tab=b.dataset.tab;
    document.querySelectorAll(".feature-tab").forEach(x=>x.classList.toggle("active",x===b));
    if(b.dataset.tab==="market"){setTimeout(()=>{if(state.candles.length)drawChart();},30);}
  }));
  document.body.dataset.tab="market";
  document.querySelectorAll(".intervals button").forEach(b=>b.addEventListener("click",()=>{state.interval=b.dataset.interval;document.querySelectorAll(".intervals button").forEach(x=>x.classList.toggle("active",x===b));refreshCandles().then(()=>{if(state.bot)evaluateBot();}).catch(console.error);}));
  document.querySelectorAll(".side-tabs button").forEach(b=>b.addEventListener("click",()=>{state.side=b.dataset.side;document.querySelectorAll(".side-tabs button").forEach(x=>x.classList.toggle("active",x===b));updateOrderEstimate();}));
  $("manualMargin").addEventListener("input",updateOrderEstimate);$("manualLeverage").addEventListener("change",updateOrderEstimate);
  $("placeOrder").addEventListener("click",()=>openPosition(state.side,num("manualMargin",100),Math.min(50,num("manualLeverage",3)),"手动模拟"));
  $("startBot").addEventListener("click",startBot);$("stopBot").addEventListener("click",stopBot);
  $("runBacktest").addEventListener("click",backtest);$("refreshBtn").addEventListener("click",refreshAll);
  $("positionsBody").addEventListener("click",e=>{const b=e.target.closest("[data-close]");if(b)closePosition(b.dataset.close);});
  $("resetAccount").addEventListener("click",()=>{if(!confirm("确定清空模拟账户、持仓和成交记录？"))return;stopBot();state.account={initial:10000,realized:0,positions:[],history:[]};saveAccount();renderAllLocal();});
  $("exportCsv").addEventListener("click",()=>{const rows=[["时间","合约","操作","价格","保证金","已实现盈亏","来源"],...state.account.history.map(x=>[new Date(x.time).toISOString(),x.symbol,x.action,x.price,x.margin,x.pnl,x.source])];const csv="\uFEFF"+rows.map(r=>r.map(v=>`"${String(v).replaceAll('"','""')}"`).join(",")).join("\n");const a=document.createElement("a");a.href=URL.createObjectURL(new Blob([csv],{type:"text/csv;charset=utf-8"}));a.download="quant-desk-trades.csv";a.click();URL.revokeObjectURL(a.href);});
  function renderAllLocal(){renderAccount();renderPositions();renderHistory();}
  window.addEventListener("resize",()=>{if(state.candles.length)drawChart();});
  loadAccount();renderAllLocal();updateOrderEstimate();refreshAll();setInterval(async()=>{try{await refreshTicker();checkRisk();}catch(e){setConnection(false,"行情更新失败");}},5000);
})();