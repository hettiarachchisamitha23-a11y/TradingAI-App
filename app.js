const DB_NAME = "tradingai-local";
const DB_VERSION = 1;
const DEFAULT_BALANCE = 10000;
const API_BASE = "https://tradingai-api.hettiarachchisamitha23.workers.dev";
const INTERVAL_MINUTES = 15;
const INTERVAL_MS = INTERVAL_MINUTES * 60 * 1000;
const FEE_RATE = 0.001;
const SLIPPAGE_RATE = 0.0005;
const STOP_LOSS = 0.02;
const TAKE_PROFIT = 0.04;
const RISK_RATE = 0.01;
const PAIRS = [{symbol:"BTC/EUR",api:"BTC-EUR",key:"btc",name:"Bitcoin"},{symbol:"ETH/EUR",api:"ETH-EUR",key:"eth",name:"Ethereum"},{symbol:"SOL/EUR",api:"SOL-EUR",key:"sol",name:"Solana"},{symbol:"XRP/EUR",api:"XRP-EUR",key:"xrp",name:"XRP"},{symbol:"ADA/EUR",api:"ADA-EUR",key:"ada",name:"Cardano"},{symbol:"DOGE/EUR",api:"DOGE-EUR",key:"doge",name:"Dogecoin"},{symbol:"LTC/EUR",api:"LTC-EUR",key:"ltc",name:"Litecoin"},{symbol:"AVAX/EUR",api:"AVAX-EUR",key:"avax",name:"Avalanche"},{symbol:"LINK/EUR",api:"LINK-EUR",key:"link",name:"Chainlink"},{symbol:"BCH/EUR",api:"BCH-EUR",key:"bch",name:"Bitcoin Cash"}];
const $ = (id) => document.getElementById(id);
let paperState = null;
let marketPrices = {};
let latestCandles = {};
let latestTimeframes = {};
let journalExpanded = false;
let loadingCandles = false;
let tickerPairs = new Set();

function renderAssetLists(){
  const watch=$("watchlist-rows"),grid=$("analysis-grid");
  if(watch)watch.innerHTML=PAIRS.map(pair=>'<div class="watch-row"><div><b>'+pair.symbol+'</b><small>'+pair.name+'</small></div><span class="price-placeholder" id="price-'+pair.key+'">—</span><span class="muted" id="change-'+pair.key+'">In attesa dei dati</span></div>').join("");
  if(grid)grid.innerHTML=PAIRS.map(pair=>'<article class="analysis-card"><div class="analysis-title"><b>'+pair.symbol+'</b><span id="signal-'+pair.key+'" class="signal neutral">IN ATTESA</span></div><div class="chart-wrap" id="chart-'+pair.key+'"></div><p class="context-line" id="context-'+pair.key+'">Contesto storico in caricamento…</p><p class="history-line" id="history-'+pair.key+'">Confronto con lo storico in caricamento…</p><div class="indicator-line"><span>RSI (14)</span><strong id="rsi-'+pair.key+'">—</strong></div><div class="indicator-line"><span>SMA 20 / 50</span><strong id="sma-'+pair.key+'">—</strong></div><div class="indicator-line"><span>MACD</span><strong id="macd-'+pair.key+'">—</strong></div><small id="analysis-time-'+pair.key+'">Storico non caricato</small></article>').join("");
}
function openDatabase() {
  return new Promise((resolve, reject) => {
    if (!("indexedDB" in window)) return reject(new Error("IndexedDB non disponibile"));
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains("settings")) db.createObjectStore("settings", { keyPath: "key" });
      if (!db.objectStoreNames.contains("trades")) db.createObjectStore("trades", { keyPath: "id" });
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}
async function readValue(storeName, key) {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const request = db.transaction(storeName, "readonly").objectStore(storeName).get(key);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}
async function saveValue(storeName, value) {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, "readwrite");
    tx.objectStore(storeName).put(value);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}
