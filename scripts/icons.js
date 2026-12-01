// Renders src/icons/icon.svg to the PNG sizes the stores need. Run after changing the SVG:
//   npm run icons
// The PNGs are committed, so the extension still loads from src/ with no build step.
import { readFile, writeFile } from 'node:fs/promises';
import puppeteer from 'puppeteer';

const SIZES = [16, 32, 48, 128];
const svg = await readFile(new URL('../src/icons/icon.svg', import.meta.url), 'utf8');
const browser = await puppeteer.launch();
const page = await browser.newPage();
for (const size of SIZES) {
  await page.setViewport({ width: size, height: size });
  await page.setContent(`<style>html,body{margin:0;background:transparent}svg{display:block;width:${size}px;height:${size}px}</style>${svg}`);
  const png = await page.screenshot({ omitBackground: true });
  await writeFile(new URL(`../src/icons/icon-${size}.png`, import.meta.url), png);
}
await browser.close();
