'use strict';

const crypto = require('crypto');

const SITE_URL = (process.env.SITE_URL || 'https://marche.benin-connect.com').replace(/\/+$/, '');
const SITE_NAME = "Marché d'Aujourd'hui — Bénin Connect";
const SITE_SHORT_NAME = "Marché d'Aujourd'hui";
const DEFAULT_COUNTRY_CODE = 'BJ';
const DEFAULT_COUNTRY_NAME = 'Bénin';
const DEFAULT_CURRENCY = 'XOF';
const DEFAULT_OG_IMAGE = `${SITE_URL}/img/og-default.svg`;

const MIN_CATEGORY_PRODUCTS = Math.max(1, parseInt(process.env.SEO_MIN_CATEGORY_PRODUCTS || '2', 10) || 2);
const MIN_CITY_PRODUCTS = Math.max(1, parseInt(process.env.SEO_MIN_CITY_PRODUCTS || '3', 10) || 3);
const MIN_COMBO_PRODUCTS = Math.max(1, parseInt(process.env.SEO_MIN_COMBO_PRODUCTS || '2', 10) || 2);
const SITEMAP_PAGE_SIZE = Math.min(50000, Math.max(100, parseInt(process.env.SITEMAP_PAGE_SIZE || '5000', 10) || 5000));

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const UUID_LOOSE_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SHORT_ID_REGEX = /^[0-9a-f]{8}$/i;

function isValidUUID(val) {
  if (typeof val !== 'string') return false;
  const trimmed = val.trim();
  return UUID_REGEX.test(trimmed) || UUID_LOOSE_REGEX.test(trimmed);
}