function euro(value) {
  return new Intl.NumberFormat("it-IT", {style:"currency",currency:"EUR",maximumFractionDigits:value < 1 ? 4 : 2}).format(value);
}
function number(value, digits=2) {
  return new Intl.NumberFormat("it-IT",{minimumFractionDigits:digits,maximumFractionDigits:digits}).format(value);
}
function timestamp(value) {
  return typeof value === "number" ? value : new Date(value).getTime();
}
function newPaperState(startingBalance) {
  return {startingBalance,cash:startingBalance,positions:{},closedTrades:[],journal:[],lastProcessed:{},enabled:false,createdAt:Date.now()};
}
async function loadPaperState() {
  const savedBalance = await readValue("settings","startingBalance");
  const startingBalance = Number(savedBalance?.value ?? DEFAULT_BALANCE);
  const saved = await readValue("settings","paperState");
  if (saved?.value && Number.isFinite(saved.value.cash)) {
    paperState = saved.value;
    paperState.enabled=false;
    if (!Array.isArray(paperState.journal)) paperState.journal = [];
    if (paperState.startingBalance !== startingBalance && paperState.closedTrades.length === 0 && Object.keys(paperState.positions).length === 0) {
      paperState = newPaperState(startingBalance);
      await persistPaperState();
    }
  } else {
    paperState = newPaperState(startingBalance);
    await persistPaperState();
  }
  $("starting-balance").value = String(startingBalance);
  renderPaper();
}
async function persistPaperState() {
  if(cloudConnected){if(cloudWriter)await saveCloudState();return;}
  await saveValue("settings",{key:"paperState",value:paperState});
}
function getEquity() {
  if (!paperState) return DEFAULT_BALANCE;
  return paperState.cash + Object.entries(paperState.positions).reduce((sum,[key,pos])=>sum+pos.quantity*(marketPrices[key] || pos.entryPrice),0);
}
function getRealized() {
  return paperState.closedTrades.reduce((sum,trade)=>sum+trade.pnl,0);
}
function renderPaper() {
  if (!paperState) return;
  const equity=getEquity();
  const totalPnl=equity-paperState.startingBalance;
  $("balance").textContent=euro(equity);
  $("pnl").textContent=(totalPnl>0?"+":"")+euro(totalPnl);
  $("pnl").style.color=totalPnl>0?"var(--green)":totalPnl<0?"#ff9b9b":"";
  $("trade-count").textContent=String(paperState.closedTrades.length);
  $("open-count").textContent=String(Object.keys(paperState.positions).length);
  $("realized-pnl").textContent=(getRealized()>0?"+":"")+euro(getRealized());
  $("save-settings").disabled=cloudConnected||cloudBusy;
  renderJournal();
  const list=$("trades-list");
  list.innerHTML="";
  const rows=[];
  for(const [key,pos] of Object.entries(paperState.positions)){
    const price=marketPrices[key]||pos.entryPrice;
    const floating=(price-pos.entryPrice)*pos.quantity-pos.entryFee;
    rows.push({open:true,key,pos,pnl:floating});
  }
  for(const trade of paperState.closedTrades.slice(-8).reverse()) rows.push({open:false,trade,pnl:trade.pnl});
  $("trades-empty").style.display=rows.length?"none":"block";
  for(const row of rows){
    const div=document.createElement("div");
    div.className="trade";
    const left=document.createElement("span"),right=document.createElement("span");
    const title=document.createElement("b"),details=document.createElement("small"),caption=document.createElement("small");
    title.textContent=row.open?row.key:row.trade.symbol;
    details.textContent=row.open?"APERTO · Entrata "+euro(row.pos.entryPrice):row.trade.reason+" · "+new Date(row.trade.closedAt).toLocaleString("it-IT");
    right.textContent=(row.pnl>=0?"+":"")+euro(row.pnl);right.style.color=row.pnl>=0?"var(--green)":"#ff9b9b";
    caption.textContent=row.open?"SL "+euro(row.pos.stop)+" · TP "+euro(row.pos.target):"Operazione chiusa";
    left.append(title,details);right.append(caption);div.append(left,right);
    list.appendChild(div);
  }
}
function sma(values,period,index=values.length-1){
  if(index+1<period)return null;
  let sum=0;for(let i=index-period+1;i<=index;i++)sum+=values[i];
  return sum/period;
}
function emaSeries(values,period){
  const out=[];const k=2/(period+1);let previous=values[0];
  for(let i=0;i<values.length;i++){previous=i===0?values[i]:values[i]*k+previous*(1-k);out.push(previous);}
  return out;
}
function rsi(values,period=14,index=values.length-1){
  if(index<period)return null;
  let gains=0,losses=0;
  for(let i=index-period+1;i<=index;i++){const diff=values[i]-values[i-1];if(diff>0)gains+=diff;else losses-=diff;}
  const avgGain=gains/period,avgLoss=losses/period;
  if(avgLoss===0)return 100;
  return 100-(100/(1+avgGain/avgLoss));
}
function calculateIndicators(candles,index=candles.length-1){
  const closes=candles.slice(0,index+1).map(c=>Number(c.close));
  if(closes.length<60)return null;
  const fast=emaSeries(closes,12),slow=emaSeries(closes,26);
  const macd=fast.map((v,i)=>v-slow[i]);
  const signal=emaSeries(macd,9);
  return {close:closes[index],rsi:rsi(closes,14,index),sma20:sma(closes,20,index),sma50:sma(closes,50,index),macd:macd[index],macdSignal:signal[index],previousMacd:macd[index-1],previousSignal:signal[index-1]};
}
function trendContext(candles,intervalMinutes,cutoff=Date.now()){
  if(!Array.isArray(candles))return null;
  const closed=candles.filter(c=>timestamp(c.start)+intervalMinutes*60000<=cutoff);
  if(closed.length<60)return null;
  const ind=calculateIndicators(closed);
  if(!ind)return null;
  return {ind,bull:ind.close>ind.sma20&&ind.sma20>ind.sma50,bear:ind.close<ind.sma20&&ind.sma20<ind.sma50};
}
function getMultiContext(pair,candleEnd=Date.now()){
  const frames=latestTimeframes[pair.key]||{};
  return {h1:trendContext(frames[60],60,candleEnd),h4:trendContext(frames[240],240,candleEnd)};
}
function getSignal(ind,previous,context={}){
  if(!ind||!previous)return "NEUTRAL";
  let buyScore=0,sellScore=0;
  if(ind.close>ind.sma20)buyScore++;if(ind.sma20>ind.sma50)buyScore++;
  if(ind.macd>ind.macdSignal)buyScore++;if(ind.rsi>=45&&ind.rsi<=72)buyScore++;
  if(ind.close<ind.sma20)sellScore++;if(ind.sma20<ind.sma50)sellScore++;
  if(ind.macd<ind.macdSignal)sellScore++;if(ind.rsi<=55)sellScore++;
  if(context.h1?.bull)buyScore++;if(context.h1?.bear)sellScore++;
  if(context.h4?.bull)buyScore++;if(context.h4?.bear)sellScore++;
  const buy=buyScore>=4&&ind.close>ind.sma20&&ind.macd>ind.macdSignal;
  const sell=sellScore>=4&&ind.close<ind.sma20&&ind.macd<ind.macdSignal;
  return buy?"BUY":sell?"SELL":"NEUTRAL";
}
function renderPriceChart(pair,candles){
  const host=$("chart-"+pair.key);if(!host)return;
  const data=candles.slice(-100),closes=data.map(c=>Number(c.close));
  if(closes.length<2)return;
  const min=Math.min(...closes),max=Math.max(...closes),range=max-min||1;
  const x=i=>20+i*(560/(closes.length-1)),y=v=>190-((v-min)/range)*160;
  const points=arr=>arr.map((v,i)=>x(i).toFixed(1)+","+y(v).toFixed(1)).join(" ");
  const s20=closes.map((v,i)=>i>=19?sma(closes,20,i):null).map((v,i)=>v===null?null:[i,v]).filter(Boolean);
  const s50=closes.map((v,i)=>i>=49?sma(closes,50,i):null).map((v,i)=>v===null?null:[i,v]).filter(Boolean);
  const p=arr=>arr.map(([i,v])=>x(i).toFixed(1)+","+y(v).toFixed(1)).join(" ");
  host.innerHTML='<svg viewBox="0 0 600 205" role="img" aria-label="Grafico '+pair.symbol+'">'+
  '<line x1="20" y1="30" x2="580" y2="30" stroke="#29384a"/><line x1="20" y1="110" x2="580" y2="110" stroke="#29384a"/><line x1="20" y1="190" x2="580" y2="190" stroke="#29384a"/>'+
  '<polyline points="'+p(s50)+'" fill="none" stroke="#d4a85d" stroke-width="2"/><polyline points="'+p(s20)+'" fill="none" stroke="#d6b16d" stroke-width="2"/><polyline points="'+points(closes)+'" fill="none" stroke="#57d6a0" stroke-width="2.2"/></svg>'+
  '<div class="chart-range"><span>Min '+euro(min)+'</span><span>Max '+euro(max)+'</span><span>Ultime '+data.length+' candele 15m</span></div>';
}
function renderContext(pair,closed){
  const el=$("context-"+pair.key);if(!el)return;
  const end=timestamp(closed[closed.length-1].start)+INTERVAL_MS;
  const ctx=getMultiContext(pair,end);
  const last=closed.slice(-50);
  const support=Math.min(...last.map(c=>Number(c.low)));
  const resistance=Math.max(...last.map(c=>Number(c.high)));
  const label=c=>!c?"in caricamento":c.bull?"rialzista":c.bear?"ribassista":"laterale";
  el.textContent="Trend 1H: "+label(ctx.h1)+" · Trend 4H: "+label(ctx.h4)+" · Supporto 50 candele: "+euro(support)+" · Resistenza: "+euro(resistance);
}
function renderHistoricalTest(pair,closed){
  const el=$("history-"+pair.key);if(!el)return;
  const horizon=16,targetRate=0.04,stopRate=0.02;
  let buys=0,sells=0,target=0,stopped=0,expired=0;
  for(let i=60;i<closed.length-horizon;i++){
    const ind=calculateIndicators(closed,i),prev=calculateIndicators(closed,i-1);
    const end=timestamp(closed[i].start)+INTERVAL_MS;
    const signal=getSignal(ind,prev,getMultiContext(pair,end));
    if(signal!=="BUY"&&signal!=="SELL")continue;
    if(signal==="BUY")buys++;else sells++;
    const entry=Number(closed[i].close);
    const stop=signal==="BUY"?entry*(1-stopRate):entry*(1+stopRate);
    const take=signal==="BUY"?entry*(1+targetRate):entry*(1-targetRate);
    let outcome="EXPIRED";
    for(let j=i+1;j<=i+horizon;j++){
      const high=Number(closed[j].high),low=Number(closed[j].low);
      if(signal==="BUY"){
        if(low<=stop){outcome="STOP";break;}
        if(high>=take){outcome="TARGET";break;}
      }else{
        if(high>=stop){outcome="STOP";break;}
        if(low<=take){outcome="TARGET";break;}
      }
    }
    if(outcome==="TARGET")target++;else if(outcome==="STOP")stopped++;else expired++;
  }
  const total=target+stopped+expired;
  el.textContent=total
    ?"Confronto storico (ultime "+closed.length+" candele): "+(buys+sells)+" segnali · "+target+" target raggiunti · "+stopped+" stop prima del target · "+expired+" non risolti entro 4 ore. Test teorico lordo, non previsione."
    :"Confronto storico: nessun segnale completo nel campione disponibile. Servono più dati o condizioni diverse.";
}
function renderAnalysis(pair,candles){
  const now=Date.now();
  const closed=candles.filter(c=>timestamp(c.start)+INTERVAL_MS<=now);
  if(closed.length<60){
    const insufficientBadge=$("signal-"+pair.key);
    if(insufficientBadge){insufficientBadge.textContent="DATI INSUFFICIENTI";insufficientBadge.className="signal neutral";}
    const insufficientTime=$("analysis-time-"+pair.key);
    if(insufficientTime)insufficientTime.textContent=closed.length+" / 60 candele chiuse";
    return null;
  }
  const i=closed.length-1,ind=calculateIndicators(closed,i),prev=calculateIndicators(closed,i-1);
  const context=getMultiContext(pair,timestamp(closed[i].start)+INTERVAL_MS);
  const signal=getSignal(ind,prev,context);
  renderPriceChart(pair,closed);
  renderContext(pair,closed);
  renderHistoricalTest(pair,closed);
  const badge=$("signal-"+pair.key);
  if(!badge){console.warn("TradingAI: badge analisi mancante",pair.key);return null;}
  badge.textContent=signal==="BUY"?"POSSIBILE ACQUISTO":signal==="SELL"?"POSSIBILE VENDITA":"NEUTRALE";
  badge.className="signal "+(signal==="BUY"?"buy":signal==="SELL"?"sell":"neutral");
  $("rsi-"+pair.key).textContent=number(ind.rsi,1);
  $("sma-"+pair.key).textContent=euro(ind.sma20)+" / "+euro(ind.sma50);
  $("macd-"+pair.key).textContent=(ind.macd>=ind.macdSignal?"↑ ":"↓ ")+number(ind.macd-ind.macdSignal,3);
  $("analysis-time-"+pair.key).textContent="Candela chiusa: "+new Date(timestamp(closed[i].start)).toLocaleString("it-IT");
  return {closed,ind,prev,signal};
}

const CLOUD_HEALTH_BASE="https://tradingai-sequential.hettiarachchisamitha23.workers.dev";
let cloudHealth={status:"UNKNOWN"},healthBusy=false;
function cloudQuotaActive(){return cloudHealth.error==="D1_DAILY_QUOTA"&&Number(cloudHealth.retryAt)>Date.now();}
function cloudQuotaMessage(){return "Cloud D1: quota giornaliera esaurita. Nuova verifica dal "+new Date(cloudHealth.retryAt).toLocaleString("it-IT")+". Il grafico locale può funzionare; i bot cloud non sono verificabili.";}
function applyHealth(data){cloudHealth=data;const el=$("cloud-service-banner");if(!el)return;el.textContent=cloudQuotaActive()?cloudQuotaMessage():data.status==="OK"?"Cloud D1 raggiungibile · verifica separata del motore paper.":"Cloud non verificabile · i dati del portafoglio non sono aggiornati.";}
function learnCloudError(data){if(data?.error==="D1_DAILY_QUOTA"&&Number.isFinite(data.retryAt))applyHealth(data);}
async function checkCloudHealth(){if(document.hidden||healthBusy||cloudQuotaActive())return;healthBusy=true;
 try{const r=await fetch(CLOUD_HEALTH_BASE+"/health",{cache:"no-store",signal:AbortSignal.timeout(10000)});applyHealth(await r.json());}
 catch{applyHealth({status:"UNAVAILABLE"});}finally{healthBusy=false;}}
