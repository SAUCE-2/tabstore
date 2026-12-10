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
  /^data:image\/(?:png|jpeg|gif|webp|x-icon|vnd\.microsoft\.icon|svg\+xml)(?:;charset=[a-z0-9._-]+)?(?:;base64)?,./is;

export function isWebUrl(url) {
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
  return typeof url === 'string' && url.length <= maxBytes && SAFE_DATA_IMAGE.test(url);
}

// Chromium's local-only MV3 favicon endpoint for a web page, or null for non-web URLs.
export function chromiumFaviconUrl(pageUrl, extensionUrl) {
  if (!isWebUrl(pageUrl)) return null;
  const url = new URL('_favicon/', extensionUrl);
  url.searchParams.set('pageUrl', pageUrl);
  url.searchParams.set('size', FAVICON_SIZE);
  return url.href;
}

// The cache stores each icon once, however many pages share it: byUrl maps a page URL to an icon
// id, and icons maps the id to the icon's data URI.
export const emptyFaviconCache = () => ({ byUrl: {}, icons: {} });

export function lookupFavicon(cache, url) {
  const data = Object.hasOwn(cache.byUrl, url) ? cache.icons[cache.byUrl[url]] : null;
  return isSafeDataFavicon(data) ? data : null;
}

// Resolves a privacy-safe <img src> for a tab, or null to show the inline SVG fallback.
// Never returns an http(s) or external URL.
export function faviconSrc(url, { isFirefox, extensionUrl, liveFavIconUrl, cache = emptyFaviconCache() } = {}) {
  if (isSafeDataFavicon(liveFavIconUrl)) return liveFavIconUrl;
  return isFirefox ? lookupFavicon(cache, url) : chromiumFaviconUrl(url, extensionUrl);
}

// The cache as a Map of page URL to icon, without missing or unsafe icons. Validates each unique
// icon once rather than once per URL.
function iconsByUrl(cache) {
  const valid = new Map(Object.entries(cache.icons).filter(([, data]) => isSafeDataFavicon(data)));
  const icons = new Map();
  for (const [url, id] of Object.entries(cache.byUrl)) {
    const data = valid.get(id);
    if (data) icons.set(url, data);
  }
  return icons;
}

function toCache(icons) {
  const ids = new Map([...new Set(icons.values())].map((data, i) => [data, `i${i}`]));
  return {
    byUrl: Object.fromEntries([...icons].map(([url, data]) => [url, ids.get(data)])),
    icons: Object.fromEntries([...ids].map(([data, id]) => [id, data])),
  };
}

// Adds the safe data:image/... favicons of saved tabs to the cache, within the per-icon and whole
// cache limits. Returns the same cache object when nothing changes.
export function mergeFavicons(
  cache = emptyFaviconCache(),
  tabs,
  { maxIconBytes = MAX_FAVICON_BYTES, maxIcons = MAX_CACHED_ICONS, maxTotalBytes = MAX_CACHE_BYTES } = {},
) {
  const icons = iconsByUrl(cache);
  const stored = new Set(icons.values());
  let bytes = [...stored].reduce((sum, data) => sum + data.length, 0);
  let changed = false;
  for (const { url, favIconUrl } of tabs) {
    if (!isWebUrl(url) || !isSafeDataFavicon(favIconUrl, maxIconBytes) || icons.get(url) === favIconUrl) continue;
    if (!stored.has(favIconUrl)) {
      if (stored.size >= maxIcons || bytes + favIconUrl.length > maxTotalBytes) continue;
      stored.add(favIconUrl);
      bytes += favIconUrl.length;
    }
    icons.set(url, favIconUrl);
    changed = true;
  }
  return changed ? toCache(icons) : cache;
}

const count = (record) => Object.keys(record).length;

// Keeps only the favicons of URLs still saved in a collection. Returns the same cache object when
// nothing changes.
export function pruneFavicons(cache, keptUrls) {
  const kept = new Set(keptUrls);
  const pruned = toCache(new Map([...iconsByUrl(cache)].filter(([url]) => kept.has(url))));
  const same = count(pruned.byUrl) === count(cache.byUrl) && count(pruned.icons) === count(cache.icons);
  return same ? cache : pruned;
}
