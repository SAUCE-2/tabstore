# Agent notes

- Read README.md (layout) and CONTRIBUTING.md (branches, Conventional Commits, releases) first.
- Check with `npm run lint && npm test && npm run test:browser` before you call anything done. One file: `node --test test/collections.test.js`. Firefox: see README.
- Pure logic goes in `src/lib/collections.js` (unit-tested); anything using browser APIs is covered by `test/browser/`.
- No bundler and no runtime dependencies in `src/`: the extension must load unpacked from `src/` in both browsers.
- Never edit versions or `CHANGELOG.md` by hand; release-please owns them.
- British English everywhere.