let fallbackSocket=null;
function stopWatchFallback(){const w=fallbackSocket;fallbackSocket=null;if(w)try{w.close();}catch{}}
function startWatchFallback(){
 if(document.hidden||fallbackSocket)return;const seen=new Set();let ws;
 try{ws=new WebSocket("wss://ws.kraken.com/v2");fallbackSocket=ws;}catch{return;}
 const end=()=>{if(fallbackSocket===ws)stopWatchFallback();};
 const timer=setTimeout(end,10000);
 ws.onopen=()=>ws.send(JSON.stringify({method:"subscribe",params:{channel:"ticker",symbol:PAIRS.map(p=>p.symbol),snapshot:true}}));
 ws.onmessage=e=>{if(fallbackSocket!==ws)return;let d;try{d=JSON.parse(e.data);}catch{return;}if(d.channel!=="ticker"||!Array.isArray(d.data))return;
 for(const t of d.data){const p=PAIRS.find(x=>x.symbol===t.symbol),price=Number(t.last),stamp=Date.parse(t.timestamp);if(!p||!(price>0)||!Number.isFinite(price))continue;
 seen.add(p.key);$("price-"+p.key).textContent=euro(price);$("change-"+p.key).textContent="Kraken · ticker"+(Number.isFinite(stamp)?" "+new Date(stamp).toLocaleTimeString("it-IT"):"");
 }
 $("market-status").textContent="Kraken diretto · "+seen.size+"/"+PAIRS.length+" quotazioni indicative (solo visualizzazione).";
 $("market-updated").textContent="Cloud non disponibile. Prezzi Kraken separati dal motore Revolut X; nessuna decisione del bot basata su questo fallback.";
 if(seen.size===PAIRS.length)end();};
 ws.onclose=()=>{clearTimeout(timer);if(fallbackSocket===ws)fallbackSocket=null;};ws.onerror=end;
}

