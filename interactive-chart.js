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
// Same closed-bar geometry detector as TradingAI Research, plus exact pattern anchors.
  const DASH_COST=.003;
  function atr(c,n=14){let s=0,k=0;for(let i=Math.max(1,c.length-n);i<c.length;i++){s+=Math.max(c[i].h-c[i].l,Math.abs(c[i].h-c[i-1].c),Math.abs(c[i].l-c[i-1].c));k++;}return s/k;}
// pivot confermati: servono k candele DOPO, quindi nessun look-ahead
function pivots(c,k=3){const P=[];for(let i=k;i<c.length-k;i++){let hi=1,lo=1;for(let j=i-k;j<=i+k;j++){if(j===i)continue;if(c[j].h>=c[i].h)hi=0;if(c[j].l<=c[i].l)lo=0;}if(hi)P.push({i,t:c[i].t,p:c[i].h,type:'H'});if(lo)P.push({i,t:c[i].t,p:c[i].l,type:'L'});}return P;}
function levels(P,tol){const L=[];for(const x of [...P].sort((a,b)=>a.p-b.p)){const g=L.at(-1);if(g&&x.p-g.pts[0].p<=tol){g.pts.push(x);g.top=x.p;}else L.push({pts:[x],top:x.p});}return L.filter(g=>g.pts.length>=2).map(g=>({price:g.pts.reduce((a,x)=>a+x.p,0)/g.pts.length,touches:g.pts.length}));}
function fit(pts){const n=pts.length,mx=pts.reduce((a,p)=>a+p.i,0)/n,my=pts.reduce((a,p)=>a+p.p,0)/n;let sxx=0,sxy=0;for(const p of pts){sxx+=(p.i-mx)**2;sxy+=(p.i-mx)*(p.p-my);}const a=sxx?sxy/sxx:0;return{a,b:my-a*mx};}
function detect(c){
 if(c.length<50||!(atr(c)>0))return{atr:0,levels:[],lines:[],patterns:[],fib:[],fibDir:''};
 const a=atr(c),n=c.length-1,last=c[n],P=pivots(c,3),H=P.filter(x=>x.type==='H').slice(-3),Lw=P.filter(x=>x.type==='L').slice(-3),pats=[],lines=[];
 const dt=c[1].t-c[0].t,ext=n+10,tAt=i=>c[Math.min(i,n)].t+Math.max(0,i-n)*dt;
 const lv=levels(P.slice(-14),.5*a);
 let U=null,Lo=null,sU=0,sL=0;
 if(H.length>=2){U=fit(H);sU=U.a/a;lines.push({kind:'U',t1:H[0].t,p1:U.a*H[0].i+U.b,t2:tAt(ext),p2:U.a*ext+U.b});}
 if(Lw.length>=2){Lo=fit(Lw);sL=Lo.a/a;lines.push({kind:'L',t1:Lw[0].t,p1:Lo.a*Lw[0].i+Lo.b,t2:tAt(ext),p2:Lo.a*ext+Lo.b});}
 if(U&&Lo&&n-Math.min(H[0].i,Lw[0].i)>=15){
  const e=.03,fu=Math.abs(sU)<e,fl=Math.abs(sL)<e,conv=(sU-sL)<-e,i0=Math.min(H[0].i,Lw[0].i),hgt=Math.abs((U.a*i0+U.b)-(Lo.a*i0+Lo.b));
  if(fu&&fl)pats.push({name:'Range',bias:0});
  else if(fu&&sL>e)pats.push({name:'Triangolo ascendente',bias:1,target:last.c+hgt});
  else if(fl&&sU<-e)pats.push({name:'Triangolo discendente',bias:-1,target:last.c-hgt});
  else if(sU<-e&&sL>e)pats.push({name:'Triangolo simmetrico',bias:0});
  else if(sU>e&&sL>e&&conv)pats.push({name:'Cuneo ascendente (ribassista)',bias:-1,target:last.c-hgt});
  else if(sU<-e&&sL<-e&&conv)pats.push({name:'Cuneo discendente (rialzista)',bias:1,target:last.c+hgt});
  else if(sU>e&&sL>e&&Math.abs(sU-sL)<=e)pats.push({name:'Canale rialzista',bias:1});
  else if(sU<-e&&sL<-e&&Math.abs(sU-sL)<=e)pats.push({name:'Canale ribassista',bias:-1});
 }
 const sw=(A,s)=>{ // s=+1 massimi, s=-1 minimi
  const extreme=(x,y)=>c.slice(x,y+1).reduce((a,b)=>s>0?(b.l<a.l?b:a):(b.h>a.h?b:a));const ex=(x,y)=>{const k=extreme(x,y);return s>0?k.l:k.h;};const anchor=x=>({time:x.t,value:x.p});const valley=(x,y)=>{const k=extreme(x,y);return {time:k.t,value:s>0?k.l:k.h};};
  if(A.length>=2){const [x,y]=A.slice(-2),v=ex(x.i,y.i);
   if(Math.abs(x.p-y.p)<.6*a&&Math.abs(x.p-v)>1.5*a&&n-y.i<=15)pats.push({name:s>0?'Doppio massimo':'Doppio minimo',bias:-s,neckline:v,target:v-s*Math.abs(x.p-v),anchors:[anchor(x),valley(x.i,y.i),anchor(y)]});}
  if(A.length>=3){const [l,h,r]=A.slice(-3),nk=(ex(l.i,h.i)+ex(h.i,r.i))/2;
   if(s*(h.p-l.p)>.5*a&&s*(h.p-r.p)>.5*a&&Math.abs(l.p-r.p)<.8*a&&n-r.i<=15)pats.push({name:s>0?'Testa e spalle':'Testa e spalle inverso',bias:-s,neckline:nk,target:nk-s*Math.abs(h.p-nk),anchors:[anchor(l),valley(l.i,h.i),anchor(h),valley(h.i,r.i),anchor(r)]});}
 };
 sw(H,1);sw(Lw,-1);
 const w=c.slice(-100),hi=w.reduce((m,k)=>k.h>m.h?k:m),lo=w.reduce((m,k)=>k.l<m.l?k:m),up=lo.t<hi.t;
 const fib=[.236,.382,.5,.618,.786].map(r=>({r,price:up?hi.h-(hi.h-lo.l)*r:lo.l+(hi.h-lo.l)*r}));
 return{atr:a,levels:lv,lines,patterns:pats,fib,fibDir:up?'RIALZO':'RIBASSO',pivots:[...H,...Lw].sort((a,b)=>a.t-b.t)};
}
function plan(c,dir){
 const d=detect(c),a=d.atr,last=c.at(-1).c;if(!(a>0)||c.length<50)return null;
 const byDist=(x,y)=>Math.abs(x.price-last)-Math.abs(y.price-last);
 const sup=d.levels.filter(l=>dir*(last-l.price)>.5*a).sort(byDist),tg=d.levels.filter(l=>dir*(l.price-last)>.5*a).sort(byDist);
 let stop=sup[0]?sup[0].price-dir*.25*a:last-dir*2*a;
 stop=last-dir*Math.min(3.5*a,Math.max(1.5*a,Math.abs(last-stop)));
 const risk=Math.abs(last-stop),pt=d.patterns.find(p=>p.bias===dir&&p.target&&dir*(p.target-last)>1.5*risk);
 const tp=pt?pt.target:(tg.find(l=>Math.abs(l.price-last)>=1.5*risk)?.price??last+dir*2*risk);
 if(!(stop>0&&tp>0&&dir*(tp-last)>0&&dir*(last-stop)>0))return null;
 const rr=Math.abs(tp-last)/risk,sm=n=>c.slice(-n).reduce((s,k)=>s+k.c,0)/n,reasons=[];let score=0;
 if(pt){score++;reasons.push(pt.name+' a favore');}
 if(Math.sign(sm(20)-sm(50))===dir){score++;reasons.push('Trend (media 20 vs 50) a favore');}
 if(sup[0]&&Math.abs(last-sup[0].price)<2*a){score++;reasons.push('Vicino a un livello che protegge lo stop');}
 if(rr>=1.5){score++;reasons.push('Rapporto rischio/rendimento >= 1,5');}
 const costOk=Math.abs(tp-last)/last>3*DASH_COST;if(costOk){score++;reasons.push('Il target copre i costi con margine');}
 return{dir,entry:last,stop,tp,rr,risk,riskPct:risk/last,targetPct:Math.abs(tp-last)/last,costOk,score,maxScore:5,reasons};
}


  function localGeometry(rows,dir){const c=rows.slice(-200).map(x=>({t:x.time,o:x.open,h:x.high,l:x.low,c:x.close}));return {det:detect(c),plan:plan(c,dir)};}
  function uniquePoints(points){return [...new Map(points.filter(p=>Number.isFinite(p.time)&&Number.isFinite(p.value)&&p.value>0).map(p=>[p.time,p])).values()].sort((a,b)=>a.time-b.time);}
  function geoLine(points,color,width=2,style=0,label=''){
    const a=uniquePoints(points);if(a.length<2)return;
    const s=chart.addLineSeries({color,lineWidth:width,lineStyle:style,priceLineVisible:false,lastValueVisible:false,crosshairMarkerVisible:false,autoscaleInfoProvider:()=>null});
    overlaySeries.push(s);s.setData(a);
    if(label)s.setMarkers([{time:a.at(-1).time,position:'inBar',color,shape:'circle',size:.7,text:label}]);
  }
  function drawLocalGeometry(){
    const box=byId('research-result'),badge=byId('geometry-badge');
    if(candles.length<50){badge.textContent='Storico insufficiente per le figure';return;}
    const {det:d,plan:p}=localGeometry(candles,Number(byId('sim-direction').value)),last=candles.at(-1),end=last.time+step()*3;
    const level=(price,title,color,style=2)=>{if(Number.isFinite(price)&&price>0)overlayLines.push(marketSeries.createPriceLine({price,title,color,lineWidth:1,lineStyle:style,axisLabelVisible:true}));};
    const zones=wickZones(candles);
    d.levels.slice(0,4).forEach(x=>{if(!zones.some(z=>x.price>=z.lo-d.atr*.25&&x.price<=z.hi+d.atr*.25))level(x.price,x.price>last.close?'R':'S','#91a3ba');});
    if(byId('geo-fib').checked)d.fib.forEach(x=>level(x.price,'Fib '+x.r,'#bf94ff'));
    if(byId('geo-plan').checked&&p){level(p.stop,'SL analisi','#eb7784');level(p.tp,'TP analisi','#51d8a4');}
    const at=(l,t)=>l.p1+(l.p2-l.p1)*(t-l.t1)/(l.t2-l.t1);
    let commonEnd=end;
    const U=d.lines.find(x=>x.kind==='U'),L=d.lines.find(x=>x.kind==='L');
    if(U&&L){const gap=at(U,last.time)-at(L,last.time),next=at(U,end)-at(L,end);if(gap>0&&next<0)commonEnd=last.time+Math.floor((end-last.time)*gap/(gap-next)/step())*step();else if(gap<=0)commonEnd=last.time;}
    for(const l of d.lines){
      const t2=Math.min(commonEnd,l.t2);if(t2>l.t1)geoLine([{time:l.t1,value:l.p1},{time:t2,value:at(l,t2)}],l.kind==='U'?'#f0b879':'#78d8e0',2,0);
    }
    const names=[];
    for(const pattern of d.patterns){
      const color=pattern.bias>0?'#62dca5':pattern.bias<0?'#f08a99':'#e0c47b';
      let confirmed=false;
      if(Number.isFinite(pattern.neckline)){
        confirmed=pattern.bias*(last.close-pattern.neckline)>d.atr*.1;
        if(pattern.anchors?.length){geoLine(pattern.anchors,color,3,0,pattern.name);const first=pattern.anchors[0].time;geoLine([{time:first,value:pattern.neckline},{time:end,value:pattern.neckline}],color,1,2,'Neckline');}
        if(confirmed&&byId('geo-plan').checked&&pattern.target>0)level(pattern.target,'Target figura',color);
      }else if(U&&L){confirmed=last.close>at(U,last.time)+d.atr*.1||last.close<at(L,last.time)-d.atr*.1;}
      names.push(pattern.name+(confirmed?' · rottura osservata':' · da confermare'));
    }
    // Historical anchor markers on the actual highs/lows used by the detector.
    const piv=uniquePoints((d.pivots||[]).map(x=>({time:x.t,value:x.p})));
    if(piv.length){const a=chart.addLineSeries({color:'#e4c380',lineVisible:false,priceLineVisible:false,lastValueVisible:false,crosshairMarkerVisible:false,autoscaleInfoProvider:()=>null});overlaySeries.push(a);a.setData(piv);a.setMarkers(piv.map(x=>({time:x.time,position:'inBar',color:'#e4c380',shape:'circle',size:.6,text:''})));}
    badge.textContent=names.length?names.join(' | '):'Trendline e livelli · nessuna figura classificata';
    box.textContent='Geometria su candele chiuse del grafico · '+(names.join(' | ')||'Nessuna figura classificata')+(p?' · SL '+euros.format(p.stop)+' · TP '+euros.format(p.tp)+' · R/R '+p.rr.toFixed(2):'')+' · Le rotture osservate non garantiscono la continuazione.';
  }
  function clearOverlay(){overlayEpoch++;if(marketSeries)for(const l of overlayLines)try{marketSeries.removePriceLine(l);}catch{}if(chart)for(const s of overlaySeries)try{chart.removeSeries(s);}catch{}overlayLines=[];overlaySeries=[];byId('research-result').textContent='';byId('research-news').replaceChildren();byId('wick-zones').textContent='';byId('geometry-badge').textContent='';}
  let macroCache=null,macroPromise=null,macroAttempt=0;
  async function macroFallback(g,box){
    if(g!==overlayEpoch)return;
    if(!macroCache&&Date.now()-macroAttempt<120000&&!macroPromise){box.textContent='Notizie crypto non disponibili · riprova dopo la pausa.';return;}
    if(!macroCache||Date.now()-macroCache.asOf>900000){
      if(!macroPromise){macroAttempt=Date.now();macroPromise=fetch(researchBase+'/macro',{signal:AbortSignal.timeout(14000)}).then(async r=>{const x=await r.json();if(!r.ok||x.status!=='OK')throw Error('Feed non disponibili');macroCache=x;return x;}).finally(()=>{macroPromise=null;});}
      try{await macroPromise;}catch{if(g===overlayEpoch)box.textContent='Notizie crypto e feed macro non disponibili.';return;}
    }
    if(g!==overlayEpoch||!macroCache)return;box.replaceChildren();
    const p=document.createElement('p');p.textContent='Notizie crypto non disponibili · contesto macro ufficiale (solo informativo) · '+macroCache.feeds.map(x=>x.name+' '+(x.ok?'OK':'non disponibile')).join(' · ');box.append(p);
    for(const item of macroCache.items.slice(0,6)){let u;try{u=new URL(item.url);if(u.protocol!=='https:')continue;}catch{continue;}const line=document.createElement('p'),a=document.createElement('a');a.href=u.href;a.target='_blank';a.rel='noopener noreferrer';a.textContent=item.source+' · '+fullDate.format(item.publishedAt)+' · '+item.title;line.append(a);box.append(line);}
  }
  async function refreshResearch(){
    clearOverlay();byId('geometry-badge').textContent='';
    if(!chart||!marketSeries||!byId('research-toggle').checked)return;
    try{drawWickZones();drawLocalGeometry();}catch(e){byId('research-result').textContent='Geometria non disponibile: '+e.message;}
    const g=overlayEpoch,qs='?symbol='+encodeURIComponent(symbol.value)+'&interval='+interval.value,newsbox=byId('research-news'),box=byId('research-result');
    const getResearch=async p=>{const r=await fetch(researchBase+p+qs,{signal:AbortSignal.timeout(10000),cache:'no-store'});if(!r.ok)throw Error('HTTP '+r.status);return r.json();};
    if(cloudQuotaActive()){void macroFallback(g,newsbox);return;}
    getResearch('/analysis').then(d=>{if(g!==overlayEpoch||d.status!=='OK')return;const st=Object.entries(d.stats||{});if(st.length){const div=document.createElement('div');div.className='small muted';div.textContent='Statistiche cloud esplorative: '+st.map(([k,v])=>k+' n='+v.n+' · '+pc(v.winRate)+' vincenti'+(v.enough?'':' (campione ridotto)')).join(' | ');box.append(div);}}).catch(()=>{});
    getResearch('/news').then(x=>{if(g!==overlayEpoch)return;const p=document.createElement('p');p.textContent='Notizie GDELT · '+(x.stale?'cache non recente · ':'')+(x.riskFlag?'segnale di rischio':'nessun allarme lessicale')+' · '+x.n+' titoli · solo informativo';newsbox.append(p);const ul=document.createElement('ul');for(const item of (x.items||[]).slice(0,6)){let u;try{u=new URL(item.url);if(!['http:','https:'].includes(u.protocol))continue;}catch{continue;}const li=document.createElement('li'),a=document.createElement('a');a.href=u.href;a.target='_blank';a.rel='noopener noreferrer';a.textContent=item.title;li.append(a);ul.append(li);}newsbox.append(ul);}).catch(()=>{void macroFallback(g,newsbox);});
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
  function syncModelControls(){
    const geo=byId('forecast-model').value==='geometry'&&interval.value==='15';
    for(const id of ['sim-horizon','sim-stop','sim-target','sim-bands'])byId(id).disabled=geo;
    byId('sim-run').textContent=geo?'Aggiorna scenari cloud':'Ricalcola 5.000 percorsi';
    byId('sim-legend').textContent=geo?'Geometria + storico: 10 traiettorie distinte normalmente, fino a 24; verde = rialzo finale oltre i costi ipotizzati, rosso = ribasso, blu = entro i costi. Percorsi cloud di 4 ore a passi di 15 minuti. Stop e target sul grafico sono livelli di analisi, non soglie già simulate da questo modello.':'Statistico live: 5.000 percorsi, 10 visibili normalmente. Verde = target prima, rosso = stop prima, blu = nessuno. Aggiornamento ogni secondo con scambi recenti Kraken; bande facoltative.';
  }
  function simulatePrice(){
    syncModelControls();
    clearSimulation();if(byId('forecast-model').value==='geometry'&&interval.value==='15'){if(cloudQuotaActive()){byId('forecast-model').value='statistical';syncModelControls();}else{refreshResearch();loadGeometry();return;}}if(!chart||candles.length<61){byId('sim-result').textContent='Servono almeno 61 candele chiuse consecutive.';return;}
    const horizon=Number(byId('sim-horizon').value),direction=Number(byId('sim-direction').value),stop=byId('sim-stop').valueAsNumber/100,target=byId('sim-target').valueAsNumber/100;
    const box=byId('sim-result'),last=candles.at(-1),worker=new Worker('./fan-worker.js?v=1');simulationWorker=worker;
    scenarioLines=colors.map((color,i)=>chart.addLineSeries({color,lineWidth:i===2?2:1,lineStyle:i===2?0:2,priceLineVisible:false,lastValueVisible:false,crosshairMarkerVisible:false}));
    box.textContent='Inizializzazione 5.000 percorsi…';
    function tick(){if(window.titanHold||!ready||busy||document.hidden||dialog.hidden)return;const t0=last.time+step(),f=(Date.now()/1000-t0)/step();if(f>=1){box.textContent='Attesa nuova candela chiusa; simulazione sospesa.';return;}const actual=priceSource==='Kraken'&&openBar?.time===t0&&Date.now()-lastTradeTime<60000;const price=actual?openBar.close:last.close;if(!actual&&f>.98)return;busy=true;worker.postMessage({type:'tick',price,f:actual?f:.02,K:Number(byId('sim-visible').value)||10});}
    worker.onerror=()=>{busy=false;ready=false;box.textContent='Simulazione non disponibile.';};
    worker.onmessage=({data})=>{if(simulationWorker!==worker)return;if(data.type==='ready'){ready=true;tick();return;}busy=false;if(data.type==='error'){box.textContent=data.error;return;}fan=data;const t0=last.time+step();renderTrajectories(data,t0,step());if(!worker._shown){worker._shown=true;const li=historyLength-1+(openBar?1:0);chart.timeScale().setVisibleLogicalRange({from:Math.max(0,li-48),to:li+horizon+2});}byId('visible-path-label').textContent=data.shown+' traiettorie visibili';box.textContent='5.000 percorsi · '+data.shown+' visibili · Target prima dello stop '+pc(data.pTarget)+' · Stop prima del target '+pc(data.pStop)+' · Nessuno '+pc(data.pNeither)+' · compatibilità '+pc(data.ess)+' · Stima di modello, non previsione garantita.'+(priceSource==='Kraken'&&Date.now()-lastTradeTime<60000?' · LIVE Kraken':' · base: ultima chiusura, non live');};
    worker.postMessage({type:'init',closes:candles.map(p=>p.close),horizon,direction,stop,target,seed:last.time});
    fanTimer=setInterval(tick,1000);refreshResearch();
  }
  if(byId('sim-run')){
    byId('sim-run').onclick=simulatePrice;
    const more=byId('sim-more'),count=byId('sim-visible'),extra=byId('sim-extra-count'),caption=byId('visible-path-label');
    const syncCount=()=>{caption.textContent=count.value+' traiettorie richieste';if(byId('forecast-model').value==='geometry')renderGeometryPaths(geometryData);};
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
    chart=LightweightCharts.createChart(container,{autoSize:true,layout:{background:{color:'#080808'},textColor:'#cbd5df'},grid:{vertLines:{color:'#222222'},horzLines:{color:'#222222'}},timeScale:{timeVisible:true,secondsVisible:false},localization:{locale:'it-IT',timeFormatter:t=>fullDate.format(t*1000)}});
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
    clearOverlay();if(byId('sim-controls')){clearSimulation();candles=[];byId('sim-controls').hidden=equity;byId('sim-run').disabled=true;byId('forecast-model').disabled=equity;}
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
  mode.onchange=symbol.onchange=draw;
  interval.onchange=()=>{if(interval.value!=='15')byId('forecast-model').value='statistical';draw();};
  byId('forecast-model').onchange=()=>{if(byId('forecast-model').value==='geometry'&&interval.value!=='15'){interval.value='15';draw();}else simulatePrice();};
  byId('geo-fib').onchange=byId('geo-plan').onchange=refreshResearch;
  byId('research-toggle').onchange=refreshResearch;
  byId('chart-reset').onclick=()=>chart?.timeScale().fitContent();
  byId('chart-reload').onclick=draw;
  setInterval(()=>{if(!document.hidden&&!dialog.hidden&&session!==(cloudConnected?cloudToken:''))draw();},1000);

  // Separate experimental geometry model; never affects order or chart control logic.
  const geometryLab=byId('geometry-lab'),geometryBox=byId('geometry-summary');
  let geometryData=null,geometryFittedVersion=-1;
  let geometryRequest=0,geometryBusy=false;
  const eventNames={BOUNCE_SUPPORT:'Rimbalzo sul supporto',REJECT_RESISTANCE:'Rifiuto della resistenza',BREAK_DOWN:'Rottura ribassista',BREAK_UP:'Rottura rialzista',FALSE_BREAK_DOWN:'Falsa rottura ribassista',FALSE_BREAK_UP:'Falsa rottura rialzista',SIDEWAYS:'Laterale',BOTH_SIDES:'Entrambi i livelli superati',OTHER:'Altro'};
  const geoPct=x=>Number.isFinite(x)?(100*x).toFixed(2)+'%':'—';
  function geoText(text){const p=document.createElement('p');p.textContent=text;geometryBox.append(p);}
  function renderGeometryPaths(x){
    if(byId('forecast-model').value!=='geometry'||interval.value!=='15'||mode.value==='equity'||!chart||!marketSeries)return;
    const box=byId('sim-result'),count=Number(byId('sim-visible').value)||10;
    if(!x||x.symbol!==symbol.value||x.stale||Date.now()-x.observedAt>360000||x.status!=='OK'||!x.paths?.length||!candles.length){for(const s of trajectorySeries)try{chart.removeSeries(s);}catch{}trajectorySeries=[];box.textContent='In attesa di percorsi geometrici cloud recenti.';return;}
    const baseTime=Math.floor(x.observedAt/900000)*900,paths=x.paths.slice(0,count);
    while(trajectorySeries.length>paths.length)chart.removeSeries(trajectorySeries.pop());
    while(trajectorySeries.length<paths.length)trajectorySeries.push(chart.addLineSeries({lineWidth:2,priceLineVisible:false,lastValueVisible:false,crosshairMarkerVisible:false}));
    paths.forEach((p,i)=>{const r=p.at(-1)/p[0]-1;trajectorySeries[i].applyOptions({color:r>x.cost?'rgba(81,216,164,.75)':r<-x.cost?'rgba(235,119,132,.75)':'rgba(117,184,255,.65)'});trajectorySeries[i].setData(p.map((value,j)=>({time:baseTime+j*900,value})));});
    byId('visible-path-label').textContent=paths.length+' traiettorie visibili';
    box.textContent='Geometria e storico · 5.000 ricampionamenti da '+x.uniqueAnalogs+' analoghi · '+paths.length+' percorsi distinti visibili · base Revolut X '+euros.format(x.base)+' alle '+fullDate.format(x.observedAt)+' · passi 15m fino a 4h. Tempi allineati visivamente alle candele Kraken, non quotazione identica.';
    if(geometryFittedVersion!==version){geometryFittedVersion=version;const li=historyLength-1+(openBar?1:0);chart.timeScale().setVisibleLogicalRange({from:Math.max(0,li-48),to:li+19});}
  }
  const reversalNames={FALSE_BREAK_DOWN:'Falsa rottura ribassista con recupero',FALSE_BREAK_UP:'Falsa rottura rialzista con rifiuto',SUPPORT_BOUNCE:'Rimbalzo sul supporto',RESISTANCE_REJECTION:'Rifiuto della resistenza',BULL_STRUCTURE_BREAK:'Rottura rialzista della struttura',BEAR_STRUCTURE_BREAK:'Rottura ribassista della struttura',AMBIGUOUS:'Movimento ambiguo',NONE:'Nessuna inversione identificata',UNKNOWN:'Contesto insufficiente'};
  const newsReasons={SCHEDULED_MACRO_WINDOW:'Finestra di rischio da calendario macro',MULTIPLE_RISK_HEADLINES:'Più titoli di rischio da domini distinti',RECENT_OFFICIAL_POLICY_RELEASE:'Comunicato recente di politica monetaria'};
  function newsSummary(n){if(!n)return 'News Intelligence: in attesa di un ciclo V1.3.';const state={ELEVATED:'rischio informativo elevato',NO_FLAG:'nessun allarme rilevato',PARTIAL_OR_UNKNOWN:'copertura parziale o non disponibile'}[n.state]||'non verificato';return 'News Intelligence · '+state+' · GDELT '+(n.cryptoKnown?'recente':'non verificabile')+' · Fed/BCE '+(n.macroKnown?'copertura disponibile':'parziale o assente')+' · '+(n.reasons||[]).map(k=>newsReasons[k]||k).join(' · ')+' · filtro sperimentale, non direzionale.';}
  const profitReasons={BASELINE_WAIT:'Strategia base in attesa',PORTFOLIO_WAIT:'Vincoli portafoglio',PROFIT_DATA_MISSING:'Dati economici mancanti',DOUBLE_COST_NO_EDGE:'Nessun vantaggio a costi doppi',TAIL_RISK_NO_EDGE:'Rischio di coda troppo elevato'};
  function profitText(p){if(!p)return 'Profit Intelligence: in attesa di un nuovo ciclo V1.4.';const r=p.selectedMetrics;return 'Filtro economico shadow · base '+(entryNames[p.baselineAction]||p.baselineAction)+' / alternativa '+(entryNames[p.shadowAction]||p.shadowAction)+' · '+(p.reasons||[]).map(k=>profitReasons[k]||k).join(' · ')+(r?' · lordo '+geoPct(r.gross)+' · costi '+geoPct(r.cost)+' · netto '+geoPct(r.net)+' · netto a costi doppi '+geoPct(r.stress2)+' · peggior 10% '+geoPct(r.tail10):'')+' · costi ipotizzati, non tariffa verificata.';}
  function calendarText(n){const c=n?.calendar;if(!c)return 'Calendario macro: in attesa di un nuovo ciclo.';const next=(c.next||[]).map(e=>e.kind+' '+e.date+(e.time?' '+e.time+' ET':' (giornata locale)')).join(' · ');return 'Calendario Fed/BCE/CPI/occupazione · '+(c.known?'snapshot '+c.asOf+' fino al '+c.through:'copertura non disponibile')+' · '+((c.active||[]).length?'FINESTRA RISCHIO: '+c.active.map(e=>e.kind).join(', '):'nessuna finestra attiva')+' · prossimi: '+(next||'—')+' · date soggette a revisione.';}
  function volStressText(n){const v=n?.volStress;if(!v)return null;return 'Stress macro '+(entryNames[n.volStressAction]||n.volStressAction)+' · volatilità log ×'+v.volMultiplier+' · costi ×'+v.costMultiplier+' · netto medio '+geoPct(v.meanNet)+' · peggior 10% '+geoPct(v.tail10)+' · quota perdite '+geoPct(v.lossRate)+' · scenario di sensibilità, non previsione calibrata.';}
  function reversalText(r){if(!r)return 'Inversioni: in attesa di un nuovo ciclo V1.2.';const n=reversalNames[r.type]||r.type;return 'Market Reversal · '+n+(r.side?' · ipotesi '+(r.side>0?'LONG':'SHORT')+' · candela chiusa '+fullDate.format(r.closedAt)+' · '+(r.againstHigherTrend?'contro trend 4h':'nessun contrasto rilevato con 4h'):'')+' · non è un ordine.';}
  function reversalProfit(r){if(!r)return 'Nessuna alternativa di inversione da valutare.';if(!r.candidate)return 'Contesto di prezzo non più allineato: alternativa esclusa.';return 'Alternativa shadow '+(entryNames[r.candidate]||r.candidate)+' · media netta stimata '+geoPct(r.meanNet)+' · costi ×1,5 '+geoPct(r.stressMean)+' · media peggior 10% '+geoPct(r.tail10)+' · quota scenari positivi '+geoPct(r.pNetPositive)+(r.antiReboundBlocked?' · filtro SHORT attivo':'')+' · nessuna modifica alle decisioni.';}
  async function loadGeometry(){
    if((!geometryLab.open&&byId('forecast-model').value!=='geometry')||document.hidden||geometryBusy||mode.value==='equity')return;
    if(cloudQuotaActive()){geometryBox.textContent=cloudQuotaMessage();if(byId('forecast-model').value==='geometry'){byId('forecast-model').value='statistical';simulatePrice();}return;}
    const pair=symbol.value,request=++geometryRequest;geometryBusy=true;
    try{
      const response=await fetch('https://tradingai-sequential.hettiarachchisamitha23.workers.dev/geometry?symbol='+encodeURIComponent(pair),{cache:'no-store',signal:AbortSignal.timeout(10000)});
      if(!response.ok)throw Error('HTTP '+response.status);
      const x=await response.json();if(request!==geometryRequest||symbol.value!==pair)return;geometryData=x;renderGeometryPaths(x);
      geometryBox.replaceChildren();
      if(x.status!=='OK'){geoText('In attesa di storico sufficiente: '+(x.peers||0)+' analoghi.');return;}
      geoText(pair+' · '+(x.stale?'dato non recente':'ciclo '+fullDate.format(x.observedAt))+' · '+x.n.toLocaleString('it-IT')+' scenari ricampionati da '+x.uniqueAnalogs+' analoghi storici non sovrapposti (effettivi '+x.effectiveAnalogs.toFixed(1)+').');
      geoText('Contesto '+x.context.regime+' / '+x.context.style+' · supporto storico '+euros.format(x.context.support)+' · resistenza '+euros.format(x.context.resistance)+' · 15m/1h/4h.');
      geoText(reversalText(x.context.reversal));
      for(const h of x.horizons){
        const label=document.createElement('strong');label.textContent=h.minutes+' min · '+euros.format(h.median)+' (mediana)';geometryBox.append(label);
        geoText('Banda 90%: '+euros.format(h.p05)+' – '+euros.format(h.p95)+' · LONG oltre costo '+geoPct(h.pLongAfterCost)+' · SHORT '+geoPct(h.pShortAfterCost)+' · media netta stimata LONG '+geoPct(h.meanLongNet)+' / SHORT '+geoPct(h.meanShortNet)+' / WAIT 0%.');
        geoText('Esiti negli analoghi: '+Object.entries(h.events).sort((a,b)=>b[1]-a[1]).map(([k,p])=>(eventNames[k]||k)+' '+geoPct(p)).join(' · '));
        geoText('Peso direzionale '+geoPct(h.weight)+' · '+h.learningSamples+' verifiche non sovrapposte maturate (minimo 30 per adattamento).');
      }
      if(x.statsAsOf)geoText('Statistiche aggiornate alle '+fullDate.format(x.statsAsOf)+' · '+x.statsWindow+'.');
      if(!x.validation?.length)geoText('Verifica prospettica in corso: nessuna conclusione disponibile.');
      for(const v of x.validation||[])geoText('Verifica '+v.horizon+'m · '+v.n+' esiti · errore medio log '+geoPct(v.mae)+' vs invariato '+geoPct(v.naiveMae)+(v.originalMae==null?'':' vs Sequential '+geoPct(v.originalMae))+' · copertura '+geoPct(v.coverage));
      geoText('Modello esplorativo: storico Kraken, prezzo osservato Revolut X. Le frequenze degli analoghi non sono probabilità calibrate e non attivano ordini.');
    }catch(e){if(request===geometryRequest){geometryBox.textContent='Analisi geometrica cloud non ancora disponibile ('+e.message+').';renderGeometryPaths(geometryData);}}
    finally{geometryBusy=false;}
  }
  geometryLab.addEventListener('toggle',loadGeometry);
  symbol.addEventListener('change',()=>{geometryRequest++;geometryData=null;geometryBox.textContent='Cambio coppia…';loadGeometry();});
  setInterval(loadGeometry,30000);

  const hybridLab=byId('hybrid-lab'),hybridBox=byId('hybrid-summary');
  let hybridRequest=0,hybridBusy=false;
  function hybridText(text){const p=document.createElement('p');p.textContent=text;hybridBox.append(p);}
  async function loadHybrid(){
    if(!hybridLab.open||document.hidden||hybridBusy||mode.value==='equity')return;
    if(cloudQuotaActive()){hybridBox.textContent=cloudQuotaMessage();return;}
    const pair=symbol.value,request=++hybridRequest;hybridBusy=true;
    try{
      const response=await fetch('https://tradingai-sequential.hettiarachchisamitha23.workers.dev/hybrid?symbol='+encodeURIComponent(pair),{cache:'no-store',signal:AbortSignal.timeout(10000)});
      if(!response.ok)throw Error('HTTP '+response.status);
      const x=await response.json();if(request!==hybridRequest||symbol.value!==pair||!hybridLab.open)return;
      hybridBox.replaceChildren();
      if(x.status!=='OK'){hybridText('In attesa di previsioni allineate.');return;}
      hybridText(pair+' · '+(x.stale?'dato non recente':'ciclo '+fullDate.format(x.observedAt))+' · previsione comune a 15 minuti · nessun ordine.');
      hybridText('Prezzo base '+euros.format(x.base)+' · Hybrid '+euros.format(x.point)+' · Statistico '+euros.format(x.components.stat.median)+' · Geometrico '+euros.format(x.components.geo.median)+' · Invariato '+euros.format(x.base)+'.');
      hybridText('Peso statistico '+geoPct(x.weights.stat)+' · geometrico '+geoPct(x.weights.geo)+' · riferimento invariato '+geoPct(x.weights.flat)+' · '+x.learningSamples+'/30 verifiche non sovrapposte minime per adattamento.');
      hybridText('LONG oltre costo '+geoPct(x.pLongAfterCost)+' · SHORT '+geoPct(x.pShortAfterCost)+' · media netta stimata LONG '+geoPct(x.meanLongNet)+' / SHORT '+geoPct(x.meanShortNet)+' / WAIT 0%.');
      hybridText(x.diagnostic==='WAIT_INSUFFICIENT_VALIDATION'?'WAIT: campione di validazione insufficiente.':x.diagnostic==='WAIT_NO_NET_EDGE'?'WAIT: nessun vantaggio netto stimato.':'Candidato solo diagnostico: non è un ordine.');
      if(x.statsAsOf)hybridText('Statistiche aggiornate alle '+fullDate.format(x.statsAsOf)+' · '+x.statsWindow+'.');
      const v=x.validation;if(v?.n)hybridText('Verifiche non sovrapposte: '+v.n+' · errore medio log Hybrid '+geoPct(v.hybridMae)+' / Statistico '+geoPct(v.statMae)+' / Geometrico '+geoPct(v.geoMae)+' / Invariato '+geoPct(v.flatMae)+' · Brier '+(Number.isFinite(v.brier)?v.brier.toFixed(4):'—')+'.');
      else hybridText('Nessuna verifica non sovrapposta ancora maturata.');
      const names={OUTSIDE_COMPONENT_ENVELOPE:'Fuori dalle bande dei modelli',DIRECTION_MISS:'Direzione errata',MAGNITUDE_ERROR:'Scostamento di ampiezza'};
      if(x.errors?.length)hybridText('Diagnostica (anche previsioni sovrapposte): '+x.errors.map(e=>(names[e.error_type]||e.error_type)+' '+e.n).join(' · '));
      hybridText('Modello sperimentale. Pesi prudenti, probabilità non calibrate; costo ipotizzato '+geoPct(x.cost)+'.');
    }catch(e){if(request===hybridRequest)hybridBox.textContent='Hybrid in attesa di dati ('+e.message+').';}
    finally{hybridBusy=false;}
  }
  hybridLab.addEventListener('toggle',loadHybrid);
  symbol.addEventListener('change',()=>{hybridRequest++;hybridBox.textContent='Cambio coppia…';loadHybrid();});
  setInterval(loadHybrid,30000);

  const entryLab=byId('entry-lab'),entryBox=byId('entry-summary');
  let entryRequest=0,entryBusy=false;
  const entryNames={LONG_NOW:'LONG immediato',SHORT_NOW:'SHORT immediato',LONG_WAIT_1:'LONG dopo 1 min',SHORT_WAIT_1:'SHORT dopo 1 min',LONG_WAIT_5:'LONG dopo 5 min',SHORT_WAIT_5:'SHORT dopo 5 min',LONG_PULLBACK:'LONG su ritracciamento',SHORT_PULLBACK:'SHORT su ritracciamento',WAIT:'WAIT'};
  const entryReasons={HYBRID_VALIDATION_INSUFFICIENT:'Hybrid: campione insufficiente',HYBRID_NO_NET_EDGE:'Hybrid: nessun vantaggio dopo costi',ENTRY_VALIDATION_INSUFFICIENT:'Entrate: campione insufficiente',NO_ROBUST_TIMING_EDGE:'Nessuna entrata supera anche i costi stressati',NO_ELIGIBLE_ALTERNATIVE:'Nessuna alternativa idonea'};
  function entryText(t){const p=document.createElement('p');p.textContent=t;entryBox.append(p);}
  async function loadEntry(){
    if(!entryLab.open||document.hidden||entryBusy||mode.value==='equity')return;
    if(cloudQuotaActive()){entryBox.textContent=cloudQuotaMessage();return;}
    const pair=symbol.value,request=++entryRequest;entryBusy=true;
    try{
      const response=await fetch('https://tradingai-sequential.hettiarachchisamitha23.workers.dev/entry?symbol='+encodeURIComponent(pair),{cache:'no-store',signal:AbortSignal.timeout(10000)});
      if(!response.ok)throw Error('HTTP '+response.status);
      const x=await response.json();if(request!==entryRequest||symbol.value!==pair||!entryLab.open)return;
      entryBox.replaceChildren();
      if(x.status!=='OK'){entryText('In attesa di dati allineati.');return;}
      entryText(pair+' · '+(x.stale?'dato non recente':'ciclo '+fullDate.format(x.observedAt))+' · '+x.scenarios+' percorsi minuto campionati dal modello statistico · orizzonte comune 15m.');
      entryText('Decisione di ricerca: '+(entryNames[x.selected]||x.selected)+' · migliore alternativa di timing (prima dei filtri): '+(entryNames[x.bestTimingModel]||x.bestTimingModel)+'.');
      if(x.reasons?.length)entryText(x.reasons.map(k=>entryReasons[k]||k).join(' · '));
      if(x.reversal){entryText(reversalText(x.reversal));entryText(reversalProfit(x.reversal));}
      entryText(newsSummary(x.news));entryText(calendarText(x.news));if(volStressText(x.news))entryText(volStressText(x.news));
      entryText(profitText(x.profit));
      if(x.profit?.bestEconomicAlternative)entryText('Migliore alternativa per punteggio economico (prima dei vincoli): '+(entryNames[x.profit.bestEconomicAlternative]||x.profit.bestEconomicAlternative)+'.');
      entryText('Ritracciamento richiesto '+geoPct(x.threshold)+' · filtro SHORT '+(!x.risk.known?'dati insufficienti':x.risk.blocked?'bloccato':'libero')+(x.risk.known?' · 7g '+geoPct(x.risk.return7d)+' · RSI 4h '+x.risk.rsi14_4h.toFixed(1):''));
      const wrap=document.createElement('div');wrap.style.overflowX='auto';const table=document.createElement('table');table.style.cssText='width:100%;border-collapse:collapse;min-width:520px;font-size:12px';
      function tr(values,head=false){const row=document.createElement('tr');for(const v of values){const c=document.createElement(head?'th':'td');c.style.cssText='padding:7px 5px;text-align:left;border-bottom:1px solid #475767';c.textContent=v;row.append(c);}table.append(row);}
      tr(['Alternativa','Media simulata','Costi ×1,5','Esecuzioni','Media osservata'],true);
      if(x.statsAsOf)entryText('Statistiche aggiornate alle '+fullDate.format(x.statsAsOf)+' · '+x.statsWindow+'.');
      const history=new Map((x.validation||[]).map(v=>[v.action,v]));
      for(const row of x.rows){const h=history.get(row.id);tr([entryNames[row.id]||row.id,geoPct(row.meanNet),geoPct(row.stressMean),geoPct(row.fillRate),h?geoPct(h.meanNet)+' (n='+h.n+')':'—']);}
      wrap.append(table);entryBox.append(wrap);
      entryText('Casi registrati: '+(x.counts||[]).map(v=>({PENDING:'in attesa',COMPLETE:'verificati',GAP:'dati mancanti'}[v.status]||v.status)+' '+v.n).join(' · '));
      entryText('Immediato = primo prezzo del minuto successivo; attese +1/+5 minuti. Ritracciamento: trigger nei primi 5 minuti, ingresso alla successiva osservazione. Stesso termine +15 min. Costi ipotizzati; nessun ordine, nessun rendimento di portafoglio. Le stime non sono probabilità calibrate.');
    }catch(e){if(request===entryRequest)entryBox.textContent='Entry Intelligence in attesa di dati ('+e.message+').';}
    finally{entryBusy=false;}
  }
  entryLab.addEventListener('toggle',loadEntry);
  symbol.addEventListener('change',()=>{entryRequest++;entryBox.textContent='Cambio coppia…';loadEntry();});
  setInterval(loadEntry,30000);

  const unifiedLab=byId('unified-lab'),unifiedBox=byId('unified-summary');
  let unifiedBusy=false;
  const uNames={PARAMETER_AUDIT:'Verifica parametri (shadow)',PROFIT_SHADOW_AUDIT:'Verifica economica (shadow)',NEWS_SHADOW_AUDIT:'Verifica filtro notizie (shadow)',REVERSAL_SHADOW_AUDIT:'Verifica inversione (shadow)',DECISION:'Decisione',OPEN:'Entrata paper',CLOSE:'Uscita paper',MISSED_SHADOW_OPPORTUNITY:'Alternativa positiva non eseguita',WAIT_AUDIT:'Attesa verificata',SELECTED_SHADOW_AUDIT:'Alternativa selezionata verificata',AUDIT_GAP:'Verifica impossibile',FEED_GAP:'Interruzione feed',MARK_UNAVAILABLE:'Prezzo mancante',ENTRY_CANCELLED:'Ingresso annullato',PULLBACK_TRIGGER:'Ritracciamento rilevato'};
  const uReasons={...entryReasons,...newsReasons,...profitReasons,VALIDATION_OR_STRESS_GATE:'Validazione o stress test insufficienti',STALE_VALIDATION:'Statistiche non recenti',SHORT_ANTI_REBOUND:'Filtro anti-rimbalzo short',INVALID_ENTRY_PLAN:'Piano ingresso non valido',EXPOSURE_LIMIT:'Posizione o ingresso già presente',DRAWDOWN_KILL_SWITCH:'Blocco drawdown',DAILY_LOSS_LIMIT:'Limite perdita giornaliera',NO_ALIGNED_FORECAST:'Previsione allineata assente',NO_FRESH_ENTRY_ANALYSIS:'Analisi ingresso non disponibile',MODULE_UNAVAILABLE:'Modulo non disponibile',FEED_GAP:'Dati mancanti',TIME_EXIT:'Scadenza temporale',STOP_AT_OBSERVED_QUOTE:'Stop al prezzo osservato',GAP_EXIT:'Uscita dopo interruzione',RISK_EXIT:'Uscita per rischio',NO_PULLBACK:'Ritracciamento non rilevato',EXPIRED:'Scadenza ingresso',RISK_GATE:'Blocco rischio',NO_POSITIVE_FILLED_ALTERNATIVE:'Nessuna alternativa eseguibile positiva',NO_STRESS_ROBUST_GAIN:'Nessun vantaggio dopo stress costi'};
  const reasonList=a=>(a||[]).map(k=>uReasons[k]||k).join(' · ');
  function uText(t,host=unifiedBox){const p=document.createElement('p');p.textContent=t;host.append(p);}
  async function loadUnified(){
    if(!unifiedLab.open||document.hidden||unifiedBusy)return;if(cloudQuotaActive()){unifiedBox.textContent=cloudQuotaMessage();return;}unifiedBusy=true;
    try{
      const response=await fetch('https://tradingai-sequential.hettiarachchisamitha23.workers.dev/unified',{cache:'no-store',signal:AbortSignal.timeout(10000)});
      const x=await response.json();learnCloudError(x);if(!unifiedLab.open)return;unifiedBox.replaceChildren();
      if(!response.ok||x.status!=='OK'||x.liveTrading!==false){uText(cloudQuotaActive()?cloudQuotaMessage():'Portafoglio non ancora verificabile: D1 non disponibile o inizializzazione in attesa. Nessuna operazione reale.');return;}
      const age=Number.isFinite(x.observedAt)?Math.floor((Date.now()-x.observedAt)/60000):null;
      const stale=x.stale||age===null||age<0||age>=3;
      uText((stale?'DATI NON RECENTI · valori storici':'Ultimo ciclo '+fullDate.format(x.observedAt))+' · PAPER · '+(age===null||age<0?'orario da verificare':age+' min fa'));
      if(x.quota?.paused||x.v2Health?.lastCycle?.paused)uText('Analisi sospesa dal controllo delle quote cloud.');
      else if(x.quota?.paced)uText('Frequenza di analisi ridotta per rispettare le quote cloud.');
      if(x.v2Health)uText('Minuti senza dati completi '+x.v2Health.missingMinutes+' su '+x.v2Health.expected+' · analisi complete '+x.v2Health.analysisMinutes);
      if(!x.trades)uText('Nessuna operazione chiusa. La redditività del portafoglio non è ancora misurabile.');
      uText('Equity '+euros.format(x.equity)+' · saldo '+euros.format(x.balance)+' · P&L realizzato '+euros.format(x.realized)+' · operazioni chiuse '+x.trades+' · drawdown massimo '+geoPct(x.maxDrawdown));
      uText(x.halted?'BLOCCO DRAWDOWN':x.dayBlocked?'BLOCCO GIORNALIERO':x.position?'POSIZIONE PAPER APERTA':x.pending?'INGRESSO PAPER IN ATTESA':'WAIT · nessuna posizione');
      if(x.position)uText((x.position.side>0?'LONG':'SHORT')+' '+x.position.symbol+' · entrata '+euros.format(x.position.entry)+' · nozionale '+euros.format(x.position.notional)+' · stop '+euros.format(x.position.stop));
      if(x.pending)uText((entryNames[x.pending.action]||x.pending.action)+' · '+x.pending.symbol+' · in attesa della prossima condizione');
      const d=x.lastDecision;if(d)uText('Ultima decisione: '+(d.symbol||'')+' '+(entryNames[d.action]||d.action)+' · '+(reasonList(d.reasons)||'filtri superati'));
      if(d?.reversal){uText(reversalText(d.reversal));uText(reversalProfit(d.reversal));}
      if(d?.news){uText(newsSummary(d.news));uText(calendarText(d.news));if(volStressText(d.news))uText(volStressText(d.news));uText('Decisione senza filtro notizie: '+(entryNames[d.news.baselineAction]||d.news.baselineAction)+' · alternativa con filtro: '+(entryNames[d.news.shadowAction]||d.news.shadowAction)+(d.news.wouldBlock?' · ingresso sospeso solo nel confronto shadow':' · nessun cambiamento')+'.');if(d.news.modelMean!=null)uText('Simulazione alternativa base: media netta '+geoPct(d.news.modelMean)+' · stress costi '+geoPct(d.news.stressMean)+' · media peggior 10% '+geoPct(d.news.tail10)+'.');}
      if(x.modules)uText('Moduli chiamati: '+Object.entries(x.modules).map(([k,v])=>k+' '+(v?'OK':'non disponibile')).join(' · '));
      const a=x.audit||{};uText('Auto-diagnostica: '+(a.checked||0)+' verifiche · '+(a.missed||0)+' alternative positive non eseguite · '+(a.avoided||0)+' attese senza vantaggio robusto · '+(a.gap||0)+' verifiche mancanti · '+x.auditPending+' in attesa.');
      if(x.quota){const q=x.quota;uText('Budget ricerca cloud (non quota totale account): '+q.read.toLocaleString('it-IT')+' / '+q.readLimit.toLocaleString('it-IT')+' letture · '+q.write.toLocaleString('it-IT')+' / '+q.writeLimit.toLocaleString('it-IT')+' scritture · '+(q.paused?'RICERCA IN PAUSA':'attiva')+(q.uncertain?' · conteggio incompleto':''));}
      uText(profitText(d?.profit));
      const md=document.createElement('details'),mh=document.createElement('summary');mh.textContent='Risultato mensile · obiettivo 250 € netti';md.append(mh);
      if(x.monthly){const m=x.monthly;uText(m.month+' UTC · '+(m.completeFromStart?'rilevazione da inizio mese':'rilevazione parziale')+' · variazione equity '+euros.format(m.change)+' · P&L chiuso '+euros.format(m.realized)+' · operazioni '+m.trades+' · progresso verso obiettivo '+geoPct(m.progress),md);for(const h of (x.monthHistory||[]).slice().reverse())uText(h.month+' · '+euros.format(h.change)+' · '+(h.completeFromStart?'rilevazione da inizio mese':'parziale'),md);}else uText('In attesa del primo ciclo verificato.',md);uText('Obiettivo sperimentale, non previsione o promessa di rendimento.',md);unifiedBox.append(md);
      const ld=document.createElement('details'),lh=document.createElement('summary');lh.textContent='Self Learning V2 · parametri adattivi';ld.append(lh);const l=x.parameterLearning;
      const names={BASE:'ATR e trailing base',ATR_080:'Stop ATR −20%',ATR_120:'Stop ATR +20%',TRAIL_EARLY:'Trailing anticipato −20%',TRAIL_LATE:'Trailing posticipato +20%'};
      if(l){uText('Fase '+l.phase+' · selezione '+(names[l.candidate]||'non ancora congelata')+' · shadow validato '+(names[l.shadow]||'nessuno')+' · iniziale '+l.train.BASE.n+'/50 · successivi '+l.test.BASE.n+'/50 · giorni '+(l.elapsedDays==null?'—':l.elapsedDays.toFixed(1))+'/56 · dati mancanti '+l.gap,ld);for(const [k,b] of Object.entries(l.test)){const a=l.train[k];uText((names[k]||k)+' · iniziale netto medio '+(a.n?geoPct(a.net/a.n):'—')+' · successivi netto medio '+(b.n?geoPct(b.net/b.n):'—')+' · stress 2× '+(b.n?geoPct(b.stress/b.n):'—')+' · DD simulato '+geoPct(b.dd),ld);}}else uText('Raccolta in attesa di decisioni idonee e relativi esiti a 15 minuti.',ld);
      uText('Cinque politiche fisse, stessa entrata, campioni non sovrapposti tra asset. Selezione congelata prima dei test successivi; nessuna modifica automatica del portafoglio. V18/V24 conservati: migrazione subordinata a collaudo e separazione feed.',ld);unifiedBox.append(ld);
      const pd=document.createElement('details'),ph=document.createElement('summary');ph.textContent='Profit Intelligence · costi, rendimento e rischio';pd.append(ph);const pr=x.profitRealized;
      if(pr?.n){uText('Operazioni paper misurate dalla V1.4: '+pr.n+' · lordo '+euros.format(pr.gross)+' · commissioni '+euros.format(pr.fees)+' · slippage '+euros.format(pr.slippage)+' · prestito short '+euros.format(pr.carry)+' · netto '+euros.format(pr.net)+' · media per trade '+euros.format(pr.net/pr.n)+' · profit factor '+(pr.loss>0?(pr.gain/pr.loss).toFixed(2):'—')+' · win rate '+geoPct(pr.wins/pr.n),pd);}else uText('Nessuna operazione chiusa misurata dalla V1.4.',pd);
      const ps=x.profitStats;if(ps){for(const [label,b] of [['Iniziale',ps.initial],['Successive',ps.holdout]]){uText(label+' '+b.n+'/50 · differenza media filtro vs base '+(b.n?geoPct((b.shadow-b.base)/b.n):'—')+' · stress 2× '+(b.n?geoPct((b.shadow2-b.base2)/b.n):'—')+' · blocchi '+b.blocked+' · perdite evitate '+b.lossAvoided+' · guadagni mancati '+b.gainMissed,pd);}uText((ps.proposal==='REVIEW_CANDIDATE'?'Candidato da verificare':'Non validato')+' · '+ps.gap+' verifiche incomplete.',pd);}else uText('In attesa di verifiche prospettiche.',pd);
      uText('Confronto per opportunità, non portafoglio parallelo. Costi ipotizzati: 0,10% commissione e 0,05% slippage per lato; short ipotetico con prestito 0,02% al giorno. Nessuna tariffa verificata né modifica automatica delle decisioni.',pd);unifiedBox.append(pd);
      const ng=Object.values(x.newsStats?.groups||{}),nd=document.createElement('details'),nh=document.createElement('summary');nh.textContent='News Intelligence · confronto con/senza filtro · '+ng.reduce((n,g)=>n+g.initial.n+g.holdout.n,0)+' verifiche';nd.append(nh);
      if(!ng.length)uText('In attesa di ingressi idonei in presenza di rischio informativo.',nd);
      for(const g of ng){const b=g.holdout;uText(g.reasons.map(k=>newsReasons[k]||k).join(' + ')+' · iniziale '+g.initial.n+'/30 · successivi '+b.n+'/30 · beneficio medio WAIT rispetto a ingresso '+(b.n?geoPct(-b.baselineNet/b.n):'—')+' · perdite evitate '+b.lossAvoided+' · guadagni mancati '+b.gainMissed+' · non eseguiti '+b.unfilled+' · '+(g.proposal==='REVIEW_CANDIDATE'?'candidato da valutare':'non validato'),nd);}
      uText('Confronto prospettico su opportunità non sovrapposte per asset, non un secondo portafoglio. '+(x.newsStats?.gap||0)+' verifiche incomplete. Il filtro non cambia ancora le operazioni paper.',nd);unifiedBox.append(nd);
      const rg=Object.values(x.reversalStats?.groups||{});const rd=document.createElement('details'),rh=document.createElement('summary');rh.textContent='Market Reversal Intelligence · '+rg.reduce((n,g)=>n+g.train.n+g.holdout.n,0)+' verifiche · '+rg.filter(g=>g.proposal==='REVIEW_CANDIDATE').length+' candidati';rd.append(rh);
      if(!rg.length)uText('In attesa di inversioni osservate e verificabili.',rd);
      for(const g of rg){uText((reversalNames[g.type]||g.type)+' · '+(entryNames[g.candidate]||g.candidate)+(g.antiReboundBlocked?' · SHORT bloccato':'')+' · iniziale '+g.train.n+'/30 · successivi '+g.holdout.n+'/30 · media netta successivi '+(g.holdout.n?geoPct(g.holdout.net/g.holdout.n):'—')+' · stress '+(g.holdout.n?geoPct(g.holdout.stress/g.holdout.n):'—')+' · '+(g.proposal==='REVIEW_CANDIDATE'?'candidato da valutare':'non validato'),rd);}
      uText('Confronto prospettico su candele distinte e finestre di 15 min non sovrapposte per asset. Nessuna attivazione automatica; '+(x.reversalStats?.gap||0)+' verifiche mancanti.',rd);unifiedBox.append(rd);
      const groups=Object.values(x.learning?.groups||{});if(groups.length){const d=document.createElement('details'),t=document.createElement('summary');t.textContent='Self Learning · '+groups.length+' gruppi · '+groups.filter(g=>g.proposal==='REVIEW_CANDIDATE').length+' proposte da valutare';d.append(t);for(const g of groups){uText((uReasons[g.reason]||g.reason)+' / '+(entryNames[g.candidate]||g.candidate)+' · iniziale '+g.train.n+'/30 · successivi '+g.holdout.n+'/30 · media validazione '+(g.holdout.n?geoPct(g.holdout.net/g.holdout.n):'—')+' · '+(g.proposal==='REVIEW_CANDIDATE'?'candidato da verificare':'raccolta o non confermato'),d);}unifiedBox.append(d);}
      else uText('Self Learning: in attesa di verifiche prospettiche non sovrapposte.');
      if(x.exitStats){const e=x.exitStats;uText('Exit Intelligence · '+e.n+' confronti completi · '+(e.n?'media tempo '+geoPct(e.timeNet/e.n)+' / stop fisso '+geoPct(e.fixedNet/e.n)+' / uscita applicata '+geoPct(e.actualNet/e.n):'campione in attesa')+' · '+e.gap+' casi incompleti.');}
      const log=document.createElement('details'),head=document.createElement('summary');head.textContent='Registro decisioni e verifiche · ultimi '+(x.log||[]).length;log.append(head);
      for(const e of (x.log||[]).slice().reverse()){
       const bits=[fullDate.format(e.slot*60000),uNames[e.type]||e.type,e.symbol,e.pattern?reversalNames[e.pattern]||e.pattern:'',e.action?entryNames[e.action]||e.action:'',e.alternative?entryNames[e.alternative]||e.alternative:'',Number.isFinite(e.pnl)?'P&L '+euros.format(e.pnl):'',Number.isFinite(e.net)?'alternativa '+geoPct(e.net):'',reasonList(e.why||e.reasons),e.reason?uReasons[e.reason]||e.reason:''].filter(Boolean);uText(bits.join(' · '),log);
      }unifiedBox.append(log);
      uText('Le alternative sono confronti a posteriori su prezzi osservati, non profitti realizzati. Le statistiche adattive restano separate dalla modifica del codice. Limiti di rischio sperimentali, nessuna garanzia di esecuzione o rendimento.');
    }catch(e){if(unifiedLab.open)unifiedBox.textContent='Unified non verificabile al momento ('+e.message+').';}
    finally{unifiedBusy=false;}
  }
  unifiedLab.addEventListener('toggle',loadUnified);
  document.addEventListener('visibilitychange',loadUnified);
  setInterval(loadUnified,60000);
  loadUnified();
  draw();
})();