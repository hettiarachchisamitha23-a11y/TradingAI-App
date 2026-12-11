(() => {
  const byId = id => document.getElementById(id);
  const dialog = byId('market-dialog'), mode = byId('chart-mode'), symbol = byId('chart-symbol');
  const status = byId('chart-message'), detail = byId('chart-detail'), container = byId('interactive-plot');
  const fullDate = new Intl.DateTimeFormat('it-IT',{dateStyle:'short',timeStyle:'short',timeZone:'Europe/Rome'});
  const euros = new Intl.NumberFormat('it-IT',{style:'currency',currency:'EUR',maximumFractionDigits:4});
  const interval = byId('chart-interval');
  const step = () => Number(interval.value) * 60;
  let chart, series = [], version = 0, selectedEvents = new Map(), library, session;
  let simulationWorker=null, scenarioLines=[], candles=[];
  let paths=[],openBar=null,lastTradeTime=0;
  let marketSeries=null,historyLength=0;
  const colors=['#51d8a4','#97efbd','#eb7784','#ffadb3'];
  function renderPaths(){
    const base=openBar||candles.at(-1);
    paths.forEach((path,k)=>scenarioLines[k].setData(path.map((ratio,i)=>({time:base.time+i*step(),value:base.close*ratio}))));
  }
  function clearSimulation(){
    paths=[];
    simulationWorker?.terminate();simulationWorker=null;
    if(chart)for(const line of scenarioLines)chart.removeSeries(line);
    scenarioLines=[];byId('sim-result').textContent='';
  }
  function simulatePrice(){
    clearSimulation();
    if(!chart||!candles.length)return;
    const horizon=Number(byId('sim-horizon').value),direction=Number(byId('sim-direction').value);
    const stop=byId('sim-stop').valueAsNumber/100,target=byId('sim-target').valueAsNumber/100;
    const box=byId('sim-result');
    const worker=new Worker('./price-simulation.js?v=4');simulationWorker=worker;
    box.textContent='Calcolo dei quattro scenari…';
    worker.onerror=()=>{box.textContent='Simulazione non disponibile. Riprova.';worker.terminate();};
    worker.onmessage=({data})=>{
      if(simulationWorker!==worker)return;
      worker.terminate();simulationWorker=null;
      if(data.error){box.textContent=data.error;return;}
      paths=data.paths;
      scenarioLines=colors.map(color=>chart.addLineSeries({color,lineWidth:2,priceLineVisible:false,lastValueVisible:false,crosshairMarkerVisible:false}));
      renderPaths();
      const lastIndex=historyLength-1+(openBar?1:0);
      chart.timeScale().setVisibleLogicalRange({from:Math.max(0,lastIndex-48),to:lastIndex+horizon+2});
      const outcomes=paths.map(path=>{
        for(const ratio of path){
          const pnl=direction*(ratio-1);
          if(pnl<=-stop)return 'stop';
          if(pnl>=target)return 'target';
        }
        return 'nessuno';
      });
      box.textContent='4 scenari · 2 in salita e 2 in discesa · Orizzonte '+(horizon*step()/3600).toLocaleString('it-IT')+' ore · Target raggiunto in '+outcomes.filter(x=>x==='target').length+' scenari · Stop in '+outcomes.filter(x=>x==='stop').length+'.';
    };
    worker.postMessage({closes:candles.map(p=>p.close),horizon});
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
        if(openBar&&openBar.time+duration===time){candles.push({...openBar});historyLength++;simulatePrice();}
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
    if(byId('sim-controls')){clearSimulation();candles=[];byId('sim-controls').hidden=equity;byId('sim-run').disabled=true;}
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
      init();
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
  dialog.addEventListener('close',()=>{version++;if(byId('sim-run'))clearSimulation();if(chart)chart.remove();chart=null;series=[];selectedEvents.clear();detail.textContent='';});
  mode.onchange=symbol.onchange=interval.onchange=draw;
  byId('chart-reset').onclick=()=>chart?.timeScale().fitContent();
  byId('chart-reload').onclick=draw;
  setInterval(()=>{if(dialog.open&&session!==(cloudConnected?cloudToken:''))draw();},1000);
})();