async function loadMarket(){
 if(document.hidden)return;
 if(cloudQuotaActive()){tickerPairs.clear();$("connection-status").textContent="Cloud D1 in pausa · Kraken locale";startWatchFallback();return;}
  try{
    const controller=new AbortController(),timeout=setTimeout(()=>controller.abort(),15000);
    let payload;
    try{const response=await fetch(API_BASE+"/market",{cache:"no-store",signal:controller.signal});
    if(!response.ok)throw new Error("HTTP "+response.status);
    payload=await response.json();}finally{clearTimeout(timeout);}
    if(!Array.isArray(payload.data))throw new Error("Formato dati non valido");
    const age=Date.now()-Number(payload.metadata?.timestamp);if(!Number.isFinite(age)||age>180000||age< -5000)throw new Error("Cache prezzi non aggiornata");
    let count=0;
    stopWatchFallback();tickerPairs=new Set();
    for(const ticker of payload.data){
      const pair=PAIRS.find(p=>p.symbol===ticker.symbol||p.api===ticker.symbol);if(!pair||!Number.isFinite(Number(ticker.last_price))||Number(ticker.last_price)<=0)continue;
      const price=Number(ticker.last_price);marketPrices[pair.key]=price;
      $("price-"+pair.key).textContent=euro(price);
      const change=ticker.price_change_24h==null?NaN:Number(ticker.price_change_24h),previous=price-change;
      const percent=previous>0?change/previous*100:NaN;
      $("change-"+pair.key).textContent=Number.isFinite(percent)?(percent>=0?"+":"")+number(percent,2)+"% 24h":"Prezzo aggiornato";
      tickerPairs.add(pair.key);
      count++;
    }
    if(count===0)throw new Error("Nessun ticker disponibile");
    const time=payload.metadata?.timestamp?new Date(payload.metadata.timestamp):new Date();
    $("market-updated").textContent="Ultimo aggiornamento: "+time.toLocaleTimeString("it-IT");
    $("market-status").textContent="Prezzi dalla cache cloud: "+count+"/"+PAIRS.length+". Le altre coppie useranno i prezzi dell ultima candela chiusa.";
    $("connection-status").textContent="Backend online · "+count+"/"+PAIRS.length+" prezzi cloud";
    renderPaper();
  }catch(error){
    tickerPairs.clear();
    $("market-status").textContent="Prezzi cloud non aggiornati: useremo i prezzi delle ultime candele ricevute.";
    $("connection-status").textContent="Backend online · Feed ticker in ripristino";
    $("market-updated").textContent="Aggiornamento prezzi tramite candele 15m; nuovo tentativo ticker automatico.";
    console.warn("TradingAI: feed ticker non disponibile, continuo con le candele.",error);
    console.warn("TradingAI market:",error);startWatchFallback();
  }
}
function renderJournal(){
  const list=$("journal-list");
  if(!list)return;
  list.innerHTML="";
  const allEntries=(paperState?.journal||[]);
  const entries=(journalExpanded?allEntries.slice(-30):allEntries.slice(-5)).reverse();
  $("journal-empty").style.display=entries.length?"none":"block";
  $("journal-count").textContent=String((paperState?.journal||[]).length);
  for(const entry of entries){
    const item=document.createElement("article");
    item.className="journal-entry";
    const top=document.createElement("div");top.className="journal-top";
    const heading=document.createElement("strong");heading.textContent=entry.symbol+" · "+entry.action;
    const time=document.createElement("time");time.textContent=new Date(entry.time).toLocaleString("it-IT");
    top.append(heading,time);
    const signal=document.createElement("div");signal.className="journal-signal";signal.textContent="Segnale: "+entry.signal+" · Prezzo: "+euro(entry.price);
    const reason=document.createElement("p");reason.textContent=entry.reason;
    const review=document.createElement("p");review.className="journal-review";review.textContent="Autovalutazione: "+entry.review;
    const metrics=document.createElement("small");
    metrics.textContent="RSI "+number(entry.rsi,1)+" · SMA20 "+euro(entry.sma20)+" · SMA50 "+euro(entry.sma50)+" · MACD "+number(entry.macdDiff,4);
    item.append(top,signal,reason,review,metrics);list.appendChild(item);
  }
  const toggle=$("journal-toggle");
  if(toggle){toggle.style.display=allEntries.length>5?"inline-flex":"none";toggle.textContent=journalExpanded?"Mostra solo le ultime 5":"Mostra tutte le decisioni";}
}
function addJournalEntry(pair,candle,ind,signal,action,reason,review){
  const entry={
    time:timestamp(candle.start)+INTERVAL_MS,
    symbol:pair.symbol,
    signal:signal==="BUY"?"POSSIBILE ACQUISTO":signal==="SELL"?"POSSIBILE VENDITA":"NEUTRALE",
    action,reason,review,
    price:Number(candle.close),
    rsi:ind?.rsi??0,
    sma20:ind?.sma20??0,
    sma50:ind?.sma50??0,
    macdDiff:ind?(ind.macd-ind.macdSignal):0
  };
  paperState.journal.push(entry);
  if(paperState.journal.length>300)paperState.journal=paperState.journal.slice(-300);
}
async function processClosedCandle(pair,candle,ind,signal){
  if(!paperState.enabled)return;
  const key=pair.key,position=paperState.positions[key];
  const high=Number(candle.high),low=Number(candle.low),close=Number(candle.close);
  if(position){
    let exitPrice=null,reason="";
    if(low<=position.stop){exitPrice=position.stop;reason="STOP LOSS";}
    else if(high>=position.target){exitPrice=position.target;reason="TAKE PROFIT";}
    else if(signal==="SELL"){exitPrice=close;reason="SEGNALE TECNICO";}
    if(exitPrice!==null){
      const executed=exitPrice*(1-SLIPPAGE_RATE);
      const gross=position.quantity*executed;
      const fee=gross*FEE_RATE;
      const pnl=gross-fee-position.entryCost;
      paperState.cash+=gross-fee;
      paperState.closedTrades.push({symbol:pair.symbol,pnl,reason,closedAt:timestamp(candle.start)+INTERVAL_MS,entryPrice:position.entryPrice,exitPrice:executed});
      delete paperState.positions[key];
      addJournalEntry(pair,candle,ind,signal,"POSIZIONE CHIUSA · "+reason,
        "La posizione è stata chiusa a "+euro(executed)+". Risultato simulato: "+(pnl>=0?"+":"")+euro(pnl)+".",
        reason==="STOP LOSS"?"Lo stop ha limitato la perdita prevista; verificare se il segnale d'ingresso era troppo debole, senza allargare lo stop.":reason==="TAKE PROFIT"?"Obiettivo raggiunto: confrontare questo esito con altri trade prima di modificare il target.":"Il segnale opposto ha chiuso la posizione; controllare se i cambi di trend vengono confermati.");
    }else{
      addJournalEntry(pair,candle,ind,signal,"MANTIENI POSIZIONE",
        "Nessuna condizione di uscita: prezzo non ha raggiunto stop loss o take profit e non c'è un segnale tecnico di vendita.",
        "Continuare a monitorare stop e target; non anticipare l'uscita senza una regola verificabile.");
    }
  }else if(signal==="BUY"){
    if(Object.keys(paperState.positions).length>=3){
      addJournalEntry(pair,candle,ind,signal,"NESSUN INGRESSO",
        "Limite raggiunto: massimo 3 posizioni contemporanee.",
        "Non aumentare l'esposizione solo per inseguire un segnale; rivalutare il limite solo dopo test separati.");
      return;
    }
    const equity=getEquity();
    const riskBudget=equity*RISK_RATE;
    const desiredNotional=riskBudget/STOP_LOSS;
    const notional=Math.min(desiredNotional,paperState.cash/3);
    if(notional>=10){
      const entry=close*(1+SLIPPAGE_RATE),quantity=notional/entry,fee=notional*FEE_RATE;
      const total=notional+fee;
      if(total<=paperState.cash){
        paperState.cash-=total;
        paperState.positions[key]={quantity,entryPrice:entry,entryFee:fee,entryCost:total,stop:entry*(1-STOP_LOSS),target:entry*(1+TAKE_PROFIT),openedAt:timestamp(candle.start)+INTERVAL_MS};
        addJournalEntry(pair,candle,ind,signal,"ACQUISTO SIMULATO",
          "Segnale BUY confermato alla chiusura. Entrata stimata "+euro(entry)+", stop "+euro(entry*(1-STOP_LOSS))+", target "+euro(entry*(1+TAKE_PROFIT))+".",
          "Ingresso coerente con le regole attuali; valutare la qualità solo dopo aver osservato l'esito e i costi.");
      }else{
        addJournalEntry(pair,candle,ind,signal,"NESSUN INGRESSO",
          "Saldo virtuale insufficiente per coprire importo e commissione.",
          "Controllare l'allocazione del capitale; non aumentare il rischio per forzare l'ingresso.");
      }
    }else{
      addJournalEntry(pair,candle,ind,signal,"NESSUN INGRESSO",
        "Importo simulabile inferiore alla soglia minima di 10 €.",
        "Verificare saldo e dimensionamento senza ridurre le protezioni.");
    }
  }else if(signal==="SELL"){
    addJournalEntry(pair,candle,ind,signal,"NESSUN INGRESSO",
      "Segnale di vendita rilevato ma non c'è una posizione aperta. La strategia attuale non apre posizioni short.",
      "Per operare anche sui ribassi servirà introdurre e testare una modalità short simulata con margine, costi e stop dedicati.");
  }else{
    addJournalEntry(pair,candle,ind,signal,"ATTESA",
      "Condizioni d'ingresso non complete: la strategia richiede trend rialzista (prezzo > SMA20 > SMA50), MACD positivo rispetto alla linea segnale e RSI tra 48 e 74.",
      "Nessuna azione è preferibile a un ingresso senza conferme; verificare se i filtri sono troppo restrittivi solo su un campione di dati.");
  }
}
let sharedHistory=new Map();
async function refreshSharedHistory(){
  const controller=new AbortController(),timeout=setTimeout(()=>controller.abort(),15000);
  try{const response=await fetch(API_BASE+"/market/history",{cache:"no-store",signal:controller.signal});
    if(!response.ok)throw Error("HTTP "+response.status);
    const payload=await response.json();if(!Array.isArray(payload.frames))throw Error("Formato cache non valido");
    const next=new Map();for(const f of payload.frames){if(Array.isArray(f.data)&&Number.isFinite(f.boundary))next.set(f.symbol+":"+f.interval,f);}
    sharedHistory=next;
  }finally{clearTimeout(timeout);}
}
async function requestCandles(pair,interval){
 const f=sharedHistory.get(pair.api+":"+interval);if(!f)throw Error("Storico cloud assente");
 const age=Date.now()-f.boundary;if(age<0||age>(interval*60000+900000))throw Error("Storico cloud non aggiornato");
 return f.data.slice().sort((a,b)=>timestamp(a.start)-timestamp(b.start));
}
async function loadCandles(){
  if(document.hidden||cloudQuotaActive()||loadingCandles||cloudBusy||!$("analysis-details")?.open)return;loadingCandles=true;renderPaper();
  const errors=[];
  let valid=0,contextReady=0,processedCandles=0;
  try{
    await refreshSharedHistory();
    for(let i=0;i<PAIRS.length;i++){
      if(cloudStopRequested||startQueued)break;
      if(cloudWriter)await saveCloudState();
      const pair=PAIRS[i];
      // Mantiene l'ultimo contesto 1H/4H valido mentre aggiorna il timeframe operativo.
      const previousFrames=latestTimeframes[pair.key]||{};
      const frames={15:[],60:previousFrames[60]||[],240:previousFrames[240]||[]};
      try{
        frames[15]=await requestCandles(pair,15);
        latestCandles[pair.key]=frames[15];
        latestTimeframes[pair.key]=frames;
        if(!tickerPairs.has(pair.key)){
          const last=frames[15].filter(c=>timestamp(c.start)+INTERVAL_MS<=Date.now()).at(-1);
          if(last){marketPrices[pair.key]=Number(last.close);const priceEl=$("price-"+pair.key),changeEl=$("change-"+pair.key);if(priceEl)priceEl.textContent=euro(Number(last.close));if(changeEl)changeEl.textContent="Ultima candela chiusa 15m";}
        }
      }catch(error){
        errors.push(pair.symbol+" 15m: "+error.message);
        $("signal-"+pair.key).textContent="DATI NON DISPONIBILI";
        $("signal-"+pair.key).className="signal neutral";
        $("analysis-time-"+pair.key).textContent="Nessuna valutazione: storico 15m non ricevuto";
        continue;
      }

      if(cloudStopRequested||startQueued)break;
      if(cloudWriter)await saveCloudState();
      // Valuta subito la nuova candela 15m: non aspetta le richieste 1H/4H.
      const closed15=frames[15].filter(c=>timestamp(c.start)+INTERVAL_MS<=Date.now());
      if(closed15.length>=60){
        valid++;
        const lastIndex=closed15.length-1;
        const lastTime=timestamp(closed15[lastIndex].start);
        const previousLast=paperState.lastProcessed[pair.key];
        if(cloudWriter && paperState.enabled && !previousLast){
          paperState.lastProcessed[pair.key]=lastTime;
          await persistPaperState();
        }else if(cloudWriter && paperState.enabled && lastTime>previousLast){
          for(let index=0;index<closed15.length;index++){
            if(cloudStopRequested)break;
            const candle=closed15[index],candleTime=timestamp(candle.start);
            if(candleTime<=paperState.lastProcessed[pair.key])continue;
            const ind=calculateIndicators(closed15,index);
            const prev=index>0?calculateIndicators(closed15,index-1):null;
            const context=getMultiContext(pair,candleTime+INTERVAL_MS);
            const signal=getSignal(ind,prev,context);
            if(paperState.enabled)processedCandles++;
            await processClosedCandle(pair,candle,ind,signal);
            paperState.lastProcessed[pair.key]=candleTime;
          }
          await persistPaperState();
        }
      }
      renderAnalysis(pair,frames[15]);

      // I timeframe superiori aggiornano il contesto per la prossima valutazione,
      // ma non possono bloccare o annullare la valutazione 15m già eseguita.
      for(const interval of [60,240]){
        if(cloudStopRequested||startQueued)break;
        if(cloudWriter)await saveCloudState();
        try{
          const higher=await requestCandles(pair,interval);
          if(higher.length>=60)contextReady++;
          frames[interval]=higher;
        }catch(error){
          errors.push(pair.symbol+" "+interval+"m: "+error.message);
        }
        latestTimeframes[pair.key]=frames;
        await new Promise(resolve=>setTimeout(resolve,200));
      }
      renderAnalysis(pair,frames[15]);
      if(i<PAIRS.length-1)await new Promise(resolve=>setTimeout(resolve,500));
    }

    const engine="Grafici da cache cloud; operazioni gestite dal Cloud LAB";
    if(valid===PAIRS.length&&errors.length===0&&contextReady>=PAIRS.length*2){
      $("analysis-status").textContent="Analisi aggiornata: "+engine+". Ingressi 15m, contesto 1H/4H disponibile.";
    }else if(valid>0){
      $("analysis-status").textContent="Analisi 15m valida per "+valid+"/"+PAIRS.length+" coppie. "+engine+". "+(errors.length?"Errori: "+errors.join(" · "):"Contesto superiore parzialmente disponibile.");
    }else{
      $("analysis-status").textContent="Nessuna decisione: storico 15m non disponibile. Il sistema riproverà automaticamente.";
    }
    if(paperState.enabled&&processedCandles===0&&valid>0){
      $("analysis-status").textContent+=" Nessuna nuova candela 15m chiusa da elaborare: il motore attende la prossima chiusura.";
    }else if(paperState.enabled&&processedCandles>0){
      $("analysis-status").textContent+=" Elaborate "+processedCandles+" nuove candele per la simulazione.";
    }
    renderPaper();
  }catch(error){
    $("analysis-status").textContent="Errore durante l'aggiornamento: "+error.message;
    console.warn("TradingAI candles:",error);
  }finally{loadingCandles=false;if(cloudStopRequested){cloudStopRequested=false;if(cloudWriter)await toggleCloudEngine();}else if(startQueued){startQueued=false;await toggleCloudEngine(true);}renderPaper();}
}
$("save-settings").addEventListener("click",async()=>{
  if(cloudConnected||cloudBusy)return;
  const amount=Number($("starting-balance").value);
  if(!Number.isFinite(amount)||amount<100){$("save-message").textContent="Inserisci un importo valido (minimo 100 €).";return;}
  try{
    await saveValue("settings",{key:"startingBalance",value:amount});
    if(paperState.closedTrades.length===0&&Object.keys(paperState.positions).length===0){
      paperState=newPaperState(amount);await persistPaperState();
    }
    renderPaper();
    $("save-message").textContent="Capitale virtuale salvato su questo iPhone/browser.";
  }catch(error){$("save-message").textContent="Impossibile salvare: "+error.message;}
});
// Cloud source of truth. Revision CAS protects commits from stale clients.
// Client-cooperative lease: not a server-enforced authorization role.
let cloudToken="",cloudBusy=false,cloudConnected=false,cloudWriter=false,cloudFault=false;
let cloudRevision=0,localSnapshot=null,lastCloudJson="",cloudLeaseUntil=0,cloudOperateAllowed=false,cloudStopRequested=false;
const SESSION_KEY="tradingai-cloud-session-v2";
const LEGACY_SESSION_KEY="tradingai-cloud-session-v1";
const SESSION_TTL_MS=7*24*60*60*1000;
let savedSessionExpiry=0,sessionStorageWarning="";
function clearCloudSession(){
  let ok=true;try{localStorage.removeItem(SESSION_KEY);}catch{ok=false;}
  try{sessionStorage.removeItem(LEGACY_SESSION_KEY);}catch{}
  savedSessionExpiry=0;return ok;
}
function readCloudSession(){
  try{
    const raw=localStorage.getItem(SESSION_KEY);
    if(!raw)return null;
    const saved=JSON.parse(raw);
    if(typeof saved?.token!=="string"||!saved.token.trim()||!Number.isFinite(saved.expiresAt)||saved.expiresAt<=Date.now()||saved.expiresAt>Date.now()+SESSION_TTL_MS){clearCloudSession();return null;}
    savedSessionExpiry=saved.expiresAt;return saved;
  }catch{clearCloudSession();return null;}
}
const priorCloudSession=readCloudSession();
const cloudOwner=crypto.randomUUID?crypto.randomUUID():Array.from(crypto.getRandomValues(new Uint32Array(4))).join("-");
let remoteEngine=null,remoteCheckedAt=0,remoteReadFailed=false,restorePending=false,startQueued=false;
let engineMessage="",claimPending=false;
function rememberCloudSession(resume=false){
  sessionStorageWarning="";
  if(!$("sync-remember")?.checked){
    if(!clearCloudSession())sessionStorageWarning="Impossibile rimuovere la sessione salvata: cancella i dati del sito.";
  }else if(cloudToken){
    try{
      const expiresAt=savedSessionExpiry>Date.now()?savedSessionExpiry:Date.now()+SESSION_TTL_MS;
      localStorage.setItem(SESSION_KEY,JSON.stringify({token:cloudToken,expiresAt}));
      savedSessionExpiry=expiresAt;
      try{sessionStorage.removeItem(LEGACY_SESSION_KEY);}catch{}
    }catch{sessionStorageWarning="Connessione attiva, ma memoria persistente non disponibile. Dovrai reinserire il token.";}
  }
  if(sessionStorageWarning)cloudStatus(sessionStorageWarning);
  return !sessionStorageWarning;
}
function showRemoteState(){
  const el=$("remote-engine-status");if(!el)return;
  if(!cloudConnected||!remoteEngine){el.textContent="Motore remoto: stato non verificato";return;}
  const now=Date.now(),age=Math.max(0,Math.floor((now-remoteCheckedAt)/1000));
  const lease=Number(remoteEngine.syncLeaseUntil)||0;
  let label=remoteReadFailed||age>90?"Dati non aggiornati":!remoteEngine.enabled?"Fermo (ultimo stato salvato)":lease<=now?"Sessione scaduta / motore non confermato":cloudWriter?"Sessione locale operativa":"Sessione remota valida (attività effettiva non garantita)";
  el.textContent="Motore condiviso: "+label+" · revisione "+cloudRevision+" · verifica "+age+" s fa";
}

