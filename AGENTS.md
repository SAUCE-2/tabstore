# Agent notes

- Read README.md (layout) and CONTRIBUTING.md (branches, Conventional Commits, releases) first.
- Check with `npm run check` (lint, unit tests, browser tests) before you call anything done.
  - One unit test file: `node --test test/collections.test.js`.
  - One browser test file: `node --test test/browser/sync.test.js` (Chromium; Firefox: see README).
- Pure logic goes in `src/lib/` modules without browser APIs (`collections.js`, `sync-plan.js`, `onboarding.js`) and gets unit tests; anything using browser APIs is covered by `test/browser/`.
- UI pages live in `src/ui/` (React, `@cloudflare/kumo`, Tailwind CSS v4) and are built by Vite into `dist/extension/`; `src/background.js` and `src/lib/` remain plain ES modules with no runtime dependencies and are copied verbatim into `dist/extension/`.
- Never edit versions or `CHANGELOG.md` by hand; release-please owns them.
- User-facing claims (manifest `description`, `store/chrome-web-store.md`, `PRIVACY.md`, README intro, onboarding text) must match what the code does. Change them in the same PR as the behaviour. Sync encrypts collections only when a passphrase is set; without one they are uploaded as plain JSON.
- Don't name OneTab anywhere (UI, docs, listing); describe the `url | title` format instead.
- British English everywhere.
- No taglines, helper text or secondary labels in the UI. If a screen needs them to make sense, fix the layout instead. Error messages, empty states and counts stay.
  - Good: a "Search" placeholder; a lock icon on a locked item
  - Bad: "You can skip setup at any time."; "Search titles and URLs"; a tooltip saying "Unlock the collection first"
