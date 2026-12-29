'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');

const {
  SITE_URL,
  SITE_NAME,
  SITE_SHORT_NAME,
  DEFAULT_OG_IMAGE,
  DEFAULT_OG_SVG,
  MIN_CATEGORY_PRODUCTS,
  MIN_CITY_PRODUCTS,
  MIN_COMBO_PRODUCTS,
  SITEMAP_PAGE_SIZE,
  isValidUUID,
  isProductPubliclyActive,
  formatIsoDate,
  slugify,
  safeJsonForScript,
  buildProductCanonicalUrl,
  buildProductImageUrl,
  extractProductIdFromSlugParam,
  buildProductAltText,
  buildProductSeoTitle,
  buildProductMetaDescription,
  buildProductJsonLd,
  buildSeoHeadTags,
  buildProductSsrHtml,
  buildProductCardLinkHtml,
  buildHomepageJsonLd,
  buildNavDirectoryHtml,
  buildHubSsrHtml,
  buildCollectionSsrHtml,
  buildCollectionJsonLd,
  buildNotFoundHtml,
  buildRobotsTxt,
  buildSitemapIndexXml,
  buildUrlsetXml
} = require('./lib/seo-core');

const {
  getCacheStats,
  getSeoTaxonomy,
  getProductById,
  resolveProductByShortId,
  getPublicSeller,
  getProductReviewStats,
  getProductImage
} = require('./lib/supabase-seo');

const PORT = parseInt(process.env.PORT || '3000', 10) || 3000;
const ROOT_DIR = __dirname;
const INDEX_HTML_PATH = path.join(ROOT_DIR, 'index.html');
const INDEX_TEMPLATE = fs.readFileSync(INDEX_HTML_PATH, 'utf8');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.svg': 'image/svg+xml; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon'
};

const STATIC_WHITELIST = new Set(['/sw.js', '/favicon.ico', '/manifest.json']);

function sendResponse(req, res, statusCode, headers, body) {
  const finalHeaders = {
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'strict-origin-when-cross-origin',
    ...headers
  };
  if (body !== undefined && body !== null && !finalHeaders['Content-Length']) {
    finalHeaders['Content-Length'] = Buffer.isBuffer(body) ? body.length : Buffer.byteLength(String(body), 'utf8');
  }
  res.writeHead(statusCode, finalHeaders);
  if (req.method === 'HEAD' || body === undefined || body === null) {
    res.end();
  } else {
    res.end(body);
  }
}

function renderTemplate({ headTags, productSlot = '', catalogSlot = null, directorySlot = '', initialProductId = null, hideDefaultBanner = false }) {
  let html = INDEX_TEMPLATE;

  const headStart = '<!-- SEO_HEAD_START -->';
  const headEnd = '<!-- SEO_HEAD_END -->';
  const h1Idx = html.indexOf(headStart);
  const h2Idx = html.indexOf(headEnd);
  if (h1Idx !== -1 && h2Idx !== -1 && h2Idx > h1Idx) {
    html = html.slice(0, h1Idx) + headStart + '\n' + headTags + '\n  ' + html.slice(h2Idx);
  }

  const slotStart = '<!-- SEO_PRODUCT_SLOT_START -->';
  const slotEnd = '<!-- SEO_PRODUCT_SLOT_END -->';
  const s1 = html.indexOf(slotStart);
  const s2 = html.indexOf(slotEnd);
  if (s1 !== -1 && s2 !== -1 && s2 > s1) {
    html = html.slice(0, s1) + slotStart + '\n' + productSlot + '\n    ' + html.slice(s2);
  }

  if (catalogSlot !== null) {
    const cStart = '<!-- SEO_CATALOG_SLOT_START -->';
    const cEnd = '<!-- SEO_CATALOG_SLOT_END -->';
    const c1 = html.indexOf(cStart);
    const c2 = html.indexOf(cEnd);
    if (c1 !== -1 && c2 !== -1 && c2 > c1) {
      html = html.slice(0, c1) + cStart + '\n' + catalogSlot + '\n        ' + html.slice(c2);
    }
  }

  const dStart = '<!-- SEO_DIRECTORY_SLOT_START -->';
  const dEnd = '<!-- SEO_DIRECTORY_SLOT_END -->';
  const d1 = html.indexOf(dStart);
  const d2 = html.indexOf(dEnd);
  if (d1 !== -1 && d2 !== -1 && d2 > d1) {
    html = html.slice(0, d1) + dStart + '\n' + directorySlot + '\n    ' + html.slice(d2);
  }

  if (initialProductId) {
    const initMarker = '<!-- SEO_INIT_DATA -->';
    html = html.replace(
      initMarker,
      `<script>window.__SEO_INITIAL_PRODUCT_ID__ = ${safeJsonForScript(String(initialProductId))};</script>`
    );
  }

  if (hideDefaultBanner) {
    html = html.replace('class="banner-wrap"', 'class="banner-wrap" data-seo-secondary="1"');
    html = html.replace('<section id="catalogue">', '<section id="catalogue" data-seo-secondary="1">');
  }

  return html;
}

