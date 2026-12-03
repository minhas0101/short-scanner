"use strict";
// PAPER-TRADING BOT (virtual trades, real prices). No API key needed.
// The strategy code between the STRATEGY markers is copied word for word from index.html.
const fs=require("fs");
const F="https://fapi.binance.com/",TOP=20,MINVOL=10e6,SIG=["FULL","GREEN","LIGHT"],PUMP=+process.env.PUMP||20;
const CFG={equity:+process.env.EQUITY||1000,risk:{FULL:1,GREEN:.75,LIGHT:.5},maxOpen:3,dayLossPct:3,maxLev:3,fee:.0005,slip:.0005,limitHours:8,holdHours:24,half:.5};
const SF=process.env.STATE_FILE||"bot-state.json";
// ---- STRATEGY START (same as index.html) ----
const avg=a=>a.length?a.reduce((x,y)=>x+y,0)/a.length:0,mx=a=>Math.max(...a),mn=a=>Math.min(...a);
const med=a=>{const s=[...a].sort((x,y)=>x-y),m=s.length>>1;return s.length?(s.length%2?s[m]:(s[m-1]+s[m])/2):0};
const fp=x=>+x.toPrecision(5),esc=s=>String(s).replace(/[&<>"]/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;"}[c]));
const mk=k=>({o:+k[1],h:+k[2],l:+k[3],c:+k[4],v:+k[5],tb:+k[9]||0,t:+k[0]}),rg=x=>x.h-x.l||1e-12,up=x=>(x.h-Math.max(x.o,x.c))/rg(x);
function analyze(t,k15,k1h,k1d,oiH,pi,btc){
  const c=k15.map(mk).slice(0,-1),H=k1h.map(mk).slice(0,-1),D=k1d.map(mk),n=c.length;
  if(n<60||H.length<30)return null;
  const price=+t.lastPrice,pct24=+t.priceChangePercent,L=c[n-1],P=c[n-2],h1=H[H.length-1];
  let pk=0,pj=0;c.slice(-32).forEach((x,i)=>{if(x.h>pk){pk=x.h;pj=i}});
  const pI=n-32+pj,peak=Math.max(pk,price);
  let li=0;for(let i=0;i<=pI;i++)if(c[i].l<c[li].l)li=i;
  let hI=0;for(let i=1;i<n;i++)if(c[i].h>c[hI].h)hI=i;
  const pump=(c[hI].h/mn(c.slice(0,hI+1).map(x=>x.l))-1)*100;
  if(pump<PUMP&&pct24<PUMP)return null;
  // 1 relative volume (last 1h vs 7-day hourly median), selling present
  const rv1=h1.v/(med(H.slice(-169,-1).map(x=>x.v))||1),sell=h1.c<h1.o||up(h1)>=.4;
  const p1=rv1>=2?(sell?1:.5):0;
  // 2 volume climax near the peak
  const m15=med(c.map(x=>x.v))||1,cl=c.slice(-16).filter(x=>x.v>=3*m15);
  const p2=cl.length&&cl.length<=2&&cl.some(x=>(up(x)>=.4||x.c<x.o)&&x.h>=peak*.97)?1:cl.length?.5:0;
  // 3 volume-price divergence (fading volume + fading taker buying near the high)
  const near=mx(c.slice(-8).map(x=>x.h))>=mx(c.map(x=>x.h))*.98,rv=avg(c.slice(-4).map(x=>x.v)),bv=avg(c.slice(-24,-4).map(x=>x.v));
  const tbr=avg(c.slice(-4).map(x=>x.tb/(x.v||1))),d1=rv<.7*bv,d2=tbr<.48,p3=near?(d1&&d2?1:d1||d2?.5:0):0;
  // 4 upper wick rejection (15m and 1h)
  const w15=up(L)>=.5||up(P)>=.5,w1h=up(h1)>=.4||h1.c<h1.o,p4=(w15?.5:0)+(w1h?.5:0);
  // 5 VWAP rejection (anchored at the pump's swing low)
  let sv=0,sp=0;for(let i=li;i<n;i++){sv+=c[i].v;sp+=(c[i].h+c[i].l+c[i].c)/3*c[i].v}
  const vw=sp/(sv||1),touch=mx(c.slice(-6).map(x=>x.h))>=vw*.997,p5=price<vw?(L.c<vw&&touch?1:.5):0;
  // 6 lower high + breakdown of the pullback low
  const lh=pj<=28&&mx(c.slice(-4).map(x=>x.h))<peak*.99,pb=pI<n-2?mn(c.slice(pI+1,n-1).map(x=>x.l)):L.l,p6=lh?(L.c<pb&&price<pb?1:.5):0;
  // 7 open interest unwinding
  const oi=oiH&&oiH.length>3?oiH.map(x=>+x.sumOpenInterestValue):null,oid=oi?(oi[oi.length-1]/mx(oi)-1)*100:0;
  const p7=oi?(oid<=-3?1:oid<=-1?.5:0):null;
  // 8 funding
  const fr=pi?+pi.lastFundingRate*100:0,p8=fr>=.03?1:fr>=-.02?.5:0;
  const pts=[p1,p2,p3,p4,p5,p6,p7,p8],det=[
    "RVOL "+rv1.toFixed(1)+"x (1h)"+(sell?", selling":""),cl.length?cl.length+" candle(s) 3x+ volume":"no 3x spike",
    near?"buy share "+(tbr*100).toFixed(0)+"%, volume "+(rv/bv*100).toFixed(0)+"% of base":"not near high",
    "15m "+(w15?"yes":"no")+", 1h "+(w1h?"yes":"no"),"VWAP "+fp(vw)+(L.c<vw?" (price below)":" (price above)"),
    lh?(L.c<pb?"lower high, broke "+fp(pb):"lower high only"):"no lower high",oi?oid.toFixed(1)+"% from OI peak":"no data",fr.toFixed(4)+"%"];
  // plan and safety checks
  const atr=avg(c.slice(-14).map((x,i)=>{const pc=c[n-14+i-1].c;return Math.max(x.h-x.l,Math.abs(x.h-pc),Math.abs(x.l-pc))}));
  const lhH=lh?mx(c.slice(-4).map(x=>x.h)):peak,ent2=price+.4*(peak-price),stop=Math.max(lhH+.5*atr,price+1.5*atr,ent2+atr),spd=(stop/price-1)*100,swg=peak-c[li].l;
  const fl=[.5,.618,.786,1].map(f=>peak-f*swg).filter(v=>(price-v)/price>=.03),tp1=fl[0]||price*.95,tp2=fl[1]||tp1*.97;
  const rr1=(price-tp1)/(stop-price),rrR=(ent2-tp1)/(stop-ent2);
  const strong=c.slice(-2).every(x=>x.c>x.o)&&L.v>=1.5*avg(c.slice(-22,-2).map(x=>x.v))&&L.c>=peak*.995;
  const drop=(peak-price)/peak*100,spdR=(stop/ent2-1)*100;
  const V=[["Funding not extreme",fr>=-.05,fr.toFixed(4)+"% (min -0.05%)"],["Pump not still strong",!strong,strong?"green candles, volume rising":"ok"],["Stop within 8%",spd<=8||(drop>=4&&spdR<=8),(spd<=8?spd.toFixed(1)+"%":spd.toFixed(1)+"% now, "+spdR.toFixed(1)+"% from retest limit")+" (max 8%)"]];
  const cp=[p1,p2,p4,p5,p6],cs=cp.reduce((a,b)=>a+b,0),allC=cp.every(v=>v>=.5),sup=p3+(p7||0)+p8,pct=cs/5*100,sum=cs;
  const veto=V.filter(v=>!v[1]).map(v=>v[0]);
  const base=cs>=5&&sup>=1.5?"FULL":allC&&cs>=4?"GREEN":allC&&cs>=3?"LIGHT":cp.filter(v=>v>=.5).length>=3?"WAIT":"LOW";
  const tier=veto.length?"BLOCKED":base;
  const h30=mx(D.map(x=>x.h)),dMa=avg(D.slice(-25).map(x=>x.c));
  return{sym:t.symbol,pct24,pump,lo:c[li].l,drop:(peak-price)/peak*100,price,peak,stop,tp1,tp2,ent2,rr1,rrR,spd,pts,det,V,veto,tier,base,pct,sum,na:5,sup,ch:{a:c.slice(-96).map(x=>[x.o,x.h,x.l,x.c,x.v]),b:H.slice(-72).map(x=>[x.o,x.h,x.l,x.c,x.v]),vw},
    ctx:((price/h30-1)*100).toFixed(0)+"% from 30d high · "+((price/dMa-1)*100).toFixed(0)+"% vs daily MA25",btcw:btc.chg>2};
}

