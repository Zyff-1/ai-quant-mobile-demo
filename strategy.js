const mean = xs => xs.reduce((a,b)=>a+b,0)/xs.length;

export function ema(values, period) {
  if (values.length < period) return [];
  const k = 2/(period+1);
  let current = mean(values.slice(0,period));
  const out = Array(period-1).fill(null);
  out.push(current);
  for (let i=period;i<values.length;i++) {
    current = values[i]*k + current*(1-k);
    out.push(current);
  }
  return out;
}

export function rsi(values, period=14) {
  if (values.length <= period) return null;
  let gains=0, losses=0;
  for(let i=1;i<=period;i++) {
    const d=values[i]-values[i-1];
    if(d>0) gains+=d; else losses-=d;
  }
  let avgGain=gains/period, avgLoss=losses/period;
  for(let i=period+1;i<values.length;i++) {
    const d=values[i]-values[i-1];
    avgGain=(avgGain*(period-1)+Math.max(d,0))/period;
    avgLoss=(avgLoss*(period-1)+Math.max(-d,0))/period;
  }
  if(avgLoss===0) return 100;
  return 100-100/(1+avgGain/avgLoss);
}

export function atr(candles, period=14) {
  if(candles.length <= period) return null;
  const tr=[];
  for(let i=1;i<candles.length;i++) {
    const p=candles[i-1].c, c=candles[i];
    tr.push(Math.max(c.h-c.l,Math.abs(c.h-p),Math.abs(c.l-p)));
  }
  return mean(tr.slice(-period));
}

/**
 * Explainable rules engine, not a predictive ML model.
 * Returns flat/long/short and a confidence-like rule score.
 */
export function evaluate(candles, fundingRate=0) {
  const closes=candles.map(x=>x.c);
  if(closes.length<60) return {side:"flat",score:0,reason:"历史 K 线不足"};
  const fast=ema(closes,9), slow=ema(closes,21);
  const r=rsi(closes,14), a=atr(candles,14);
  const i=closes.length-1, prev=i-1;
  const trendUp=fast[i]>slow[i] && fast[i]>fast[prev];
  const trendDown=fast[i]<slow[i] && fast[i]<fast[prev];
  const momentum=(closes[i]-closes[i-4])/closes[i-4];
  const volRatio=a/closes[i];
  let long=0, short=0, notes=[];
  if(trendUp){long+=2;notes.push("EMA 趋势向上");}
  if(trendDown){short+=2;notes.push("EMA 趋势向下");}
  if(momentum>0.002){long+=1;notes.push("短周期动量向上");}
  if(momentum< -0.002){short+=1;notes.push("短周期动量向下");}
  if(r>=45 && r<=68) long+=1;
  if(r>=32 && r<=55) short+=1;
  if(fundingRate>0.0008) long-=1;
  if(fundingRate< -0.0008) short-=1;
  if(volRatio>0.035) return {side:"flat",score:0,rsi:r,atr:a,reason:"波动率过高，风险过滤"};
  const side=long>=3 && long>short ? "long" : short>=3 && short>long ? "short" : "flat";
  return {side,score:Math.max(long,short),rsi:r,atr:a,reason:side==="flat"?"信号不足，保持观望":notes.join("；")};
}