function getLatestIso(products) {
  let latest = '';
  for (const p of products) {
    const t = formatIsoDate(p.updated_at || p.created_at) || '';
    if (t > latest) latest = t;
  }
  return latest || new Date().toISOString();
}

async function handleProductPage(req, res, productId, { requestedPath = '/' } = {}) {
  const result = await getProductById(productId);
  const taxonomy = await getSeoTaxonomy().catch(() => ({
    products: [],
    categoryMap: new Map(),
    eligibleCategories: [],
    eligibleCities: [],
    eligibleCombos: []
  }));

  if (result.status === 'invalid' || result.status === 'not_found') {
    const headTags = buildSeoHeadTags({
      title: `Annonce introuvable | ${SITE_SHORT_NAME}`,
      description: "Cette annonce n'est plus disponible sur Marché d'Aujourd'hui.",
      canonicalUrl: null,
      robots: 'noindex, nofollow'
    });
    const html = renderTemplate({
      headTags,
      productSlot: buildNotFoundHtml({
        status: 404,
        title: 'Annonce introuvable',
        message: "Cette annonce n'existe pas ou a été supprimée.",
        eligibleCategories: taxonomy.eligibleCategories,
        eligibleCities: taxonomy.eligibleCities
      }),
      directorySlot: '',
      hideDefaultBanner: true
    });
    return sendResponse(req, res, 404, {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'public, max-age=60, s-maxage=120'
    }, html);
  }

  if (result.status === 'gone') {
    const p = result.product;
    const headTags = buildSeoHeadTags({
      title: `${p && p.name ? p.name + ' — ' : ''}Annonce retirée | ${SITE_SHORT_NAME}`,
      description: "Cette annonce n'est plus active sur Marché d'Aujourd'hui. Découvrez les annonces actives similaires.",
      canonicalUrl: null,
      robots: 'noindex, nofollow'
    });
    const html = renderTemplate({
      headTags,
      productSlot: buildNotFoundHtml({
        status: 410,
        title: 'Annonce retirée ou expirée',
        message: p && p.name
          ? `L'annonce « ${p.name} » n'est plus disponible sur Marché d'Aujourd'hui.`
          : "Cette annonce n'est plus disponible sur Marché d'Aujourd'hui.",
        eligibleCategories: taxonomy.eligibleCategories,
        eligibleCities: taxonomy.eligibleCities
      }),
      directorySlot: '',
      hideDefaultBanner: true
    });
    return sendResponse(req, res, 410, {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'public, max-age=60, s-maxage=180'
    }, html);
  }

  const product = result.product;
  const category = product.category_id ? taxonomy.categoryMap.get(product.category_id) : null;
  const [seller, reviewStats] = await Promise.all([
    getPublicSeller(product.vendor_id),
    getProductReviewStats(product.id)
  ]);

  const canonicalUrl = buildProductCanonicalUrl(product.id);
  const version = product.updated_at || product.created_at || '';
  const primaryImageUrl = buildProductImageUrl(product.id, 0, version);
  const imageUrls = [primaryImageUrl];

  const title = buildProductSeoTitle(product);
  const description = buildProductMetaDescription(product, category, seller);
  const altText = buildProductAltText(product, category);
  const jsonLd = buildProductJsonLd(product, category, seller, reviewStats, imageUrls);

  const headTags = buildSeoHeadTags({
    title,
    description,
    canonicalUrl,
    ogType: 'product',
    ogImage: primaryImageUrl,
    ogImageAlt: altText,
    priceAmount: Number(product.price) > 0 ? Number(product.price) : null,
    jsonLd
  });

  const related = taxonomy.products
    .filter((p) => p.id !== product.id && (p.category_id === product.category_id || (product.city && slugify(p.city) === slugify(product.city))))
    .slice(0, 6);

  const productSlot = buildProductSsrHtml(product, category, seller, reviewStats, imageUrls, related);
  const directorySlot = buildNavDirectoryHtml(taxonomy.eligibleCategories, taxonomy.eligibleCities, taxonomy.eligibleCombos);

  const html = renderTemplate({
    headTags,
    productSlot,
    catalogSlot: '',
    directorySlot,
    initialProductId: requestedPath.startsWith('/produit/') ? product.id : null,
    hideDefaultBanner: true
  });

  return sendResponse(req, res, 200, {
    'Content-Type': 'text/html; charset=utf-8',
    'Link': `<${canonicalUrl}>; rel="canonical"`,
    'Cache-Control': 'public, max-age=60, s-maxage=300, stale-while-revalidate=600'
  }, html);
}

