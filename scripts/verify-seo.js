'use strict';

const assert = require('assert');
const server = require('../server');

const TARGET_PRODUCT_ID = 'b9ae5886-a981-495d-bef8-d642c22b1ec1';
const INACTIVE_PRODUCT_ID = '10ec84e9-699d-4e93-9d40-cb66b5d86f22'; // Crêpe (is_active=false)
const MISSING_UUID = '00000000-0000-4000-8000-000000000000';

function extractJsonLdBlocks(html) {
  const blocks = [];
  const regex = /<script type="application\/ld\+json">([\s\S]*?)<\/script>/gi;
  let m;
  while ((m = regex.exec(html)) !== null) {
    blocks.push(JSON.parse(m[1]));
  }
  return blocks;
}

function countTag(html, tagName) {
  const withoutScripts = html.replace(/<script[\s\S]*?<\/script>/gi, '').replace(/<style[\s\S]*?<\/style>/gi, '');
  const regex = new RegExp(`<${tagName}(\\s|>)`, 'gi');
  return (withoutScripts.match(regex) || []).length;
}

async function run() {
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const base = `http://127.0.0.1:${port}`;
  const results = [];

  async function check(name, fn) {
    try {
      const detail = await fn();
      results.push({ ok: true, name, detail: detail || '' });
      console.log(`PASS: ${name}${detail ? ' — ' + detail : ''}`);
    } catch (err) {
      results.push({ ok: false, name, detail: err.message });
      console.error(`FAIL: ${name} — ${err.message}`);
    }
  }

  try {
    // 1. Reference product URL
    await check('1. Lien produit de référence (/?product=b9ae5886...)', async () => {
      const res = await fetch(`${base}/?product=${TARGET_PRODUCT_ID}`);
      assert.strictEqual(res.status, 200);
      const html = await res.text();
      assert(html.includes('Bissapatik'), 'Manque le vrai nom');
      assert(html.includes('3\u00a0500 FCFA'), 'Manque le vrai prix FCFA');
      assert(html.includes('Parakou'), 'Manque la ville');
      assert(html.includes("Collection Fleurs d&#39;Or") || html.includes("Collection Fleurs d'Or"), 'Manque la boutique vendeur');
      assert(html.includes('hibiscus'), 'Manque la description réelle');
      assert(html.includes(`<link rel="canonical" href="https://marche.benin-connect.com/?product=${TARGET_PRODUCT_ID}"`), 'Manque le canonical');
      assert(html.includes(`property="og:image" content="https://marche.benin-connect.com/img/product/${TARGET_PRODUCT_ID}/0.jpg`), 'Manque og:image https');
      assert(html.includes('property="product:price:currency" content="XOF"'), 'Manque currency XOF');
      assert.strictEqual(countTag(html, 'h1'), 1, `Attendu 1 H1, trouvé ${countTag(html, 'h1')}`);
      assert(!html.includes('SEO_HEAD_START\n  <title>Marché d\'Aujourd\'hui — Bénin Connect | La marketplace'), 'Title générique non remplacé');
      const schemas = extractJsonLdBlocks(html);
      const prod = schemas.find((s) => s['@type'] === 'Product');
      const bc = schemas.find((s) => s['@type'] === 'BreadcrumbList');
      assert(prod, 'Manque JSON-LD Product');
      assert(bc, 'Manque JSON-LD BreadcrumbList');
      const expectedCanon = `https://marche.benin-connect.com/?product=${TARGET_PRODUCT_ID}`;
      assert.strictEqual(res.headers.get('link'), `<${expectedCanon}>; rel="canonical"`, 'Manque header HTTP Link canonical');
      assert.strictEqual(prod['@id'], `${expectedCanon}#product`, 'Manque @id Product');
      assert(prod.mainEntityOfPage && prod.mainEntityOfPage['@id'] === expectedCanon, 'Manque mainEntityOfPage');
      assert.strictEqual(prod.url, expectedCanon, 'JSON-LD url != canonical');
      assert.strictEqual(prod.offers.url, expectedCanon, 'Offer url != canonical');
      assert.strictEqual(prod.offers['@id'], `${expectedCanon}#offer`, 'Manque @id Offer');
      assert.strictEqual(prod.offers.priceCurrency, 'XOF');
      assert.strictEqual(prod.offers.price, 3500);
      assert.strictEqual(prod.offers.availability, 'https://schema.org/InStock');
      assert.strictEqual(prod.aggregateRating, undefined, 'Ne doit PAS inventer aggregateRating quand 0 avis');
      assert(!prod.offers.seller || !prod.offers.seller.email, 'Ne doit pas exposer email vendeur');
      assert(!prod.offers.seller || !prod.offers.seller.telephone, 'Ne doit pas exposer telephone vendeur');
      assert(!html.includes('id="auth-modal"'), 'auth-modal ne doit pas être dans le HTML public initial');
      assert(!html.includes('id="vendor-modal"'), 'vendor-modal ne doit pas être dans le HTML public initial');
      assert(!html.includes('id="chat-modal"'), 'chat-modal ne doit pas être dans le HTML public initial');
      assert(!html.includes('id="payment-modal"'), 'payment-modal ne doit pas être dans le HTML public initial');
      assert(!html.includes('+229 01 52 96 60 26'), 'Numéro MTN ne doit pas être dans le HTML public initial');
      return `HTTP 200, 1 H1, Link+canonical+og:url+@id+mainEntityOfPage, XOF 3500, modales privées retirées`;
    });

    // 2. Descriptive SEO slug route
    await check('2. URL SEO descriptive (/produit/bissapatik-parakou-b9ae5886)', async () => {
      const res = await fetch(`${base}/produit/bissapatik-parakou-b9ae5886`);
      assert.strictEqual(res.status, 200);
      const html = await res.text();
      assert(html.includes('Bissapatik'));
      assert(html.includes(`<link rel="canonical" href="https://marche.benin-connect.com/?product=${TARGET_PRODUCT_ID}"`));
      assert(html.includes(`window.__SEO_INITIAL_PRODUCT_ID__ = "${TARGET_PRODUCT_ID}"`));
      return 'HTTP 200, canonical cohérent vers /?product=...';
    });

    // 3. Product image proxy + ETag/304
    await check('3. Endpoint image (/img/product/.../0.jpg) + ETag/304', async () => {
      const res = await fetch(`${base}/img/product/${TARGET_PRODUCT_ID}/0.jpg`);
      assert.strictEqual(res.status, 200);
      const ct = res.headers.get('content-type');
      const etag = res.headers.get('etag');
      assert(ct && ct.startsWith('image/'), `Content-Type invalide: ${ct}`);
      const buf = Buffer.from(await res.arrayBuffer());
      assert(buf.length > 5000, `Image trop petite: ${buf.length}`);
      assert.strictEqual(buf[0], 0xff);
      assert.strictEqual(buf[1], 0xd8);
      const res304 = await fetch(`${base}/img/product/${TARGET_PRODUCT_ID}/0.jpg`, { headers: { 'If-None-Match': etag } });
      assert.strictEqual(res304.status, 304);
      const resHead = await fetch(`${base}/img/product/${TARGET_PRODUCT_ID}/0.jpg`, { method: 'HEAD' });
      assert.strictEqual(resHead.status, 200);
      return `${ct}, ${Math.round(buf.length / 1024)} Ko, JPEG valide, 304 OK, HEAD 200`;
    });

    // 4. Homepage SSR
    await check('4. Accueil SSR (/) avec liens produits et catégories', async () => {
      const res = await fetch(`${base}/`);
      assert.strictEqual(res.status, 200);
      const html = await res.text();
      assert.strictEqual(countTag(html, 'h1'), 1, `Attendu 1 H1 sur accueil, trouvé ${countTag(html, 'h1')}`);
      assert(html.includes('href="/?product='), 'Manque liens produits HTML');
      assert(html.includes('href="/categorie/meubles"'), 'Manque lien catégorie Meubles');
      assert(html.includes('href="/ville/parakou"'), 'Manque lien ville Parakou');
      assert(html.includes('href="/categories"'), 'Manque lien hub /categories');
      assert(html.includes('href="/villes"'), 'Manque lien hub /villes');
      const homeProdIds = new Set([...html.matchAll(/href="\/\?product=([0-9a-f-]{36})"/gi)].map((m) => m[1]));
      assert(homeProdIds.size >= 40, `Attendu >= 40 liens produits sur accueil, trouvé ${homeProdIds.size}`);
      assert(!html.includes('⏳ Chargement des produits...'), 'Le placeholder de chargement ne doit plus être visible au premier HTML');
      const schemas = extractJsonLdBlocks(html);
      assert(schemas.some((s) => s['@type'] === 'WebSite'));
      assert(schemas.some((s) => s['@type'] === 'Organization'));
      assert(schemas.some((s) => s['@type'] === 'ItemList'));
      return 'HTTP 200, 1 H1, WebSite+Organization+ItemList, liens HTML actifs';
    });

    // 5. Sitemaps
    let sitemapProductIds = [];
    await check('5. Sitemaps XML (/sitemap.xml, pages, categories, products)', async () => {
      const idxRes = await fetch(`${base}/sitemap.xml`);
      assert.strictEqual(idxRes.status, 200);
      assert((idxRes.headers.get('content-type') || '').includes('xml'));
      const idxXml = await idxRes.text();
      assert(idxXml.includes('<sitemapindex'));
      assert(idxXml.includes('/sitemap-pages.xml'));
      assert(idxXml.includes('/sitemap-categories.xml'));
      assert(idxXml.includes('/sitemap-products.xml'));

      const pagesRes = await fetch(`${base}/sitemap-pages.xml`);
      assert.strictEqual(pagesRes.status, 200);
      const pagesXml = await pagesRes.text();
      assert(pagesXml.includes('<loc>https://marche.benin-connect.com/</loc>'));
      assert(pagesXml.includes('<loc>https://marche.benin-connect.com/categories</loc>'));
      assert(pagesXml.includes('<loc>https://marche.benin-connect.com/villes</loc>'));
      for (const hub of ['/categories', '/villes']) {
        const hr = await fetch(`${base}${hub}`);
        assert.strictEqual(hr.status, 200, `${hub} != 200`);
        const hh = await hr.text();
        assert.strictEqual(countTag(hh, 'h1'), 1, `${hub} doit avoir 1 H1`);
        assert(hh.includes(`<link rel="canonical" href="https://marche.benin-connect.com${hub}"`));
      }

      const catRes = await fetch(`${base}/sitemap-categories.xml`);
      const catXml = await catRes.text();
      assert(catXml.includes('/categorie/meubles'));
      assert(catXml.includes('/ville/parakou'));
      assert(!catXml.includes('/categorie/agriculture'), 'Catégorie 1 produit ne doit pas être dans le sitemap');
      assert(!/<loc>\s*<\/loc>|<url>\s*<\/url>/.test(catXml), 'Aucune balise loc/url vide dans sitemap-categories');

      const prodRes = await fetch(`${base}/sitemap-products.xml`);
      const prodXml = await prodRes.text();
      assert(prodXml.includes('xmlns:image='));
      assert(prodXml.includes('<image:loc>'));
      assert(!prodXml.includes('<image:caption>'), 'image:caption déprécié retiré');
      assert(!prodXml.includes('<image:title>'), 'image:title déprécié retiré');
      assert(!prodXml.includes('/categorie/'), 'Aucune URL catégorie dans sitemap-products.xml');
      assert(!prodXml.includes('/ville/'), 'Aucune URL ville dans sitemap-products.xml');
      assert(!/<loc>\s*<\/loc>|<url>\s*<\/url>/.test(prodXml), 'Aucune balise loc/url vide dans sitemap-products');
      assert(!prodXml.includes(INACTIVE_PRODUCT_ID), 'Produit inactif exclu du sitemap');
      const locs = [...prodXml.matchAll(/<loc>https:\/\/marche\.benin-connect\.com\/\?product=([0-9a-f-]+)<\/loc>/gi)].map((m) => m[1]);
      sitemapProductIds = locs;
      assert(locs.length >= 1, 'Aucun produit dans sitemap-products.xml');
      assert(locs.includes(TARGET_PRODUCT_ID), 'Produit cible manquant dans sitemap');

      // Vérifier le blindage anti-URL vide/invalide/doublon dans buildUrlsetXml
      const { buildUrlsetXml, buildSitemapIndexXml } = require('../lib/seo-core');
      const guarded = buildUrlsetXml([
        { loc: '' },
        { loc: '   ' },
        { loc: 'not-a-url' },
        { loc: 'https://marche.benin-connect.com/' },
        { loc: 'https://marche.benin-connect.com/' }
      ]);
      assert.strictEqual((guarded.match(/<url>/g) || []).length, 1, 'buildUrlsetXml doit rejeter vides/invalides/doublons');
      const guardedIdx = buildSitemapIndexXml([
        { loc: '' },
        { loc: 'bad' },
        { loc: 'https://marche.benin-connect.com/sitemap-pages.xml' }
      ]);
      assert.strictEqual((guardedIdx.match(/<sitemap>/g) || []).length, 1, 'buildSitemapIndexXml doit rejeter vides/invalides');
      return `${locs.length} produits actifs dans sitemap-products.xml + 3 pages publiques + catégories + blindage XML OK`;
    });

    // 6. Test 3 other products from sitemap
    await check('6. Plusieurs autres produits de catégories différentes', async () => {
      const others = sitemapProductIds.filter((id) => id !== TARGET_PRODUCT_ID).slice(0, 3);
      for (const id of others) {
        const res = await fetch(`${base}/?product=${id}`);
        assert.strictEqual(res.status, 200, `Produit ${id} != 200`);
        const html = await res.text();
        assert.strictEqual(countTag(html, 'h1'), 1);
        const schemas = extractJsonLdBlocks(html);
        assert(schemas.some((s) => s['@type'] === 'Product'));
      }
      return `${others.length} produits supplémentaires vérifiés HTTP 200 + H1 + JSON-LD`;
    });

    // 7. Category, City, Combo, Thin, Invalid
    await check('7. Pages catégories / villes / combo / thin / 404', async () => {
      const c1 = await fetch(`${base}/categorie/meubles`);
      assert.strictEqual(c1.status, 200);
      const h1 = await c1.text();
      assert(h1.includes('content="index, follow'));
      assert.strictEqual(countTag(h1, 'h1'), 1);

      const v1 = await fetch(`${base}/ville/parakou`);
      assert.strictEqual(v1.status, 200);
      const hv = await v1.text();
      assert(hv.includes('content="index, follow'));

      const cb = await fetch(`${base}/categorie/meubles/parakou`);
      assert.strictEqual(cb.status, 200);
      assert((await cb.text()).includes('content="index, follow'));

      const thin = await fetch(`${base}/categorie/agriculture`);
      assert.strictEqual(thin.status, 200);
      assert((await thin.text()).includes('content="noindex, follow"'), 'Catégorie 1 produit doit être noindex, follow');

      const bad = await fetch(`${base}/categorie/inexistante-xyz`);
      assert.strictEqual(bad.status, 404);
      return 'meubles=200 index, parakou=200 index, combo=200 index, thin=200 noindex, bad=404';
    });

    // 8. robots.txt
    await check('8. robots.txt (moteurs de recherche & IA autorisés, entraînement bloqué)', async () => {
      const res = await fetch(`${base}/robots.txt`);
      assert.strictEqual(res.status, 200);
      const txt = await res.text();
      for (const bot of ['Googlebot', 'Bingbot', 'OAI-SearchBot', 'ChatGPT-User', 'Claude-SearchBot', 'Claude-User', 'PerplexityBot', 'Perplexity-User', 'GPTBot', 'ClaudeBot']) {
        assert(txt.includes(`User-agent: ${bot}`), `Manque directive pour ${bot}`);
      }
      assert(/User-agent: GPTBot\nDisallow: \//.test(txt));
      assert(/User-agent: ClaudeBot\nDisallow: \//.test(txt));
      assert(txt.includes('Sitemap: https://marche.benin-connect.com/sitemap.xml'));
      return 'Tous les robots demandés configurés correctement';
    });

    // 9. Lifecycle HTTP codes (410 gone, 404 missing, 404 unknown route, private query noindex)
    await check('9. Codes HTTP cycle de vie & protection routes privées', async () => {
      const r410 = await fetch(`${base}/?product=${INACTIVE_PRODUCT_ID}`);
      assert.strictEqual(r410.status, 410, `Attendu 410 pour inactif, reçu ${r410.status}`);
      assert((await r410.text()).includes('noindex, nofollow'));

      const r404 = await fetch(`${base}/?product=${MISSING_UUID}`);
      assert.strictEqual(r404.status, 404);

      const rBadId = await fetch(`${base}/?product=pas-un-uuid`);
      assert.strictEqual(rBadId.status, 404);

      const rRoute = await fetch(`${base}/route-inexistante-123`);
      assert.strictEqual(rRoute.status, 404);

      const rRef = await fetch(`${base}/?ref=ABC123`);
      assert.strictEqual(rRef.status, 200);
      assert((await rRef.text()).includes('noindex, nofollow'));
      assert.strictEqual(rRef.headers.get('cache-control'), 'no-store');

      const rPart = await fetch(`${base}/partials/app-modals.html`);
      assert.strictEqual(rPart.status, 200);
      assert((rPart.headers.get('x-robots-tag') || '').includes('noindex'));
      const partHtml = await rPart.text();
      assert(partHtml.includes('id="auth-modal"') && partHtml.includes('id="vendor-modal"') && partHtml.includes('id="chat-modal"') && partHtml.includes('id="payment-modal"'));
      return 'inactif=410, inexistant=404, invalide=404, route=404, ?ref=noindex+no-store, /partials/app-modals.html=200 noindex';
    });

    // 10. Cache verification
    await check('10. Efficacité du cache Supabase (/healthz)', async () => {
      const before = await (await fetch(`${base}/healthz`)).json();
      await fetch(`${base}/?product=${TARGET_PRODUCT_ID}`);
      await fetch(`${base}/sitemap-products.xml`);
      const after = await (await fetch(`${base}/healthz`)).json();
      assert.strictEqual(after.cache.supabaseRequests, before.cache.supabaseRequests, 'Ne devrait faire aucune nouvelle requête Supabase');
      assert(after.cache.cacheHits > before.cache.cacheHits);
      return `reqSupabase=${after.cache.supabaseRequests}, cacheHits=${after.cache.cacheHits}, images=${after.cache.cachedImages} (${after.cache.cachedImageMB} Mo)`;
    });
  } finally {
    server.close();
  }

  const failed = results.filter((r) => !r.ok);
  console.log(`\nRÉSUMÉ: ${results.length - failed.length}/${results.length} tests réussis`);
  if (failed.length > 0) process.exit(1);
}

run().catch((e) => {
  console.error(e);
  process.exit(1);
});
