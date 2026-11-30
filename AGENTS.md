# Agent notes

- Read README.md (layout) and CONTRIBUTING.md (branches, Conventional Commits, releases) first.
- Check with `npm run lint && npm test` before you call anything done.
- No bundler and no runtime dependencies in `src/`: the extension must load unpacked from `src/` in both browsers.
- Never edit versions or `CHANGELOG.md` by hand; release-please owns them.
- British English everywhere.
