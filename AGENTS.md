# Agent notes

- Read README.md (layout) and CONTRIBUTING.md (branches, Conventional Commits, releases) first.
- Check with `npm run check` (lint, unit tests, browser tests) before you call anything done.
  - One unit test file: `node --test test/collections.test.js`.
  - One browser test file: `node --test test/browser/sync.test.js` (Chromium; Firefox: see README).
- Pure logic goes in `src/lib/` modules without browser APIs (`collections.js`, `sync-plan.js`, `onboarding.js`) and gets unit tests; anything using browser APIs is covered by `test/browser/`.
- No bundler and no runtime dependencies in `src/`: the extension must load unpacked from `src/` in both browsers.
- Never edit versions or `CHANGELOG.md` by hand; release-please owns them.
- User-facing claims (manifest `description`, `store/chrome-web-store.md`, `PRIVACY.md`, README intro, onboarding text) must match what the code does. Change them in the same PR as the behaviour. Sync uploads collections unencrypted today.
- Don't name OneTab anywhere (UI, docs, listing); describe the `url | title` format instead.
- British English everywhere.