const CLOUD_LEASE_MS=300000;
function cloudStatus(message){$("sync-status").textContent=message;}
function engineNotice(message){engineMessage=message;cloudStatus(message);renderPaper();}
function renderCloudState(data){
  const list=$("sync-portfolio");list.replaceChildren();
  if(!data.exists){list.textContent="Archivio cloud vuoto.";remoteEngine=null;showRemoteState();return;}
  const st=data.state;
  remoteEngine={enabled:st.enabled,syncLeaseUntil:st.syncLeaseUntil,syncOwner:st.syncOwner};remoteCheckedAt=Date.now();remoteReadFailed=false;showRemoteState();
  const summary=document.createElement("p");
  summary.textContent="Archivio originale (inattivo) · Revisione "+data.revision+" · Posizioni storiche non chiuse: "+Object.keys(st.positions).length+" · Operazioni chiuse: "+st.closedTrades.length+" · Decisioni: "+st.journal.length;
  list.append(summary);
  const realized=document.createElement("p");
  realized.textContent="Risultato realizzato: "+euro(st.closedTrades.reduce((sum,t)=>sum+Number(t.pnl),0));
  list.append(realized);
}
async function cloudRequest(method,token,body){
  const controller=new AbortController(),timeout=setTimeout(()=>controller.abort(),15000);
  try{
    const response=await fetch(API_BASE+"/paper/state",{
      method,cache:"no-store",headers:{"Authorization":"Bearer "+token,...(body?{"Content-Type":"application/json"}:{})},
      ...(body?{body:JSON.stringify(body)}:{}),signal:controller.signal
    });
    const data=await response.json();
    if(!response.ok){learnCloudError(data);const e=new Error(cloudQuotaActive()?cloudQuotaMessage():response.status===409?"Conflitto di revisione: nessuna sovrascrittura.":"HTTP "+response.status);e.status=response.status;throw e;}
    return data;
  }finally{clearTimeout(timeout);}
}
function applyCloud(data){
  if(!data.exists||!data.state||!Number.isSafeInteger(data.revision))throw Error("Archivio cloud non disponibile");
  cloudRevision=data.revision;
  paperState=structuredClone(data.state);
  // A reader must never execute even if the remote engine is enabled.
  if(!cloudWriter)paperState.enabled=false;
  $("starting-balance").value=String(paperState.startingBalance);
  renderCloudState(data);renderPaper();
}
function engineDiagnostic(event,error){
  // No token, owner identity, request body or raw server response in diagnostics.
  const item={time:new Date().toISOString(),event,revision:cloudRevision,status:Number(error?.status)||null,kind:error?.name==="AbortError"?"timeout":error instanceof TypeError?"network":error?.status?"http":"other"};
  try{const key="tradingai-engine-diagnostics-v1";const rows=JSON.parse(localStorage.getItem(key)||"[]");rows.push(item);localStorage.setItem(key,JSON.stringify(rows.slice(-500)));}catch{}
}
function transientCloudError(e){return e?.name==="AbortError"||e instanceof TypeError||e?.status===429||e?.status>=500;}
async function cloudFailure(error){
  engineDiagnostic("SUSPENDED",error);
  engineMessage="Motore sospeso: "+(error?.name==="AbortError"?"timeout di rete":error instanceof TypeError?"connessione non disponibile":error?.message||"errore non identificato");
  const preserveClaim=claimPending&&!error?.conflict&&transientCloudError(error);claimPending=false;
  cloudWriter=false;cloudFault=true;cloudStopRequested=false;cloudOperateAllowed=false;restorePending=false;remoteReadFailed=true;rememberCloudSession(preserveClaim);showRemoteState();
  const candidate=structuredClone(paperState);candidate.enabled=false;
  paperState.enabled=false;
  try{await saveValue("settings",{key:"cloudRecovery",value:{revision:cloudRevision,state:candidate,time:Date.now()}});}catch(e){console.warn("Cloud recovery:",e);}
  cloudStatus("SINCRONIZZAZIONE SOSPESA: "+error.message+". Nessuna ripetizione automatica della scrittura. Rileggi l'archivio.");
  renderPaper();
}
async function writeCloudSnapshot(snapshot){
  const base=cloudRevision;
  let result;
  for(let attempt=0;attempt<3;attempt++){
    try{result=await cloudRequest("PUT",cloudToken,{revision:base,state:snapshot});break;}
    catch(error){
      if(!transientCloudError(error))throw error;
      engineDiagnostic("WRITE_RETRY",error);
      cloudStatus("Connessione instabile · verifica salvataggio prima di riprovare");
      await new Promise(resolve=>setTimeout(resolve,1000*(attempt+1)));
      const check=await cloudRequest("GET",cloudToken);
      if(check.exists&&check.revision===base+1&&JSON.stringify(check.state)===JSON.stringify(snapshot)){
        result={saved:true,revision:check.revision};break;
      }
      if(!check.exists||check.revision!==base)throw Error("Conflitto dopo errore di rete: verifica manuale necessaria");
      if(attempt===2|| (snapshot.enabled&&Number(snapshot.syncLeaseUntil)<=Date.now()))throw error;
    }
  }
  if(!result?.saved||result.revision!==base+1)throw Error("Conferma di scrittura non valida");
  cloudRevision=result.revision;
  lastCloudJson=JSON.stringify(snapshot);
  renderCloudState({exists:true,revision:cloudRevision,state:snapshot});
}
async function saveCloudState(force=false){
  if(!cloudWriter||cloudFault)throw Error("Motore cloud non autorizzato");
  try{
    if(Date.now()>=cloudLeaseUntil){
      // A paused or delayed client may reclaim only its own unchanged committed state.
      // Never replay an uncertain write or override a newer owner/revision.
      const check=await cloudRequest("GET",cloudToken);
      if(!check.exists||check.revision!==cloudRevision||!check.state?.enabled||check.state.syncOwner!==cloudOwner||JSON.stringify(paperState)!==lastCloudJson)throw Error("Sessione scaduta: verifica manuale necessaria");
      force=true;
    }
    const snapshot=structuredClone(paperState);
    const changed=JSON.stringify(snapshot)!==lastCloudJson;
    if(!force&&!changed&&cloudLeaseUntil-Date.now()>240000)return;
    const lease=Date.now()+CLOUD_LEASE_MS;
    snapshot.syncOwner=cloudOwner;snapshot.syncLeaseUntil=lease;
    await writeCloudSnapshot(snapshot);
    paperState.syncOwner=cloudOwner;paperState.syncLeaseUntil=lease;cloudLeaseUntil=lease;
    cloudStatus("Motore cloud operativo · revisione "+cloudRevision+" · "+new Date().toLocaleTimeString("it-IT"));
  }catch(error){await cloudFailure(error);throw error;}
}
async function cloudAction(initialize=false,refresh=false){
  if(cloudBusy||cloudWriter||startQueued)return;
  if(cloudQuotaActive()){cloudStatus(cloudQuotaMessage());return;}
  if(refresh&&cloudFault)return;
  const token=refresh?cloudToken:($("sync-token").value.trim()||cloudToken);
  if(!token){if(!refresh)cloudStatus("Inserisci il token privato.");return;}
  if(initialize&&cloudConnected){cloudStatus("Archivio già collegato.");return;}
  if(initialize&&(!Object.keys(paperState.positions).length&&!paperState.closedTrades.length&&!paperState.journal.length)){cloudStatus("Archivio locale vuoto.");return;}
  if(initialize&&!confirm("Trasferire lo storico locale solo se il cloud è vuoto?"))return;
  cloudBusy=true;renderPaper();
  try{
    if(initialize){const snapshot=structuredClone(paperState);snapshot.enabled=false;await cloudRequest("PUT",token,{revision:0,state:snapshot});}
    const data=await cloudRequest("GET",token);
    if(!data.exists){cloudStatus("Archivio cloud vuoto. Trasferisci i dati dal dispositivo originale.");return;}
    if(!cloudConnected)localSnapshot=structuredClone(paperState);
    cloudToken=token;cloudConnected=true;cloudFault=false;
    $("sync-token").value="";applyCloud(data);
    if(!refresh&&!restorePending){savedSessionExpiry=0;rememberCloudSession(false);}
    cloudStatus(sessionStorageWarning||"Cloudflare collegato");
  }catch(error){remoteReadFailed=true;showRemoteState();if(error.status===401){clearCloudSession();$("sync-remember").checked=false;cloudStatus("Sessione non autorizzata. Inserisci nuovamente il token.");}else cloudStatus("Errore cloud: "+error.message);}
  finally{cloudBusy=false;renderPaper();}
}
async function confirmClaim(snapshot){
  engineNotice("Avvio: verifica della scrittura confermata…");
  let last;
  for(let n=0;n<3;n++){
    try{
      const check=await cloudRequest("GET",cloudToken);
      if(check.revision!==cloudRevision||check.state?.syncOwner!==cloudOwner||check.state?.syncLeaseUntil!==snapshot.syncLeaseUntil||!check.state?.enabled){
        const e=Error("Sessione non confermata: revisione o proprietario differente");e.conflict=true;throw e;
      }
      return check;
    }catch(e){last=e;if(e.conflict||!transientCloudError(e))throw e;engineDiagnostic("CLAIM_CONFIRM_RETRY",e);await new Promise(r=>setTimeout(r,1000));}
  }
  throw last;
}
async function toggleCloudEngine(confirmed=false){
  if(!cloudConnected||cloudBusy||cloudFault||(!cloudWriter&&!cloudOperateAllowed)){engineNotice("Avvio non disponibile: "+(!cloudConnected?"collega il cloud":cloudBusy?"sincronizzazione in corso":cloudFault?"rileggi archivio cloud dopo errore":"abilita questo dispositivo"));engineDiagnostic("START_REJECTED");return;}
  engineMessage="";
  if(cloudWriter)rememberCloudSession(false);
  if(!cloudWriter&&!confirmed&&Object.keys(paperState.positions).length&&!confirm("Riprendere la simulazione dalle prossime candele chiuse? Le candele trascorse durante la pausa non verranno simulate retroattivamente; le posizioni già aperte rimangono nel portafoglio."))return;
  if(loadingCandles){if(cloudWriter){cloudStopRequested=true;cloudStatus("Arresto richiesto. Salvataggio in corso.");}else{startQueued=true;engineNotice("Avvio richiesto: conclusione della richiesta dati in corso.");}renderPaper();return;}
  cloudBusy=true;renderPaper();
  try{
    if(cloudWriter){
      const snapshot=structuredClone(paperState);
      snapshot.enabled=false;delete snapshot.syncOwner;delete snapshot.syncLeaseUntil;
      await writeCloudSnapshot(snapshot);
      paperState=snapshot;cloudWriter=false;cloudLeaseUntil=0;cloudOperateAllowed=false;rememberCloudSession(false);
      engineMessage="";engineDiagnostic("STOPPED");cloudStatus("Motore fermato · archivio salvato · revisione "+cloudRevision);
    }else{
      engineNotice("Avvio: controllo archivio cloud…");
      const data=await cloudRequest("GET",cloudToken);
      if(!data.exists)throw Error("Archivio cloud non disponibile");
      if(Number(data.state.syncLeaseUntil)>Date.now()&&data.state.syncOwner!==cloudOwner){
        engineNotice("Avvio rifiutato: altra sessione valida fino alle "+new Date(Number(data.state.syncLeaseUntil)).toLocaleTimeString("it-IT")+".");engineDiagnostic("START_REJECTED_OTHER_OWNER");return;
      }
      applyCloud(data);
      const snapshot=structuredClone(paperState);
      // Start only from current closed candles. Preserve prior positions and history.
      const lastClosedStart=Math.floor(Date.now()/INTERVAL_MS)*INTERVAL_MS-INTERVAL_MS;
      for(const pair of PAIRS){snapshot.lastProcessed[pair.key]=Math.max(snapshot.lastProcessed[pair.key]||0,lastClosedStart);}
      snapshot.enabled=true;snapshot.syncOwner=cloudOwner;snapshot.syncLeaseUntil=Date.now()+CLOUD_LEASE_MS;
      engineNotice("Avvio: acquisizione sessione…");
      await writeCloudSnapshot(snapshot);
      claimPending=true;rememberCloudSession(true);
      const check=await confirmClaim(snapshot);
      cloudWriter=true;cloudLeaseUntil=snapshot.syncLeaseUntil;paperState=check.state;claimPending=false;rememberCloudSession(true);engineMessage="";
      engineDiagnostic("STARTED");cloudStatus("Motore cloud operativo · revisione "+cloudRevision);
    }
  }catch(error){await cloudFailure(error);}
  finally{cloudBusy=false;renderPaper();}
}
$("sync-remember")?.addEventListener("change",()=>rememberCloudSession(cloudWriter));


