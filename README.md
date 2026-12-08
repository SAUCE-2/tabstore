<img src="src/icons/icon.svg" width="64" height="64" alt="">

# TabStore

A browser extension for Chromium and Firefox. Save your open tabs into collections, restore them later, and sync your collections and folders between browsers through **your own** S3-compatible bucket (Cloudflare R2, AWS S3, Backblaze B2, MinIO). Sync is optional and off by default. Set a passphrase and collections and folders are encrypted in the browser (AES-256-GCM) before they are uploaded; without one they are uploaded as plain JSON.

Install it from the [Chrome Web Store](https://chromewebstore.google.com/detail/tabstore/jdjcnjpjlaabhadnhmpoghjadngjipha).

## Development

Needs Node 24 (see `.nvmrc`).

```sh
npm install
npm run start:firefox   # or start:chrome: launches a temporary profile with the extension loaded
npm run lint            # ESLint + web-ext lint
npm test                # unit tests (node:test)
npm run test:browser    # the real extension in a real browser, through Puppeteer
npm run check           # all three above: run before you open a PR
npm run build           # dist/tabstore-<version>.zip, the same zip for both stores
npm run icons           # re-render the PNG icons after changing src/icons/icon.svg
npm run store-images    # re-render the store screenshots and promo tiles in store/
```

`npm run test:browser` uses Chromium by default. Install it once with `npx puppeteer browsers install chrome`. For Firefox, install a build (`npx puppeteer browsers install firefox@stable`) and run with `TABSTORE_BROWSER=firefox FIREFOX_PATH=<path it printed>`. CI runs Chromium, Firefox 140 (the minimum the manifest allows) and Firefox stable.

To load it by hand, point "Load unpacked" (`chrome://extensions`) or "Load Temporary Add-on" (`about:debugging`) at `src/`.

### Layout

| Path | What |
| --- | --- |
| `src/` | The extension itself, loaded as is: no bundler, plain ES modules. |
| `src/manifest.json` | One manifest for both browsers. Chromium reads `background.service_worker`, Firefox reads `background.scripts`. |
| `src/background.js` | Toolbar button, right-click menus, keyboard commands and the `ts` address bar keyword. |
| `src/tabstore.html`, `.js`, `.css` | The TabStore page: a sidebar of collections, the open collection, search, Restore, and a menu of actions on each sidebar item. The stylesheet is shared with the options page. |
| `src/options.html`, `.js` | The options page (settings, never-saved sites, S3 sync, import and export), opened by the Options button or the browser's extension options. |
| `src/popup.html`, `.js` | The optional toolbar popup for choosing open tabs and a destination collection before saving. |
| `src/onboarding.html`, `.js` | The guided setup page opened on first install (and re-openable from Options or the empty TabStore page). |
| `src/lib/collections.js` | The collection model: pure functions, no browser APIs. Collections were called lists in v0.1, so their storage keys still start `list:`. |
| `src/lib/favicons.js` | Pure favicon helpers: local Chromium `_favicon` URLs, safe data-URI validation and local-only cache merging/pruning. |
| `src/lib/onboarding.js` | Pure onboarding helpers: step navigation, S3 provider presets and setup summary. |
| `src/lib/store.js`, `actions.js`, `omnibox.js` | Storage (`storage.local`, one key per collection), tab actions and address bar search. |
| `src/lib/sync-plan.js` | Pure sync logic: which records to upload, download or delete, and how conflicts resolve. |
| `src/lib/encryption.js` | Pure sync encryption: the passphrase-derived key, the `encryption.json` marker in the bucket and sealed records. |
| `src/lib/sync.js`, `s3.js`, `sync-ui.js` | The sync engine (alarms, locks, conditional PUTs), a minimal SigV4 S3 client, and the sync banner and conflict dialog on the TabStore page. |
| `test/*.test.js` | Unit tests. |
| `test/browser/` | Browser tests: Puppeteer loads `src/` into Chromium or Firefox. `sync.test.js` runs its own S3 mock, so no bucket is needed. |
| `.github/workflows/` | CI on every PR, release-please and store publishing on `main`. |

There is no build step on purpose. A per-browser build (like uBlock Origin's `platform/` folders or Dark Reader's `--firefox` flag) gets added only when the two browsers need different code.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md). Security problems: [SECURITY.md](SECURITY.md).

## Licence

[GPL-3.0-or-later](LICENSE).
