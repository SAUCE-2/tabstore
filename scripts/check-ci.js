// Runs what CI runs on a pull request (.github/workflows/ci.yml), cheapest leg first, and stops at
// the first leg that fails. A leg whose tool or browser isn't installed is skipped. The browser legs
// run one after another: each keeps most cores busy, and starved browsers fail to launch.
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import puppeteer from 'puppeteer';

// Lines look like "firefox@stable_161.0.1 (linux) /path/to/firefox"; sorted so the newest build is last.
const installed = execFileSync('npx', ['puppeteer', 'browsers', 'list'], { encoding: 'utf8' })
  .split('\n')
  .map((line) => line.match(/^(\S+) \(\S+\) (.+)$/))
  .filter(Boolean)
  .sort(([, a], [, b]) => a.localeCompare(b, 'en', { numeric: true }));
const has = (command) => !spawnSync(command, ['--version']).error;

const browserTests = 'node --test test/browser/*.test.js';
const firefox = (name, prefix, install) => {
  const path = installed.findLast(([, id]) => id.startsWith(prefix))?.[2];
  return {
    name: `browser (${name})`,
    command: path && `TABSTORE_BROWSER=firefox FIREFOX_PATH='${path}' ${browserTests}`,
    install: `npx puppeteer browsers install ${install}`,
  };
};

const legs = [
  {
    name: 'zizmor',
    command: [['zizmor', 'zizmor .'], ['uvx', 'uvx zizmor .'], ['pipx', 'pipx run zizmor .']].find(([bin]) => has(bin))?.[1],
    install: 'install uv (https://docs.astral.sh/uv/) or pipx',
  },
  { name: 'unit tests', command: 'npm test' },
  { name: 'lint', command: 'npm run lint' },
  { name: 'build', command: 'npm run build' },
  {
    name: 'browser (chrome)',
    command: existsSync(await puppeteer.executablePath()) && browserTests,
    install: 'npx puppeteer browsers install chrome',
  },
  firefox('firefox-140', 'firefox@esr_140.', 'firefox@esr_140.0esr'),
  firefox('firefox-stable', 'firefox@stable_', 'firefox@stable'),
];

const say = (text) => console.log(`\n[check:ci] ${text}`);
const started = Date.now();
const skipped = [];
for (const { name, command, install } of legs) {
  if (!command) {
    say(`${name} skipped, not installed. To run it: ${install}`);
    skipped.push(name);
    continue;
  }
  say(`${name}: ${command}`);
  if (spawnSync(command, { shell: true, stdio: 'inherit' }).status !== 0) {
    say(`✖ ${name} failed. Rerun it alone with: ${command}`);
    process.exit(1);
  }
}
const seconds = Math.round((Date.now() - started) / 1000);
say(`✔ passed in ${seconds} s${skipped.length ? `; skipped: ${skipped.join(', ')}` : ''}`);
