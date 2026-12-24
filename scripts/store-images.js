// Renders the store images in store/ from the real extension and its icon:
//   npm run store-images
// Screenshots are of the TabStore and options pages in Chromium with sample collections. Every image is an opaque
// page screenshot, which Chrome writes as a 24-bit PNG with no alpha channel, as the stores need.
// The store icon is a copy of src/icons/icon-128.png and keeps its transparent background.
/* global document -- used in callbacks Puppeteer runs inside the page */
import { copyFile, readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer';
import { inExtension, launch, openTabStore } from '../test/browser/harness.js';

const out = (name) => fileURLToPath(new URL(`../store/${name}`, import.meta.url));

const HOUR = 3_600_000;
const SAMPLE = [
  ['Lisbon trip', 2, [
    ['https://www.visitlisboa.com/en', 'Visit Lisboa | Official tourism website'],
    ['https://www.cp.pt/passageiros/en', 'CP – Comboios de Portugal'],
    ['https://en.wikipedia.org/wiki/Bel%C3%A9m_Tower', 'Belém Tower – Wikipedia'],
    ['https://www.timeout.com/lisbon/restaurants/best-restaurants-in-lisbon', 'The 30 best restaurants in Lisbon right now'],
    ['https://www.metrolisboa.pt/en/', 'Metropolitano de Lisboa'],
  ]],
  ['Learning Rust', 26, [
    ['https://doc.rust-lang.org/book/', 'The Rust Programming Language'],
    ['https://doc.rust-lang.org/rust-by-example/', 'Introduction – Rust By Example'],
    ['https://rust-lang.github.io/rustlings/', 'Rustlings'],
    ['https://tokio.rs/tokio/tutorial', 'Tutorial | Tokio'],
  ]],
  ['Sourdough', 74, [
    ['https://www.theperfectloaf.com/beginners-sourdough-bread/', 'My best sourdough recipe for beginners'],
    ['https://en.wikipedia.org/wiki/Sourdough', 'Sourdough – Wikipedia'],
    ['https://www.kingarthurbaking.com/recipes/sourdough-starter-recipe', 'Sourdough starter recipe | King Arthur Baking'],
  ]],
  ['', 170, [
    ['https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions', 'Browser extensions – MDN Web Docs'],
    ['https://developer.chrome.com/docs/extensions/develop/migrate', 'Migrate to Manifest V3 | Chrome for Developers'],
  ]],
];

async function screenshots() {
  const { browser, pageUrl, optionsUrl } = await launch();
  try {
    const page = await openTabStore(browser, pageUrl);
    const now = Date.now();
    const collections = SAMPLE.map(([name, hoursAgo, tabs]) => ({ name, now: now - hoursAgo * HOUR, tabs: tabs.map(([url, title]) => ({ url, title })) }));
    await inExtension(
      page,
      async ({ store }, collections) => {
        const { newCollection } = await import('/lib/collections.js');
        await store.putCollections(collections.map(({ name, now, tabs }) => ({ ...newCollection(tabs, { now }), name })));
      },
      collections,
    );
    await page.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: 'light' }]);
    await page.setViewport({ width: 1280, height: 800 });
    await page.reload();
    await page.waitForSelector('html[data-ready]');
    await page.waitForFunction((n) => document.querySelectorAll('#tree .node').length === n, {}, SAMPLE.length);
    await page.screenshot({ path: out('screenshot-1-collections.png') });

    await page.type('#search', 'wiki');
    await page.waitForFunction(() => document.querySelectorAll('section.collection').length === 2);
    await page.screenshot({ path: out('screenshot-2-search.png') });

    const options = await openTabStore(browser, optionsUrl);
    await options.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: 'light' }]);
    await options.setViewport({ width: 1280, height: 800 });
    await options.screenshot({ path: out('screenshot-3-settings.png') });

    await page.bringToFront();
    await page.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: 'dark' }]);
    await page.click('#tree li:nth-child(2) .node');
    await page.evaluate(() => document.activeElement.blur());
    await page.mouse.move(640, 790);
    await page.screenshot({ path: out('screenshot-4-dark.png') });
  } finally {
    await browser.close();
  }
}

// Promo tiles: the store icon, the name and a one-line pitch, plus a screenshot on the wide
// marquee, and the 300px Edge logo.
async function tiles() {
  const shot = (await readFile(out('screenshot-1-collections.png'))).toString('base64');
  const icon = (await readFile(new URL('../src/icons/icon-128.png', import.meta.url))).toString('base64');
  const browser = await puppeteer.launch();
  const page = await browser.newPage();
  const tile = async (width, height, file, scale, extra = '') => {
    await page.setViewport({ width, height });
    await page.setContent(`<style>
      html,body{margin:0;height:100%;background:radial-gradient(120% 140% at 0% 0%,#2e2440 0%,#14111c 60%);color:#e8e3f0;font-family:ui-sans-serif,system-ui,'Segoe UI',sans-serif}
      body{display:flex;align-items:center;gap:${24 * scale}px;padding:0 ${40 * scale}px;box-sizing:border-box;overflow:hidden}
      .icon{flex:none;width:${96 * scale}px;height:${96 * scale}px}
      h1{margin:0;font-size:${40 * scale}px}
      p{margin:${8 * scale}px 0 0;font-size:${17 * scale}px;line-height:1.35;color:#c4a8ff;max-width:${300 * scale}px;text-wrap:balance}
      .shot{margin-left:auto;align-self:flex-end;width:820px;border-radius:12px 12px 0 0;box-shadow:0 0 0 1px #3d3058,0 0 60px #7c3aed55}
    </style><img class="icon" src="data:image/png;base64,${icon}" alt=""><div><h1>TabStore</h1><p>Save your open tabs into collections. Get them back later.</p></div>${extra}`);
    await page.screenshot({ path: out(file) });
  };
  await tile(440, 280, 'promo-440x280.png', 1);
  await tile(1400, 560, 'marquee-1400x560.png', 1.3, `<img class="shot" src="data:image/png;base64,${shot}" alt="">`);
  await page.setViewport({ width: 300, height: 300 });
  const svg = await readFile(new URL('../src/icons/icon.svg', import.meta.url), 'utf8');
  await page.setContent(`<style>html,body{margin:0}svg{display:block;width:300px;height:300px}</style>${svg}`);
  await page.screenshot({ path: out('logo-300.png'), omitBackground: true });
  await browser.close();
}

await screenshots();
await tiles();
await copyFile(new URL('../src/icons/icon-128.png', import.meta.url), out('icon-128.png'));

