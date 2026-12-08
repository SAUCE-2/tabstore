import { copyFile, cp, mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { defineConfig } from 'vite';

const rootDir = dirname(fileURLToPath(import.meta.url));
const srcDir = resolve(rootDir, 'src');
const outDir = resolve(rootDir, 'dist/extension');

const LICENSE_FILE = /^(licen[cs]e|copying|notice)(\.(txt|md))?$/i;

function packageDirFromModuleId(moduleId) {
  const clean = moduleId.split('?')[0].replace(/^\0/, '').replaceAll('\\', '/');
  const marker = '/node_modules/';
  const idx = clean.lastIndexOf(marker);
  if (idx === -1) return null;
  const rest = clean.slice(idx + marker.length);
  const parts = rest.split('/');
  const pkgPath = parts[0]?.startsWith('@') ? parts.slice(0, 2).join('/') : parts[0];
  return pkgPath ? resolve(clean.slice(0, idx + marker.length), pkgPath) : null;
}

async function emitThirdPartyNotices(bundle) {
  const pkgDirs = new Set([resolve(rootDir, 'node_modules/tailwindcss')]);
  for (const item of Object.values(bundle)) {
    if (item.type !== 'chunk') continue;
    for (const id of item.moduleIds ?? []) {
      const dir = packageDirFromModuleId(id);
      if (dir) pkgDirs.add(dir);
    }
  }

  const entries = [];
  for (const dir of pkgDirs) {
    let pkg;
    try {
      pkg = JSON.parse(await readFile(resolve(dir, 'package.json'), 'utf8'));
    } catch {
      continue;
    }
    const files = await readdir(dir);
    const licenseName = files.find((name) => LICENSE_FILE.test(name));
    const licenseText = licenseName ? (await readFile(resolve(dir, licenseName), 'utf8')).trim() : '';
    entries.push({
      name: pkg.name,
      version: pkg.version,
      license: typeof pkg.license === 'string' ? pkg.license : pkg.license?.type || 'Unknown',
      text: licenseText,
    });
  }

  entries.sort((a, b) => a.name.localeCompare(b.name));
  const sections = entries.map(({ name, version, license, text }) => {
    const header = `${name}@${version} (${license})`;
    return `${header}\n${'-'.repeat(header.length)}\n\n${text || `Licensed under ${license}.`}`;
  });
  const body = `TabStore bundles the following third-party software:\n\n${sections.join('\n\n================================================================================\n\n')}\n`;
  await writeFile(resolve(outDir, 'THIRD-PARTY-NOTICES.txt'), body, 'utf8');
}

function copyExtensionFiles() {
  return {
    name: 'copy-extension-files',
    async buildStart() {
      this.addWatchFile(resolve(srcDir, 'manifest.json'));
      this.addWatchFile(resolve(srcDir, 'background.js'));
      const [iconEntries, libEntries] = await Promise.all([
        readdir(resolve(srcDir, 'icons')),
        readdir(resolve(srcDir, 'lib')),
      ]);
      for (const name of iconEntries) this.addWatchFile(resolve(srcDir, 'icons', name));
      for (const name of libEntries) {
        if (name.endsWith('.js')) this.addWatchFile(resolve(srcDir, 'lib', name));
      }
    },
    async writeBundle(_options, bundle) {
      await mkdir(outDir, { recursive: true });
      await Promise.all([
        copyFile(resolve(srcDir, 'manifest.json'), resolve(outDir, 'manifest.json')),
        copyFile(resolve(srcDir, 'background.js'), resolve(outDir, 'background.js')),
        cp(resolve(srcDir, 'icons'), resolve(outDir, 'icons'), { recursive: true }),
        emitThirdPartyNotices(bundle),
      ]);

      const libOutDir = resolve(outDir, 'lib');
      await mkdir(libOutDir, { recursive: true });
      const libEntries = await readdir(resolve(srcDir, 'lib'));
      await Promise.all(
        libEntries
          .filter((name) => name.endsWith('.js'))
          .map((name) => copyFile(resolve(srcDir, 'lib', name), resolve(libOutDir, name))),
      );
    },
  };
}

export default defineConfig({
  root: srcDir,
  base: './',
  plugins: [react(), tailwindcss(), copyExtensionFiles()],
  build: {
    outDir,
    emptyOutDir: true,
    target: 'es2022',
    sourcemap: false,
    rollupOptions: {
      input: {
        tabstore: resolve(srcDir, 'tabstore.html'),
        options: resolve(srcDir, 'options.html'),
        popup: resolve(srcDir, 'popup.html'),
        onboarding: resolve(srcDir, 'onboarding.html'),
      },
    },
  },
});