async function handleHomepage(req, res, urlObj) {
  const hasPrivateQuery = ['ref', 'REF', 'code', 'referral', 'admin', 'vendor', 'messages', 'auth'].some((k) => urlObj.searchParams.has(k));
  let taxonomy;
  try {
    taxonomy = await getSeoTaxonomy();
  } catch (e) {
    taxonomy = { products: [], categoryMap: new Map(), eligibleCategories: [], eligibleCities: [], eligibleCombos: [] };
  }

  const topProducts = taxonomy.products.slice(0, 50);
  const catalogSlot = topProducts.length > 0
    ? topProducts.map((p) => buildProductCardLinkHtml(p, taxonomy.categoryMap)).join('\n')
    : '<p style="padding: 30px; color: #666;">⏳ Chargement des produits...</p>';

  const directorySlot = buildNavDirectoryHtml(taxonomy.eligibleCategories, taxonomy.eligibleCities, taxonomy.eligibleCombos);
  const jsonLd = buildHomepageJsonLd(topProducts, taxonomy.eligibleCategories);
  const homeHeadingSlot = `<section class="seo-home-intro" style="margin:0 0 16px;">
  <h1 style="font-size:22px; font-weight:900; color:#1A6B3C; margin:0 0 4px;">Marché d'Aujourd'hui — La marketplace en direct du Bénin</h1>
  <p style="font-size:13.5px; color:#4b5563; margin:0;">Annonces réelles publiées par des vendeurs locaux à Parakou, Cotonou, Porto-Novo et partout au Bénin.</p>
</section>`;

  const headTags = buildSeoHeadTags({
    title: `${SITE_NAME} | La marketplace en direct du Bénin`,
    description: "Achetez et vendez en direct au Bénin : téléphones, motos, meubles, électroménager, alimentation et plus à Parakou, Cotonou, Porto-Novo et partout au Bénin.",
    canonicalUrl: `${SITE_URL}/`,
    ogType: 'website',
    ogImage: DEFAULT_OG_IMAGE,
    ogImageAlt: SITE_NAME,
    robots: hasPrivateQuery ? 'noindex, nofollow' : 'index, follow, max-image-preview:large, max-snippet:-1',
    keywords: "marketplace bénin, acheter bénin, vendre bénin, parakou, cotonou, porto-novo, marché bénin connect, marché d'aujourd'hui",
    jsonLd
  });

  const html = renderTemplate({
    headTags,
    productSlot: homeHeadingSlot,
    catalogSlot,
    directorySlot
  });

  const canonicalUrl = `${SITE_URL}/`;
  const headers = {
    'Content-Type': 'text/html; charset=utf-8',
    'Cache-Control': hasPrivateQuery ? 'no-store' : 'public, max-age=60, s-maxage=300, stale-while-revalidate=600'
  };
  if (!hasPrivateQuery) {
    headers['Link'] = `<${canonicalUrl}>; rel="canonical"`;
  }
  return sendResponse(req, res, 200, headers, html);
}

