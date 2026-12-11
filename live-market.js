// Public market feed. The live panel runs only in an open, visible page.
(()=>{
 const el=id=>document.getElementById('tick-'+id);
 const clock=new Intl.DateTimeFormat('it-IT',{hour:'2-digit',minute:'2-digit',second:'2-digit',timeZone:'Europe/Rome'});
 const price=n=>n.toLocaleString('it-IT',{maximumFractionDigits:4});
 let epoch=0,socket,timer,retry,polling=false,wsReady=false,lastMessage=0,lastPoll=0,mode='',trades=new Map(),cursor='',backoff=1000;
 let sim=null,forecast=null,busy=false;
 function insert(id,time,value){
   if(Number.isFinite(time)&&Number.isFinite(value)&&value>0)trades.set(String(id),{time,value,id:String(id)});
 }
 function stop(){
   epoch++;clearInterval(timer);clearTimeout(retry);
   if(socket){socket.onclose=null;socket.close();socket=null;}
   sim?.terminate();sim=null;busy=false;forecast=null;wsReady=false;
 }
 function start(){
   stop();trades=new Map();cursor='';lastPoll=0;lastMessage=0;polling=false;backoff=1000;
   el('price').textContent='—';el('status').textContent='Connessione a Kraken…';el('range').textContent='In attesa dello storico.';
   el('tape').replaceChildren();el('plot').getContext('2d').clearRect(0,0,el('plot').width,el('plot').height);
   if(document.hidden)return;
   const generation=epoch,pair=el('pair').value;
   sim=new Worker('./tick-paths.js?v=1');
   sim.onmessage=e=>{if(generation===epoch){forecast=e.data;busy=false;}};
   sim.onerror=()=>{busy=false;el('range').textContent='Simulazione temporaneamente indisponibile.';};
   async function fetchTrades(){
     if(polling||generation!==epoch)return;
     polling=true;lastPoll=Date.now();
     try{
       const u=new URL('https://api.kraken.com/0/public/Trades');u.searchParams.set('pair',pair.replace('/',''));if(cursor)u.searchParams.set('since',cursor);
       const response=await fetch(u,{cache:'no-store',signal:AbortSignal.timeout(8000)});
       if(!response.ok)throw Error();const json=await response.json();if(json.error?.length)throw Error();
       if(generation!==epoch)return;
       const key=Object.keys(json.result).find(k=>k!=='last');
       for(const t of json.result[key]||[])insert(t[6]??[t[2],t[0],t[1]].join('|'),Number(t[2])*1000,Number(t[0]));
       cursor=json.result.last;if(!wsReady)mode='REST';
     }catch{if(generation===epoch&&!wsReady)mode='Feed in riconnessione';}
     finally{if(generation===epoch)polling=false;}
   }
   function connect(){
     if(generation!==epoch)return;
     const ws=new WebSocket('wss://ws.kraken.com/v2');socket=ws;
     ws.onopen=()=>ws.send(JSON.stringify({method:'subscribe',params:{channel:'trade',symbol:[pair],snapshot:true}}));
     ws.onmessage=e=>{if(generation!==epoch)return;lastMessage=Date.now();const m=JSON.parse(e.data);
       if(m.success===false){ws.close();return;}
       if(m.channel==='trade'){wsReady=true;mode='WebSocket';backoff=1000;for(const t of m.data||[])if(t.symbol===pair)insert(t.trade_id,Date.parse(t.timestamp),Number(t.price));}
     };
     ws.onclose=()=>{if(generation!==epoch)return;wsReady=false;retry=setTimeout(connect,backoff);backoff=Math.min(30000,backoff*2);};
     ws.onerror=()=>ws.close();
   }
   function refresh(){
     if(wsReady&&Date.now()-lastMessage>15000)socket?.close();
     if(!wsReady&&Date.now()-lastPoll>2500)fetchTrades();
     const sorted=[...trades.values()].sort((a,b)=>a.time-b.time||Number(a.id)-Number(b.id));
     if(sorted.length>6000)for(const r of sorted.slice(0,-6000))trades.delete(r.id);
     if(!sorted.length){el('status').textContent=(mode||'Connessione')+' · attesa scambi';return;}
     const last=sorted.at(-1),now=Date.now(),age=Math.max(0,Math.floor((now-last.time)/1000));
     window.dispatchEvent(new CustomEvent('market-trade',{detail:{pair,time:last.time,value:last.value}}));
     el('price').textContent=price(last.value)+' €';el('status').textContent='Kraken · '+mode+' · ultimo scambio '+clock.format(last.time)+' ('+age+' s fa)';
     const tail=sorted.slice(-8).reverse();el('tape').textContent=tail.map(t=>clock.format(t.time)+'  '+price(t.value)+' €').join('   ·   ');
     // Resample at one second, carrying the last observed trade through quiet seconds.
     const end=Math.floor(last.time/1000),begin=Math.max(Math.ceil(sorted[0].time/1000),end-120);
     const logReturns=[];let index=0,previous=0;
     for(let sec=begin;sec<=end;sec++){while(index+1<sorted.length&&sorted[index+1].time<(sec+1)*1000)index++;const value=sorted[index].value;if(previous)logReturns.push(Math.log(value/previous));previous=value;}
     if(age<=30&&!busy&&logReturns.length>=20&&logReturns.some(v=>v!==0)){busy=true;sim.postMessage({logReturns,base:last.value,time:last.time});}
     if(age>30)forecast=null;
     el('range').textContent=forecast?'5.000 percorsi · fascia centrale 90% a 30 s: '+price(forecast.low.at(-1))+' – '+price(forecast.high.at(-1))+' € · base '+clock.format(forecast.time):'In attesa di scambi recenti e almeno 20 secondi di variazioni.';
     plot(sorted.filter(t=>t.time>=last.time-120000),forecast);
   }
   mode='Connessione';connect();fetchTrades();timer=setInterval(refresh,1000);
 }
 function plot(points,f){
   const c=el('plot'),w=c.clientWidth,h=190;if(!w||!points.length)return;
   const ratio=devicePixelRatio||1;c.width=w*ratio;c.height=h*ratio;const ctx=c.getContext('2d');ctx.scale(ratio,ratio);
   const end=points.at(-1).time,start=end-120000,values=points.map(t=>t.value).concat(f?[...f.low,...f.high]:[]);
   const min=Math.min(...values),max=Math.max(...values),pad=Math.max((max-min)*.08,min*.00001);
   const x=t=>65+(w-75)*(t-start)/150000,y=v=>158-(v-min+pad)*143/(max-min+2*pad);
   ctx.font='11px system-ui';ctx.fillStyle='#bdcada';for(let i=0;i<4;i++){const v=min+(max-min)*i/3;ctx.fillText(price(v),1,y(v)+3);}
   function line(a,color){ctx.strokeStyle=color;ctx.beginPath();a.forEach(([t,v],i)=>i?ctx.lineTo(x(t),y(v)):ctx.moveTo(x(t),y(v)));ctx.stroke();}
   line(points.map(p=>[p.time,p.value]),'#51d8a4');ctx.fillStyle='#51d8a4';ctx.fillRect(x(end)-2,y(points.at(-1).value)-2,4,4);
   if(f)for(const [key,color] of [['low','#89a3d8'],['median','#f3bf60'],['high','#89a3d8']])line(f[key].map((v,i)=>[f.time+i*5000,v]),color);
   ctx.fillStyle='#bdcada';ctx.fillText('−2 min',65,181);ctx.fillText('Ultimo scambio',Math.max(70,x(end)-65),181);ctx.textAlign='right';ctx.fillText('+30 s',w-2,181);
 }
 el('pair').onchange=start;document.addEventListener('visibilitychange',()=>document.hidden?stop():start());start();
})();