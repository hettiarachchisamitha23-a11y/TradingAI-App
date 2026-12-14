// TITAN Sequential Paths v1 — model scenarios, not calibrated forecasts.
const N=5000,H=15,HS=[1,5,15],COST=.003;
const mix=x=>{x=Math.imul(x^(x>>>16),0x7feb352d);x=Math.imul(x^(x>>>15),0x846ca68b);return (x^(x>>>16))>>>0;};
const unit=x=>(mix(x)+.5)/4294967296;
const z=(id,slot)=>{const a=mix(id^Math.imul(slot,0x9e3779b1));return (unit(a)+unit(a^0x243f6a88)+unit(a^0xb7e15162)-1.5)*2;};
const clamp=(x,a,b)=>Math.max(a,Math.min(b,x));
function newId(slot,i,salt=0){return mix(Math.imul(slot,0x85ebca6b)^Math.imul(i+1,0xc2b2ae35)^salt);}
function params(returns,prior){const r=returns.slice(-120).filter(Number.isFinite);const mean=r.length?r.reduce((a,b)=>a+b,0)/r.length:0;const sd=r.length>1?Math.sqrt(r.reduce((a,b)=>a+(b-mean)**2,0)/r.length):0;const w=Math.min(1,r.length/60),s=clamp(Math.sqrt(w*sd*sd+(1-w)*prior*prior),.00005,.03);return {sigma:s,drift:clamp(mean*.25,-s*.2,s*.2),samples:r.length};}
function advance(old,slot,price,prior,now){
 if(!Number.isInteger(slot)||!(price>0&&Number.isFinite(price)&&prior>0&&Number.isFinite(prior)))throw Error('BAD_INPUT');
 if(old&&slot<=old.slot)return old;
 const adjacent=!!old&&slot===old.slot+1;
 let returns=old?.returns||[],ids=[],kept=0,rejected=0,reset=!adjacent;
 if(adjacent){const r=Math.log(price/old.price);returns=[...returns,r].slice(-120);const tol=1.5*old.model.sigma;for(const id of old.ids){const predicted=old.model.drift+old.model.sigma*z(id,slot);if(Math.abs(r-predicted)<=tol){ids.push(id);kept++;}else rejected++;}}
 else returns=[];
 const seen=new Set(ids);let i=0;while(ids.length<N){const id=newId(slot,i++,mix(Math.round(price*1000)));if(!seen.has(id)){ids.push(id);seen.add(id);}}
 return {slot,price,observedAt:now,ids,returns,model:params(returns,prior),kept,rejected,replenished:N-kept,reset,prior};
}
function project(s,price=s.price,f=0,K=100){
 if(!(price>0&&Number.isFinite(price)))throw Error('BAD_PRICE');
 f=clamp(f,0,.999);K=clamp(Math.floor(K),0,400);
 const cols=HS.map(()=>new Float64Array(N)),out=HS.map(()=>({up:0,down:0,long:0,short:0,sum:0})),paths=[],sigma=s.model.sigma,drift=s.model.drift;
 for(let i=0;i<N;i++){const id=s.ids[i];let x=0,hi=0;const show=K>0&&Math.floor(i*K/N)!==Math.floor((i-1)*K/N);const path=show?[price]:null;
  for(let j=1;j<=H;j++){const remain=j===1?1-f:1;x+=drift*remain+sigma*Math.sqrt(remain)*z(id,s.slot+j);if(path)path.push(price*Math.exp(x));if(j===HS[hi]){const r=Math.expm1(x);cols[hi][i]=price*(1+r);const b=out[hi];b.up+=r>0;b.down+=r<0;b.long+=r>COST;b.short+=-r>COST;b.sum+=r;hi++;}}
  if(path&&paths.length<K)paths.push(path);
 }
 const horizons=HS.map((minutes,i)=>{const a=cols[i];a.sort();const b=out[i],q=p=>a[Math.floor(p*(N-1))],mean=b.sum/N;return {minutes,p05:q(.05),median:q(.5),p95:q(.95),pUp:b.up/N,pDown:b.down/N,pLongAfterCost:b.long/N,pShortAfterCost:b.short/N,meanLongNet:mean-COST,meanShortNet:-mean-COST,wait:0};});
 return {slot:s.slot,observedAt:s.observedAt,base:price,n:N,kept:s.kept,rejected:s.rejected,replenished:s.replenished,reset:s.reset,model:s.model,horizons,paths,cost:COST,modelOnly:true};
}
function evaluate(f,actual){const err=Math.abs(Math.log(actual/f.median)),baseline=Math.abs(Math.log(actual/f.base));return {absLogError:err,baselineAbsLogError:baseline,covered:actual>=f.p05&&actual<=f.p95?1:0,directionHit:Math.sign(f.median-f.base)===Math.sign(actual-f.base)?1:0};}

let s=null;
self.onmessage=({data:m})=>{try{if(m.type==='reset'){s=null;return;}const slot=Math.floor(m.time/60000),prior=clamp(m.prior,.00005,.03);if(!s||slot>s.slot)s=advance(s,slot,m.price,prior,m.time);const v=project(s,m.price,(m.time%60000)/60000,400);postMessage({...v,time:m.time});}catch(e){postMessage({error:String(e.message)});}};
