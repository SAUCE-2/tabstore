// Launches Chromium or Firefox with the built unpacked extension from dist/extension/ through Puppeteer.
//   TABSTORE_BROWSER=chrome|firefox (default chrome), FIREFOX_PATH=<firefox binary> for a
//   specific Firefox build (CI uses the minimum version and stable).
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer';

export const SRC = fileURLToPath(new URL('../../dist/extension/', import.meta.url));
export const kind = process.env.TABSTORE_BROWSER ?? 'chrome';
const GECKO_ID = 'tabstore@sauce-2.github.io';
const FIREFOX_UUID = '3b0c3c4e-7d0a-4c4b-9d8e-1a2b3c4d5e6f';

export async function launch() {
  const browser =
    kind === 'firefox'
      ? await puppeteer.launch({
          browser: 'firefox',
          executablePath: process.env.FIREFOX_PATH,
          headless: true,
          // Firefox 14x+ refuses WebDriver navigation to moz-extension:// pages without this.
          env: { ...process.env, MOZ_REMOTE_ALLOW_SYSTEM_ACCESS: '1' },
          // A fixed internal UUID, so the moz-extension:// URL is known before install.
          extraPrefsFirefox: { 'extensions.webextensions.uuids': JSON.stringify({ [GECKO_ID]: FIREFOX_UUID }) },
        })
      : await puppeteer.launch({ browser: 'chrome', headless: true, pipe: true, enableExtensions: true });
  const { id } = await browser.installExtension(SRC);
  const origin = kind === 'firefox' ? `moz-extension://${FIREFOX_UUID}` : `chrome-extension://${id}`;
  const onboardingUrl = `${origin}/onboarding.html`;
  // Wait for onInstalled to open the onboarding tab so it cannot steal focus from a test tab later.
  // Firefox reports tabs an extension opens as about:blank over WebDriver BiDi, so there it waits
  // for the second tab instead of the URL.
  for (let i = 0; i < 100; i++) {
    const pages = await browser.pages();
    if (pages.some((p) => p.url() === onboardingUrl) || (kind === 'firefox' && pages.length > 1)) break;
    await new Promise((r) => setTimeout(r, 50));
  }
  return {
    browser,
    id,
    origin,
    pageUrl: `${origin}/tabstore.html`,
    optionsUrl: `${origin}/options.html`,
    popupUrl: `${origin}/popup.html`,
    onboardingUrl,
  };
}

// Resets a reused browser between tests: drains in-flight locks, wipes extension storage, alarms,
// toolbar popup and origin local/session storage, opens a fresh TabStore page and closes every
// other tab and window.
export async function resetBrowser(env, { openPage = true } = {}) {
  if (env.used) {
    let cleaner = env.control;
    const cleanerOrigin = cleaner && !cleaner.isClosed() ? await cleaner.evaluate(() => location.origin).catch(() => '') : '';
    if (cleanerOrigin !== env.origin) {
      cleaner = await openTabStore(env.browser, env.pageUrl);
    }
    await inExtension(cleaner, async ({ api }) => {
      const clearAll = async () => {
        await api.storage.local.clear();
        await api.storage.session?.clear?.();
        await api.alarms?.clearAll?.();
        await api.action?.setPopup?.({ popup: '' });
        localStorage.clear();
        sessionStorage.clear();
      };
      await clearAll();
      // Wait for any in-flight sync or storage write to finish, then wipe again in case it wrote
      // status or metadata right before releasing its lock.
      await Promise.all(
        ['tabstore-sync', 'tabstore-tree', 'tabstore-settings', 'tabstore-favicons'].map((name) =>
          navigator.locks.request(name, () => {}),
        ),
      );
      await clearAll();
    });
  }

  const control = openPage ? await openTabStore(env.browser, env.pageUrl) : null;
  if (control) {
    // Close other tabs through Puppeteer first so Firefox WebDriver BiDi cleanly drops their
    // browsing-context handles, then sweep any remaining extension-opened tabs via tabs.remove.
    for (const page of await env.browser.pages()) {
      if (page !== control && !page.isClosed()) await page.close().catch(() => {});
    }
    await inExtension(control, async ({ api }) => {
      const current = await api.tabs.getCurrent();
      const others = (await api.tabs.query({})).filter((t) => t.id !== current.id).map((t) => t.id);
      if (others.length) await api.tabs.remove(others);
      if (!current.active || current.pinned) await api.tabs.update(current.id, { active: true, pinned: false });
    });
  }
  env.control = control;
  env.used = true;
  return control;
}

