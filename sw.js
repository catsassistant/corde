// Corde: funziona anche senza rete dopo la prima apertura
const C='corde-v10', FILES=['./','index.html','orecchio7.js?v=1','riconosci.js?v=1','libreria/note.json?v=1','app.js?v=20270101f','core.js?v=20270101f','libreria/indice.json','worker.js','manifest.json','icona.svg','https://cdn.jsdelivr.net/npm/opensheetmusicdisplay@2.3.1/build/opensheetmusicdisplay.min.js'];
self.addEventListener('install',e=>e.waitUntil(caches.open(C).then(c=>c.addAll(FILES)).then(()=>self.skipWaiting())));
self.addEventListener('activate',e=>e.waitUntil(self.clients.claim()));
// solo i file dell'app (stessa origine e la libreria dello spartito): GitHub e il resto vanno diretti, senza cache
self.addEventListener('fetch',e=>{const u=new URL(e.request.url);if(e.request.method!=='GET'||(u.origin!==location.origin&&u.hostname!=='cdn.jsdelivr.net'))return;e.respondWith(fetch(e.request).then(r=>{const cp=r.clone();caches.open(C).then(c=>c.put(e.request,cp)).catch(()=>{});return r;}).catch(()=>caches.match(e.request)));});
