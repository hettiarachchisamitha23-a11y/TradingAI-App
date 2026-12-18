const CACHE_NAME = "tradingai-shell-v59";
const APP_FILES = ["./","./classic.html","./lab.html", "./index.html", "./style.css?v=29", "./app.js?v=31", "./manifest.webmanifest", "./icon.svg", "./interactive-chart.js?v=21","./interactive-chart.js?v=22", "./price-simulation.js?v=4","./live-market.js?v=7","./tick-paths.js?v=2","./fan-worker.js?v=1","./sequential-worker.js?v=1"];
self.addEventListener("install", event => {
  event.waitUntil((async()=>{const cache=await caches.open(CACHE_NAME);await cache.addAll(APP_FILES.map(path=>new Request(path,{cache:"reload"})));await self.skipWaiting();})());
});
self.addEventListener("activate", event => {
  event.waitUntil((async()=>{await Promise.all((await caches.keys()).filter(key=>key.startsWith("tradingai-shell-")&&key!==CACHE_NAME).map(key=>caches.delete(key)));await self.clients.claim();})());
});
self.addEventListener("fetch", event => {
  if(event.request.method!=="GET")return;
  const url=new URL(event.request.url);
  if(url.origin!==self.location.origin)return;
  if(event.request.mode==="navigate"){
    event.respondWith((async()=>{try{const response=await fetch(event.request,{cache:"reload"});if(response.ok)return response;throw Error("Navigation unavailable");}catch{const cache=await caches.open(CACHE_NAME);return await cache.match(event.request)||await cache.match("./index.html")||Response.error();}})());return;
  }
  event.respondWith((async()=>{const cache=await caches.open(CACHE_NAME);return await cache.match(event.request)||fetch(event.request,{cache:"reload"});})());
});
