<img src="assets/icon.svg" width="64" height="64" alt="">

# TabStore

An open-source alternative to OneTab for Chromium and Firefox. Save your open tabs into lists, restore them later, and sync the lists between browsers through **your own** S3-compatible bucket (Cloudflare R2, AWS S3, Backblaze B2, MinIO). Lists are encrypted in the browser before upload, so the bucket provider sees only ciphertext.

> Early development. Nothing is published to the stores yet.

## Development

Needs Node 24 (see `.nvmrc`).

```sh
npm install
npm run start:firefox   # or start:chrome: launches a temporary profile with the extension loaded
npm run lint            # ESLint + web-ext lint
npm test                # node:test
npm run build           # dist/tabstore-<version>.zip, the same zip for both stores
```

To load it by hand, point "Load unpacked" (`chrome://extensions`) or "Load Temporary Add-on" (`about:debugging`) at `src/`.

### Layout

| Path | What |
| --- | --- |
| `src/` | The extension itself, loaded as is: no bundler, plain ES modules. |
| `src/manifest.json` | One manifest for both browsers. Chromium reads `background.service_worker`, Firefox reads `background.scripts`. |
| `test/` | `node:test` tests. |
| `.github/workflows/` | CI on every PR, release-please and store publishing on `main`. |

There is no build step on purpose. A per-browser build (like uBlock Origin's `platform/` folders or Dark Reader's `--firefox` flag) gets added only when the two browsers need different code.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md). Security problems: [SECURITY.md](SECURITY.md).

## Licence

[GPL-3.0-or-later](LICENSE).
