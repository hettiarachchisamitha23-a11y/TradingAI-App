self.addEventListener('install',event=>event.waitUntil(self.skipWaiting()));
self.addEventListener('activate',event=>event.waitUntil((async()=>{
 for(const key of await caches.keys())if(key.startsWith('tradingai-shell-'))await caches.delete(key);
 await self.clients.claim()
})()));
self.addEventListener('fetch',event=>{
 if(event.request.mode==='navigate'&&new URL(event.request.url).origin===self.location.origin)event.respondWith(fetch(event.request,{cache:'no-store'}).catch(()=>new Response('Connessione necessaria per verificare il token. Ricarica la pagina.',{status:503,headers:{'Content-Type':'text/plain;charset=utf-8'}})))
});