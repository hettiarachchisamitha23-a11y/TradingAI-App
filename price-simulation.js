'use strict';
// Four-hour log returns, stochastic log variance and systematic particle resampling.
function simulate({closes,horizon,direction,stop,target,seed}){
  const count=5000;
  if(closes.length<61||closes.some(x=>!Number.isFinite(x)||x<=0))throw Error('Servono almeno 61 chiusure consecutive valide.');
  if(![6,12,24,42].includes(horizon)||![1,-1].includes(direction)||![stop,target].every(x=>Number.isFinite(x)&&x>=.005&&x<=.5))throw Error('Parametri non validi.');
  let state=seed>>>0;
  function uniform(){state=(Math.imul(1664525,state)+1013904223)>>>0;return (state+.5)/4294967296;}
  function normal(){return Math.sqrt(-2*Math.log(uniform()))*Math.cos(2*Math.PI*uniform());}
  const returns=closes.slice(1).map((price,i)=>Math.log(price/closes[i]));
  const mean=returns.reduce((a,b)=>a+b,0)/returns.length;
  const variance=returns.reduce((a,x)=>a+(x-mean)**2,0)/returns.length;
  if(!(variance>1e-14))throw Error('Variabilità insufficiente nelle candele.');
  const center=Math.log(variance);
  const evolve=h=>center+.97*(h-center)+.15*normal();
  let particles=Float64Array.from({length:count},()=>center+.5*normal());
  for(const observed of returns.slice(-120)){
    particles=particles.map(evolve);
    const logs=particles.map(h=>-.5*(h+observed**2*Math.exp(-h)));
    const largest=Math.max(...logs);
    let sum=0;
    const cdf=logs.map(w=>sum+=Math.exp(w-largest));
    let index=0;const offset=uniform();
    particles=Float64Array.from({length:count},(_,i)=>{
      const level=(offset+i)*sum/count;
      while(index<count-1&&cdf[index]<level)index++;
      return particles[index];
    });
  }
  const paths=Array.from({length:horizon},()=>new Float64Array(count));
  const samples=[];
  let stops=0,targets=0,profitable=0;
  for(let i=0;i<count;i++){
    let h=particles[i],ratio=1,hit=false,outcome='neither';
    for(let j=0;j<horizon;j++){
      h=evolve(h);ratio*=Math.exp(Math.exp(h/2)*normal());
      paths[j][i]=closes.at(-1)*ratio;
      const pnl=direction*(ratio-1);
      if(!hit&&pnl<=-stop){stops++;hit=true;outcome='stop';}
      else if(!hit&&pnl>=target){targets++;hit=true;outcome='target';}
    }
    if(Math.floor((i+1)*400/count)>Math.floor(i*400/count)){
      samples.push({outcome,prices:paths.map(step=>step[i])});
    }
    if(direction*(ratio-1)>.0025)profitable++;
  }
  const bands=paths.map(values=>{values.sort();return [.05,.25,.5,.75,.95].map(q=>values[Math.floor(q*(count-1))]);});
  return {count,samples,bands,stops,targets,neither:count-stops-targets,profitable};
}
self.onmessage=({data})=>{try{self.postMessage(simulate(data));}catch(e){self.postMessage({error:e.message});}};