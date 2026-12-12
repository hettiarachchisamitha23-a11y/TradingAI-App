(() => {
  const byId = id => document.getElementById(id);
  const dialog = byId('market-dialog'), mode = byId('chart-mode'), symbol = byId('chart-symbol');
  const status = byId('chart-message'), detail = byId('chart-detail'), container = byId('interactive-plot');
  const fullDate = new Intl.DateTimeFormat('it-IT',{dateStyle:'short',timeStyle:'short',timeZone:'Europe/Rome'});
  const euros = new Intl.NumberFormat('it-IT',{style:'currency',currency:'EUR',maximumFractionDigits:4});
  const interval = byId('chart-interval');
  const step = () => Number(interval.value) * 60;
  let chart, series = [], version = 0, selectedEvents = new Map(), library, session;
  let simulationWorker=null, scenarioLines=[], candles=[],openBar=null,lastTradeTime=0;
  let marketSeries=null,historyLength=0,fan=null,canvas=null,frame=0,fanTimer=0,ready=false,busy=false,priceSource='',overlayLines=[],overlaySeries=[],overlayEpoch=0;
  const researchBase='https://tradingai-research.hettiarachchisamitha23.workers.dev';
  const colors=['#657999','#8aaef8','#f3bf60','#8aaef8','#657999'],pc=x=>(100*x).toFixed(1)+'%';
  function clearOverlay(){overlayEpoch++;if(marketSeries)for(const l of overlayLines)try{marketSeries.removePriceLine(l);}catch{}if(chart)for(const s of overlaySeries)try{chart.removeSeries(s);}catch{}overlayLines=[];overlaySeries=[];byId('research-result').textContent='';byId('research-news').replaceChildren();}
  async function refreshResearch(){
    clearOverlay();if(!chart||!marketSeries||!byId('research-toggle').checked)return;
    const g=overlayEpoch,pair=symbol.value,iv=interval.value,dir=Number(byId('sim-direction').value),qs='?symbol='+encodeURIComponent(pair)+'&interval='+iv;
    const box=byId('research-result'),newsbox=byId('research-news');box.textContent='Analisi cloud in caricamento…';
    const getResearch=async p=>{const r=await fetch(researchBase+p+qs,{signal:AbortSignal.timeout(10000),cache:'no-store'});if(!r.ok)throw Error('HTTP '+r.status);return r.json();};
    const [a,n]=await Promise.allSettled([getResearch('/analysis'),getResearch('/news')]);
    if(g!==overlayEpoch||!dialog.open||!marketSeries)return;
    if(a.status==='fulfilled'&&a.value.status==='OK'){
      const d=a.value,p=dir===1?d.long:d.short;
      const sameSource=priceSource==='Kraken',matchesClose=d.lastClosed===candles.at(-1)?.time+step(),usable=sameSource&&matchesClose&&!d.stale;
      box.textContent='Cloud · '+d.source+' · '+d.n+' candele · '+(d.det.patterns.map(x=>x.name).join(', ')||'Nessuna figura classificata')+(p?' · SL '+euros.format(p.stop)+' · TP '+euros.format(p.tp)+' · R/R '+p.rr.toFixed(2)+' · Confluenza '+p.score+'/5 (non probabilità)':' · Piano non disponibile')+(usable?'':' · Dati non allineati o meno recenti: livelli non sovrapposti');
      if(usable){
        const level=(price,title,color)=>{if(Number.isFinite(price)&&price>0)overlayLines.push(marketSeries.createPriceLine({price,title,color,lineWidth:1,lineStyle:2,axisLabelVisible:true}));};
        d.det.levels.slice(0,6).forEach(x=>level(x.price,x.price>candles.at(-1).close?'R':'S','#91a3ba'));
        d.det.fib.forEach(x=>level(x.price,'Fib '+x.r,'#8e78bf'));
        d.det.lines.forEach(x=>{if(x.t2<=x.t1||!Number.isFinite(x.p1)||!Number.isFinite(x.p2))return;const l=chart.addLineSeries({color:'#d8ba78',lineWidth:1,priceLineVisible:false,lastValueVisible:false});overlaySeries.push(l);l.setData([{time:x.t1,value:x.p1},{time:x.t2,value:x.p2}]);});
        if(p){level(p.stop,'SL analisi','#eb7784');level(p.tp,'TP analisi','#51d8a4');}
      }
      const st=Object.entries(d.stats||{});if(st.length){const div=document.createElement('div');div.className='small muted';div.textContent='Storico esplorativo dopo costi: '+st.map(([k,v])=>k+' n='+v.n+' · '+pc(v.winRate)+' vincenti · media '+pc(v.avgNet)+(v.enough?'':' (campione ridotto)')).join(' | ');box.append(div);}
    }else box.textContent='Analisi cloud non ancora disponibile per questo intervallo.';
    if(n.status==='fulfilled'){const x=n.value;const p=document.createElement('p');p.textContent='Notizie GDELT · '+(x.stale?'cache non recente · ':'')+(x.riskFlag?'segnale di rischio':'nessun allarme lessicale')+' · '+x.n+' titoli · solo informativo';newsbox.append(p);const ul=document.createElement('ul');for(const item of (x.items||[]).slice(0,6)){let u;try{u=new URL(item.url);if(!['http:','https:'].includes(u.protocol))continue;}catch{continue;}const li=document.createElement('li'),a=document.createElement('a');a.href=u.href;a.target='_blank';a.rel='noopener noreferrer';a.textContent=item.title;li.append(a);ul.append(li);}newsbox.append(ul);}else newsbox.textContent='Notizie in attesa del feed cloud.';
  }
  function drawFan(){
    if(!canvas||!fan||!chart||!marketSeries)return;
    const w=canvas.clientWidth,h=canvas.clientHeight,dpr=devicePixelRatio||1;
    if(canvas.width!==Math.round(w*dpr)||canvas.height!==Math.round(h*dpr)){canvas.width=Math.round(w*dpr);canvas.height=Math.round(h*dpr);}
    const ctx=canvas.getContext('2d');ctx.setTransform(dpr,0,0,dpr,0,0);ctx.clearRect(0,0,w,h);
    const t0=candles.at(-1).time+step(),ts=chart.timeScale(),xs=[ts.timeToCoordinate(t0)];
    for(let j=0;j<fan.H;j++)xs.push(ts.timeToCoordinate(t0+j*step()));
    const y0=marketSeries.priceToCoordinate(fan.live);if(xs.some(x=>x==null)||y0==null)return;
    const rgb=['117,184,255','81,216,164','235,119,132'];
    for(let k=0;k<fan.paths.length/fan.H;k++){ctx.strokeStyle='rgba('+rgb[fan.out[k]]+','+Math.min(.5,.05+.03*fan.mult[k])+')';ctx.lineWidth=1;ctx.beginPath();ctx.moveTo(xs[0],y0);for(let j=0;j<fan.H;j++){const y=marketSeries.priceToCoordinate(fan.paths[k*fan.H+j]);if(y!=null)ctx.lineTo(xs[j+1],y);}ctx.stroke();}
  }
  function loop(){drawFan();frame=requestAnimationFrame(loop);}
  function clearSimulation(){
    clearInterval(fanTimer);cancelAnimationFrame(frame);simulationWorker?.terminate();simulationWorker=null;ready=false;busy=false;fan=null;canvas?.remove();canvas=null;
    if(chart)for(const line of scenarioLines)try{chart.removeSeries(line);}catch{}
    scenarioLines=[];byId('sim-result').textContent='';
  }
  function renderPaths(){ /* The worker recalculates at most once per second. */ }
  function simulatePrice(){
    clearSimulation();if(!chart||candles.length<61){byId('sim-result').textContent='Servono almeno 61 candele chiuse consecutive.';return;}
    const horizon=Number(byId('sim-horizon').value),direction=Number(byId('sim-direction').value),stop=byId('sim-stop').valueAsNumber/100,target=byId('sim-target').valueAsNumber/100;
    const box=byId('sim-result'),last=candles.at(-1),worker=new Worker('./fan-worker.js?v=1');simulationWorker=worker;
    container.style.position='relative';canvas=document.createElement('canvas');canvas.style.cssText='position:absolute;inset:0;width:100%;height:100%;pointer-events:none';container.append(canvas);
    scenarioLines=colors.map((color,i)=>chart.addLineSeries({color,lineWidth:i===2?2:1,lineStyle:i===2?0:2,priceLineVisible:false,lastValueVisible:false,crosshairMarkerVisible:false}));
    box.textContent='Inizializzazione 5.000 percorsi…';
    function tick(){if(!ready||busy||document.hidden||!dialog.open)return;const t0=last.time+step(),f=(Date.now()/1000-t0)/step();if(f>=1){box.textContent='Attesa nuova candela chiusa; simulazione sospesa.';return;}const actual=priceSource==='Kraken'&&openBar?.time===t0&&Date.now()-lastTradeTime<60000;const price=actual?openBar.close:last.close;if(!actual&&f>.98)return;busy=true;worker.postMessage({type:'tick',price,f:actual?f:.02,K:400});}
    worker.onerror=()=>{busy=false;ready=false;box.textContent='Simulazione non disponibile.';};
    worker.onmessage=({data})=>{if(simulationWorker!==worker)return;if(data.type==='ready'){ready=true;tick();return;}busy=false;if(data.type==='error'){box.textContent=data.error;return;}fan=data;const t0=last.time+step();scenarioLines.forEach((s,i)=>s.setData(data.bands[i].map((v,j)=>({time:t0+j*step(),value:v}))));if(!worker._shown){worker._shown=true;const li=historyLength-1+(openBar?1:0);chart.timeScale().setVisibleLogicalRange({from:Math.max(0,li-48),to:li+horizon+2});}box.textContent='5.000 percorsi · '+data.shown+' visibili · Target prima dello stop '+pc(data.pTarget)+' · Stop prima del target '+pc(data.pStop)+' · Nessuno '+pc(data.pNeither)+' · compatibilità '+pc(data.ess)+' · Stima di modello, non previsione garantita.'+(priceSource==='Kraken'&&Date.now()-lastTradeTime<60000?' · LIVE Kraken':' · base: ultima chiusura, non live');};
    worker.postMessage({type:'init',closes:candles.map(p=>p.close),horizon,direction,stop,target,seed:last.time});
    fanTimer=setInterval(tick,1000);loop();refreshResearch();
  }
  if(byId('sim-run')){
    byId('sim-run').onclick=simulatePrice;
    for(const id of ['sim-direction','sim-horizon','sim-stop','sim-target'])byId(id).onchange=simulatePrice;
  }
  function loadLibrary(){
    if(window.LightweightCharts) return Promise.resolve();
    if(!library) library = new Promise((resolve,reject)=>{
      const tag=document.createElement('script');
      tag.src='https://cdn.jsdelivr.net/npm/lightweight-charts@4.1.3/dist/lightweight-charts.standalone.production.js';
      tag.integrity='sha384-JZigAjwiaZtkUbA44CWkPaT3iBb/mU5pO6QOANp+OqHd4q+1+7MG1kzp2OOP9ZfP';
      tag.crossOrigin='anonymous';tag.onload=resolve;tag.onerror=()=>{library=null;tag.remove();reject(Error('Libreria grafica non disponibile'));};document.head.append(tag);
    });
    return library;
  }
  async function get(path,token){
    const res=await fetch(API_BASE+path,{cache:'no-store',headers:token?{Authorization:'Bearer '+token}:{},signal:AbortSignal.timeout(15000)});
    if(!res.ok)throw Error('HTTP '+res.status);return res.json();
  }
  function init(){
    if(chart)return;
    chart=LightweightCharts.createChart(container,{autoSize:true,layout:{background:{color:'#111821'},textColor:'#cbd5df'},grid:{vertLines:{color:'#24313e'},horzLines:{color:'#24313e'}},timeScale:{timeVisible:true,secondsVisible:false},localization:{locale:'it-IT',timeFormatter:t=>fullDate.format(t*1000)}});
    chart.subscribeClick(p=>{
      if(typeof p.time!=='number')return;
      const events=selectedEvents.get(p.time)||[];
      const data=p.seriesData.get(series[0]);
      const value=data?.close??data?.value;
      detail.textContent=events.length?events.join('  /  '):fullDate.format(p.time*1000)+(Number.isFinite(value)?' · '+euros.format(value):'');
    });
  }
  async function priceHistory(pair,minutes){
    try{
      const response=await fetch('https://api.kraken.com/0/public/OHLC?pair='+pair.replace('-','')+'&interval='+minutes,{signal:AbortSignal.timeout(12000)});
      if(!response.ok)throw Error('Kraken HTTP '+response.status);
      const json=await response.json();
      const rows=Object.entries(json.result||{}).find(([key])=>key!=='last')?.[1];
      if(!rows?.length)throw Error('Storico Kraken non disponibile');
      const data=rows.slice(0,-1).map(([time,open,high,low,close])=>({start:time*1000,open,high,low,close}));
      if(!data.length)throw Error('Nessuna candela chiusa');
      const [time,open,high,low,close]=rows.at(-1);
      return {data,source:'Kraken',openBar:{time:Number(time),open:+open,high:+high,low:+low,close:+close}};
    }catch(error){
      const cached=await get('/candles?symbol='+encodeURIComponent(pair)+'&interval='+minutes,'').catch(()=>null);
      if(cached?.data?.length)return {...cached,source:'cache Cloudflare'};
      throw error;
    }
  }
  function showTrade({detail:trade}){
    if(!dialog.open||mode.value==='equity'||!marketSeries||trade.pair!==symbol.value.replace('-','/'))return;
    const label=byId('chart-live-price');
    if(Date.now()-trade.time>60000){label.textContent='In attesa di scambi recenti';return;}
    if(trade.time===lastTradeTime&&openBar?.close===trade.value)return;
    const duration=step(),time=Math.floor(trade.time/1000/duration)*duration;
    if(time<=(candles.at(-1)?.time??0)||openBar&&time<openBar.time)return;
    for(const tick of trade.trades){
      if(tick.time<time*1000||tick.time<lastTradeTime)continue;
      if(!openBar||time!==openBar.time){
        if(openBar&&openBar.time+duration===time){candles.push({...openBar});historyLength++;queueMicrotask(simulatePrice);}
        else if(openBar&&openBar.time+duration<time){draw();return;}
        openBar={time,open:tick.value,low:tick.value,high:tick.value,close:tick.value};
      }
      openBar.high=Math.max(openBar.high,tick.value);
      openBar.low=Math.min(openBar.low,tick.value);
      openBar.close=tick.value;
    }
    lastTradeTime=trade.time;
    marketSeries.update(openBar);
    renderPaths();
    label.textContent='Candela aperta · '+euros.format(openBar.close)+' · Ultimo scambio '+new Date(trade.time).toLocaleTimeString('it-IT',{timeZone:'Europe/Rome'});
  }
  window.addEventListener('market-trade',showTrade);
  async function draw(){
    const generation=++version, token=cloudConnected?cloudToken:'', pair=symbol.value, equity=mode.value==='equity';
    clearOverlay();if(byId('sim-controls')){clearSimulation();candles=[];byId('sim-controls').hidden=equity;byId('sim-run').disabled=true;}
    openBar=null;lastTradeTime=0;marketSeries=null;byId('chart-live-price').textContent=equity?'':'In attesa dello scambio live';interval.disabled=equity;
    if(!equity&&byId('tick-pair').value!==pair.replace('-','/')){
      byId('tick-pair').value=pair.replace('-','/');byId('tick-pair').dispatchEvent(new Event('change'));
    }
    session=token;symbol.disabled=equity;detail.textContent='';status.textContent='Caricamento…';
    if(chart)for(const s of series)chart.removeSeries(s);
    series=[];selectedEvents=new Map();
    if(equity&&!token){status.textContent='Collega Cloud LAB per visualizzare i portafogli.';return;}
    try{
      const history=token?get('/analytics/decisions',token).catch(()=>null):Promise.resolve(null);
      const [raw,events]=await Promise.all([equity?get('/analytics/equity',token):priceHistory(pair,interval.value),history,loadLibrary()]);
      if(generation!==version||!dialog.open||token!==(cloudConnected?cloudToken:''))return;
      init();priceSource=raw.source||'';
      const points=equity?raw.points.map(p=>({time:p.ts/1000,v18:p.v18,v24:p.v24})):
        raw.data.map(b=>({time:Math.floor((Number.isFinite(+b.start)?+b.start:Date.parse(b.start))/1000),open:+b.open,high:+b.high,low:+b.low,close:+b.close})).sort((a,b)=>a.time-b.time);
      if(!points.length){status.textContent='Nessun dato disponibile.';return;}
      if(equity){
        for(const [key,color] of [['v18','#51d8a4'],['v24','#75b8ff']]){
          const s=chart.addLineSeries({title:key.toUpperCase(),color,lineWidth:2});
          s.setData(points.map(p=>Number.isFinite(p[key])?{time:p.time,value:p[key]}:{time:p.time}));series.push(s);
        }
      }else{
        const s=chart.addCandlestickSeries({upColor:'#51d8a4',downColor:'#eb7784',borderVisible:false,wickUpColor:'#51d8a4',wickDownColor:'#eb7784'});s.setData(points);series.push(s);marketSeries=s;historyLength=points.length;if(raw.openBar){openBar=raw.openBar;s.update(openBar);}
      }
      if(!equity&&byId('sim-run')){
        let start=0;
        for(let i=1;i<points.length;i++)if(points[i].time-points[i-1].time!==step())start=i;
        candles=points.slice(start);byId('sim-run').disabled=false;queueMicrotask(simulatePrice);
      }
      const markers=series.map(()=>[]);
      for(const e of (events?.history||[]).slice().reverse())for(const a of e.actions){
        const open=['OPEN','ACQUISTO'].includes(a.action),close=['CLOSE','CHIUSURA'].includes(a.action);
        if((!open&&!close)||(!equity&&a.symbol!==pair))continue;
        const t=e.at/1000;
        const point=equity?points.find(p=>p.time>=t&&p.time-t<300):points.find(p=>p.time<=t&&t<p.time+step());
        if(!point)continue;
        const label=open?'Apertura':'Chiusura', reason=a.reason||e.reason;
        const desc=[fullDate.format(e.at),e.bot,label,a.side,a.symbol,a.tranche,reason].filter(Boolean).join(' · ');
        selectedEvents.set(point.time,[...(selectedEvents.get(point.time)||[]),desc]);
        markers[equity&&e.bot==='V24'?1:0].push({time:point.time,position:open?'belowBar':'aboveBar',color:open?'#51d8a4':'#ffb566',shape:open?'arrowUp':'arrowDown',text:e.bot+' '+label});
      }
      markers.forEach((list,i)=>series[i].setMarkers(list));
      chart.timeScale().fitContent();
      const count=markers.flat().length,last=points.at(-1).time;
      status.textContent=(equity?'Ultima rilevazione ':raw.source+' · '+interval.selectedOptions[0].text+' · Ultima candela chiusa alle ')+fullDate.format((last+(equity?0:step()))*1000)+' · '+(!token?'Collega Cloud LAB per vedere le operazioni.':!events?'Registro operazioni non disponibile.':count+' operazioni nello storico visibile.');
    }catch(error){if(generation===version)status.textContent='Grafico non disponibile · '+error.message;}
  }
  byId('open-market-chart').onclick=()=>{dialog.showModal();draw();};
  byId('close-market-chart').onclick=()=>dialog.close();
  dialog.addEventListener('close',()=>{version++;clearOverlay();if(byId('sim-run'))clearSimulation();if(chart)chart.remove();chart=null;series=[];selectedEvents.clear();detail.textContent='';});
  mode.onchange=symbol.onchange=interval.onchange=draw;
  byId('research-toggle').onchange=refreshResearch;
  byId('chart-reset').onclick=()=>chart?.timeScale().fitContent();
  byId('chart-reload').onclick=draw;
  setInterval(()=>{if(dialog.open&&session!==(cloudConnected?cloudToken:''))draw();},1000);
})();