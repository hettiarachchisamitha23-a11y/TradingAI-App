'use strict';
// Filtro a particelle (volatilita' stocastica) + percorsi condizionati al prezzo live.
const N=5000,PHI=.97,ETA=.15;let S=null;
function rng(seed){let s=seed>>>0;const u=()=>((s=(Math.imul(1664525,s)+1013904223)>>>0)+.5)/4294967296;return{u,n:()=>Math.sqrt(-2*Math.log(u()))*Math.cos(2*Math.PI*u())};}
function init(m){
 const{closes,horizon:H,seed}=m,R=rng(seed);if(!Array.isArray(closes)||closes.some(x=>!Number.isFinite(x)||x<=0)||!(m.stop>0&&m.target>0))throw Error('Parametri non validi.');const r=closes.slice(1).map((p,i)=>Math.log(p/closes[i]));
 if(r.length<60)throw Error('Servono almeno 61 chiusure.');
 if(![6,12,24,42].includes(H)||![1,-1].includes(m.direction))throw Error('Parametri non validi.');
 const mean=r.reduce((a,b)=>a+b,0)/r.length,v=r.reduce((a,x)=>a+(x-mean)**2,0)/r.length;
 if(!(v>1e-14))throw Error('Volatilita insufficiente.');
 const c=Math.log(v);let h=Float64Array.from({length:N},()=>c+.5*R.n());
 for(const x of r.slice(-120)){
  h=h.map(a=>c+PHI*(a-c)+ETA*R.n());
  const lw=h.map(a=>-.5*(a+x*x*Math.exp(-a))),mx=Math.max(...lw);let s=0;const cdf=lw.map(w=>s+=Math.exp(w-mx));
  let k=0;const o=R.u();h=Float64Array.from({length:N},(_,i)=>{const l=(o+i)*s/N;while(k<N-1&&cdf[k]<l)k++;return h[k];});
 }
 // numeri casuali fissi per percorso: i percorsi si muovono in modo continuo con il prezzo
 const z=new Float32Array(N*H),e=new Float32Array(N*H);for(let i=0;i<N*H;i++){z[i]=R.n();e[i]=R.n();}
 S={H,c,h,z,e,base:closes.at(-1),direction:m.direction,stop:m.stop,target:m.target};
}
function tick({price,f,K}){
 const{H,c,h,z,e,base,direction:d,stop,target}=S;if(!(Number.isFinite(price)&&price>0&&Number.isFinite(f)))throw Error('Prezzo non valido');K=Math.max(1,Math.min(400,Number(K)||400));
 f=Math.min(.98,Math.max(.02,f));const rp=Math.log(price/base);
 const P=new Float32Array(N*H),W=new Float64Array(N),O=new Uint8Array(N);let sw=0,sw2=0;
 for(let i=0;i<N;i++){
  let hh=h[i],x=0,done=0;
  for(let j=0;j<H;j++){
   hh=c+PHI*(hh-c)+ETA*e[i*H+j];const sg=Math.exp(hh/2);
   if(j===0){const s2=sg*sg*f;W[i]=Math.exp(-.5*rp*rp/s2)/Math.sqrt(s2);x=rp+sg*Math.sqrt(1-f)*z[i*H];}   // ponte browniano
   else x+=sg*z[i*H+j];
   const p=base*Math.exp(x);P[i*H+j]=p;
   if(!done){const l=d*(p/price-1);if(l<=-stop){O[i]=2;done=1;}else if(l>=target){O[i]=1;done=1;}}
  }
  sw+=W[i];sw2+=W[i]*W[i];
 }
 if(!(sw>0&&Number.isFinite(sw)&&Number.isFinite(sw2))){W.fill(1);sw=N;sw2=N;}
 // ricampionamento sistematico: scarta i percorsi poco compatibili, duplica quelli piu' compatibili
 const M=2000,idx=new Int32Array(M);let k=0,acc=W[0]/sw;
 for(let m=0;m<M;m++){const u=(m+.5)/M;while(acc<u&&k<N-1){k++;acc+=W[k]/sw;}idx[m]=k;}
 let ps=0,pt=0,pf=0;
 for(const i of idx){if(O[i]===2)ps++;else if(O[i]===1)pt++;if(d*(P[i*H+H-1]/price-1)>.0025)pf++;}
 const Q=[.05,.25,.5,.75,.95],bands=Q.map(()=>new Array(H)),col=new Float32Array(M);
 for(let j=0;j<H;j++){for(let m=0;m<M;m++)col[m]=P[idx[m]*H+j];col.sort();Q.forEach((q,a)=>bands[a][j]=col[Math.floor(q*(M-1))]);}
 const cnt=new Map();for(const i of idx)cnt.set(i,(cnt.get(i)||0)+1);
 const distinct=[...cnt.keys()];const ids=Array.from({length:Math.min(K,distinct.length)},(_,i)=>distinct[Math.floor(i*distinct.length/Math.min(K,distinct.length))]),paths=new Float32Array(ids.length*H),mult=new Uint8Array(ids.length),out=new Uint8Array(ids.length);
 ids.forEach((id,a)=>{paths.set(P.subarray(id*H,id*H+H),a*H);mult[a]=Math.min(255,cnt.get(id));out[a]=O[id];});
 postMessage({type:'fan',H,paths,mult,out,bands,pStop:ps/M,pTarget:pt/M,pNeither:1-(ps+pt)/M,pProfit:pf/M,ess:sw*sw/sw2/N,n:N,shown:ids.length,live:price},[paths.buffer,mult.buffer,out.buffer]);
}
self.onmessage=({data:m})=>{try{if(m.type==='init'){init(m);postMessage({type:'ready'});}else if(S)tick(m);}catch(err){postMessage({type:'error',error:err.message});}};