function escapeHtml(value) {
  return String(value == null ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function escapeXml(value) {
  return String(value == null ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function safeJsonForScript(obj) {
  return JSON.stringify(obj)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

function slugify(text) {
  return String(text || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 70);
}

function truncateText(text, maxLen = 155) {
  const clean = String(text || '').replace(/\s+/g, ' ').trim();
  if (!clean) return '';
  if (clean.length <= maxLen) return clean;
  const sliced = clean.slice(0, maxLen - 1);
  const lastSpace = sliced.lastIndexOf(' ');
  return (lastSpace > maxLen * 0.6 ? sliced.slice(0, lastSpace) : sliced).trim() + '…';
}

function formatPriceFCFA(price) {
  const num = Number(price);
  if (!Number.isFinite(num) || num < 0) return '';
  return Math.round(num).toString().replace(/\B(?=(\d{3})+(?!\d))/g, '\u00a0') + ' FCFA';
}

function formatIsoDate(dateStr) {
  if (!dateStr) return null;
  const ms = Date.parse(dateStr);
  if (!Number.isFinite(ms)) return null;
  return new Date(ms).toISOString();
}

function buildProductCanonicalUrl(productId) {
  return `${SITE_URL}/?product=${encodeURIComponent(String(productId || '').trim())}`;
}

function buildProductSlugPath(product) {
  const nameSlug = slugify(product && product.name) || 'produit';
  const citySlug = slugify(product && product.city);
  const shortId = String((product && product.id) || '').slice(0, 8).toLowerCase();
  const parts = [nameSlug];
  if (citySlug && !nameSlug.includes(citySlug)) parts.push(citySlug);
  if (shortId) parts.push(shortId);
  return `/produit/${parts.join('-')}`;
}

function buildProductImageUrl(productId, index = 0, version = '') {
  const verClean = version ? encodeURIComponent(String(Date.parse(version) || version).slice(0, 20)) : '';
  return `${SITE_URL}/img/product/${encodeURIComponent(String(productId))}/${index}.jpg${verClean ? `?v=${verClean}` : ''}`;
}

function extractProductIdFromSlugParam(rawParam) {
  const clean = decodeURIComponent(String(rawParam || '').trim());
  if (!clean) return { type: 'invalid', value: '' };
  if (isValidUUID(clean)) return { type: 'uuid', value: clean.toLowerCase() };
  const uuidMatch = clean.match(/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i);
  if (uuidMatch && isValidUUID(uuidMatch[1])) return { type: 'uuid', value: uuidMatch[1].toLowerCase() };
  const shortMatch = clean.match(/(?:^|-)([0-9a-f]{8})$/i);
  if (shortMatch && SHORT_ID_REGEX.test(shortMatch[1])) return { type: 'short', value: shortMatch[1].toLowerCase() };
  return { type: 'invalid', value: clean };
}

function isProductExpired(product, nowMs = Date.now()) {
  if (!product || !product.expires_at) return false;
  const exp = Date.parse(product.expires_at);
  return Number.isFinite(exp) && exp <= nowMs;
}

function isProductPubliclyActive(product, nowMs = Date.now()) {
  if (!product) return false;
  if (product.is_active !== true) return false;
  if (isProductExpired(product, nowMs)) return false;
  return true;
}

/**
 * Retourne la disponibilité Schema.org strictement basée sur les champs réels Supabase.
 * Ne jamais inventer de stock ou de disponibilité.
 */
function getProductAvailability(product) {
  if (!product) return null;
  if (product.is_active !== true) {
    return { schema: 'https://schema.org/Discontinued', label: 'Annonce retirée ou indisponible', inStock: false };
  }
  if (isProductExpired(product)) {
    return { schema: 'https://schema.org/OutOfStock', label: 'Annonce expirée', inStock: false };
  }
  const stockType = String(product.stock_type || '').toLowerCase();
  const hasQty = product.stock_quantity !== null && product.stock_quantity !== undefined && product.stock_quantity !== '';
  const qty = hasQty ? Number(product.stock_quantity) : null;

  if (stockType === 'out_of_stock' || (stockType === 'limited' && Number.isFinite(qty) && qty <= 0)) {
    return { schema: 'https://schema.org/OutOfStock', label: 'Rupture de stock', inStock: false };
  }
  if (stockType === 'limited' && Number.isFinite(qty) && qty > 0 && qty <= 5) {
    return { schema: 'https://schema.org/LimitedAvailability', label: `Stock limité (${qty} disponible${qty > 1 ? 's' : ''})`, inStock: true };
  }
  if (stockType === 'in_stock' || (stockType === 'limited' && Number.isFinite(qty) && qty > 0)) {
    return { schema: 'https://schema.org/InStock', label: 'En stock', inStock: true };
  }
  // Si le vendeur n'a pas précisé le stock, ne pas inventer InStock
  return { schema: null, label: 'Disponibilité à confirmer auprès du vendeur', inStock: null };
}

/**
 * Extrait UNIQUEMENT les informations publiques d'un vendeur/boutique.
 * Ne JAMAIS retourner email, téléphone, mot de passe ou données privées.
 */
function parsePublicShopInfo(profile, vendor) {
  let shopData = {};
  const rawBio = (profile && profile.bio) || '';
  if (typeof rawBio === 'string' && rawBio.trim()) {
    const jsonPart = rawBio.startsWith('__SHOP_INFO__:') ? rawBio.slice('__SHOP_INFO__:'.length) : rawBio;
    if (jsonPart.trim().startsWith('{')) {
      try {
        shopData = JSON.parse(jsonPart);
      } catch (e) {
        shopData = {};
      }
    }
  }
  const shopName = String(shopData.shop_name || (vendor && vendor.shop_name) || '').trim();
  const ownerName = String((vendor && vendor.full_name) || (profile && profile.full_name) || '').trim();
  const shopCity = String(shopData.shop_city || (vendor && vendor.city) || (profile && profile.city) || '').trim();
  const shopIndication = String(shopData.shop_indication || '').trim();
  return {
    shopName,
    ownerName,
    displayName: shopName || ownerName || '',
    shopCity,
    shopIndication
  };
}

function buildProductAltText(product, category) {
  const parts = [String(product.name || '').trim()];
  if (category && category.name) parts.push(category.name);
  if (product.city) parts.push(`à ${String(product.city).trim()}`);
  parts.push(DEFAULT_COUNTRY_NAME);
  return parts.filter(Boolean).join(' — ');
}

function buildProductSeoTitle(product) {
  const name = String(product.name || '').trim();
  const city = String(product.city || '').trim();
  const priceStr = formatPriceFCFA(product.price);
  const segments = [name];
  if (priceStr && Number(product.price) > 0) segments.push(priceStr);
  if (city) segments.push(city);
  return `${segments.join(' — ')} | ${SITE_SHORT_NAME}`;
}

function buildProductMetaDescription(product, category, seller) {
  const name = String(product.name || '').trim();
  const city = String(product.city || '').trim();
  const priceStr = Number(product.price) > 0 ? formatPriceFCFA(product.price) : '';
  const descClean = String(product.description || '').replace(/\s+/g, ' ').trim();
  const headParts = [name];
  if (priceStr) headParts.push(`à ${priceStr}`);
  if (city) headParts.push(`à ${city}, ${DEFAULT_COUNTRY_NAME}`);
  else headParts.push(`au ${DEFAULT_COUNTRY_NAME}`);
  if (seller && seller.displayName) headParts.push(`vendu par ${seller.displayName}`);
  const head = headParts.join(' ');
  const full = descClean ? `${head}. ${descClean}` : `${head}${category ? ` (${category.name})` : ''} sur ${SITE_NAME}.`;
  return truncateText(full, 158);
}

function buildProductJsonLd(product, category, seller, reviewStats, imageUrls) {
  const canonicalUrl = buildProductCanonicalUrl(product.id);
  const availability = getProductAvailability(product);
  const priceNum = Number(product.price);
  const hasRealPrice = Number.isFinite(priceNum) && priceNum > 0;
  const cleanName = String(product.name || '').trim();
  const cleanDesc = String(product.description || '').replace(/\s+/g, ' ').trim();
  const city = String(product.city || '').trim();

  const productSchema = {
    '@context': 'https://schema.org',
    '@type': 'Product',
    '@id': `${canonicalUrl}#product`,
    mainEntityOfPage: {
      '@type': 'WebPage',
      '@id': canonicalUrl
    },
    name: cleanName,
    url: canonicalUrl,
    sku: String(product.id)
  };

  if (cleanDesc) {
    productSchema.description = cleanDesc;
  }
  if (Array.isArray(imageUrls) && imageUrls.length > 0) {
    productSchema.image = imageUrls.length === 1 ? imageUrls[0] : imageUrls;
  }
  if (category && category.name) {
    productSchema.category = category.name;
  }

  // Offer uniquement si un prix réel positif est présent dans Supabase
  if (hasRealPrice) {
    const offer = {
      '@type': 'Offer',
      '@id': `${canonicalUrl}#offer`,
      url: canonicalUrl,
      priceCurrency: DEFAULT_CURRENCY,
      price: Number.isInteger(priceNum) ? priceNum : Number(priceNum.toFixed(2)),
      areaServed: {
        '@type': 'Country',
        name: DEFAULT_COUNTRY_NAME
      }
    };
    if (availability && availability.schema) {
      offer.availability = availability.schema;
    }
    const validThrough = formatIsoDate(product.expires_at);
    if (validThrough) {
      offer.priceValidUntil = validThrough.slice(0, 10);
    }
    if (city) {
      offer.availableAtOrFrom = {
        '@type': 'Place',
        name: city,
        address: {
          '@type': 'PostalAddress',
          addressLocality: city,
          addressCountry: DEFAULT_COUNTRY_CODE
        }
      };
    }
    if (seller && seller.displayName) {
      offer.seller = {
        '@type': seller.shopName ? 'Organization' : 'Person',
        name: seller.displayName
      };
    }
    productSchema.offers = offer;
  }

  // AggregateRating UNIQUEMENT s'il existe de vrais avis vérifiés en base (jamais inventé)
  if (reviewStats && reviewStats.count > 0 && reviewStats.average >= 1 && reviewStats.average <= 5) {
    productSchema.aggregateRating = {
      '@type': 'AggregateRating',
      ratingValue: Number(reviewStats.average.toFixed(1)),
      reviewCount: reviewStats.count,
      bestRating: 5,
      worstRating: 1
    };
  }

  const breadcrumbs = [
    { '@type': 'ListItem', position: 1, name: SITE_SHORT_NAME, item: `${SITE_URL}/` }
  ];
  if (category && category.slug && category.name) {
    breadcrumbs.push({
      '@type': 'ListItem',
      position: breadcrumbs.length + 1,
      name: category.name,
      item: `${SITE_URL}/categorie/${encodeURIComponent(category.slug)}`
    });
  }
  if (city) {
    breadcrumbs.push({
      '@type': 'ListItem',
      position: breadcrumbs.length + 1,
      name: city,
      item: `${SITE_URL}/ville/${encodeURIComponent(slugify(city))}`
    });
  }
  breadcrumbs.push({
    '@type': 'ListItem',
    position: breadcrumbs.length + 1,
    name: cleanName,
    item: canonicalUrl
  });

  const breadcrumbSchema = {
    '@context': 'https://schema.org',
    '@type': 'BreadcrumbList',
    itemListElement: breadcrumbs
  };

  return [productSchema, breadcrumbSchema];
}

function buildSeoHeadTags({
  title,
  description,
  canonicalUrl,
  ogType = 'website',
  ogImage = DEFAULT_OG_IMAGE,
  ogImageAlt = SITE_NAME,
  robots = 'index, follow, max-image-preview:large, max-snippet:-1',
  priceAmount = null,
  priceCurrency = DEFAULT_CURRENCY,
  jsonLd = [],
  keywords = ''
}) {
  const lines = [
    `  <title>${escapeHtml(title)}</title>`,
    `  <meta name="description" content="${escapeHtml(description)}" />`,
    `  <meta name="robots" content="${escapeHtml(robots)}" />`
  ];
  if (keywords) {
    lines.push(`  <meta name="keywords" content="${escapeHtml(keywords)}" />`);
  }
  if (canonicalUrl) {
    lines.push(`  <link rel="canonical" href="${escapeHtml(canonicalUrl)}" />`);
  }
  lines.push(
    `  <meta property="og:site_name" content="${escapeHtml(SITE_SHORT_NAME)}" />`,
    `  <meta property="og:title" content="${escapeHtml(title)}" />`,
    `  <meta property="og:description" content="${escapeHtml(description)}" />`,
    `  <meta property="og:type" content="${escapeHtml(ogType)}" />`,
    `  <meta property="og:locale" content="fr_BJ" />`
  );
  if (canonicalUrl) {
    lines.push(`  <meta property="og:url" content="${escapeHtml(canonicalUrl)}" />`);
  }
  if (ogImage) {
    lines.push(
      `  <meta property="og:image" content="${escapeHtml(ogImage)}" />`,
      `  <meta property="og:image:alt" content="${escapeHtml(ogImageAlt)}" />`
    );
  }
  if (priceAmount !== null && Number.isFinite(Number(priceAmount)) && Number(priceAmount) > 0) {
    lines.push(
      `  <meta property="product:price:amount" content="${escapeHtml(String(priceAmount))}" />`,
      `  <meta property="product:price:currency" content="${escapeHtml(priceCurrency)}" />`
    );
  }
  lines.push(
    `  <meta name="twitter:card" content="summary_large_image" />`,
    `  <meta name="twitter:title" content="${escapeHtml(title)}" />`,
    `  <meta name="twitter:description" content="${escapeHtml(description)}" />`
  );
  if (ogImage) {
    lines.push(`  <meta name="twitter:image" content="${escapeHtml(ogImage)}" />`);
  }
  if (Array.isArray(jsonLd)) {
    for (const block of jsonLd) {
      if (block) {
        lines.push(`  <script type="application/ld+json">${safeJsonForScript(block)}</script>`);
      }
    }
  }
  return lines.join('\n');
}

function buildProductSsrHtml(product, category, seller, reviewStats, imageUrls, relatedProducts = []) {
  const cleanName = String(product.name || '').trim();
  const city = String(product.city || '').trim();
  const desc = String(product.description || '').trim();
  const priceNum = Number(product.price);
  const priceStr = Number.isFinite(priceNum) && priceNum > 0 ? formatPriceFCFA(priceNum) : 'Prix sur demande';
  const availability = getProductAvailability(product);
  const primaryImg = (imageUrls && imageUrls[0]) || DEFAULT_OG_IMAGE;
  const altText = buildProductAltText(product, category);
  const unitText = product.unit ? ` / ${escapeHtml(product.unit)}` : '';
  const updatedIso = formatIsoDate(product.updated_at || product.created_at);
  const updatedLabel = updatedIso ? updatedIso.slice(0, 10) : '';

  const breadcrumbParts = [`<a href="/">Accueil</a>`];
  if (category && category.slug && category.name) {
    breadcrumbParts.push(`<a href="/categorie/${escapeHtml(encodeURIComponent(category.slug))}">${escapeHtml(category.name)}</a>`);
  }
  if (city) {
    breadcrumbParts.push(`<a href="/ville/${escapeHtml(encodeURIComponent(slugify(city)))}">${escapeHtml(city)}</a>`);
  }
  breadcrumbParts.push(`<span>${escapeHtml(cleanName)}</span>`);

  const galleryThumbs = (imageUrls || []).slice(1, 5).map((url, idx) => (
    `<img src="${escapeHtml(url)}" alt="${escapeHtml(altText)} — photo ${idx + 2}" loading="lazy" width="84" height="84" />`
  )).join('');

  const relatedHtml = relatedProducts.length > 0
    ? `<section class="seo-related">
        <h2>Autres annonces similaires</h2>
        <div class="seo-related-grid">
          ${relatedProducts.slice(0, 6).map((rp) => {
            const rpImg = buildProductImageUrl(rp.id, 0, rp.updated_at || rp.created_at || '');
            const rpHref = `/?product=${encodeURIComponent(rp.id)}`;
            return `<a class="seo-related-card" href="${escapeHtml(rpHref)}">
              <img src="${escapeHtml(rpImg)}" alt="${escapeHtml(rp.name)}${rp.city ? ` — ${escapeHtml(rp.city)}` : ''}" loading="lazy" width="220" height="160" />
              <div class="seo-related-info">
                <strong>${escapeHtml(rp.name)}</strong>
                <span>${Number(rp.price) > 0 ? escapeHtml(formatPriceFCFA(rp.price)) : 'Prix sur demande'}</span>
                ${rp.city ? `<small>📍 ${escapeHtml(rp.city)}</small>` : ''}
              </div>
            </a>`;
          }).join('')}
        </div>
      </section>`
    : '';

  return `<article id="seo-ssr-product" class="seo-ssr-product" data-product-id="${escapeHtml(product.id)}">
  <nav class="seo-breadcrumb" aria-label="Fil d'Ariane">${breadcrumbParts.join(' <span aria-hidden="true">›</span> ')}</nav>
  <div class="seo-product-layout">
    <div class="seo-product-media">
      <img src="${escapeHtml(primaryImg)}" alt="${escapeHtml(altText)}" width="640" height="480" decoding="async" />
      ${galleryThumbs ? `<div class="seo-product-thumbs">${galleryThumbs}</div>` : ''}
    </div>
    <div class="seo-product-details">
      <h1 class="seo-product-title">${escapeHtml(cleanName)}</h1>
      <p class="seo-product-price">${escapeHtml(priceStr)}<span class="seo-unit">${unitText}</span></p>
      <ul class="seo-product-meta">
        ${availability && availability.label ? `<li><strong>Disponibilité :</strong> ${escapeHtml(availability.label)}</li>` : ''}
        ${city ? `<li><strong>Ville :</strong> <a href="/ville/${escapeHtml(encodeURIComponent(slugify(city)))}">${escapeHtml(city)}</a>, ${DEFAULT_COUNTRY_NAME}</li>` : `<li><strong>Pays :</strong> ${DEFAULT_COUNTRY_NAME}</li>`}
        ${category && category.name ? `<li><strong>Catégorie :</strong> <a href="/categorie/${escapeHtml(encodeURIComponent(category.slug))}">${escapeHtml(category.name)}</a></li>` : ''}
        ${seller && seller.displayName ? `<li><strong>Vendeur :</strong> ${escapeHtml(seller.displayName)}${seller.shopIndication ? ` (${escapeHtml(seller.shopIndication)})` : ''}</li>` : ''}
        ${reviewStats && reviewStats.count > 0 ? `<li><strong>Avis clients :</strong> ${escapeHtml(reviewStats.average.toFixed(1))}/5 (${reviewStats.count} avis)</li>` : ''}
        ${updatedLabel ? `<li><strong>Mise à jour :</strong> <time datetime="${escapeHtml(updatedIso)}">${escapeHtml(updatedLabel)}</time></li>` : ''}
      </ul>
      ${desc ? `<div class="seo-product-description"><h2>Description</h2><p>${escapeHtml(desc).replace(/\n/g, '<br />')}</p></div>` : ''}
      <div class="seo-product-actions">
        <button type="button" class="btn btn-green" onclick="openProductDetailModal('${escapeHtml(product.id)}')">🛍️ Voir l'annonce &amp; contacter le vendeur</button>
        <a class="btn btn-outline" href="/">← Retour au marché</a>
      </div>
    </div>
  </div>
  ${relatedHtml}
</article>`;
}

function buildProductCardLinkHtml(p, categoryMap) {
  const cat = p.category_id && categoryMap ? categoryMap.get(p.category_id) : null;
  const imgUrl = buildProductImageUrl(p.id, 0, p.updated_at || p.created_at || '');
  const href = `/?product=${encodeURIComponent(p.id)}`;
  const alt = buildProductAltText(p, cat);
  const priceText = Number(p.price) > 0 ? formatPriceFCFA(p.price) : 'Prix sur demande';
  return `<article class="product-card seo-ssr-card">
  <a href="${escapeHtml(href)}" class="seo-card-link" style="text-decoration:none; color:inherit; display:flex; flex-direction:column; height:100%;">
    <div class="product-img-wrap">
      <img src="${escapeHtml(imgUrl)}" alt="${escapeHtml(alt)}" loading="lazy" width="320" height="220" />
    </div>
    <div class="product-body">
      <div class="product-title">${escapeHtml(p.name)}</div>
      <div class="product-price">${escapeHtml(priceText)}</div>
      <div class="product-meta-line">${p.city ? `📍 ${escapeHtml(p.city)}` : DEFAULT_COUNTRY_NAME}${cat ? ` • ${escapeHtml(cat.name)}` : ''}</div>
    </div>
  </a>
</article>`;
}

function buildHomepageJsonLd(products, categories) {
  const websiteSchema = {
    '@context': 'https://schema.org',
    '@type': 'WebSite',
    name: SITE_NAME,
    alternateName: SITE_SHORT_NAME,
    url: `${SITE_URL}/`,
    inLanguage: 'fr-BJ',
    potentialAction: {
      '@type': 'SearchAction',
      target: {
        '@type': 'EntryPoint',
        urlTemplate: `${SITE_URL}/?q={search_term_string}`
      },
      'query-input': 'required name=search_term_string'
    }
  };

  const orgSchema = {
    '@context': 'https://schema.org',
    '@type': 'Organization',
    name: SITE_NAME,
    url: `${SITE_URL}/`,
    logo: DEFAULT_OG_IMAGE,
    areaServed: {
      '@type': 'Country',
      name: DEFAULT_COUNTRY_NAME
    }
  };

  const schemas = [websiteSchema, orgSchema];
  if (Array.isArray(products) && products.length > 0) {
    schemas.push({
      '@context': 'https://schema.org',
      '@type': 'ItemList',
      name: "Derniers produits publiés sur Marché d'Aujourd'hui",
      numberOfItems: Math.min(products.length, 20),
      itemListElement: products.slice(0, 20).map((p, idx) => ({
        '@type': 'ListItem',
        position: idx + 1,
        url: buildProductCanonicalUrl(p.id),
        name: String(p.name || '').trim()
      }))
    });
  }
  return schemas;
}

function buildNavDirectoryHtml(eligibleCategories, eligibleCities, eligibleCombos = []) {
  const catLinks = eligibleCategories.map((c) => (
    `<a class="seo-chip" href="/categorie/${escapeHtml(encodeURIComponent(c.slug))}">${c.emoji ? `${escapeHtml(c.emoji)} ` : ''}${escapeHtml(c.name)}</a>`
  )).join('');
  const cityLinks = eligibleCities.map((c) => (
    `<a class="seo-chip" href="/ville/${escapeHtml(encodeURIComponent(c.slug))}">📍 ${escapeHtml(c.name)}</a>`
  )).join('');
  const comboLinks = eligibleCombos.slice(0, 12).map((c) => (
    `<a class="seo-chip seo-chip-sub" href="/categorie/${escapeHtml(encodeURIComponent(c.categorySlug))}/${escapeHtml(encodeURIComponent(c.citySlug))}">${escapeHtml(c.categoryName)} à ${escapeHtml(c.cityName)}</a>`
  )).join('');

  if (!catLinks && !cityLinks) return '';
  return `<section id="seo-directory" class="seo-directory" aria-label="Catégories et villes">
  ${catLinks ? `<div class="seo-dir-block"><h2><a href="/categories" style="color:inherit; text-decoration:none;">Explorer par catégorie</a></h2><div class="seo-chip-list">${catLinks}</div></div>` : ''}
  ${cityLinks ? `<div class="seo-dir-block"><h2><a href="/villes" style="color:inherit; text-decoration:none;">Explorer par ville au Bénin</a></h2><div class="seo-chip-list">${cityLinks}</div></div>` : ''}
  ${comboLinks ? `<div class="seo-dir-block"><h3>Recherches locales populaires</h3><div class="seo-chip-list">${comboLinks}</div></div>` : ''}
</section>`;
}

function buildHubSsrHtml({ heading, intro, breadcrumbs, links, emptyMessage }) {
  const bcHtml = breadcrumbs.map((b, i) => (
    i === breadcrumbs.length - 1
      ? `<span>${escapeHtml(b.name)}</span>`
      : `<a href="${escapeHtml(b.path)}">${escapeHtml(b.name)}</a>`
  )).join(' <span aria-hidden="true">›</span> ');

  const gridHtml = links.length > 0
    ? `<div class="seo-chip-list" style="margin-top:14px;">${links.map((l) => (
        `<a class="seo-chip" href="${escapeHtml(l.href)}">${escapeHtml(l.label)}</a>`
      )).join('')}</div>`
    : `<p class="seo-empty">${escapeHtml(emptyMessage || 'Aucun élément disponible pour le moment.')}</p>`;

  return `<section id="seo-ssr-collection" class="seo-ssr-collection">
  <nav class="seo-breadcrumb" aria-label="Fil d'Ariane">${bcHtml}</nav>
  <header class="seo-collection-header">
    <h1>${escapeHtml(heading)}</h1>
    <p>${escapeHtml(intro)}</p>
  </header>
  ${gridHtml}
</section>`;
}

function buildCollectionSsrHtml({
  heading,
  intro,
  canonicalUrl,
  breadcrumbs,
  products,
  categoryMap,
  siblingLinks = [],
  eligibleCategories = [],
  eligibleCities = []
}) {
  const bcHtml = breadcrumbs.map((b, i) => (
    i === breadcrumbs.length - 1
      ? `<span>${escapeHtml(b.name)}</span>`
      : `<a href="${escapeHtml(b.path)}">${escapeHtml(b.name)}</a>`
  )).join(' <span aria-hidden="true">›</span> ');

  const cards = products.length > 0
    ? `<div class="products-grid">${products.map((p) => buildProductCardLinkHtml(p, categoryMap)).join('')}</div>`
    : `<p class="seo-empty">Aucune annonce active pour cette sélection pour le moment. <a href="/">Découvrir toutes les annonces</a>.</p>`;

  const siblingsHtml = siblingLinks.length > 0
    ? `<div class="seo-dir-block"><h3>Voir aussi</h3><div class="seo-chip-list">${siblingLinks.map((l) => `<a class="seo-chip" href="${escapeHtml(l.href)}">${escapeHtml(l.label)}</a>`).join('')}</div></div>`
    : '';

  return `<section id="seo-ssr-collection" class="seo-ssr-collection" data-canonical="${escapeHtml(canonicalUrl)}">
  <nav class="seo-breadcrumb" aria-label="Fil d'Ariane">${bcHtml}</nav>
  <header class="seo-collection-header">
    <h1>${escapeHtml(heading)}</h1>
    <p>${escapeHtml(intro)}</p>
  </header>
  ${cards}
  ${siblingsHtml}
  ${buildNavDirectoryHtml(eligibleCategories, eligibleCities)}
</section>`;
}

function buildCollectionJsonLd({ name, description, canonicalUrl, breadcrumbs, products }) {
  const bcSchema = {
    '@context': 'https://schema.org',
    '@type': 'BreadcrumbList',
    itemListElement: breadcrumbs.map((b, idx) => ({
      '@type': 'ListItem',
      position: idx + 1,
      name: b.name,
      item: b.url || `${SITE_URL}${b.path}`
    }))
  };
  const pageSchema = {
    '@context': 'https://schema.org',
    '@type': 'CollectionPage',
    name,
    description,
    url: canonicalUrl,
    inLanguage: 'fr-BJ',
    mainEntity: {
      '@type': 'ItemList',
      numberOfItems: products.length,
      itemListElement: products.slice(0, 50).map((p, idx) => ({
        '@type': 'ListItem',
        position: idx + 1,
        url: buildProductCanonicalUrl(p.id),
        name: String(p.name || '').trim()
      }))
    }
  };
  return [bcSchema, pageSchema];
}

function buildNotFoundHtml({ status = 404, title = 'Annonce introuvable', message = "Cette annonce n'existe pas ou a été retirée.", eligibleCategories = [], eligibleCities = [] }) {
  return `<section id="seo-ssr-product" class="seo-ssr-notfound" data-status="${status}">
  <h1>${escapeHtml(title)}</h1>
  <p>${escapeHtml(message)}</p>
  <div class="seo-product-actions">
    <a class="btn btn-green" href="/">🛍️ Parcourir le marché en direct</a>
  </div>
  ${buildNavDirectoryHtml(eligibleCategories, eligibleCities)}
</section>`;
}

function buildRobotsTxt() {
  return [
    '# robots.txt — Marché d\'Aujourd\'hui (Bénin Connect)',
    '# Objectif : autoriser la recherche (Google, Bing, moteurs IA) tout en bloquant l\'entraînement des modèles IA.',
    '',
    'User-agent: Googlebot',
    'Allow: /',
    'Disallow: /partials/',
    'Disallow: /espace-partenaires',
    'Disallow: /verifier/',
    'Disallow: /*?ref=',
    'Disallow: /*?admin=',
    'Disallow: /*?vendor=',
    'Disallow: /*?messages=',
    'Disallow: /*?auth=',
    '',
    'User-agent: Googlebot-Image',
    'Allow: /',
    'Allow: /img/',
    'Disallow: /partials/',
    '',
    'User-agent: Bingbot',
    'Allow: /',
    'Disallow: /espace-partenaires',
    'Disallow: /verifier/',
    'Disallow: /*?ref=',
    'Disallow: /*?admin=',
    'Disallow: /*?vendor=',
    'Disallow: /*?messages=',
    'Disallow: /*?auth=',
    '',
    '# Moteurs de recherche & citation IA (AUTORISÉS)',
    'User-agent: OAI-SearchBot',
    'Allow: /',
    'Disallow: /espace-partenaires',
    'Disallow: /verifier/',
    'Disallow: /*?ref=',
    'Disallow: /*?admin=',
    'Disallow: /*?vendor=',
    'Disallow: /*?messages=',
    'Disallow: /*?auth=',
    '',
    'User-agent: ChatGPT-User',
    'Allow: /',
    'Disallow: /espace-partenaires',
    'Disallow: /verifier/',
    'Disallow: /*?ref=',
    'Disallow: /*?admin=',
    'Disallow: /*?vendor=',
    'Disallow: /*?messages=',
    'Disallow: /*?auth=',
    '',
    'User-agent: Claude-SearchBot',
    'Allow: /',
    'Disallow: /espace-partenaires',
    'Disallow: /verifier/',
    'Disallow: /*?ref=',
    'Disallow: /*?admin=',
    'Disallow: /*?vendor=',
    'Disallow: /*?messages=',
    'Disallow: /*?auth=',
    '',
    'User-agent: Claude-User',
    'Allow: /',
    'Disallow: /espace-partenaires',
    'Disallow: /verifier/',
    'Disallow: /*?ref=',
    'Disallow: /*?admin=',
    'Disallow: /*?vendor=',
    'Disallow: /*?messages=',
    'Disallow: /*?auth=',
    '',
    'User-agent: PerplexityBot',
    'Allow: /',
    'Disallow: /espace-partenaires',
    'Disallow: /verifier/',
    'Disallow: /*?ref=',
    'Disallow: /*?admin=',
    'Disallow: /*?vendor=',
    'Disallow: /*?messages=',
    'Disallow: /*?auth=',
    '',
    'User-agent: Perplexity-User',
    'Allow: /',
    'Disallow: /espace-partenaires',
    'Disallow: /verifier/',
    'Disallow: /*?ref=',
    'Disallow: /*?admin=',
    'Disallow: /*?vendor=',
    'Disallow: /*?messages=',
    'Disallow: /*?auth=',
    '',
    '# Robots d\'entraînement de modèles IA (REFUSÉS)',
    'User-agent: GPTBot',
    'Disallow: /',
    '',
    'User-agent: ClaudeBot',
    'Disallow: /',
    '',
    '# Règle générale pour les autres moteurs de recherche',
    'User-agent: *',
    'Allow: /',
    'Disallow: /partials/',
    'Disallow: /espace-partenaires',
    'Disallow: /verifier/',
    'Disallow: /*?ref=',
    'Disallow: /*?admin=',
    'Disallow: /*?vendor=',
    'Disallow: /*?messages=',
    'Disallow: /*?auth=',
    '',
    `Sitemap: ${SITE_URL}/sitemap.xml`,
    ''
  ].join('\n');
}

function isValidHttpUrl(value) {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  if (!trimmed) return false;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch (e) {
    return false;
  }
}

function buildSitemapIndexXml(sitemaps) {
  const seen = new Set();
  const items = [];
  for (const sm of Array.isArray(sitemaps) ? sitemaps : []) {
    const loc = sm && typeof sm.loc === 'string' ? sm.loc.trim() : '';
    if (!isValidHttpUrl(loc) || seen.has(loc)) continue;
    seen.add(loc);
    const lastmodTag = sm.lastmod ? `\n    <lastmod>${escapeXml(sm.lastmod)}</lastmod>` : '';
    items.push(`  <sitemap>\n    <loc>${escapeXml(loc)}</loc>${lastmodTag}\n  </sitemap>`);
  }
  return `<?xml version="1.0" encoding="UTF-8"?>\n<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${items.join('\n')}\n</sitemapindex>\n`;
}

function buildUrlsetXml(urls, { withImages = false } = {}) {
  const imgNs = withImages ? ' xmlns:image="http://www.google.com/schemas/sitemap-image/1.1"' : '';
  const seen = new Set();
  const items = [];
  for (const u of Array.isArray(urls) ? urls : []) {
    const loc = u && typeof u.loc === 'string' ? u.loc.trim() : '';
    if (!isValidHttpUrl(loc) || seen.has(loc)) continue;
    seen.add(loc);
    const parts = [`    <loc>${escapeXml(loc)}</loc>`];
    if (u.lastmod) parts.push(`    <lastmod>${escapeXml(u.lastmod)}</lastmod>`);
    if (u.changefreq) parts.push(`    <changefreq>${escapeXml(u.changefreq)}</changefreq>`);
    if (u.priority) parts.push(`    <priority>${escapeXml(u.priority)}</priority>`);
    if (withImages && Array.isArray(u.images)) {
      const seenImgs = new Set();
      for (const img of u.images) {
        const imgLoc = img && typeof img.loc === 'string' ? img.loc.trim() : '';
        if (!isValidHttpUrl(imgLoc) || seenImgs.has(imgLoc)) continue;
        seenImgs.add(imgLoc);
        // Google Sitemap Image standard : <image:loc> uniquement (évite les balises dépréciées
        // et toute confusion avec des URL de catégories ou de villes).
        parts.push(`    <image:image>\n      <image:loc>${escapeXml(imgLoc)}</image:loc>\n    </image:image>`);
      }
    }
    items.push(`  <url>\n${parts.join('\n')}\n  </url>`);
  }
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"${imgNs}>\n${items.join('\n')}\n</urlset>\n`;
}

function decodeBase64DataUrl(dataUrl) {
  if (typeof dataUrl !== 'string') return null;
  const match = dataUrl.match(/^data:(image\/(?:jpeg|jpg|png|webp|gif));base64,([A-Za-z0-9+/=\s]+)$/i);
  if (!match) return null;
  let contentType = match[1].toLowerCase();
  if (contentType === 'image/jpg') contentType = 'image/jpeg';
  const base64Clean = match[2].replace(/\s+/g, '');
  const buffer = Buffer.from(base64Clean, 'base64');
  if (!buffer || buffer.length === 0) return null;
  const etag = '"' + crypto.createHash('sha1').update(buffer).digest('hex') + '"';
  return { contentType, buffer, etag };
}

const DEFAULT_OG_SVG = `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630" viewBox="0 0 1200 630">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#0f3d22"/>
      <stop offset="100%" stop-color="#1A6B3C"/>
    </linearGradient>
  </defs>
  <rect width="1200" height="630" fill="url(#bg)"/>
  <rect x="60" y="60" width="1080" height="510" rx="32" fill="rgba(255,255,255,0.06)" stroke="#FFCC00" stroke-width="4"/>
  <text x="600" y="235" text-anchor="middle" font-family="Arial,Helvetica,sans-serif" font-size="76" font-weight="900" fill="#FFFFFF">Marché d'Aujourd'hui</text>
  <text x="600" y="315" text-anchor="middle" font-family="Arial,Helvetica,sans-serif" font-size="38" font-weight="700" fill="#FFCC00">Bénin Connect — La marketplace en direct du Bénin</text>
  <text x="600" y="405" text-anchor="middle" font-family="Arial,Helvetica,sans-serif" font-size="28" fill="#D1FAE5">Parakou • Cotonou • Porto-Novo • Abomey-Calavi • Tout le Bénin</text>
  <text x="600" y="495" text-anchor="middle" font-family="Arial,Helvetica,sans-serif" font-size="26" font-weight="700" fill="#A7F3D0">marche.benin-connect.com</text>
</svg>`;

module.exports = {
  SITE_URL,
  SITE_NAME,
  SITE_SHORT_NAME,
  DEFAULT_COUNTRY_CODE,
  DEFAULT_COUNTRY_NAME,
  DEFAULT_CURRENCY,
  DEFAULT_OG_IMAGE,
  DEFAULT_OG_SVG,
  MIN_CATEGORY_PRODUCTS,
  MIN_CITY_PRODUCTS,
  MIN_COMBO_PRODUCTS,
  SITEMAP_PAGE_SIZE,
  isValidUUID,
  isValidHttpUrl,
  escapeHtml,
  escapeXml,
  safeJsonForScript,
  slugify,
  truncateText,
  formatPriceFCFA,
  formatIsoDate,
  buildProductCanonicalUrl,
  buildProductSlugPath,
  buildProductImageUrl,
  extractProductIdFromSlugParam,
  isProductExpired,
  isProductPubliclyActive,
  getProductAvailability,
  parsePublicShopInfo,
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
  buildUrlsetXml,
  decodeBase64DataUrl
};
