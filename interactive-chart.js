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
  let scenarioPrimitive=null;
  function showPaths(samples,last){
    const colors={target:'rgba(81,216,164,.13)',stop:'rgba(246,108,124,.13)',neither:'rgba(117,184,255,.16)'};
    const priceSeries=series[0];
    const renderer={draw(target){
      target.useMediaCoordinateSpace(({context:ctx})=>{
        const times=Array.from({length:samples[0].prices.length+1},(_,i)=>chart.timeScale().timeToCoordinate(last.time+i*step()));
        const startY=priceSeries.priceToCoordinate(last.close);
        if(startY===null||times.some(x=>x===null))return;
        ctx.save();ctx.lineWidth=.8;
        for(const sample of samples){
          ctx.strokeStyle=colors[sample.outcome];ctx.beginPath();ctx.moveTo(times[0],startY);
          sample.prices.forEach((value,i)=>ctx.lineTo(times[i+1],priceSeries.priceToCoordinate(value)));
          ctx.stroke();
        }
        ctx.restore();
      });
    }};
    const view={zOrder:()=>'bottom',renderer:()=>renderer};
    scenarioPrimitive={paneViews:()=>[view]};
    priceSeries.attachPrimitive(scenarioPrimitive);
  }
  function clearSimulation(){
    if(scenarioPrimitive){series[0].detachPrimitive(scenarioPrimitive);scenarioPrimitive=null;}
    simulationWorker?.terminate();simulationWorker=null;
    if(chart)for(const line of scenarioLines)chart.removeSeries(line);
    scenarioLines=[];byId('sim-result').textContent='';
  }
  function simulatePrice(){
    clearSimulation();
    if(!chart||!candles.length)return;
    const horizon=Number(byId('sim-horizon').value),direction=Number(byId('sim-direction').value);
    const stop=byId('sim-stop').valueAsNumber/100,target=byId('sim-target').valueAsNumber/100;
    const last=candles.at(-1),box=byId('sim-result');
    const worker=new Worker('./price-simulation.js?v=3');simulationWorker=worker;
    box.textContent='Calcolo di 5.000 percorsi…';
    worker.onerror=()=>{box.textContent='Simulazione non disponibile. Riprova.';worker.terminate();};
    worker.onmessage=({data})=>{
      if(simulationWorker!==worker)return;
      worker.terminate();simulationWorker=null;
      if(data.error){box.textContent=data.error;return;}
      for(const [i,title] of ['P5','P25','Mediana','P75','P95'].entries()){
        const line=chart.addLineSeries({title,color:i===2?'#f3bf60':i%2?'#8aaef8':'#657999',lineWidth:i===2?2:1,lineStyle:i===2?0:2,priceLineVisible:false,lastValueVisible:false});
        line.setData([{time:last.time,value:last.close},...data.bands.map((b,j)=>({time:last.time+(j+1)*step(),value:b[i]}))]);scenarioLines.push(line);
      }
      showPaths(data.samples,last);
      chart.timeScale().setVisibleLogicalRange({from:Math.max(0,candles.length-48),to:candles.length+horizon+2});
      const pct=n=>(100*n/data.count).toLocaleString('it-IT',{maximumFractionDigits:1})+'%';
      const range=data.bands.at(-1);
      box.textContent=data.samples.length+' percorsi visibili su '+data.count+'. Tra '+((horizon*step()/3600).toLocaleString('it-IT'))+' ore dalla chiusura del '+fullDate.format((last.time+step())*1000)+': fascia centrale 90% '+euros.format(range[0])+' – '+euros.format(range[4])+'. Stop prima del target '+pct(data.stops)+' · Target prima dello stop '+pct(data.targets)+' · Nessuno '+pct(data.neither)+'. Profitto finale oltre il costo ipotizzato dello 0,25%: '+pct(data.profitable)+' (posizione mantenuta fino alla fine).';
    };
    worker.postMessage({closes:candles.map(p=>p.close),horizon,direction,stop,target,seed:last.time});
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
    let cached;
    try{
      cached=await get('/candles?symbol='+encodeURIComponent(pair)+'&interval='+minutes,'');
      const last=cached.data.at(-1);
      const start=Number(last?.start)||Date.parse(last?.start);
      if(Date.now()-start < minutes*120000+60000)return {...cached,source:'Cloudflare'};
    }catch{}
    try{
      const response=await fetch('https://api.kraken.com/0/public/OHLC?pair='+pair.replace('-','')+'&interval='+minutes,{signal:AbortSignal.timeout(12000)});
      if(!response.ok)throw Error('Kraken HTTP '+response.status);
      const json=await response.json();
      const rows=Object.entries(json.result||{}).find(([key])=>key!=='last')?.[1];
      if(!rows?.length)throw Error('Storico Kraken non disponibile');
      const data=rows.slice(0,-1).map(([time,open,high,low,close])=>({start:time*1000,open,high,low,close}));
      if(!data.length)throw Error('Nessuna candela chiusa');
      return {data,source:'Kraken'};
    }catch(error){
      if(cached?.data?.length)return {...cached,source:'cache Cloudflare in ritardo'};
      throw error;
    }
  }
  let liveLine=null, liveSeries=null;
  function showTrade({detail:trade}){
    if(!dialog.open||mode.value==='equity'||!liveSeries||trade.pair!==symbol.value.replace('-','/')||Date.now()-trade.time>60000)return;
    const options={price:trade.value,color:'#eed090',lineWidth:1,lineStyle:2,axisLabelVisible:true,title:'Ultimo scambio'};
    if(liveLine)liveLine.applyOptions(options);
    else liveLine=liveSeries.createPriceLine(options);
  }
  window.addEventListener('market-trade',showTrade);
  async function draw(){
    const generation=++version, token=cloudConnected?cloudToken:'', pair=symbol.value, equity=mode.value==='equity';
    if(byId('sim-controls')){clearSimulation();candles=[];byId('sim-controls').hidden=equity;byId('sim-run').disabled=true;}
    liveLine=null;liveSeries=null;interval.disabled=equity;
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
        const s=chart.addCandlestickSeries({upColor:'#51d8a4',downColor:'#eb7784',borderVisible:false,wickUpColor:'#51d8a4',wickDownColor:'#eb7784'});s.setData(points);series.push(s);liveSeries=s;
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