async function handleCategoryPage(req, res, catSlugRaw, citySlugRaw = null) {
  const catSlug = decodeURIComponent(String(catSlugRaw || '')).toLowerCase().trim();
  const citySlug = citySlugRaw ? decodeURIComponent(String(citySlugRaw)).toLowerCase().trim() : null;
  const taxonomy = await getSeoTaxonomy();

  const category = taxonomy.categories.find((c) => String(c.slug || '').toLowerCase() === catSlug);
  if (!category) {
    const headTags = buildSeoHeadTags({
      title: `Catégorie introuvable | ${SITE_SHORT_NAME}`,
      description: 'Cette catégorie n’existe pas sur Marché d’Aujourd’hui.',
      canonicalUrl: null,
      robots: 'noindex, nofollow'
    });
    const html = renderTemplate({
      headTags,
      productSlot: buildNotFoundHtml({
        status: 404,
        title: 'Catégorie introuvable',
        message: 'La catégorie demandée est introuvable. Explorez nos catégories actives ci-dessous.',
        eligibleCategories: taxonomy.eligibleCategories,
        eligibleCities: taxonomy.eligibleCities
      }),
      hideDefaultBanner: true
    });
    return sendResponse(req, res, 404, { 'Content-Type': 'text/html; charset=utf-8' }, html);
  }

  let matching = taxonomy.products.filter((p) => p.category_id === category.id);
  let cityInfo = null;
  if (citySlug) {
    cityInfo = taxonomy.cityCounts.get(citySlug) || null;
    matching = matching.filter((p) => slugify(p.city) === citySlug);
    if (!cityInfo || matching.length === 0) {
      const headTags = buildSeoHeadTags({
        title: `${category.name} à ${citySlug} — Aucune annonce | ${SITE_SHORT_NAME}`,
        description: `Aucune annonce active de ${category.name} dans cette ville pour le moment.`,
        canonicalUrl: null,
        robots: 'noindex, follow'
      });
      const html = renderTemplate({
        headTags,
        productSlot: buildNotFoundHtml({
          status: 404,
          title: `${category.name} — aucune annonce trouvée dans cette ville`,
          message: 'Explorez toutes les annonces actives de cette catégorie au Bénin.',
          eligibleCategories: taxonomy.eligibleCategories,
          eligibleCities: taxonomy.eligibleCities
        }),
        hideDefaultBanner: true
      });
      return sendResponse(req, res, 404, { 'Content-Type': 'text/html; charset=utf-8' }, html);
    }
  }

  const threshold = citySlug ? MIN_COMBO_PRODUCTS : MIN_CATEGORY_PRODUCTS;
  const isIndexable = matching.length >= threshold;
  const pathUrl = citySlug
    ? `/categorie/${encodeURIComponent(category.slug)}/${encodeURIComponent(citySlug)}`
    : `/categorie/${encodeURIComponent(category.slug)}`;
  const canonicalUrl = `${SITE_URL}${pathUrl}`;

  const heading = cityInfo
    ? `${category.name} à vendre à ${cityInfo.name}`
    : `${category.name} à vendre au Bénin`;
  const intro = cityInfo
    ? `Découvrez les annonces disponibles dans la catégorie ${category.name} à ${cityInfo.name}, Bénin, publiées directement par des vendeurs locaux.`
    : `Parcourez les annonces disponibles dans la catégorie ${category.name} au Bénin sur ${SITE_SHORT_NAME}.`;
  const title = `${heading} | ${SITE_SHORT_NAME}`;

  const breadcrumbs = [
    { name: 'Accueil', path: '/', url: `${SITE_URL}/` },
    { name: category.name, path: `/categorie/${encodeURIComponent(category.slug)}`, url: `${SITE_URL}/categorie/${encodeURIComponent(category.slug)}` }
  ];
  if (cityInfo) {
    breadcrumbs.push({ name: cityInfo.name, path: pathUrl, url: canonicalUrl });
  }

  const siblingLinks = [];
  if (!cityInfo) {
    taxonomy.eligibleCombos
      .filter((cb) => cb.categoryId === category.id)
      .slice(0, 6)
      .forEach((cb) => {
        siblingLinks.push({
          href: `/categorie/${encodeURIComponent(cb.categorySlug)}/${encodeURIComponent(cb.citySlug)}`,
          label: `${category.name} à ${cb.cityName}`
        });
      });
  } else {
    siblingLinks.push({ href: `/categorie/${encodeURIComponent(category.slug)}`, label: `Tout ${category.name} au Bénin` });
    siblingLinks.push({ href: `/ville/${encodeURIComponent(cityInfo.slug)}`, label: `Tout à ${cityInfo.name}` });
  }

  const firstImg = matching[0] ? buildProductImageUrl(matching[0].id, 0, matching[0].updated_at || matching[0].created_at || '') : DEFAULT_OG_IMAGE;
  const jsonLd = buildCollectionJsonLd({ name: heading, description: intro, canonicalUrl, breadcrumbs, products: matching });

  const headTags = buildSeoHeadTags({
    title,
    description: intro,
    canonicalUrl,
    ogType: 'website',
    ogImage: firstImg,
    ogImageAlt: heading,
    robots: isIndexable ? 'index, follow, max-image-preview:large' : 'noindex, follow',
    jsonLd
  });

  const productSlot = buildCollectionSsrHtml({
    heading,
    intro,
    canonicalUrl,
    breadcrumbs,
    products: matching,
    categoryMap: taxonomy.categoryMap,
    siblingLinks,
    eligibleCategories: taxonomy.eligibleCategories,
    eligibleCities: taxonomy.eligibleCities
  });

  const html = renderTemplate({ headTags, productSlot, catalogSlot: '', directorySlot: '', hideDefaultBanner: true });
  const headers = {
    'Content-Type': 'text/html; charset=utf-8',
    'Cache-Control': 'public, max-age=60, s-maxage=300, stale-while-revalidate=600'
  };
  if (isIndexable) {
    headers['Link'] = `<${canonicalUrl}>; rel="canonical"`;
  }
  return sendResponse(req, res, 200, headers, html);
}

