# Contributing

## Branches: trunk-based

- `main` is the trunk and is always releasable. Nobody pushes to it directly.
- Work on a short-lived branch off `main` (`feat/import-text`, `fix/sync-412`) and open a PR early. Aim to merge within a day or two; hide unfinished features behind a setting rather than keeping a long branch.
- PRs are **squash-merged**. Rebase on `main` instead of merging `main` into your branch.
- Merging needs these checks to pass, release PRs included: `check`, `conventional`, `browser (chrome)` and `browser (firefox-stable)`. `browser (firefox-140)` isn't required because it has failed on its own too often; look at it before merging. If a browser test fails for no reason to do with the change, rerun the job.

## Commits: Conventional Commits

The PR title becomes the commit on `main`, so it must follow [Conventional Commits](https://www.conventionalcommits.org/) (CI checks it). Commits inside the PR can be anything.

```
feat(sync): retry the upload when the bucket returns 412
fix: keep pinned tabs when saving a window
docs: explain the R2 CORS-free setup
```

Types: `feat`, `fix`, `perf`, `refactor`, `docs`, `test`, `build`, `ci`, `chore`, `revert`. A breaking change is `feat!:` or a `BREAKING CHANGE:` footer.

## Releases: tags

You never tag by hand. [release-please](https://github.com/googleapis/release-please) keeps a release PR open on `main` that bumps `package.json` and `src/manifest.json` and writes `CHANGELOG.md` from the commit titles. Merging that PR:

1. tags the commit `vX.Y.Z` and creates the GitHub release,
2. builds the extension zip and a source zip and attaches both,
3. uploads to the Chrome Web Store and addons.mozilla.org, once those are set up (below).

While the version is `0.x`, `feat` bumps the patch and a breaking change bumps the minor.

### Store publishing setup (maintainers)

The store jobs are skipped until these exist in the repo settings:

| Store | Variables | Secrets |
| --- | --- | --- |
| Chrome Web Store | `CWS_EXTENSION_ID`, `CWS_PUBLISHER_ID`, `CWS_WORKLOAD_IDENTITY_PROVIDER`, `CWS_SERVICE_ACCOUNT` | none |
| addons.mozilla.org | `AMO_PUBLISH` = `true` | `AMO_JWT_ISSUER`, `AMO_JWT_SECRET` |

Chrome uploads use a Google Cloud service account through workload identity federation, not an OAuth refresh token (Google accounts with Advanced Protection can't authorise unverified OAuth apps). The service account is added under Account in the Chrome Web Store dashboard, and the identity provider only accepts workflow runs on `main` of this repo. The first Chrome upload has to be done by hand in the developer dashboard to get the extension ID. Add a `RELEASE_PLEASE_TOKEN` secret (a fine-grained token with contents and pull-request write) so CI runs on the release PR; without it the release PR has no checks.

## Before you open a PR

```sh
npm run check      # lint, unit tests and browser tests in Chromium
npm run check:ci   # before you push: what CI runs, adding zizmor, the zip build and Firefox 140 and stable
```

`check:ci` stops at the first leg that fails and names it. It skips a browser that isn't installed, and zizmor without [uv](https://docs.astral.sh/uv/) or pipx, and says how to install them. The PR title is only checked in CI. To run `check:ci` on every push, `git config core.hooksPath .githooks`. To try the extension by hand, `npm run start:chrome` or `npm run start:firefox`.

Write in British English: code, UI text, comments and docs (`colour`, `normalise`).