let labData=null,labExpanded=false,labBusy=false,labGeneration=0,labControlBusy=false,labFresh=false;
function labTime(t){return Number.isFinite(Number(t))&&Number(t)>0?new Date(Number(t)).toLocaleString("it-IT"):"—";}
function pnlClass(value){return !Number.isFinite(value)||value===0?"pnl-neutral":value>0?"pnl-positive":"pnl-negative";}
function labRow(host,heading,detail,pnl){const row=document.createElement("div");row.className="notice";const title=document.createElement("strong"),body=document.createElement("p");title.textContent=heading;body.textContent=detail;if(Number.isFinite(pnl)){row.classList.add("lab-position",pnlClass(pnl));const amount=document.createElement("span");amount.className="position-pnl";amount.textContent=(pnl>0?"+":"")+euro(pnl);row.append(title,amount);}else row.append(title);row.append(body);host.append(row);}
const LAB_REASONS={SEGNALE_NON_CONFERMATO:"Condizioni BUY non sufficienti",CANDELA_GIA_ELABORATA:"Candela già elaborata",NESSUNA_CONDIZIONE_USCITA:"Nessuna condizione di uscita",PRIMA_OSSERVAZIONE:"Prima osservazione: solo analisi",CANDELE_SALTATE:"Candele arretrate: nessun ingresso retroattivo",CANDELA_TROPPO_VECCHIA:"Candela troppo vecchia",BUY_CONFERMATO:"Condizioni BUY confermate",LIMITE_5_POSIZIONI:"Limite di 5 posizioni raggiunto",PREZZI_PORTAFOGLIO_NON_AGGIORNATI:"Prezzi del portafoglio non aggiornati",CAPITALE_INSUFFICIENTE:"Liquidità insufficiente",SELL_SENZA_POSIZIONE:"Segnale SELL senza posizione da chiudere",CHIUSURA_NEL_CICLO:"Posizione chiusa in questo ciclo: niente riacquisto"};
const LAB_CONDITIONS={priceAboveSma20:"Prezzo > SMA20",sma20AboveSma50:"SMA20 > SMA50",macdAboveSignal:"MACD > segnale",rsiInRange:"RSI 45–72",h1Bull:"Trend 1H rialzista",h4Bull:"Trend 4H rialzista"};
function labDecisionExplanation(x){
 const fields=[];if(x.reason)fields.push(LAB_REASONS[x.reason]||x.reason); if(x.strength)fields.push("Forza 7 giorni: "+Object.entries(x.strength).map(([k,v])=>k+" "+number(v*100,2)+"%").join(" · "));if(Array.isArray(x.actions))for(const a of x.actions)fields.push(a.tranche+" "+a.action+" "+(a.symbol||"")+" "+a.reason);
 if(x.trace?.buy){const t=x.trace;fields.push("BUY "+t.buyScore+"/6 (minimo "+t.requiredScore+", prezzo e MACD obbligatori)");fields.push(Object.entries(LAB_CONDITIONS).map(([k,label])=>(t.buy[k]?"✓ ":"✗ ")+label).join(" · "));fields.push("SELL "+t.sellScore+"/6");}
 if(x.constraints){const c=x.constraints;fields.push("Posizioni "+c.openPositions+"/"+c.maxPositions+" · liquidità "+euro(c.cash)+" · importo previsto "+euro(c.notional)+" · fee "+euro(c.fee)+" · prezzi "+(c.marksFresh?"aggiornati":"non aggiornati"));}
 if(Array.isArray(x.riskEvents))for(const t of x.riskEvents)fields.push(t.symbol+" · "+t.reason+" · "+euro(t.pnl));
 if(x.missingQuotes?.length)fields.push("Quotazioni mancanti: "+x.missingQuotes.join(", "));
 return fields;
}
function renderLab(){
 const control=$("lab-control");if(control){control.disabled=labBusy||labControlBusy||!labFresh||!cloudConnected||!labData;control.textContent=!labFresh||!labData?"Aggiorna stato server":labData.state.enabled?"Ferma TITAN V18":"Avvia TITAN V18";}
 const status=$("lab-status"),msg=$("lab-message"),metrics=$("lab-metrics"),trades=$("lab-trades"),events=$("lab-events");
 if(!status||!msg||!metrics||!trades||!events)return;
 metrics.replaceChildren();trades.replaceChildren();events.replaceChildren();
 if(!labData||!cloudConnected){$("lab-audit")?.replaceChildren();status.textContent="NON VERIFICATO";$("lab-more").hidden=true;return;}
 const d=labData,st=d.state,latest=d.events[0],age=latest?Math.max(0,Date.now()-latest.observedAt):Infinity;
 status.textContent=!st.enabled?"DISABILITATO":age>180000?"ULTIMO CICLO NON RECENTE":latest.status==="OK"?"ATTIVO · ULTIMO CICLO OK":"ATTIVO · "+latest.status;
 msg.textContent=(st.strategy||"Cloud LAB")+" · Ultimo aggiornamento: "+labTime(latest?.observedAt)+". Lettura automatica ogni 5 min a pagina visibile.";
 const equity=st.cash+Object.entries(st.positions).reduce((sum,[key,p])=>sum+p.quantity*(st.marks[key]||p.entryPrice),0);
 const total=d.counts.reduce((sum,c)=>sum+Number(c.n),0),ok=d.counts.find(c=>c.status==="OK")?.n||0;
 for(const [name,value] of [["Capitale stimato LAB",euro(equity)],["Risultato stimato",euro(equity-st.startingBalance)],["Liquidità",euro(st.cash)],["Posizioni aperte",Object.keys(st.positions).length+" / "+(st.tranches?.length||5)],["Risultato realizzato LAB",euro(st.closedTrades.reduce((sum,t)=>sum+Number(t.pnl),0))],["Operazioni chiuse",String(st.closedTrades.length)],["Cicli riusciti / totali"+(d.countsWindowHours?" · ultime "+d.countsWindowHours+"h":""),ok+" / "+total],["Storici in cache",d.cacheCount+" / "+(st.strategy==="TITAN V18"?3:30)]]){
  const item=document.createElement("div"),label=document.createElement("span"),v=document.createElement("b");label.textContent=name;v.textContent=value;item.append(label,v);metrics.append(item);
 }
 for(const [key,p] of Object.entries(st.positions)){
  const mark=st.marks[key]||p.entryPrice,pnl=(mark-p.entryPrice)*p.quantity-p.entryFee;
  labRow(trades,(p.symbol||key.toUpperCase())+(p.tranche?" · "+p.tranche:"")+" · APERTA","Entrata "+number(p.entryPrice,6)+" € | prezzo "+number(mark,6)+" € | SL "+number(p.stop,6)+" €"+(Number.isFinite(p.target)?" | TP "+number(p.target,6)+" €":" | Uscita a rotazione/guardia BTC")+" | apertura "+labTime(p.openedAt),pnl);
 }
 for(const t of st.closedTrades.slice(-10).reverse())labRow(trades,t.symbol+(t.tranche?" · "+t.tranche:"")+" · CHIUSA",t.reason+" | entrata "+number(t.entryPrice,6)+" € | uscita "+number(t.exitPrice,6)+" € | esecuzione "+labTime(t.closedAt),Number(t.pnl));
 if(!trades.childElementCount)labRow(trades,"Nessuna operazione LAB","Il motore non ha ancora registrato acquisti o chiusure.");
 for(const e of d.events.slice(0,labExpanded?50:5)){
  const x=e.detail||{},heading=labTime(e.observedAt)+" · "+e.symbol+" · "+(x.action||e.status);
  const fields=[...labDecisionExplanation(x),x.signal?"Segnale "+x.signal:"",x.error||"",x.candleEnd?"Candela chiusa "+labTime(x.candleEnd):"",x.observedAt?"Decisione "+labTime(x.observedAt):"",Number.isFinite(x.price)?"Prezzo osservato "+euro(x.price):"",x.ind?"RSI "+number(x.ind.rsi)+" | SMA20 "+number(x.ind.sma20,4)+" | SMA50 "+number(x.ind.sma50,4)+" | MACD diff "+number(x.ind.macd-x.ind.macdSignal,6):"",x.context?"1H "+x.context.h1+" / 4H "+x.context.h4:"",x.action==="STORICO_SOLO_ANALISI"?"Prima osservazione o storico arretrato: nessun ingresso.":"",x.action==="ATTESA"?"Nessun segnale BUY confermato.":"",x.action==="ALREADY_PROCESSED"?"Candela già elaborata: nessuna duplicazione.":"",x.trade?.reason||"",Number.isFinite(x.requests)?"Richieste "+x.requests+" | cache "+x.cacheHits:""].filter(Boolean);
  labRow(events,heading,fields.join(" · "));
 }
 if(!events.childElementCount)labRow(events,"Nessun evento registrato","Non è ancora possibile confermare l'attività del server.");
 const auditHost=$("lab-audit");if(auditHost){auditHost.replaceChildren();for(const a of (d.audit||[]))labRow(auditHost,labTime(a.recorded_at)+" · "+a.kind+" · "+a.outcome,a.reason+(a.requested_enabled==null?"":a.requested_enabled?" · richiesta avvio":" · richiesta arresto"));if(!auditHost.childElementCount)labRow(auditHost,"Nessun evento di controllo registrato","Gli eventi precedenti alla nuova versione non sono ricostruiti.");}
 $("lab-more").hidden=d.events.length<=5;$("lab-more").textContent=labExpanded?"Mostra ultimi 5 eventi":"Mostra fino a 50 eventi";
}
async function refreshLab(){
 if(!$("lab-status")||labBusy||labControlBusy)return;
 if(cloudQuotaActive()){labFresh=false;$("lab-status").textContent="D1 IN PAUSA";$("lab-message").textContent=cloudQuotaMessage();$("lab-control").disabled=true;return;}
 if(!cloudConnected||!cloudToken){labData=null;labFresh=false;renderLab();$("lab-message").textContent="Collega Cloudflare con il token già in uso per consultare il portafoglio principale.";return;}
 const token=cloudToken,generation=labGeneration;labBusy=true;$("lab-refresh").disabled=true;$("lab-control").disabled=true;
 const controller=new AbortController(),timeout=setTimeout(()=>controller.abort(),15000);
 try{
  const response=await fetch(API_BASE+"/lab/status",{method:"GET",cache:"no-store",headers:{Authorization:"Bearer "+token},signal:controller.signal});
  if(!response.ok)throw Error("HTTP "+response.status);
  const d=await response.json();if(!d.state||!Array.isArray(d.events)||!Array.isArray(d.counts))throw Error("Formato non valido");
  if(generation!==labGeneration||token!==cloudToken||!cloudConnected)return;
  labData=d;labFresh=true;renderLab();
 }catch(e){labFresh=false;if(generation===labGeneration){$("lab-status").textContent="LETTURA NON RIUSCITA";$("lab-message").textContent="Ultima lettura non riuscita ("+(e.name==="AbortError"?"timeout":e.message)+"). I dati eventualmente visibili non sono aggiornati.";}}
 finally{clearTimeout(timeout);labBusy=false;$("lab-refresh").disabled=false;$("lab-control").disabled=!labFresh||!cloudConnected||!labData;}
}
async function toggleLab(){
 if(labControlBusy||labBusy||!labFresh||!labData||!cloudConnected)return;
 const enabled=!labData.state.enabled,token=cloudToken,generation=labGeneration;
 if(!enabled&&!confirm("Fermare il Cloud LAB? Le posizioni rimangono aperte ma stop loss e take profit non saranno monitorati finché non riavvii il motore."))return;
 labControlBusy=true;$("lab-control").disabled=true;$("lab-control-message").textContent="Invio comando al server…";
 const ctl=new AbortController(),timer=setTimeout(()=>ctl.abort(),15000);
 let acknowledged=false;
 try{
  const r=await fetch(API_BASE+"/lab/control",{method:"PUT",headers:{"Content-Type":"application/json",Authorization:"Bearer "+token},body:JSON.stringify({enabled}),signal:ctl.signal,cache:"no-store"});
  if(!r.ok)throw Error("HTTP "+r.status);
  const a=await r.json();if(a.enabled!==enabled)throw Error("Stato inatteso");
  if(generation!==labGeneration||token!==cloudToken)return;
  acknowledged=true;$("lab-control-message").textContent="Comando confermato dal server. Verifica dello stato…";
 }catch(e){if(generation===labGeneration)$("lab-control-message").textContent="Esito non confermato: "+e.message+". Verifico lo stato prima di consentire un altro comando.";}
 finally{clearTimeout(timer);labControlBusy=false;labFresh=false;await refreshLab();
 if(generation===labGeneration&&cloudConnected&&labFresh&&acknowledged)$("lab-control-message").textContent=labData.state.enabled?"Server attivo: in attesa dei prossimi cicli.":"Server fermo. Posizioni conservate, protezioni sospese.";
 }
}
$("lab-control")?.addEventListener("click",toggleLab);
$("lab-refresh")?.addEventListener("click",refreshLab);
$("lab-more")?.addEventListener("click",()=>{labExpanded=!labExpanded;renderLab();});
$("sync-disconnect")?.addEventListener("click",()=>{if(!cloudConnected){labGeneration++;labData=null;labFresh=false;renderLab();$("lab-message").textContent="Cloud scollegato."; }});
setInterval(()=>{if(!document.hidden)void refreshLab();},300000);

