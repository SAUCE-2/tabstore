// The Lynx Kiro colours reach the page through Kumo's tokens, follow the browser's light or dark
// preference live, and keep text at 4.5:1.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createBrowserPool, kind, openTabStore } from './harness.js';

const pool = createBrowserPool();
after(() => pool.close());

const text = (name) => `var(--text-color-kumo-${name})`;
const surface = (name) => `var(--color-kumo-${name})`;

// [text, backgrounds painted bottom to top]. Tints are translucent, so they sit on a surface.
const PAIRS = [
  ...['default', 'subtle', 'placeholder', 'link', 'danger', 'warning', 'success', 'info'].flatMap((name) =>
    ['canvas', 'elevated', 'base', 'control'].map((on) => [text(name), [surface(on)]]),
  ),
  ...['default', 'subtle', 'link', 'danger'].map((name) => [text(name), [surface('base'), surface('tint')]]),
  ...['default', 'subtle', 'link'].map((name) => [text(name), [surface('base'), surface('info-tint')]]),
  ...['warning', 'danger', 'success'].map((name) => [text(name), [surface('base'), surface(`${name}-tint`)]]),
  [text('link'), [surface('canvas'), surface('info-tint')]],
  [text('badge-neutral-subtle'), [surface('elevated'), surface('badge-secondary')]],
  [text('inverse'), [surface('contrast')]],
  ['#fff', [surface('brand')]],
  ['#fff', [surface('danger')]],
];

const luminance = (rgb) => {
  const [r, g, b] = rgb.map((v) => (v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const contrast = (a, b) => {
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (light + 0.05) / (dark + 0.05);
};

// Paints each stack of colours in the page, bottom to top, and returns the RGB it ends up as.
// `within` resolves the colours on that element, for variables it sets itself.
const paint = (page, stacks, within = 'body') =>
  page.$eval(
    within,
    (parent, stacks) => {
      const context = Object.assign(document.createElement('canvas'), { width: 1, height: 1 }).getContext('2d');
      const probe = parent.appendChild(document.createElement('i'));
      const painted = stacks.map((stack) => {
        for (const colour of stack) {
          probe.style.color = colour;
          context.fillStyle = getComputedStyle(probe).color;
          context.fillRect(0, 0, 1, 1);
        }
        return [...context.getImageData(0, 0, 1, 1).data].slice(0, 3);
      });
      probe.remove();
      return painted;
    },
    stacks,
  );

// Puppeteer can't emulate the preference in Firefox, so there this sets the mode theme.js would.
const setMode = async (page, mode) => {
  if (kind === 'firefox') return page.$eval('html', (html, mode) => void (html.dataset.mode = mode), mode);
  await page.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: mode }]);
  await page.waitForSelector(`html[data-mode="${mode}"]`);
};

const PALETTE = {
  light: { page: [251, 250, 255], text: [34, 27, 48], accent: [124, 58, 237] },
  dark: { page: [20, 17, 28], text: [232, 227, 240], accent: [167, 139, 250] },
};

test('pages take the palette and keep text readable in light and dark', async (t) => {
  const env = await pool.acquire(t);
  const page = await openTabStore(env.browser, env.popupUrl);
  // Switches a page that is already open, and back.
  for (const mode of ['dark', 'light', 'dark']) {
    await setMode(page, mode);
    const [canvas, body, link] = await paint(page, [[surface('canvas')], [text('default')], [text('link')]]);
    assert.deepEqual({ page: canvas, text: body, accent: link }, PALETTE[mode], mode);

    const colours = await paint(page, PAIRS.flatMap(([fg, bg]) => [bg, [fg]]));
    for (const [i, [fg, bg]] of PAIRS.entries()) {
      const ratio = contrast(colours[2 * i], colours[2 * i + 1]);
      assert.ok(ratio >= 4.5, `${mode}: ${fg} on ${bg.join(' + ')} is ${ratio.toFixed(2)}:1`);
    }

    // Kumo sets these on the button itself: the resting gradient, then the hover fill.
    const fills = ['gradient-start', 'gradient-end', 'bg'].map((name) => [`var(--kumo-button-emphasis-${name})`]);
    for (const [i, fill] of (await paint(page, fills, '#save')).entries()) {
      const ratio = contrast(fill, [255, 255, 255]);
      assert.ok(ratio >= 4.5, `${mode}: white on ${fills[i]} is ${ratio.toFixed(2)}:1`);
    }
  }
});

test('every Kumo colour is themed, so none of its greys or blues show through', async () => {
  const read = (path) => readFile(new URL(`../../${path}`, import.meta.url), 'utf8');
  const tokens = (css) => new Set(css.match(/--(?:text-)?color-kumo-[a-z-]+(?=:)/g));
  const themed = tokens(await read('src/ui/styles/lynx-kiro.css'));
  // Shadows are plain black or white, not part of the palette.
  const missing = [...tokens(await read('node_modules/@cloudflare/kumo/dist/styles/theme-kumo.css'))].filter(
    (name) => !themed.has(name) && !name.startsWith('--color-kumo-shadow-'),
  );
  assert.deepEqual(missing, []);
});
