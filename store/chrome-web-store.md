# Store listing

Copy these into the Chrome Web Store developer dashboard. The same text works for Firefox Add-ons (AMO) and Microsoft Edge Add-ons; differences are noted at the end.

A release doesn't update the listing. Change the description, graphic assets, privacy answers and AMO's copy of the privacy policy by hand in each dashboard.

It describes what the current release does, including optional sync. Keep it, the manifest `description` and `PRIVACY.md` in step with the code, in the same PR as the change.

## Store listing tab

**Name:** TabStore (comes from `src/manifest.json`)

**Summary** (132 characters max, from the manifest `description`; `test/manifest.test.js` checks the length):

> Save your open tabs into collections with one click and restore them later. Optional sync through your own S3-compatible bucket.

**Description:**

> TabStore saves your open tabs into collections so you can close them and get them back later. It is free and open source, with no account, no servers and no tracking. Your collections, folders and settings are kept in your browser, and leave it only if you turn on sync, for a bucket you own.
>
> • Click the TabStore button to save the window's unpinned tabs into a new collection and close them. In options, you can change what the button does (save the whole window, selected tabs when more than one is highlighted, only the current tab, or choose tabs and a collection in a popup, with the option to keep them open), skip tabs that are already saved, or include pinned tabs.
> • Right-click a page to save only part of the window: just this tab, every tab except this one, the tabs to its left or right, the selected tabs or the tab group. You can also save every window at once (one collection per window), or open TabStore without saving. The button's right-click menu has the most used of these.
> • Choose "Never save tabs from this site" to keep a site's tabs open whenever you save.
> • Find your collections in the sidebar. Restore a whole collection (in this window, a new window or an incognito/private window), or a single tab. Restored tabs leave the collection unless it is locked or you turn on "Keep collections after restoring", except in an incognito/private window where they always stay.
> • Rename, delete and copy collections, search saved tabs by title, URL, collection or folder name, and remove duplicate tabs from a collection.
> • Type "ts" and a space in the address bar to search saved tabs from anywhere: pick a suggestion to open it, or press Enter to search in TabStore.
> • Star the collections you use most to keep them at the top of the sidebar. Lock a collection to keep it as it is: restoring it keeps its tabs, and it can't be renamed, changed or deleted until you unlock it.
> • Back up and restore your collections and folders as JSON, or export and import them as plain text, one "url | title" per line.
>
> Optional sync between browsers goes through a bucket you own: Cloudflare R2, AWS S3, MinIO or other S3-compatible storage that supports conditional writes. It is off by default, and a setup guide walks you through it. Your collections, folders and settings sync across browsers; set a passphrase to encrypt them in the browser before they are uploaded.
>
> Source code and issue tracker: https://github.com/SAUCE-2/tabstore

**Category:** Productivity → Workflow & Planning

**Language:** English (United Kingdom)

**Graphic assets** (in this folder; regenerate with `npm run store-images`):

| Asset | Size | File |
| --- | --- | --- |
| Store icon | 128×128 | `icon-128.png` (a copy of `src/icons/icon-128.png`) |
| Screenshots | 1280×800 | `screenshot-1-collections.png`, `screenshot-2-search.png`, `screenshot-3-settings.png`, `screenshot-4-dark.png` |
| Small promo tile | 440×280 | `promo-440x280.png` |
| Marquee promo tile (optional) | 1400×560 | `marquee-1400x560.png` |

Screenshots and promo tiles are 24-bit PNGs with no alpha channel, as the store requires.

**Official URL / homepage:** https://github.com/SAUCE-2/tabstore

**Support URL:** https://github.com/SAUCE-2/tabstore/issues

## Privacy tab

**Single purpose:**

> Save open tabs into collections and restore them later, with optional sync of those collections, folders and settings through the user's own storage bucket.

**Permission justifications.** These match `src/manifest.json`; check again before submitting.