// Pool of long-lived browser instances shared across tests in a file. Each test checks out a
// browser, resets its state cleanly via resetBrowser(), and checks it back in on t.after().
export function createBrowserPool(size = 1) {
  const idle = [];
  const all = [];
  const waiters = [];
  let created = 0;

  async function launchFresh() {
    created++;
    try {
      const env = await launch();
      all.push(env);
      return env;
    } catch (error) {
      created--;
      throw error;
    }
  }

  async function checkout() {
    while (idle.length) {
      const env = idle.pop();
      if (env.browser.connected) return env;
      const idx = all.indexOf(env);
      if (idx !== -1) all.splice(idx, 1);
      created--;
    }
    if (created < size) return launchFresh();
    return new Promise((resolve) => waiters.push(resolve));
  }

  function checkin(env) {
    if (!env.browser.connected) {
      const idx = all.indexOf(env);
      if (idx !== -1) all.splice(idx, 1);
      created--;
      if (waiters.length) {
        const next = waiters.shift();
        launchFresh().then(next, (error) => next(Promise.reject(error)));
      }
      return;
    }
    const next = waiters.shift();
    if (next) next(env);
    else idle.push(env);
  }

  return {
    async acquire(t, options) {
      const env = await checkout();
      let control;
      try {
        control = await resetBrowser(env, options);
      } catch (error) {
        const idx = all.indexOf(env);
        if (idx !== -1) all.splice(idx, 1);
        created--;
        await env.browser.close().catch(() => {});
        if (waiters.length) {
          const next = waiters.shift();
          launchFresh().then(next, (err) => next(Promise.reject(err)));
        }
        throw error;
      }
      t.after(() => checkin(env));
      return { ...env, control };
    },
    async close() {
      await Promise.all(all.map((env) => env.browser.close().catch(() => {})));
      all.length = 0;
      idle.length = 0;
    },
  };
}

const escapeHtml = (text) =>
  text.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

