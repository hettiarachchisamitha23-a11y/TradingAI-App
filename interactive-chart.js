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
  // Group confirmed wick extrema at nearby prices. This describes historical touches, not a forecast.
  function wickZones(rows){
    const c=rows.slice(-72);if(c.length<20)return [];
    const ranges=c.slice(-15).map((x,i,arr)=>i?Math.max(x.high-x.low,Math.abs(x.high-arr[i-1].close),Math.abs(x.low-arr[i-1].close)):x.high-x.low);
    const atr=ranges.reduce((a,b)=>a+b,0)/ranges.length,last=c.at(-1).close,tol=Math.max(last*.0015,atr*.35);
    const result=[];
    for(const kind of ['S','R']){
      const k=kind==='S'?'low':'high',pivot=[];
      for(let i=2;i<c.length-2;i++){
        const p=c[i][k],neighbors=[c[i-2][k],c[i-1][k],c[i+1][k],c[i+2][k]];
        if(neighbors.every(x=>kind==='S'?p<=x:p>=x)&&neighbors.some(x=>kind==='S'?p<x:p>x))pivot.push({time:c[i].time,price:p});
      }
      const candidates=[];
      for(const p of pivot){
        const group=pivot.filter(x=>x.price>=p.price&&x.price<=p.price+tol).sort((a,b)=>a.time-b.time);
        if(group.length<2)continue;
        const lo=Math.min(...group.map(x=>x.price)),hi=Math.max(...group.map(x=>x.price)),mid=(lo+hi)/2;
        if(kind==='S'?hi>=last:lo<=last)continue;
        candidates.push({kind,lo,hi,mid,touches:group});
      }
      candidates.sort((a,b)=>b.touches.length-a.touches.length||b.touches.at(-1).time-a.touches.at(-1).time||Math.abs(last-a.mid)-Math.abs(last-b.mid));
      const chosen=[];
      for(const x of candidates){if(chosen.some(y=>Math.abs(y.mid-x.mid)<tol))continue;chosen.push(x);if(chosen.length===3)break;}
      result.push(...chosen);
    }
    return result;
  }
  function drawWickZones(){
    if(!chart||!marketSeries||!byId('research-toggle').checked)return;
    const zones=wickZones(candles);
    const fmt=n=>n.toLocaleString('it-IT',{maximumFractionDigits:2});
    for(const z of zones){
      const color=z.kind==='S'?'#65c9d2':'#dfaa70',label=z.kind+' · '+z.touches.length+' tocchi';
      overlayLines.push(marketSeries.createPriceLine({price:z.mid,title:label,color,lineWidth:1,lineStyle:2,axisLabelVisible:true}));
      const anchors=chart.addLineSeries({color,lineWidth:1,lineVisible:false,priceLineVisible:false,lastValueVisible:false,crosshairMarkerVisible:false,autoscaleInfoProvider:()=>null});
      overlaySeries.push(anchors);anchors.setData(z.touches.map(p=>({time:p.time,value:p.price})));
      // Mark the actual historical wicks, not an invented exact match.
      anchors.setMarkers(z.touches.map(p=>({time:p.time,position:'inBar',color,shape:'circle',size:.65,text:''})));
    }
    byId('wick-zones').textContent=zones.length?'Zone da ombre confermate: '+zones.map(z=>(z.kind==='S'?'Supporto ':'Resistenza ')+fmt(z.lo)+'–'+fmt(z.hi)+' € ('+z.touches.length+' tocchi)').join(' · '):'Nessuna zona ripetuta confermata nel campione recente.';
  }
  function clearOverlay(){overlayEpoch++;if(marketSeries)for(const l of overlayLines)try{marketSeries.removePriceLine(l);}catch{}if(chart)for(const s of overlaySeries)try{chart.removeSeries(s);}catch{}overlayLines=[];overlaySeries=[];byId('research-result').textContent='';byId('research-news').replaceChildren();byId('wick-zones').textContent='';}
  async function refreshResearch(){
    clearOverlay();if(!chart||!marketSeries||!byId('research-toggle').checked)return;
    drawWickZones();
    const g=overlayEpoch,pair=symbol.value,iv=interval.value,dir=Number(byId('sim-direction').value),qs='?symbol='+encodeURIComponent(pair)+'&interval='+iv;
    const box=byId('research-result'),newsbox=byId('research-news');box.textContent='Analisi cloud in caricamento…';
    const getResearch=async p=>{const r=await fetch(researchBase+p+qs,{signal:AbortSignal.timeout(10000),cache:'no-store'});if(!r.ok)throw Error('HTTP '+r.status);return r.json();};
    const [a,n]=await Promise.allSettled([getResearch('/analysis'),getResearch('/news')]);
    if(g!==overlayEpoch||dialog.hidden||!marketSeries)return;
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
  // Native chart series use the same pane, scale, scroll and zoom as real candles.
  // The old HTML canvas was offset and had a duplicated first time coordinate.
  let trajectorySeries=[];
  function renderTrajectories(data,t0,duration){
    const count=Math.floor(data.paths.length/data.H),rgb=['rgba(117,184,255,.32)','rgba(81,216,164,.46)','rgba(235,119,132,.46)'];
    while(trajectorySeries.length>count){chart.removeSeries(trajectorySeries.pop());}
    while(trajectorySeries.length<count)trajectorySeries.push(chart.addLineSeries({lineWidth:1,lineStyle:0,priceLineVisible:false,lastValueVisible:false,crosshairMarkerVisible:false}));
    for(let i=0;i<count;i++){
      const s=trajectorySeries[i],points=[{time:t0,value:data.live}];
      for(let j=0;j<data.H;j++)points.push({time:t0+(j+1)*duration,value:data.paths[i*data.H+j]});
      s.applyOptions({color:rgb[data.out[i]]||rgb[0]});
      s.setData(points);
    }
    const show=byId('sim-bands').checked;
    scenarioLines.forEach((s,i)=>{s.applyOptions({visible:show});s.setData([{time:t0,value:data.live},...data.bands[i].map((v,j)=>({time:t0+(j+1)*duration,value:v}))]);});
  }
  function clearSimulation(){
    clearInterval(fanTimer);simulationWorker?.terminate();simulationWorker=null;ready=false;busy=false;fan=null;
    if(chart)for(const line of [...scenarioLines,...trajectorySeries])try{chart.removeSeries(line);}catch{}
    scenarioLines=[];trajectorySeries=[];byId('sim-result').textContent='';
  }
  function renderPaths(){ /* The worker recalculates at most once per second. */ }
  function simulatePrice(){
    clearSimulation();if(!chart||candles.length<61){byId('sim-result').textContent='Servono almeno 61 candele chiuse consecutive.';return;}
    const horizon=Number(byId('sim-horizon').value),direction=Number(byId('sim-direction').value),stop=byId('sim-stop').valueAsNumber/100,target=byId('sim-target').valueAsNumber/100;
    const box=byId('sim-result'),last=candles.at(-1),worker=new Worker('./fan-worker.js?v=1');simulationWorker=worker;
    scenarioLines=colors.map((color,i)=>chart.addLineSeries({color,lineWidth:i===2?2:1,lineStyle:i===2?0:2,priceLineVisible:false,lastValueVisible:false,crosshairMarkerVisible:false}));
    box.textContent='Inizializzazione 5.000 percorsi…';
    function tick(){if(!ready||busy||document.hidden||dialog.hidden)return;const t0=last.time+step(),f=(Date.now()/1000-t0)/step();if(f>=1){box.textContent='Attesa nuova candela chiusa; simulazione sospesa.';return;}const actual=priceSource==='Kraken'&&openBar?.time===t0&&Date.now()-lastTradeTime<60000;const price=actual?openBar.close:last.close;if(!actual&&f>.98)return;busy=true;worker.postMessage({type:'tick',price,f:actual?f:.02,K:Number(byId('sim-visible').value)||10});}
    worker.onerror=()=>{busy=false;ready=false;box.textContent='Simulazione non disponibile.';};
    worker.onmessage=({data})=>{if(simulationWorker!==worker)return;if(data.type==='ready'){ready=true;tick();return;}busy=false;if(data.type==='error'){box.textContent=data.error;return;}fan=data;const t0=last.time+step();renderTrajectories(data,t0,step());if(!worker._shown){worker._shown=true;const li=historyLength-1+(openBar?1:0);chart.timeScale().setVisibleLogicalRange({from:Math.max(0,li-48),to:li+horizon+2});}byId('visible-path-label').textContent=data.shown+' traiettorie visibili';box.textContent='5.000 percorsi · '+data.shown+' visibili · Target prima dello stop '+pc(data.pTarget)+' · Stop prima del target '+pc(data.pStop)+' · Nessuno '+pc(data.pNeither)+' · compatibilità '+pc(data.ess)+' · Stima di modello, non previsione garantita.'+(priceSource==='Kraken'&&Date.now()-lastTradeTime<60000?' · LIVE Kraken':' · base: ultima chiusura, non live');};
    worker.postMessage({type:'init',closes:candles.map(p=>p.close),horizon,direction,stop,target,seed:last.time});
    fanTimer=setInterval(tick,1000);refreshResearch();
  }
  if(byId('sim-run')){
    byId('sim-run').onclick=simulatePrice;
    const more=byId('sim-more'),count=byId('sim-visible'),extra=byId('sim-extra-count'),caption=byId('visible-path-label');
    const syncCount=()=>{caption.textContent=count.value+' traiettorie richieste';};
    more.onclick=()=>{const show=extra.hidden;extra.hidden=!show;more.setAttribute('aria-expanded',String(show));more.textContent=show?'Torna a 10 simulazioni':'Mostra più simulazioni';if(show&&count.value==='10')count.value='40';if(!show)count.value='10';syncCount();};
    count.onchange=syncCount;
    byId('sim-bands').onchange=()=>scenarioLines.forEach(s=>s.applyOptions({visible:byId('sim-bands').checked}));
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
    if(dialog.hidden||mode.value==='equity'||!marketSeries||trade.pair!==symbol.value.replace('-','/'))return;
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
      if(generation!==version||dialog.hidden||token!==(cloudConnected?cloudToken:''))return;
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
  mode.onchange=symbol.onchange=interval.onchange=draw;
  byId('research-toggle').onchange=refreshResearch;
  byId('chart-reset').onclick=()=>chart?.timeScale().fitContent();
  byId('chart-reload').onclick=draw;
  setInterval(()=>{if(!document.hidden&&!dialog.hidden&&session!==(cloudConnected?cloudToken:''))draw();},1000);

  // Separate experimental geometry model; never affects order or chart control logic.
  const geometryLab=byId('geometry-lab'),geometryBox=byId('geometry-summary');
  let geometryRequest=0,geometryBusy=false;
  const eventNames={BOUNCE_SUPPORT:'Rimbalzo sul supporto',REJECT_RESISTANCE:'Rifiuto della resistenza',BREAK_DOWN:'Rottura ribassista',BREAK_UP:'Rottura rialzista',FALSE_BREAK_DOWN:'Falsa rottura ribassista',FALSE_BREAK_UP:'Falsa rottura rialzista',SIDEWAYS:'Laterale',BOTH_SIDES:'Entrambi i livelli superati',OTHER:'Altro'};
  const geoPct=x=>Number.isFinite(x)?(100*x).toFixed(2)+'%':'—';
  function geoText(text){const p=document.createElement('p');p.textContent=text;geometryBox.append(p);}
  async function loadGeometry(){
    if(!geometryLab.open||document.hidden||geometryBusy||mode.value==='equity')return;
    const pair=symbol.value,request=++geometryRequest;geometryBusy=true;
    try{
      const response=await fetch('https://tradingai-sequential.hettiarachchisamitha23.workers.dev/geometry?symbol='+encodeURIComponent(pair),{cache:'no-store',signal:AbortSignal.timeout(10000)});
      if(!response.ok)throw Error('HTTP '+response.status);
      const x=await response.json();if(request!==geometryRequest||symbol.value!==pair||!geometryLab.open)return;
      geometryBox.replaceChildren();
      if(x.status!=='OK'){geoText('In attesa di storico sufficiente: '+(x.peers||0)+' analoghi.');return;}
      geoText(pair+' · '+(x.stale?'dato non recente':'ciclo '+fullDate.format(x.observedAt))+' · '+x.n.toLocaleString('it-IT')+' scenari ricampionati da '+x.uniqueAnalogs+' analoghi storici non sovrapposti (effettivi '+x.effectiveAnalogs.toFixed(1)+').');
      geoText('Contesto '+x.context.regime+' / '+x.context.style+' · supporto storico '+euros.format(x.context.support)+' · resistenza '+euros.format(x.context.resistance)+' · 15m/1h/4h.');
      for(const h of x.horizons){
        const label=document.createElement('strong');label.textContent=h.minutes+' min · '+euros.format(h.median)+' (mediana)';geometryBox.append(label);
        geoText('Banda 90%: '+euros.format(h.p05)+' – '+euros.format(h.p95)+' · LONG oltre costo '+geoPct(h.pLongAfterCost)+' · SHORT '+geoPct(h.pShortAfterCost)+' · media netta stimata LONG '+geoPct(h.meanLongNet)+' / SHORT '+geoPct(h.meanShortNet)+' / WAIT 0%.');
        geoText('Esiti negli analoghi: '+Object.entries(h.events).sort((a,b)=>b[1]-a[1]).map(([k,p])=>(eventNames[k]||k)+' '+geoPct(p)).join(' · '));
        geoText('Peso direzionale '+geoPct(h.weight)+' · '+h.learningSamples+' verifiche non sovrapposte maturate (minimo 30 per adattamento).');
      }
      if(!x.validation?.length)geoText('Verifica prospettica in corso: nessuna conclusione disponibile.');
      for(const v of x.validation||[])geoText('Verifica '+v.horizon+'m · '+v.n+' esiti · errore medio log '+geoPct(v.mae)+' vs invariato '+geoPct(v.naiveMae)+(v.originalMae==null?'':' vs Sequential '+geoPct(v.originalMae))+' · copertura '+geoPct(v.coverage));
      geoText('Modello esplorativo: storico Kraken, prezzo osservato Revolut X. Le frequenze degli analoghi non sono probabilità calibrate e non attivano ordini.');
    }catch(e){if(request===geometryRequest)geometryBox.textContent='Analisi geometrica cloud non ancora disponibile ('+e.message+').';}
    finally{geometryBusy=false;}
  }
  geometryLab.addEventListener('toggle',loadGeometry);
  symbol.addEventListener('change',()=>{geometryRequest++;geometryBox.textContent='Cambio coppia…';loadGeometry();});
  setInterval(loadGeometry,30000);
  draw();
})();