async function handleCityPage(req, res, citySlugRaw) {
  const citySlug = decodeURIComponent(String(citySlugRaw || '')).toLowerCase().trim();
  const taxonomy = await getSeoTaxonomy();
  const cityInfo = taxonomy.cityCounts.get(citySlug);
  const matching = taxonomy.products.filter((p) => slugify(p.city) === citySlug);

  if (!cityInfo || matching.length === 0) {
    const headTags = buildSeoHeadTags({
      title: `Ville sans annonce active | ${SITE_SHORT_NAME}`,
      description: 'Aucune annonce active dans cette localité pour le moment.',
      canonicalUrl: null,
      robots: 'noindex, follow'
    });
    const html = renderTemplate({
      headTags,
      productSlot: buildNotFoundHtml({
        status: 404,
        title: 'Aucune annonce active dans cette ville',
        message: 'Découvrez les annonces disponibles dans les autres villes du Bénin.',
        eligibleCategories: taxonomy.eligibleCategories,
        eligibleCities: taxonomy.eligibleCities
      }),
      hideDefaultBanner: true
    });
    return sendResponse(req, res, 404, { 'Content-Type': 'text/html; charset=utf-8' }, html);
  }

  const isIndexable = matching.length >= MIN_CITY_PRODUCTS;
  const pathUrl = `/ville/${encodeURIComponent(cityInfo.slug)}`;
  const canonicalUrl = `${SITE_URL}${pathUrl}`;
  const heading = `Acheter et vendre à ${cityInfo.name}, Bénin`;
  const intro = `Retrouvez les annonces disponibles à ${cityInfo.name} au Bénin : vendeurs locaux, prix en FCFA et mise en relation directe.`;
  const title = `${heading} | ${SITE_SHORT_NAME}`;

  const breadcrumbs = [
    { name: 'Accueil', path: '/', url: `${SITE_URL}/` },
    { name: cityInfo.name, path: pathUrl, url: canonicalUrl }
  ];

  const siblingLinks = taxonomy.eligibleCombos
    .filter((cb) => cb.citySlug === cityInfo.slug)
    .slice(0, 10)
    .map((cb) => ({
      href: `/categorie/${encodeURIComponent(cb.categorySlug)}/${encodeURIComponent(cb.citySlug)}`,
      label: `${cb.categoryName} à ${cityInfo.name}`
    }));

  const firstImg = matching[0] ? buildProductImageUrl(matching[0].id, 0, matching[0].updated_at || matching[0].created_at || '') : DEFAULT_OG_IMAGE;
  const jsonLd = buildCollectionJsonLd({ name: heading, description: intro, canonicalUrl, breadcrumbs, products: matching });

  const headTags = buildSeoHeadTags({
    title,
    description: intro,
    canonicalUrl,
    ogType: 'website',
    ogImage: firstImg,
    ogImageAlt: heading,
    robots: isIndexable ? 'index, follow, max-image-preview:large' : 'noindex, follow',
    jsonLd
  });

  const productSlot = buildCollectionSsrHtml({
    heading,
    intro,
    canonicalUrl,
    breadcrumbs,
    products: matching,
    categoryMap: taxonomy.categoryMap,
    siblingLinks,
    eligibleCategories: taxonomy.eligibleCategories,
    eligibleCities: taxonomy.eligibleCities
  });

  const html = renderTemplate({ headTags, productSlot, catalogSlot: '', directorySlot: '', hideDefaultBanner: true });
  const headers = {
    'Content-Type': 'text/html; charset=utf-8',
    'Cache-Control': 'public, max-age=60, s-maxage=300, stale-while-revalidate=600'
  };
  if (isIndexable) {
    headers['Link'] = `<${canonicalUrl}>; rel="canonical"`;
  }
  return sendResponse(req, res, 200, headers, html);
}

async function handleCategoriesHubPage(req, res) {
  const taxonomy = await getSeoTaxonomy();
  const canonicalUrl = `${SITE_URL}/categories`;
  const heading = "Toutes les catégories — Marché d'Aujourd'hui";
  const intro = "Parcourez toutes les catégories de produits disponibles au Bénin sur Marché d'Aujourd'hui : téléphones, meubles, cuisine, boissons, mode, santé, sport et plus.";
  const breadcrumbs = [
    { name: 'Accueil', path: '/', url: `${SITE_URL}/` },
    { name: 'Catégories', path: '/categories', url: canonicalUrl }
  ];
  const links = taxonomy.eligibleCategories.map((c) => ({
    href: `/categorie/${encodeURIComponent(c.slug)}`,
    label: `${c.emoji ? `${c.emoji} ` : ''}${c.name}`
  }));
  const jsonLd = [
    {
      '@context': 'https://schema.org',
      '@type': 'BreadcrumbList',
      itemListElement: breadcrumbs.map((b, idx) => ({ '@type': 'ListItem', position: idx + 1, name: b.name, item: b.url }))
    },
    {
      '@context': 'https://schema.org',
      '@type': 'CollectionPage',
      name: heading,
      description: intro,
      url: canonicalUrl,
      inLanguage: 'fr-BJ',
      mainEntity: {
        '@type': 'ItemList',
        numberOfItems: links.length,
        itemListElement: links.map((l, idx) => ({ '@type': 'ListItem', position: idx + 1, url: `${SITE_URL}${l.href}`, name: l.label }))
      }
    }
  ];
  const headTags = buildSeoHeadTags({
    title: `${heading} | ${SITE_SHORT_NAME}`,
    description: intro,
    canonicalUrl,
    ogType: 'website',
    ogImage: DEFAULT_OG_IMAGE,
    ogImageAlt: heading,
    robots: links.length > 0 ? 'index, follow, max-image-preview:large' : 'noindex, follow',
    jsonLd
  });
  const productSlot = buildHubSsrHtml({
    heading,
    intro,
    breadcrumbs,
    links,
    emptyMessage: 'Aucune catégorie active pour le moment.'
  });
  const html = renderTemplate({ headTags, productSlot, catalogSlot: '', directorySlot: '', hideDefaultBanner: true });
  return sendResponse(req, res, 200, {
    'Content-Type': 'text/html; charset=utf-8',
    'Link': `<${canonicalUrl}>; rel="canonical"`,
    'Cache-Control': 'public, max-age=60, s-maxage=300, stale-while-revalidate=600'
  }, html);
}

