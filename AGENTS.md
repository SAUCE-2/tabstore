# Agent notes

- Read README.md (layout) and CONTRIBUTING.md (branches, Conventional Commits, releases) first.
- Run only the relevant files while working. Run `npm run check:ci` (including the full browser matrix for installed browsers) before opening a PR.
  - One unit test file: `node --test test/collections.test.js`.
  - One browser test file: `npm run test:browser -- test/browser/sync.test.js` (Chromium; Firefox: see README).
- Follow `ub-mode` on every change: First Make it Work, Then Make it Right, Follow Practice. Run `crapper` (keep every changed `src/lib/` function under CRAP 10), `dryer` (eliminate duplication at 0.8 or above) and `mutator` (cover uncovered lines and kill survivors) when those tools are installed, and remove `.metrics/` and `target/` afterwards.
- Pure logic goes in `src/lib/` modules without browser APIs (`collections.js`, `sync-plan.js`, `onboarding.js`) and gets unit tests; anything using browser APIs is covered by `test/browser/`.
- UI pages live in `src/ui/` (React, `@cloudflare/kumo`, Tailwind CSS v4) and are built by Vite into `dist/extension/`; `src/background.js` and `src/lib/` remain plain ES modules with no runtime dependencies and are copied verbatim into `dist/extension/`.
- Never edit versions or `CHANGELOG.md` by hand; release-please owns them.
- User-facing claims (manifest `description`, `store/chrome-web-store.md`, `PRIVACY.md`, `SECURITY.md`, README intro, onboarding text) must match what the code does. Change them in the same PR as the behaviour. Sync encrypts collections only when a passphrase is set; without one they are uploaded as plain JSON.
- Don't name OneTab anywhere (UI, docs, listing); describe the `url | title` format instead.
- British English everywhere.
- No taglines, helper text or secondary labels in the UI. If a screen needs them to make sense, fix the layout instead. Error messages, empty states and counts stay.
  - Good: a "Search" placeholder; a lock icon on a locked item
  - Bad: "You can skip setup at any time."; "Search titles and URLs"; a tooltip saying "Unlock the collection first"
