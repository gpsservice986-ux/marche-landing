// Service Worker — Site Public Marché d'Aujourd'hui (marche.benin-connect.com)
// Permet l'ouverture complète hors connexion + préserve le cache 30 jours des images produits
const SHELL_CACHE = 'marche-landing-shell-v4';
const IMAGE_CACHE = 'marche-landing-ext-img-v1';
const PROTECTED = [SHELL_CACHE, IMAGE_CACHE, 'marche-public-images-v1'];

const PRECACHE = [
  '/',
  '/index.html',
  'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(SHELL_CACHE).then((cache) =>
      Promise.all(PRECACHE.map((u) => cache.add(u).catch(() => null)))
    ).then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => !PROTECTED.includes(k)).map((k) => caches.delete(k)))
    ).then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);

  if (url.pathname.toLowerCase().endsWith('.apk')) {
    return;
  }
  // Ne jamais intercepter l'API REST/Auth Supabase (gérée par IndexedDB + Cache API)
  if (url.hostname.includes('supabase.co') && !url.pathname.includes('/storage/v1/object/public/')) {
    return;
  }
  if (url.hostname.includes('googletagmanager.com') || url.hostname.includes('google-analytics.com')) {
    return;
  }

  // Ne jamais intercepter les fichiers SEO dynamiques, modales privées ou images serveur
  if (
    url.pathname === '/robots.txt' ||
    url.pathname.startsWith('/sitemap') ||
    url.pathname.startsWith('/img/product/') ||
    url.pathname.startsWith('/partials/') ||
    url.pathname === '/healthz'
  ) {
    return;
  }

  // Navigation HTML : Réseau d'abord, repli hors connexion sur cache
  if (req.mode === 'navigate') {
    const isRootHome = url.pathname === '/' || url.pathname === '/index.html';
    const hasQuery = Boolean(url.search);
    event.respondWith(
      fetch(req)
        .then((res) => {
          const ct = (res && res.headers && res.headers.get('content-type')) || '';
          if (isRootHome && !hasQuery && res && res.ok && ct.includes('text/html')) {
            caches.open(SHELL_CACHE).then((c) => c.put('/index.html', res.clone())).catch(() => {});
          }
          return res;
        })
        .catch(() => caches.match('/index.html').then((r) => r || caches.match('/')))
    );
    return;
  }

  // SDK CDN Supabase & Google Fonts : Stale-While-Revalidate
  if (url.hostname.includes('cdn.jsdelivr.net') || url.hostname.includes('fonts.googleapis.com') || url.hostname.includes('fonts.gstatic.com')) {
    event.respondWith(
      caches.open(SHELL_CACHE).then((cache) =>
        cache.match(req).then((cached) => {
          const net = fetch(req).then((res) => {
            if (res && (res.ok || res.type === 'opaque')) cache.put(req, res.clone()).catch(() => {});
            return res;
          }).catch(() => cached);
          return cached || net;
        })
      )
    );
    return;
  }

  // Images publiques : Cache-First
  if (req.destination === 'image' || url.pathname.includes('/storage/v1/object/public/') || url.hostname.includes('images.unsplash.com')) {
    event.respondWith(
      caches.open(IMAGE_CACHE).then((cache) =>
        cache.match(req).then((cached) => {
          if (cached) return cached;
          return fetch(req).then((res) => {
            if (res && (res.ok || res.type === 'opaque')) cache.put(req, res.clone()).catch(() => {});
            return res;
          }).catch(() => cached || Response.error());
        })
      )
    );
  }
});
