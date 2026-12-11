// Resample empirical one-second returns across 5,000 thirty-second paths.
self.onmessage=({data:{logReturns,base,time}})=>{
 const low=[base],median=[base],high=[base];
 const paths=new Float64Array(5000).fill(base);
 for(let j=1;j<=30;j++){
   for(let i=0;i<paths.length;i++)paths[i]*=Math.exp(logReturns[Math.floor(Math.random()*logReturns.length)]);
   if(j%5===0){const ordered=paths.slice().sort();low.push(ordered[249]);median.push(ordered[2499]);high.push(ordered[4749]);}
 }
 self.postMessage({low,median,high,time});
};