async function restoreCloudSession(){
  const saved=priorCloudSession;
  if(!saved?.token)return;
  $("sync-remember").checked=true;
  $("sync-token").value=saved.token;
  restorePending=true;
  try{
    await cloudAction();
    if(cloudConnected){cloudStatus("Cloudflare collegato · sessione recuperata");}
    else $("sync-token").value="";
  }finally{restorePending=false;renderPaper();}
}

$("sync-recovery")?.addEventListener("click",async()=>{
  try{
    const recovery=await readValue("settings","cloudRecovery");
    if(!recovery?.value){cloudStatus("Nessuna copia di recupero presente.");return;}
    const url=URL.createObjectURL(new Blob([JSON.stringify({format:"tradingai-cloud-recovery",version:1,...recovery.value},null,2)],{type:"application/json"}));
    const a=document.createElement("a");a.href=url;a.download="TradingAI-recupero-"+new Date().toISOString().slice(0,10)+".json";document.body.appendChild(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),60000);
    cloudStatus("Copia di recupero preparata. Non importarla automaticamente.");
  }catch(error){cloudStatus("Recupero non disponibile: "+error.message);}
});
$("sync-read")?.addEventListener("click",async()=>{await cloudAction();await refreshLab();});
$("sync-initialize")?.addEventListener("click",()=>cloudAction(true));
$("sync-disconnect")?.addEventListener("click",()=>{
  if(cloudBusy||cloudWriter||startQueued){cloudStatus("Ferma il motore e attendi la fine del salvataggio prima di disconnettere.");return;}
  const removed=clearCloudSession();$("sync-remember").checked=false;
  cloudToken="";cloudConnected=false;cloudFault=false;cloudRevision=0;cloudOperateAllowed=false;remoteEngine=null;remoteCheckedAt=0;showRemoteState();
  if(localSnapshot){paperState=localSnapshot;localSnapshot=null;paperState.enabled=false;$("starting-balance").value=String(paperState.startingBalance);}
  $("sync-token").value="";$("sync-portfolio").replaceChildren();
  cloudStatus(removed?"Disconnesso. Sessione salvata rimossa.":"Disconnesso. Impossibile eliminare il token salvato: cancella i dati del sito.");renderPaper();
});
setInterval(async()=>{
  if(document.hidden||cloudQuotaActive()||cloudBusy||startQueued||!cloudConnected||cloudFault||(cloudWriter&&loadingCandles))return;
  if(cloudWriter){
    cloudBusy=true;renderPaper();
    try{await saveCloudState();}catch(e){console.warn(e);}finally{cloudBusy=false;renderPaper();}
  }else await cloudAction(false,true);
},30000);
$("export-paper-state")?.addEventListener("click",async()=>{
  const status=$("export-status");
  try{
    if(!paperState)throw new Error("Nessuna simulazione caricata");
    const backup={
      format:"tradingai-paper-backup",
      version:1,
      exportedAt:new Date().toISOString(),
      source:"local-indexeddb",
      paperState:structuredClone(paperState)
    };
    const blob=new Blob([JSON.stringify(backup,null,2)],{type:"application/json"});
    const url=URL.createObjectURL(blob);
    const link=document.createElement("a");
    link.href=url;
    link.download="TradingAI-backup-"+new Date().toISOString().slice(0,10)+".json";
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(()=>URL.revokeObjectURL(url),60000);
    if(status)status.textContent="Backup preparato. Verifica che il file JSON sia stato salvato sul dispositivo.";
  }catch(error){
    if(status)status.textContent="Backup non riuscito: "+error.message;
  }
});
$("journal-toggle")?.addEventListener("click",()=>{journalExpanded=!journalExpanded;renderJournal();});
// Legacy motor control disabled during Cloud LAB testing.
if("serviceWorker"in navigator&&location.protocol!=="file:"){
  window.addEventListener("load",()=>navigator.serviceWorker.register("./sw.js").catch(error=>console.warn("Service worker:",error)));
}
(async()=>{
  try{renderAssetLists();await loadPaperState();await checkCloudHealth();await restoreCloudSession();await refreshLab();setInterval(loadMarket,60000);setInterval(checkCloudHealth,300000);setInterval(loadCandles,300000);$("analysis-details")?.addEventListener("toggle",()=>{if($("analysis-details").open)void loadCandles();});await loadMarket();if($("analysis-details")?.open)await loadCandles();}
  catch(error){$("connection-status").textContent="Archivio locale non disponibile";console.error(error);}
})();

