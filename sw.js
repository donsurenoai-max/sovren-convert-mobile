const shell = 'sovren-convert-mobile-0.1.4-1';
const files = [
  './', './index.html', './app.css', './app.js', './engine.js', './document-output.js', './pdf-tools.js', './text-input.js', './manifest.webmanifest', './licenses.html',
  './licenses/tesseract.txt', './vendor/ocr/tesseract.min.js', './vendor/ocr/worker.min.js', './licenses/fflate.txt', './licenses/heic2any.txt', './licenses/pdf-lib.txt', './licenses/pdfjs.txt',
  './assets/Brand.png', './assets/icon-180.png', './assets/icon-192.png', './assets/icon-512.png',
  './vendor/index.js', './vendor/classes.js', './vendor/const.js', './vendor/errors.js',
  './vendor/types.js', './vendor/utils.js', './vendor/worker.js', './vendor/fflate.js',
  './vendor/pdf.mjs', './vendor/pdf.worker.mjs', './vendor/pdf-lib.min.js', './vendor/heic2any.min.js'
];
self.addEventListener('install', event => event.waitUntil(caches.open(shell).then(cache => cache.addAll(files))));
self.addEventListener('activate', event => event.waitUntil((async () => {
  const keys = await caches.keys();
  await Promise.all(keys.filter(key => key.startsWith('sovren-convert-') && key !== shell)
    .map(key => caches.delete(key)));
  await self.clients.claim();
})()));
self.addEventListener('fetch', event => {
  const { request } = event;
  const scope = self.registration.scope;
  if (request.method !== 'GET' || !request.url.startsWith(scope) || request.headers.has('range')) return;
  const pathname = new URL(request.url).pathname;
  const home = new URL(scope).pathname;
  if (request.mode === 'navigate' && (pathname === home || pathname === home + 'index.html')) {
    event.respondWith(caches.open(shell).then(cache => cache.match('./index.html')).then(cached => cached || fetch(request)));
    return;
  }
  const pdfResource = ['vendor/cmaps/', 'vendor/standard_fonts/'].some(prefix => pathname.startsWith(home + prefix));
  if (!pdfResource && !files.some(file => new URL(file, scope).href === request.url)) return;
  event.respondWith((async () => {
    const cache = await caches.open(shell);
    const cached = await cache.match(request);
    if (cached) return cached;
    const response = await fetch(request);
    if (response.ok) await cache.put(request, response.clone()).catch(() => {});
    return response;
  })());
});