async function handleCitiesHubPage(req, res) {
  const taxonomy = await getSeoTaxonomy();
  const canonicalUrl = `${SITE_URL}/villes`;
  const heading = "Toutes les villes au Bénin — Marché d'Aujourd'hui";
  const intro = "Découvrez les localités du Bénin où les vendeurs publient des annonces actives en direct sur Marché d'Aujourd'hui.";
  const breadcrumbs = [
    { name: 'Accueil', path: '/', url: `${SITE_URL}/` },
    { name: 'Villes', path: '/villes', url: canonicalUrl }
  ];
  const links = taxonomy.eligibleCities.map((c) => ({
    href: `/ville/${encodeURIComponent(c.slug)}`,
    label: `📍 ${c.name}`
  }));
  const jsonLd = [
    {
      '@context': 'https://schema.org',
      '@type': 'BreadcrumbList',
      itemListElement: breadcrumbs.map((b, idx) => ({ '@type': 'ListItem', position: idx + 1, name: b.name, item: b.url }))
    },
    {
      '@context': 'https://schema.org',
      '@type': 'CollectionPage',
      name: heading,
      description: intro,
      url: canonicalUrl,
      inLanguage: 'fr-BJ',
      mainEntity: {
        '@type': 'ItemList',
        numberOfItems: links.length,
        itemListElement: links.map((l, idx) => ({ '@type': 'ListItem', position: idx + 1, url: `${SITE_URL}${l.href}`, name: l.label }))
      }
    }
  ];
  const headTags = buildSeoHeadTags({
    title: `${heading} | ${SITE_SHORT_NAME}`,
    description: intro,
    canonicalUrl,
    ogType: 'website',
    ogImage: DEFAULT_OG_IMAGE,
    ogImageAlt: heading,
    robots: links.length > 0 ? 'index, follow, max-image-preview:large' : 'noindex, follow',
    jsonLd
  });
  const productSlot = buildHubSsrHtml({
    heading,
    intro,
    breadcrumbs,
    links,
    emptyMessage: 'Aucune ville active pour le moment.'
  });
  const html = renderTemplate({ headTags, productSlot, catalogSlot: '', directorySlot: '', hideDefaultBanner: true });
  return sendResponse(req, res, 200, {
    'Content-Type': 'text/html; charset=utf-8',
    'Link': `<${canonicalUrl}>; rel="canonical"`,
    'Cache-Control': 'public, max-age=60, s-maxage=300, stale-while-revalidate=600'
  }, html);
}

async function handleSitemapIndex(req, res) {
  const taxonomy = await getSeoTaxonomy();
  const latestMod = getLatestIso(taxonomy.products);
  const productPages = Math.max(1, Math.ceil(taxonomy.products.length / SITEMAP_PAGE_SIZE));

  const sitemaps = [
    { loc: `${SITE_URL}/sitemap-pages.xml`, lastmod: latestMod }
  ];
  if (taxonomy.eligibleCategories.length > 0 || taxonomy.eligibleCities.length > 0 || taxonomy.eligibleCombos.length > 0) {
    sitemaps.push({ loc: `${SITE_URL}/sitemap-categories.xml`, lastmod: latestMod });
  }
  if (productPages === 1) {
    sitemaps.push({ loc: `${SITE_URL}/sitemap-products.xml`, lastmod: latestMod });
  } else {
    for (let i = 1; i <= productPages; i += 1) {
      sitemaps.push({ loc: `${SITE_URL}/sitemap-products-${i}.xml`, lastmod: latestMod });
    }
  }

  const xml = buildSitemapIndexXml(sitemaps);
  return sendResponse(req, res, 200, {
    'Content-Type': 'application/xml; charset=utf-8',
    'Cache-Control': 'public, max-age=300, s-maxage=600, stale-while-revalidate=600'
  }, xml);
}

async function handleSitemapPages(req, res) {
  const taxonomy = await getSeoTaxonomy();
  const latestMod = getLatestIso(taxonomy.products);
  const urls = [
    { loc: `${SITE_URL}/`, lastmod: latestMod, changefreq: 'hourly', priority: '1.0' }
  ];
  if (taxonomy.eligibleCategories.length > 0) {
    urls.push({ loc: `${SITE_URL}/categories`, lastmod: latestMod, changefreq: 'daily', priority: '0.8' });
  }
  if (taxonomy.eligibleCities.length > 0) {
    urls.push({ loc: `${SITE_URL}/villes`, lastmod: latestMod, changefreq: 'daily', priority: '0.8' });
  }
  const xml = buildUrlsetXml(urls);
  return sendResponse(req, res, 200, {
    'Content-Type': 'application/xml; charset=utf-8',
    'Cache-Control': 'public, max-age=300, s-maxage=600'
  }, xml);
}

async function handleSitemapCategories(req, res) {
  const taxonomy = await getSeoTaxonomy();
  const urls = [];

  for (const cat of taxonomy.eligibleCategories) {
    const slug = String(cat && cat.slug ? cat.slug : '').trim();
    if (!slug) continue;
    urls.push({
      loc: `${SITE_URL}/categorie/${encodeURIComponent(slug)}`,
      lastmod: formatIsoDate(cat.lastmod) || undefined,
      changefreq: 'daily',
      priority: '0.8'
    });
  }
  for (const city of taxonomy.eligibleCities) {
    const slug = String(city && city.slug ? city.slug : '').trim();
    if (!slug) continue;
    urls.push({
      loc: `${SITE_URL}/ville/${encodeURIComponent(slug)}`,
      lastmod: formatIsoDate(city.lastmod) || undefined,
      changefreq: 'daily',
      priority: '0.8'
    });
  }
  for (const combo of taxonomy.eligibleCombos) {
    const catSlug = String(combo && combo.categorySlug ? combo.categorySlug : '').trim();
    const citySlug = String(combo && combo.citySlug ? combo.citySlug : '').trim();
    if (!catSlug || !citySlug) continue;
    urls.push({
      loc: `${SITE_URL}/categorie/${encodeURIComponent(catSlug)}/${encodeURIComponent(citySlug)}`,
      lastmod: formatIsoDate(combo.lastmod) || undefined,
      changefreq: 'daily',
      priority: '0.7'
    });
  }

  const xml = buildUrlsetXml(urls);
  return sendResponse(req, res, 200, {
    'Content-Type': 'application/xml; charset=utf-8',
    'Cache-Control': 'public, max-age=300, s-maxage=600'
  }, xml);
}

