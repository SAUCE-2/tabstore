import { copyFile, cp, mkdir, readdir } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { defineConfig } from 'vite';

const rootDir = dirname(fileURLToPath(import.meta.url));
const srcDir = resolve(rootDir, 'src');
const outDir = resolve(rootDir, 'dist/extension');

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
    async writeBundle() {
      await mkdir(outDir, { recursive: true });
      await Promise.all([
        copyFile(resolve(srcDir, 'manifest.json'), resolve(outDir, 'manifest.json')),
        copyFile(resolve(srcDir, 'background.js'), resolve(outDir, 'background.js')),
        cp(resolve(srcDir, 'icons'), resolve(outDir, 'icons'), { recursive: true }),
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
