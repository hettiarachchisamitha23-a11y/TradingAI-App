'use strict';
// Four illustrative paths in symmetric log-return pairs, scaled by the observed volatility.
function scenarioRatios(returns,horizon){
  const variance=returns.reduce((sum,r)=>sum+r*r,0)/returns.length;
  if(!Number.isFinite(variance)||variance<=0)throw Error('Variabilità insufficiente.');
  const sigma=Math.sqrt(variance);
  return [0.65,1.35,-0.65,-1.35].map(scale=>
    Array.from({length:horizon+1},(_,i)=>Math.exp(scale*sigma*Math.sqrt(i)))
  );
}
self.onmessage=({data})=>{
  try{
    const {closes,horizon}=data;
    if(closes.length<61||closes.some(x=>!Number.isFinite(x)||x<=0))throw Error('Servono almeno 61 chiusure consecutive valide.');
    const recent=closes.slice(-121);
    const returns=recent.slice(1).map((price,i)=>Math.log(price/recent[i]));
    self.postMessage({paths:scenarioRatios(returns,horizon)});
  }catch(e){self.postMessage({error:e.message});}
};