async function loadBot1Archive(){
 const host=$("bot1-archive-data"),btn=$("bot1-archive-load");
 if(!host||!btn)return;
 host.replaceChildren();
 if(!cloudConnected||!cloudToken){labRow(host,"Archivio Bot 1","Collega il cloud con il tuo token per leggere lo storico.");return;}
 const token=cloudToken;btn.disabled=true;
 try{
  const res=await fetch(API_BASE+"/lab/archive",{cache:"no-store",headers:{Authorization:"Bearer "+token}});
  if(!res.ok)throw Error("HTTP "+res.status);
  const a=await res.json();if(!cloudConnected||token!==cloudToken)return;
  if(!a.state||a.name!=="Bot 1")throw Error("Archivio non valido");
  const st=a.state,realized=st.closedTrades.reduce((sum,t)=>sum+Number(t.pnl),0);
  labRow(host,"Bot 1 · ARCHIVIATO","Capitale "+euro(st.cash)+" · "+st.closedTrades.length+" operazioni chiuse · "+a.eventCount+" eventi conservati · motore fermo",realized);
  for(const t of st.closedTrades.slice().reverse())labRow(host,t.symbol+" · CHIUSA",t.reason+" | entrata "+number(t.entryPrice,6)+" € | uscita "+number(t.exitPrice,6)+" € | "+labTime(t.closedAt),Number(t.pnl));
 }catch(e){if(token===cloudToken&&cloudConnected)labRow(host,"Archivio non disponibile",String(e.message));}
 finally{btn.disabled=false;}
}
$("bot1-archive-load")?.addEventListener("click",loadBot1Archive);
$("sync-disconnect")?.addEventListener("click",()=>{$("bot1-archive-data")?.replaceChildren();});

let titan24Busy=false;
async function refreshTitan24(){
 const host=$("titan24-data"),btn=$("titan24-refresh");
 if(!host||!btn||titan24Busy)return;
 if(cloudQuotaActive()){host.replaceChildren();labRow(host,"D1 in pausa",cloudQuotaMessage());return;}
 if(!cloudConnected||!cloudToken){host.replaceChildren();labRow(host,"TITAN V24","Collega il cloud con il tuo token per vedere il portafoglio paper.");return;}
 const token=cloudToken;titan24Busy=true;btn.disabled=true;
 const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),10000);
 try{
  const res=await fetch(API_BASE+"/lab/v24/status",{method:"GET",cache:"no-store",headers:{Authorization:"Bearer "+token},signal:controller.signal});
  if(!res.ok)throw Error("HTTP "+res.status);
  const a=await res.json();if(!cloudConnected||token!==cloudToken)return;
  const st=a.state;if(st?.strategy!=="TITAN V24"||st.liveTrading!==false)throw Error("Stato paper non valido");
  const latest=a.events?.[0],fresh=Date.now()-Number(st.lastObservedAt||0)<180000;
  host.replaceChildren();
  labRow(host,"V24 · "+(!st.enabled?"FERMO":st.halted?"BLOCCO RISCHIO":fresh?"DATI RECENTI":"IN ATTESA DI QUOTAZIONI"),"Capitale stimato "+euro(st.equity)+" | Liquidità disponibile "+euro(st.cash)+" | Risultato realizzato "+euro(st.realized)+" | Operazioni chiuse "+st.closedTrades.length+" | Ultima quotazione "+labTime(st.lastObservedAt),st.equity-st.startingBalance);
  for(const tr of st.tranches){const p=tr.pos;labRow(host,tr.id+" · "+(p?(p.dir===1?"LONG":"SHORT")+" "+p.symbol:"WAIT"),"Saldo virtuale "+euro(tr.balance)+(p?" | Entrata "+number(p.entry,6)+" | Stop "+number(p.stop,6)+" | Collaterale "+euro(p.collateral):""));}
  if(latest)labRow(host,"Ultimo ciclo · "+latest.status,labTime(latest.observed_at)+" | "+(latest.detail?.reason||""));
  for(const t of st.closedTrades.slice(-10).reverse())labRow(host,t.symbol+" · "+t.side+" · "+t.tranche,t.reason+" | "+labTime(t.closedAt)+" | costo mantenimento "+euro(t.borrowCost),Number(t.pnl));
 }catch(e){if(token===cloudToken&&cloudConnected){host.replaceChildren();labRow(host,"V24 non verificato",String(e.message));}}
 finally{clearTimeout(timer);btn.disabled=false;titan24Busy=false;}
}
$("titan24-refresh")?.addEventListener("click",refreshTitan24);
$("titan24-panel")?.addEventListener("toggle",()=>{if($("titan24-panel").open)void refreshTitan24();});
$("sync-disconnect")?.addEventListener("click",()=>{$("titan24-data")?.replaceChildren();});
setInterval(()=>{if(!document.hidden&&$("titan24-panel")?.open)void refreshTitan24();},300000);
