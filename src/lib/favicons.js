// Pure favicon helpers: no browser APIs, so node:test covers all of it.
//
// Privacy model: TabStore never contacts third-party icon services and never makes network
// requests to load favicons.
//   - On Chromium, chrome-extension://<id>/_favicon/?pageUrl=...&size=32 reads strictly from
//     Chromium's local favicon database (requires the "favicon" permission).
//   - On Firefox, open tabs expose their icons as data:image/... URIs on tab.favIconUrl. When
//     tabs are saved, small validated data URIs are kept in a local-only, content-deduplicated
//     cache in storage.local (never synced) and pruned when those tabs are deleted.
//   - Everywhere else (non-web URLs, uncached sites, oversized icons, load errors), callers fall
//     back to a built-in monochrome SVG globe icon.

export const FAVICON_SIZE = 32;
export const MAX_FAVICON_BYTES = 32_768;
export const MAX_CACHED_ICONS = 500;
export const MAX_CACHE_BYTES = 2 * 1024 * 1024;

const SAFE_DATA_IMAGE =
  /^data:image\/(?:png|jpeg|gif|webp|x-icon|vnd\.microsoft\.icon|svg\+xml)(?:;charset=[a-z0-9._-]+)?(?:;base64)?,/i;

export function isWebUrl(url) {
  if (typeof url !== 'string') return false;
  try {
    const { protocol } = new URL(url);
    return protocol === 'http:' || protocol === 'https:';
  } catch {
    return false;
  }
}

// Accepts only small, safe data:image/... URIs with non-empty payloads. Rejects http(s), file,
// chrome, moz-extension, javascript, non-image data URIs and oversized icons.
export function isSafeDataFavicon(url, maxBytes = MAX_FAVICON_BYTES) {
  if (typeof url !== 'string' || !url.length || url.length > maxBytes) return false;
  const match = SAFE_DATA_IMAGE.exec(url);
  return Boolean(match && url.length > match[0].length);
}

// Chromium's local-only MV3 favicon endpoint for a web page, or null for non-web URLs.
export function chromiumFaviconUrl(pageUrl, extensionUrl, size = FAVICON_SIZE) {
  if (!extensionUrl || !isWebUrl(pageUrl)) return null;
  try {
    const url = new URL('_favicon/', extensionUrl);
    url.searchParams.set('pageUrl', pageUrl);
    url.searchParams.set('size', String(size));
    return url.href;
  } catch {
    return null;
  }
}

export const emptyFaviconCache = () => ({ byUrl: {}, icons: {} });

function normaliseCache(cache) {
  const byUrl = cache && typeof cache.byUrl === 'object' && cache.byUrl ? cache.byUrl : {};
  const icons = cache && typeof cache.icons === 'object' && cache.icons ? cache.icons : {};
  return { byUrl, icons };
}

export function lookupFavicon(cache, url) {
  if (!cache || typeof url !== 'string') return null;
  const id = Object.hasOwn(cache.byUrl ?? {}, url) ? cache.byUrl[url] : null;
  const data = id && Object.hasOwn(cache.icons ?? {}, id) ? cache.icons[id] : null;
  return isSafeDataFavicon(data) ? data : null;
}

// Resolves a privacy-safe <img src> for a tab, or null to show the inline SVG fallback.
// Never returns an http(s) or external URL.
export function faviconSrc(
  url,
  { isFirefox = false, extensionUrl = '', liveFavIconUrl = '', cache = null, size = FAVICON_SIZE } = {},
) {
  if (isSafeDataFavicon(liveFavIconUrl)) return liveFavIconUrl;
  if (!isFirefox) return chromiumFaviconUrl(url, extensionUrl, size);
  return lookupFavicon(cache, url);
}

// Fast deterministic content id for deduplicating identical icon data URIs in the local cache.
function iconIdFor(data, icons) {
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < data.length; i++) {
    const code = data.charCodeAt(i);
    h1 = Math.imul(h1 ^ code, 0x01000193);
    h2 = Math.imul(h2 ^ code, 0x85ebca6b);
  }
  const base = `i${(h1 >>> 0).toString(16).padStart(8, '0')}${(h2 >>> 0).toString(16).padStart(8, '0')}`;
  let id = base;
  for (let n = 1; Object.hasOwn(icons, id) && icons[id] !== data; n++) id = `${base}-${n}`;
  return id;
}

// Merges safe data:image/... favicons from saved tabs into the local cache, deduplicating
// identical icons and enforcing per-icon and total cache bounds. Returns the same cache object
// when nothing changes.
export function mergeFavicons(
  cache,
  tabs,
  { maxIconBytes = MAX_FAVICON_BYTES, maxIcons = MAX_CACHED_ICONS, maxTotalBytes = MAX_CACHE_BYTES } = {},
) {
  const current = normaliseCache(cache);
  const byUrl = { ...current.byUrl };
  const icons = { ...current.icons };
  const dataToId = new Map();
  let totalBytes = 0;
  let iconCount = 0;
  for (const [id, data] of Object.entries(icons)) {
    if (isSafeDataFavicon(data, maxIconBytes)) {
      dataToId.set(data, id);
      totalBytes += data.length;
      iconCount += 1;
    } else {
      delete icons[id];
    }
  }

  let changed = false;
  for (const tab of tabs ?? []) {
    if (!tab || !isWebUrl(tab.url) || !isSafeDataFavicon(tab.favIconUrl, maxIconBytes)) continue;
    let id = dataToId.get(tab.favIconUrl);
    if (!id) {
      if (iconCount >= maxIcons || totalBytes + tab.favIconUrl.length > maxTotalBytes) continue;
      id = iconIdFor(tab.favIconUrl, icons);
      icons[id] = tab.favIconUrl;
      dataToId.set(tab.favIconUrl, id);
      totalBytes += tab.favIconUrl.length;
      iconCount += 1;
    }
    if (byUrl[tab.url] !== id) {
      byUrl[tab.url] = id;
      changed = true;
    }
  }

  if (!changed) return cache ?? current;

  // Drop icons that are no longer referenced after a URL's icon was replaced.
  const referenced = new Set(Object.values(byUrl));
  for (const id of Object.keys(icons)) {
    if (!referenced.has(id)) delete icons[id];
  }
  return { byUrl, icons };
}

// Removes cached favicons for URLs no longer in any saved collection, and drops unreferenced icons.
// Returns the same cache object when nothing changes.
export function pruneFavicons(cache, keptUrls) {
  const current = normaliseCache(cache);
  const kept = keptUrls instanceof Set ? keptUrls : new Set(keptUrls);
  const byUrl = {};
  const icons = {};
  let changed = false;

  for (const [url, id] of Object.entries(current.byUrl)) {
    const data = Object.hasOwn(current.icons, id) ? current.icons[id] : null;
    if (kept.has(url) && isSafeDataFavicon(data)) {
      byUrl[url] = id;
      icons[id] = data;
    } else {
      changed = true;
    }
  }

  if (!changed && Object.keys(current.icons).length === Object.keys(icons).length) {
    return cache ?? current;
  }
  return { byUrl, icons };
}
