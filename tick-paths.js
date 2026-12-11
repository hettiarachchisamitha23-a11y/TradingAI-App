importScripts('./price-simulation.js?v=4');
self.onmessage=({data:{logReturns,base,time}})=>{
  const paths=scenarioRatios(logReturns,30).map(path=>path.map(ratio=>ratio*base));
  self.postMessage({paths,time});
};