// A local site with one page per path, titled after the path, so saved titles are predictable.
// The path is escaped before it goes into the page. A path starting with "never" gets no answer, so
// its tab keeps loading.
export async function startSite() {
  const server = createServer((req, res) => {
    if (req.url.startsWith('/never')) return;
    const path = escapeHtml(req.url);
    res.setHeader('content-type', 'text/html');
    res.end(`<!doctype html><title>${path.slice(1)}</title><p>${path}</p>`);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  return { url: (name) => `${base}/${name}`, close: () => server.close() };
}

// Navigates `page` to an extension page and waits until it has rendered. Firefox never reports the
// navigation to a moz-extension:// page as finished over WebDriver BiDi, although the page loads
// and runs, so this waits for the page's own ready marker instead of the navigation.
// Firefox 161 sometimes drops that first navigation, so it is retried only if the page did not
// reach `url` (re-issuing goto on an already-loaded page would reload it mid-test).
export async function navigateReady(page, url) {
  const targetBase = url.split(/[?#]/)[0];
  const onTarget = () =>
    page.evaluate((base) => location.href.split(/[?#]/)[0] === base, targetBase).catch(() => false);
  for (let attempt = 1; ; attempt++) {
    if (attempt === 1 || !(await onTarget())) {
      page.goto(url).catch(() => {});
    }
    try {
      await page.waitForSelector('html[data-ready]', { timeout: 10_000 });
      if (!(await onTarget())) throw new Error(`page ready at unexpected URL instead of ${url}`);
      return page;
    } catch (error) {
      if (attempt === 5) throw error;
      // Mid-navigation BiDi errors fail immediately; pause briefly before retrying.
      await new Promise((r) => setTimeout(r, 100 * attempt));
    }
  }
}

// Opens an extension page in a new tab and waits until it has rendered.
export async function openTabStore(browser, pageUrl) {
  const page = await navigateReady(await browser.newPage(), pageUrl);
  const click = page.click.bind(page);
  page.click = (selector, options) => retryDetached(() => click(selector, options));
  return page;
}

// Opens a window with these pages, pins the given indexes, and waits for every title to load.
// A new tab can report about:blank as "complete" before it starts loading, so this waits for each
// tab to reach its own URL. Under load, Firefox sometimes never loads a background tab of a new
// window and leaves it on about:blank, so a tab still blank every 5 seconds is sent to its page again.
// The timing uses the clock, not a poll count: Firefox slows timers to 1 s in a background tab.
export function newWindow(page, urls, pinned = []) {
  return inExtension(
    page,
    async ({ api }, { urls, pinned }) => {
      const { id } = await api.windows.create({ url: urls });
      const start = performance.now();
      let retryAt = start + 5000;
      let tabs;
      while (performance.now() < start + 30_000) {
        tabs = await api.tabs.query({ windowId: id });
        if (tabs.length === urls.length && tabs.every((t, i) => t.url === urls[i] && t.status === 'complete' && t.title && !t.title.startsWith('http'))) {
          for (const i of pinned) await api.tabs.update(tabs[i].id, { pinned: true });
          return id;
        }
        if (performance.now() >= retryAt && tabs.length === urls.length) {
          retryAt = performance.now() + 5000;
          for (const [j, t] of tabs.entries()) if (t.url === 'about:blank') await api.tabs.update(t.id, { url: urls[j] });
        }
        await new Promise((r) => setTimeout(r, 50));
      }
      throw new Error(`the new window's tabs never loaded: ${JSON.stringify(tabs.map((t) => [t.url, t.status, t.title]))}`);
    },
    { urls, pinned },
  );
}

// The open tabs as the extension sees them. Use it for tabs the extension opens itself: Firefox
// reports those as about:blank to Puppeteer.
export const tabsSeenByExtension = (page) => inExtension(page, ({ api }) => api.tabs.query({}));

// Polls `check` until it returns truthy, or fails after ~5 seconds.
export async function until(check, what = check.toString()) {
  for (let i = 0; i < 100; i++) {
    if (await check()) return;
    await new Promise((r) => setTimeout(r, 50));
  }
  assert.fail(`timed out waiting for ${what}`);
}

// TabStore re-renders on storage changes, which can replace an element between Puppeteer finding
// it and clicking it. Puppeteer then throws before any input, so `action` can safely run again and
// find the new element.
export async function retryDetached(action) {
  for (let i = 0; ; i++) {
    try {
      return await action();
    } catch (error) {
      if (i >= 20 || error.message !== 'Node is detached from document') throw error;
      await new Promise((r) => setTimeout(r, 50));
    }
  }
}

// Runs code with the extension API (as `api`) and the extension's own modules, from inside a
// TabStore page. `fn` gets { api, actions, store } plus `arg`.
export function inExtension(page, fn, arg) {
  // One string, because the extension's CSP forbids eval inside the page; the browser's own
  // evaluate (CDP or BiDi) is not bound by it.
  return page.evaluate(`(async () => {
    const [actions, store] = await Promise.all([import('/lib/actions.js'), import('/lib/store.js')]);
    return (${fn})({ api: store.api, actions, store }, ${JSON.stringify(arg ?? null)});
  })()`);
}