async function handleSitemapProducts(req, res, pageNum = 1) {
  const taxonomy = await getSeoTaxonomy();
  const nowMs = Date.now();
  const validProducts = taxonomy.products.filter((p) => p && isValidUUID(String(p.id || '')) && isProductPubliclyActive(p, nowMs));
  const totalPages = Math.max(1, Math.ceil(validProducts.length / SITEMAP_PAGE_SIZE));
  if (pageNum < 1 || pageNum > totalPages) {
    return sendResponse(req, res, 404, { 'Content-Type': 'text/plain; charset=utf-8' }, 'Not Found');
  }
  const start = (pageNum - 1) * SITEMAP_PAGE_SIZE;
  const slice = validProducts.slice(start, start + SITEMAP_PAGE_SIZE);

  const urls = slice.map((p) => {
    const version = p.updated_at || p.created_at || '';
    return {
      loc: buildProductCanonicalUrl(p.id),
      lastmod: formatIsoDate(version) || undefined,
      changefreq: 'weekly',
      priority: '0.9',
      images: [
        {
          loc: buildProductImageUrl(p.id, 0, version)
        }
      ]
    };
  });

  const xml = buildUrlsetXml(urls, { withImages: true });
  return sendResponse(req, res, 200, {
    'Content-Type': 'application/xml; charset=utf-8',
    'Cache-Control': 'public, max-age=300, s-maxage=600, stale-while-revalidate=600'
  }, xml);
}

async function handleProductImage(req, res, productId, indexStr) {
  const img = await getProductImage(productId, indexStr);
  if (!img || img.kind === 'missing') {
    return sendResponse(req, res, 404, {
      'Content-Type': 'text/plain; charset=utf-8',
      'Cache-Control': 'public, max-age=300'
    }, 'Image Not Found');
  }
  if (img.kind === 'redirect') {
    return sendResponse(req, res, 302, {
      Location: img.url,
      'Cache-Control': 'public, max-age=3600, s-maxage=86400'
    });
  }
  const ifNoneMatch = req.headers['if-none-match'];
  if (ifNoneMatch && img.etag && ifNoneMatch === img.etag) {
    return sendResponse(req, res, 304, {
      ETag: img.etag,
      'Cache-Control': 'public, max-age=86400, s-maxage=604800, stale-while-revalidate=86400'
    });
  }
  return sendResponse(req, res, 200, {
    'Content-Type': img.contentType,
    ETag: img.etag,
    'Cache-Control': 'public, max-age=86400, s-maxage=604800, stale-while-revalidate=86400'
  }, img.buffer);
}

async function handleStaticFile(req, res, pathname) {
  const filePath = path.join(ROOT_DIR, path.basename(pathname));
  if (!filePath.startsWith(ROOT_DIR)) {
    return sendResponse(req, res, 403, { 'Content-Type': 'text/plain; charset=utf-8' }, 'Forbidden');
  }
  try {
    const data = fs.readFileSync(filePath);
    const ext = path.extname(filePath).toLowerCase();
    return sendResponse(req, res, 200, {
      'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
      'Cache-Control': pathname === '/sw.js' ? 'no-cache' : 'public, max-age=3600, s-maxage=86400'
    }, data);
  } catch (e) {
    return sendResponse(req, res, 404, { 'Content-Type': 'text/plain; charset=utf-8' }, 'Not Found');
  }
}