// ---- STRATEGY END ----
const j=async u=>{const r=await fetch(F+u);if(!r.ok)throw new Error("Binance HTTP "+r.status+(r.status==451?" (blocked location)":""));return r.json()};
let coinOk=null;
async function allowed(){
  if(coinOk)return coinOk;
  try{const e=await j("fapi/v1/exchangeInfo");coinOk=new Set(e.symbols.filter(s=>s.contractType=="PERPETUAL"&&s.quoteAsset=="USDT"&&s.status=="TRADING"&&(!s.underlyingType||s.underlyingType=="COIN")).map(s=>s.symbol))}catch(e){}
  return coinOk;
}
async function scan(){
  const[tk,pi,bk,ok]=await Promise.all([j("fapi/v1/ticker/24hr"),j("fapi/v1/premiumIndex"),j("fapi/v1/klines?symbol=BTCUSDT&interval=1h&limit=4"),allowed()]);
  const bc=bk.map(k=>+k[4]),btc={chg:(bc[3]/bc[1]-1)*100},fm={};pi.forEach(p=>fm[p.symbol]=p);
  const list=tk.filter(t=>/^[A-Z0-9]+USDT$/.test(t.symbol)&&(!ok||ok.has(t.symbol))&&+t.quoteVolume>=MINVOL&&(+t.priceChangePercent>=PUMP||(+t.highPrice/+t.lowPrice-1)*100>=PUMP))
    .sort((a,b)=>b.priceChangePercent-a.priceChangePercent).slice(0,TOP);
  const res=(await Promise.all(list.map(async t=>{try{const s=t.symbol;
    const[a,b,d,o]=await Promise.all([j(`fapi/v1/klines?symbol=${s}&interval=15m&limit=97`),j(`fapi/v1/klines?symbol=${s}&interval=1h&limit=170`),j(`fapi/v1/klines?symbol=${s}&interval=1d&limit=40`),j(`futures/data/openInterestHist?symbol=${s}&period=15m&limit=16`).catch(()=>null)]);
    return analyze(t,a,b,d,o,fm[s],btc)}catch(e){return null}}))).filter(Boolean);
  return{res,scanned:list.length};
}
// ---- paper trading engine ----
const bal=st=>CFG.equity+st.trades.filter(t=>t.state=="closed").reduce((a,t)=>a+t.pnlUsd,0);
function exit(t,p,w){const take=Math.min(w,t.rem);t.real+=take*(t.entry-p)/t.entry;t.rem-=take}
function fin(t,at){t.state="closed";t.closedAt=at;t.pnlUsd=t.notional*t.real-t.notional*2*CFG.fee;t.r=t.pnlUsd/t.riskUsd;t.rem=0}
function step(t,cs,now){
  for(const c of cs.filter(c=>c.t+3e5<=now)){
    if(c.t<=(t.lastC||0))continue;t.lastC=c.t;
    if(t.state=="pending"){
      if(c.t+3e5<=t.created)continue;
      if(c.h>=t.entry){t.state="open";t.fillT=c.t;t.openedAt=c.t;if(c.h>=t.stop){exit(t,t.stop*(1+CFG.slip),t.rem);t.result="stop";fin(t,c.t);return}continue}
      if(c.t-t.created>CFG.limitHours*36e5){t.state="closed";t.result="unfilled";t.closedAt=c.t;t.pnlUsd=0;t.r=0;t.rem=0;return}
    }else if(t.state=="open"){
      if(c.t<=t.fillT)continue;
      const sp=t.be?t.entry:t.stop;
      if(c.h>=sp){exit(t,sp*(1+CFG.slip),t.rem);t.result=t.be?"breakeven":"stop";fin(t,c.t);return}
      if(!t.t1&&c.l<=t.tp1){exit(t,t.tp1,CFG.half);t.t1=1;t.be=true}
      if(t.t1&&c.l<=t.tp2){exit(t,t.tp2,t.rem);t.result="tp2";fin(t,c.t);return}
      if(c.t-t.openedAt>CFG.holdHours*36e5){exit(t,c.c,t.rem);t.result=t.t1?"tp1+timeout":"timeout";fin(t,c.t);return}
    }
  }
}
function openNew(st,res,now){
  const b=bal(st),day=new Date(now).toISOString().slice(0,10);
  const dp=st.trades.filter(t=>t.state=="closed"&&new Date(t.closedAt).toISOString().slice(0,10)==day).reduce((a,t)=>a+t.pnlUsd,0);
  if(dp<=-CFG.equity*CFG.dayLossPct/100){st.health.note="daily loss limit reached, no new trades today";return}
  for(const r of res.filter(r=>SIG.includes(r.tier)).sort((a,b)=>b.pct-a.pct)){
    if(st.trades.filter(t=>t.state=="pending"||t.state=="open").length>=CFG.maxOpen){st.health.note="max open trades reached";break}
    if(st.trades.some(t=>t.sym==r.sym&&now-t.created<864e5))continue;
    const mkt=r.rr1>=1.5,entry=mkt?r.price*(1-CFG.slip):r.ent2,sd=r.stop/entry-1;if(!(sd>0))continue;
    const riskUsd=b*CFG.risk[r.tier]/100,notional=Math.min(riskUsd/sd,b*CFG.maxLev);
    st.trades.push({id:now+"-"+r.sym,sym:r.sym,tier:r.tier,core:r.sum,pct:Math.round(r.pct),created:now,mode:mkt?"market":"limit",entry,stop:r.stop,tp1:r.tp1,tp2:r.tp2,notional,riskUsd:notional*sd,state:mkt?"open":"pending",openedAt:mkt?now:null,fillT:mkt?now:null,real:0,rem:1});
  }
}
const load=()=>{try{return JSON.parse(fs.readFileSync(SF,"utf8"))}catch(e){return{start:Date.now(),equity0:CFG.equity,trades:[]}}};
async function cycle(now=Date.now()){
  const st=load();st.equity0=CFG.equity;st.health={at:now,ok:true,error:null,note:null};
  try{
    for(const t of st.trades.filter(t=>t.state=="pending"||t.state=="open")){
      const cs=(await j(`fapi/v1/klines?symbol=${t.sym}&interval=5m&startTime=${Math.max((t.lastC||0)+1,t.created-3e5)}&limit=500`)).map(k=>({t:+k[0],o:+k[1],h:+k[2],l:+k[3],c:+k[4]}));
      step(t,cs,now);
    }
    const s=await scan();st.health.scanned=s.scanned;st.health.signals=s.res.filter(r=>SIG.includes(r.tier)).length;
    openNew(st,s.res,now);
  }catch(e){st.health.ok=false;st.health.error=String(e.message||e)}
  st.balance=bal(st);fs.writeFileSync(SF,JSON.stringify(st));
  const cl=st.trades.filter(t=>t.state=="closed");
  console.log(new Date(now).toISOString(),"health:",st.health.ok?"ok":"ERROR "+st.health.error,"| trades:",st.trades.length,"closed:",cl.length,"balance:",st.balance.toFixed(2));
  return st;
}
module.exports={step,openNew,cycle,CFG,bal};
if(require.main===module)cycle();