| Permission | Justification |
| --- | --- |
| `tabs` | Reads the titles, URLs and icons of the open tabs so they can be saved into a collection. |
| `storage` | Keeps the saved collections, folders and settings in the browser's extension storage. |
| `unlimitedStorage` | Extension storage is capped at 10 MB without it, and people who save thousands of tabs go past that. |
| `alarms` | Runs the periodic background sync (every 15 minutes by default) when the user has turned sync on. |
| Host permission (`optional_host_permissions`) | **Requested at runtime, only for the bucket endpoint the user types in.** The extension signs S3 requests to that one endpoint itself, so the bucket needs no CORS rules. No other site is contacted and no page content is read. |
| `contextMenus` | Adds TabStore's save options (this tab, all but this tab, tabs to the left or right, selected tabs, the tab group, all windows) and "Never save tabs from this site" to the right-click menu of web pages. The toolbar button's right-click menu gets a shorter set: open TabStore, the tab group, selected tabs, this tab, all but this tab, and all windows. |
| `favicon` | Shows saved sites' icons from Chromium's local favicon cache without making network requests. |

**Remote code:** No, I am not using remote code. (All code ships in the package; there is no `eval` and no remote code is loaded or run.)

**Data usage.** Tick what the extension handles, even though none of it reaches the developer:

- [x] **Web history**: titles and URLs of the tabs the user chooses to save.
- [x] **Authentication information**: the user's own bucket access keys, kept in `storage.local` and used only to sign requests to their bucket.
- Everything else: unticked.

Then tick all three certifications:

- [x] I do not sell or transfer user data to third parties, outside of the approved use cases.
- [x] I do not use or transfer user data for purposes that are unrelated to my item's single purpose.
- [x] I do not use or transfer user data to determine creditworthiness or for lending purposes.

**Privacy policy URL:** https://github.com/SAUCE-2/tabstore/blob/main/PRIVACY.md

## Distribution tab

- Visibility: Public (or Unlisted for a first test release).
- Regions: all.
- Price: free.

## Firefox Add-ons (AMO) differences

- Same name, summary (AMO allows 250 characters) and description.
- Category: **Tabs**.
- Licence: GNU General Public License v3.0.
- Privacy policy: paste the text of `PRIVACY.md` (AMO takes the text, not a URL).
- Data collection is declared in `src/manifest.json` under `browser_specific_settings.gecko.data_collection_permissions` as `required: ["none"]` and `optional: ["browsingActivity"]`. Mozilla counts any data that leaves the browser, even to the user's own bucket, so Firefox requests the optional `browsingActivity` permission alongside the bucket endpoint's host permission when testing or enabling sync, and revoking it in `about:addons` turns sync off.
- AMO asks for source code because the release zip is checked against it; the release workflow uploads `source-<tag>.zip` for that.

## Microsoft Edge Add-ons differences

- Same zip, name, description, icon and privacy policy URL.
- Category: **Productivity**.
- Store logo (300×300): `logo-300.png`.

## Sync decisions

Why the sync permissions look the way they do; check these still hold before changing them.

- **Host access is optional and endpoint-only.** `optional_host_permissions` plus `permissions.request()` for the narrowest pattern that covers the user's endpoint (Firefox match patterns can't name a port, so the exact origin is checked before each request, sent with `redirect: 'error'`), from the click that saves the sync settings. No `host_permissions` at install time, so installing shows no "read and change your data" warning.
- **The periodic sync runs on `alarms`, not `setTimeout`.** The background script is a service worker in Chromium and an event page in Firefox; both are shut down after about 30 seconds idle, which cancels any pending timer. An alarm survives that and wakes the background script. The debounced sync after a change uses `setTimeout` as best effort; the next alarm or startup sync catches anything it misses.
- **Encryption is optional, and the key stays in the browser.** The passphrase is never stored: only the derived key, in `storage.local` (or `storage.session` with "Forget the passphrase when the browser closes"). It protects collections, folders and settings from whoever runs or reads the bucket, not from someone with access to the browser profile. The data usage answers stay as they are: the key is neither uploaded nor sent to the developer.
