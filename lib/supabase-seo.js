'use strict';

const {
  isValidUUID,
  isProductPubliclyActive,
  parsePublicShopInfo,
  slugify,
  decodeBase64DataUrl,
  MIN_CATEGORY_PRODUCTS,
  MIN_CITY_PRODUCTS,
  MIN_COMBO_PRODUCTS
} = require('./seo-core');

// Uniquement les clés publiques (JAMAIS la service_role key !)
const SUPABASE_URL = (process.env.SUPABASE_URL || 'https://ftgdgigvxjekpevujbdi.supabase.co').replace(/\/+$/, '');
const SUPABASE_ANON_KEY = process.env.SUPABASE_ANON_KEY || 'sb_publishable_IA8Uc-RxIMLzhXPPDqg80g_0gHsp8jk';

// Colonnes strictement nécessaires (JAMAIS select('*') ni images dans les listes !)
const PRODUCT_SEO_COLS = 'id,vendor_id,category_id,name,description,price,unit,stock_quantity,stock_type,city,region,is_active,is_boosted,boost_expires_at,created_at,updated_at,expires_at,rating,review_count';
const SITEMAP_PRODUCT_COLS = 'id,category_id,name,city,is_active,stock_quantity,stock_type,created_at,updated_at,expires_at';
// Uniquement les champs PUBLICS des vendeurs/profils (JAMAIS phone/email !)
const VENDOR_PUBLIC_COLS = 'id,full_name,city,is_active';
const PROFILE_PUBLIC_COLS = 'id,full_name,city,bio';

const CATALOG_TTL_MS = Math.max(30, parseInt(process.env.SEO_CACHE_TTL_SECONDS || '300', 10) || 300) * 1000;
const PRODUCT_TTL_MS = Math.max(30, parseInt(process.env.SEO_PRODUCT_TTL_SECONDS || '180', 10) || 180) * 1000;
const CATEGORIES_TTL_MS = 30 * 60 * 1000;
const VENDOR_TTL_MS = 15 * 60 * 1000;
const REVIEWS_TTL_MS = 10 * 60 * 1000;
const IMAGE_TTL_MS = 24 * 60 * 60 * 1000;
const MAX_IMAGE_CACHE_BYTES = Math.max(5, parseInt(process.env.SEO_IMAGE_CACHE_MB || '25', 10) || 25) * 1024 * 1024;
const MAX_IMAGE_CACHE_ITEMS = 250;
const FETCH_TIMEOUT_MS = 8000;

const caches = {
  catalog: { data: null, expiresAt: 0 },
  categories: { data: null, expiresAt: 0 },
  productsById: new Map(),
  vendorsById: new Map(),
  reviewsByProduct: new Map(),
  images: new Map(), // key -> { kind: 'binary'|'redirect'|'missing', ..., bytes, expiresAt, lastUsedAt }
  imageBytes: 0
};
const inflight = new Map();

const stats = {
  supabaseRequests: 0,
  cacheHits: 0,
  staleFallbacks: 0,
  errors: 0
};

function getCacheStats() {
  return {
    ...stats,
    catalogCount: caches.catalog.data ? caches.catalog.data.length : 0,
    categoriesCount: caches.categories.data ? caches.categories.data.length : 0,
    cachedProducts: caches.productsById.size,
    cachedVendors: caches.vendorsById.size,
    cachedImages: caches.images.size,
    cachedImageMB: Number((caches.imageBytes / (1024 * 1024)).toFixed(2))
  };
}

function deduped(key, fn) {
  if (inflight.has(key)) return inflight.get(key);
  const p = Promise.resolve().then(fn).finally(() => inflight.delete(key));
  inflight.set(key, p);
  return p;
}