const server = http.createServer(async (req, res) => {
  try {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      return sendResponse(req, res, 405, { 'Content-Type': 'text/plain; charset=utf-8', Allow: 'GET, HEAD' }, 'Method Not Allowed');
    }

    const host = req.headers.host || 'localhost';
    const urlObj = new URL(req.url || '/', `http://${host}`);
    const pathname = urlObj.pathname.replace(/\/{2,}/g, '/');

    if (pathname === '/healthz') {
      return sendResponse(req, res, 200, {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store'
      }, JSON.stringify({ status: 'ok', site: SITE_URL, cache: getCacheStats() }));
    }

    if (pathname === '/robots.txt') {
      return sendResponse(req, res, 200, {
        'Content-Type': 'text/plain; charset=utf-8',
        'Cache-Control': 'public, max-age=300, s-maxage=600'
      }, buildRobotsTxt());
    }

    if (pathname === '/img/og-default.svg') {
      return sendResponse(req, res, 200, {
        'Content-Type': 'image/svg+xml; charset=utf-8',
        'Cache-Control': 'public, max-age=86400, s-maxage=604800'
      }, DEFAULT_OG_SVG);
    }

    if (pathname === '/sitemap.xml') return await handleSitemapIndex(req, res);
    if (pathname === '/sitemap-pages.xml') return await handleSitemapPages(req, res);
    if (pathname === '/sitemap-categories.xml') return await handleSitemapCategories(req, res);
    if (pathname === '/sitemap-products.xml') return await handleSitemapProducts(req, res, 1);

    const smPageMatch = pathname.match(/^\/sitemap-products-(\d+)\.xml$/);
    if (smPageMatch) return await handleSitemapProducts(req, res, parseInt(smPageMatch[1], 10));

    const imgMatch = pathname.match(/^\/img\/product\/([^/]+)\/(\d+)(?:\.(?:jpg|jpeg|png|webp))?$/i);
    if (imgMatch) {
      return await handleProductImage(req, res, decodeURIComponent(imgMatch[1]), imgMatch[2]);
    }

    if (pathname === '/partials/app-modals.html') {
      try {
        const modalHtml = fs.readFileSync(path.join(ROOT_DIR, 'partials', 'app-modals.html'));
        return sendResponse(req, res, 200, {
          'Content-Type': 'text/html; charset=utf-8',
          'X-Robots-Tag': 'noindex, nofollow, noarchive',
          'Cache-Control': 'private, max-age=3600'
        }, modalHtml);
      } catch (e) {
        return sendResponse(req, res, 404, { 'Content-Type': 'text/plain; charset=utf-8' }, 'Not Found');
      }
    }

    if (STATIC_WHITELIST.has(pathname)) {
      return await handleStaticFile(req, res, pathname);
    }

    // URL historique principale : /?product=<uuid>
    const productParam = urlObj.searchParams.get('product');
    if ((pathname === '/' || pathname === '/index.html') && productParam) {
      return await handleProductPage(req, res, productParam, { requestedPath: pathname });
    }

    // URL SEO descriptive : /produit/<slug>-<shortId|uuid>
    const prodSlugMatch = pathname.match(/^\/produit\/([^/]+)\/?$/i);
    if (prodSlugMatch) {
      const parsed = extractProductIdFromSlugParam(prodSlugMatch[1]);
      if (parsed.type === 'uuid') {
        return await handleProductPage(req, res, parsed.value, { requestedPath: pathname });
      }
      if (parsed.type === 'short') {
        const resolvedUuid = await resolveProductByShortId(parsed.value);
        if (resolvedUuid) {
          return await handleProductPage(req, res, resolvedUuid, { requestedPath: pathname });
        }
      }
      return await handleProductPage(req, res, 'invalid', { requestedPath: pathname });
    }

    // Pages hub publiques : /categories et /villes
    if (pathname === '/categories' || pathname === '/categories/') {
      return await handleCategoriesHubPage(req, res);
    }
    if (pathname === '/villes' || pathname === '/villes/') {
      return await handleCitiesHubPage(req, res);
    }

    // Pages catégories et localités : /categorie/:slug/:citySlug? et /ville/:citySlug
    const catCityMatch = pathname.match(/^\/categorie\/([^/]+)\/([^/]+)\/?$/i);
    if (catCityMatch) {
      return await handleCategoryPage(req, res, catCityMatch[1], catCityMatch[2]);
    }
    const catMatch = pathname.match(/^\/categorie\/([^/]+)\/?$/i);
    if (catMatch) {
      return await handleCategoryPage(req, res, catMatch[1], null);
    }
    const cityMatch = pathname.match(/^\/ville\/([^/]+)\/?$/i);
    if (cityMatch) {
      return await handleCityPage(req, res, cityMatch[1]);
    }

    if (pathname === '/' || pathname === '/index.html') {
      return await handleHomepage(req, res, urlObj);
    }

    // Vraie erreur HTTP 404 pour toute route inconnue (pas de soft-404)
    const headTags = buildSeoHeadTags({
      title: `Page introuvable (404) | ${SITE_SHORT_NAME}`,
      description: 'Cette page est introuvable sur Marché d’Aujourd’hui.',
      canonicalUrl: null,
      robots: 'noindex, nofollow'
    });
    const html = renderTemplate({
      headTags,
      productSlot: buildNotFoundHtml({
        status: 404,
        title: 'Page introuvable (404)',
        message: "La page que vous demandez n'existe pas sur Marché d'Aujourd'hui."
      }),
      hideDefaultBanner: true
    });
    return sendResponse(req, res, 404, { 'Content-Type': 'text/html; charset=utf-8' }, html);
  } catch (err) {
    console.error('[SEO Server Error]', req.url, err && err.message ? err.message : err);
    return sendResponse(req, res, 500, { 'Content-Type': 'text/plain; charset=utf-8' }, 'Internal Server Error');
  }
});

if (require.main === module) {
  server.listen(PORT, '0.0.0.0', () => {
    console.log(`[marche-landing-seo] Listening on http://0.0.0.0:${PORT} (${SITE_URL})`);
  });
}

module.exports = server;