async function supabaseGet(pathAndQuery) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  stats.supabaseRequests += 1;
  try {
    const res = await fetch(`${SUPABASE_URL}/rest/v1/${pathAndQuery}`, {
      method: 'GET',
      headers: {
        apikey: SUPABASE_ANON_KEY,
        Authorization: `Bearer ${SUPABASE_ANON_KEY}`,
        Accept: 'application/json'
      },
      signal: controller.signal
    });
    if (!res.ok) {
      throw new Error(`Supabase HTTP ${res.status} on ${pathAndQuery.split('?')[0]}`);
    }
    return await res.json();
  } catch (err) {
    stats.errors += 1;
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

async function getCategories() {
  const now = Date.now();
  if (caches.categories.data && caches.categories.expiresAt > now) {
    stats.cacheHits += 1;
    return caches.categories.data;
  }
  return deduped('categories', async () => {
    try {
      const rows = await supabaseGet('categories?select=id,name,emoji,slug,parent_id,order_index,is_active&is_active=eq.true&order=order_index.asc,name.asc');
      const list = Array.isArray(rows) ? rows : [];
      caches.categories = { data: list, expiresAt: Date.now() + CATEGORIES_TTL_MS };
      return list;
    } catch (e) {
      if (caches.categories.data) {
        stats.staleFallbacks += 1;
        return caches.categories.data;
      }
      return [];
    }
  });
}

async function getCategoryMap() {
  const list = await getCategories();
  const map = new Map();
  for (const c of list) {
    if (c && c.id) map.set(c.id, c);
  }
  return map;
}

async function getActiveCatalog() {
  const now = Date.now();
  if (caches.catalog.data && caches.catalog.expiresAt > now) {
    stats.cacheHits += 1;
    return caches.catalog.data;
  }
  return deduped('catalog', async () => {
    try {
      const all = [];
      const pageSize = 500;
      let offset = 0;
      const maxRows = 50000;
      while (offset < maxRows) {
        const batch = await supabaseGet(
          `products?select=${SITEMAP_PRODUCT_COLS},price,vendor_id,is_boosted,boost_expires_at` +
          `&is_active=eq.true&order=is_boosted.desc,updated_at.desc,created_at.desc` +
          `&limit=${pageSize}&offset=${offset}`
        );
        if (!Array.isArray(batch) || batch.length === 0) break;
        for (const row of batch) {
          if (isProductPubliclyActive(row, Date.now())) {
            all.push(row);
          }
        }
        if (batch.length < pageSize) break;
        offset += pageSize;
      }
      caches.catalog = { data: all, expiresAt: Date.now() + CATALOG_TTL_MS };
      return all;
    } catch (e) {
      if (caches.catalog.data) {
        stats.staleFallbacks += 1;
        return caches.catalog.data;
      }
      throw e;
    }
  });
}

/**
 * Calcule les catégories, villes et combinaisons catégorie+ville éligibles à l'indexation SEO.
 * Exclut automatiquement toute page vide ou sous le seuil minimum.
 */
async function getSeoTaxonomy() {
  const [products, categories] = await Promise.all([getActiveCatalog(), getCategories()]);
  const categoryMap = new Map();
  for (const c of categories) categoryMap.set(c.id, c);

  const catCounts = new Map();
  const cityCounts = new Map();
  const comboCounts = new Map();

  for (const p of products) {
    const pTime = p.updated_at || p.created_at || '';
    if (p.category_id && categoryMap.has(p.category_id)) {
      const prev = catCounts.get(p.category_id) || { count: 0, lastmod: '' };
      prev.count += 1;
      if (pTime > prev.lastmod) prev.lastmod = pTime;
      catCounts.set(p.category_id, prev);
    }
    const cityRaw = String(p.city || '').trim();
    const citySlug = slugify(cityRaw);
    if (cityRaw && citySlug) {
      const prev = cityCounts.get(citySlug) || { name: cityRaw, slug: citySlug, count: 0, lastmod: '' };
      prev.count += 1;
      if (pTime > prev.lastmod) prev.lastmod = pTime;
      cityCounts.set(citySlug, prev);
    }
    if (p.category_id && categoryMap.has(p.category_id) && cityRaw && citySlug) {
      const cat = categoryMap.get(p.category_id);
      const comboKey = `${cat.slug}::${citySlug}`;
      const prev = comboCounts.get(comboKey) || {
        categoryId: cat.id,
        categorySlug: cat.slug,
        categoryName: cat.name,
        categoryEmoji: cat.emoji || '',
        citySlug,
        cityName: cityRaw,
        count: 0,
        lastmod: ''
      };
      prev.count += 1;
      if (pTime > prev.lastmod) prev.lastmod = pTime;
      comboCounts.set(comboKey, prev);
    }
  }

  const eligibleCategories = [];
  for (const c of categories) {
    const info = catCounts.get(c.id);
    if (info && info.count >= MIN_CATEGORY_PRODUCTS) {
      eligibleCategories.push({ ...c, count: info.count, lastmod: info.lastmod });
    }
  }
  eligibleCategories.sort((a, b) => b.count - a.count);

  const eligibleCities = Array.from(cityCounts.values())
    .filter((c) => c.count >= MIN_CITY_PRODUCTS)
    .sort((a, b) => b.count - a.count);

  const eligibleCombos = Array.from(comboCounts.values())
    .filter((c) => c.count >= MIN_COMBO_PRODUCTS)
    .sort((a, b) => b.count - a.count);

  return {
    products,
    categories,
    categoryMap,
    catCounts,
    cityCounts,
    comboCounts,
    eligibleCategories,
    eligibleCities,
    eligibleCombos
  };
}

function pruneMapIfLarge(map, maxEntries) {
  if (map.size <= maxEntries) return;
  const excess = map.size - maxEntries;
  let i = 0;
  for (const k of map.keys()) {
    map.delete(k);
    i += 1;
    if (i >= excess) break;
  }
}

async function getProductById(productId) {
  const id = String(productId || '').trim().toLowerCase();
  if (!isValidUUID(id)) {
    return { status: 'invalid', product: null };
  }
  const now = Date.now();
  const cached = caches.productsById.get(id);
  if (cached && cached.expiresAt > now) {
    stats.cacheHits += 1;
    return cached.value;
  }
  return deduped(`product:${id}`, async () => {
    try {
      const rows = await supabaseGet(`products?select=${PRODUCT_SEO_COLS}&id=eq.${encodeURIComponent(id)}&limit=1`);
      const row = Array.isArray(rows) && rows.length > 0 ? rows[0] : null;
      let result;
      if (!row) {
        result = { status: 'not_found', product: null };
      } else if (!isProductPubliclyActive(row, Date.now())) {
        result = { status: 'gone', product: row };
      } else {
        result = { status: 'active', product: row };
      }
      caches.productsById.set(id, { value: result, expiresAt: Date.now() + PRODUCT_TTL_MS });
      pruneMapIfLarge(caches.productsById, 1000);
      return result;
    } catch (e) {
      if (cached) {
        stats.staleFallbacks += 1;
        return cached.value;
      }
      throw e;
    }
  });
}

async function resolveProductByShortId(shortHex) {
  const prefix = String(shortHex || '').trim().toLowerCase();
  if (!/^[0-9a-f]{8}$/.test(prefix)) return null;
  // 1. Chercher d'abord dans le catalogue en cache (zéro requête Supabase !)
  try {
    const catalog = await getActiveCatalog();
    const hit = catalog.find((p) => String(p.id || '').toLowerCase().startsWith(prefix));
    if (hit) return hit.id;
  } catch (e) {}
  // 2. Fallback borné par plage UUID (index primary key)
  try {
    const minUuid = `${prefix}-0000-0000-0000-000000000000`;
    const maxUuid = `${prefix}-ffff-ffff-ffff-ffffffffffff`;
    const rows = await supabaseGet(`products?select=id&id=gte.${minUuid}&id=lte.${maxUuid}&limit=2`);
    if (Array.isArray(rows) && rows.length === 1) return rows[0].id;
  } catch (e) {}
  return null;
}

async function getPublicSeller(vendorId) {
  if (!vendorId || !isValidUUID(String(vendorId))) return null;
  const id = String(vendorId).toLowerCase();
  const now = Date.now();
  const cached = caches.vendorsById.get(id);
  if (cached && cached.expiresAt > now) {
    stats.cacheHits += 1;
    return cached.value;
  }
  return deduped(`vendor:${id}`, async () => {
    try {
      const [vRows, pRows] = await Promise.all([
        supabaseGet(`vendors?select=${VENDOR_PUBLIC_COLS}&id=eq.${encodeURIComponent(id)}&limit=1`).catch(() => []),
        supabaseGet(`profiles?select=${PROFILE_PUBLIC_COLS}&id=eq.${encodeURIComponent(id)}&limit=1`).catch(() => [])
      ]);
      const vendor = Array.isArray(vRows) && vRows[0] ? vRows[0] : null;
      const profile = Array.isArray(pRows) && pRows[0] ? pRows[0] : null;
      const info = parsePublicShopInfo(profile, vendor);
      caches.vendorsById.set(id, { value: info, expiresAt: Date.now() + VENDOR_TTL_MS });
      pruneMapIfLarge(caches.vendorsById, 500);
      return info;
    } catch (e) {
      if (cached) {
        stats.staleFallbacks += 1;
        return cached.value;
      }
      return null;
    }
  });
}

function isSystemComment(comment) {
  if (typeof comment !== 'string') return false;
  return (
    comment.startsWith('__BANNER__:') ||
    comment.startsWith('__REPORT__:') ||
    comment.startsWith('__REFERRAL__:') ||
    comment.startsWith('__SHOP_SYNC_V1__:') ||
    comment.startsWith('__NOTIF_V1__:') ||
    comment.startsWith('__PLAN_ACTIVE_V1__:') ||
    comment.startsWith('__POS_SYS_V1__:')
  );
}

async function getProductReviewStats(productId) {
  if (!productId || !isValidUUID(String(productId))) return { count: 0, average: 0 };
  const id = String(productId).toLowerCase();
  const now = Date.now();
  const cached = caches.reviewsByProduct.get(id);
  if (cached && cached.expiresAt > now) {
    stats.cacheHits += 1;
    return cached.value;
  }
  return deduped(`reviews:${id}`, async () => {
    try {
      const rows = await supabaseGet(`reviews?select=rating,comment&product_id=eq.${encodeURIComponent(id)}&limit=100`);
      const valid = (Array.isArray(rows) ? rows : []).filter((r) => !isSystemComment(r.comment) && Number(r.rating) >= 1 && Number(r.rating) <= 5);
      const count = valid.length;
      const sum = valid.reduce((acc, r) => acc + Number(r.rating), 0);
      const value = { count, average: count > 0 ? sum / count : 0 };
      caches.reviewsByProduct.set(id, { value, expiresAt: Date.now() + REVIEWS_TTL_MS });
      pruneMapIfLarge(caches.reviewsByProduct, 500);
      return value;
    } catch (e) {
      return cached ? cached.value : { count: 0, average: 0 };
    }
  });
}

function evictImageCacheIfNeeded(incomingBytes) {
  if (caches.imageBytes + incomingBytes <= MAX_IMAGE_CACHE_BYTES && caches.images.size < MAX_IMAGE_CACHE_ITEMS) {
    return;
  }
  const entries = Array.from(caches.images.entries()).sort((a, b) => a[1].lastUsedAt - b[1].lastUsedAt);
  for (const [key, item] of entries) {
    if (caches.imageBytes + incomingBytes <= MAX_IMAGE_CACHE_BYTES * 0.85 && caches.images.size < MAX_IMAGE_CACHE_ITEMS * 0.9) {
      break;
    }
    caches.imageBytes = Math.max(0, caches.imageBytes - (item.bytes || 0));
    caches.images.delete(key);
  }
}

function putImageCacheEntry(key, entry) {
  const existing = caches.images.get(key);
  if (existing) {
    caches.imageBytes = Math.max(0, caches.imageBytes - (existing.bytes || 0));
    caches.images.delete(key);
  }
  const bytes = entry.buffer ? entry.buffer.length : 0;
  evictImageCacheIfNeeded(bytes);
  caches.images.set(key, { ...entry, bytes, lastUsedAt: Date.now(), expiresAt: Date.now() + (entry.kind === 'missing' ? 5 * 60 * 1000 : IMAGE_TTL_MS) });
  caches.imageBytes += bytes;
}

/**
 * Récupère et décode une photo de produit (data URL base64 -> Buffer binaire, ou redirect https://).
 * Protège Supabase : une seule requête par produit mise en cache mémoire LRU 24h.
 */
async function getProductImage(productId, index = 0) {
  const id = String(productId || '').trim().toLowerCase();
  const idx = Math.max(0, parseInt(String(index), 10) || 0);
  if (!isValidUUID(id) || idx > 10) return { kind: 'missing' };

  const key = `${id}:${idx}`;
  const now = Date.now();
  const cached = caches.images.get(key);
  if (cached && cached.expiresAt > now) {
    cached.lastUsedAt = now;
    stats.cacheHits += 1;
    return cached;
  }

  return deduped(`img:${id}`, async () => {
    try {
      const rows = await supabaseGet(`products?select=id,images,is_active,expires_at&id=eq.${encodeURIComponent(id)}&limit=1`);
      const row = Array.isArray(rows) && rows[0] ? rows[0] : null;
      if (!row || !isProductPubliclyActive(row, Date.now()) || !Array.isArray(row.images) || row.images.length === 0) {
        putImageCacheEntry(key, { kind: 'missing' });
        return { kind: 'missing' };
      }

      let selected = { kind: 'missing' };
      for (let i = 0; i < Math.min(row.images.length, 6); i += 1) {
        const raw = row.images[i];
        let entry = { kind: 'missing' };
        if (typeof raw === 'string' && /^https?:\/\//i.test(raw.trim())) {
          entry = { kind: 'redirect', url: raw.trim() };
        } else if (typeof raw === 'string' && raw.startsWith('data:image/')) {
          const decoded = decodeBase64DataUrl(raw);
          if (decoded) {
            entry = { kind: 'binary', ...decoded };
          }
        }
        putImageCacheEntry(`${id}:${i}`, entry);
        if (i === idx) selected = entry;
      }
      if (idx >= Math.min(row.images.length, 6)) {
        putImageCacheEntry(key, { kind: 'missing' });
      }
      return selected;
    } catch (e) {
      if (cached) {
        stats.staleFallbacks += 1;
        return cached;
      }
      throw e;
    }
  });
}

module.exports = {
  SUPABASE_URL,
  getCacheStats,
  getCategories,
  getCategoryMap,
  getActiveCatalog,
  getSeoTaxonomy,
  getProductById,
  resolveProductByShortId,
  getPublicSeller,
  getProductReviewStats,
  getProductImage
};
