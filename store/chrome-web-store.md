# Store listing

Copy these into the Chrome Web Store developer dashboard. The same text works for Firefox Add-ons (AMO) and Microsoft Edge Add-ons; differences are noted at the end.

This is the listing for the local-only release. Sync isn't built yet, so nothing here mentions it; the text to add when it ships is in [When sync ships](#when-sync-ships).

## Store listing tab

**Name:** TabStore (comes from `src/manifest.json`)

**Summary** (132 characters max, from the manifest `description`; `test/manifest.test.js` checks the length):

> Save your open tabs into collections with one click and restore them later. Your collections stay in your browser.

**Description:**

> TabStore saves your open tabs into collections so you can close them and get them back later. It is free and open source, with no account, no servers and no tracking. Your collections are kept in your browser and are never uploaded anywhere.
>
> • Click the TabStore button to save the window's unpinned tabs into a new collection and close them. Pinned tabs stay open and aren't saved.
> • Right-click a page to save only part of the window: just this tab, every tab except this one, the tabs to its left or right, the selected tabs or the tab group. You can also save the tabs from all windows at once, or open TabStore without saving. The button's right-click menu has the most used of these.
> • Choose "Never save tabs from this site" to keep a site's tabs open whenever you save.
> • Find your collections in the sidebar. Restore a whole collection (in this window, a new window or an incognito/private window), or a single tab. Restored tabs leave the collection unless it is locked or you turn on "Keep collections after restoring", except in an incognito/private window where they always stay.
> • Rename, delete and copy collections, search saved tabs by title or URL, and remove duplicate tabs from one collection or from all of them.
> • Type "ts" and a space in the address bar to search saved tabs from anywhere: pick a suggestion to open it, or press Enter to search in TabStore.
> • Star the collections you use most to keep them at the top of the sidebar. Lock a collection to keep it as it is: restoring it keeps its tabs, and it can't be renamed, changed or deleted until you unlock it.
> • Export your collections as text and import them again, one "url | title" per line.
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

> Save open tabs into collections and restore them later.

**Permission justifications.** These match `src/manifest.json`; check again before submitting.

| Permission | Justification |
| --- | --- |
| `tabs` | Reads the titles and URLs of the open tabs so they can be saved into a collection. |
| `storage` | Keeps the saved collections and the settings in the browser's extension storage. |
| `unlimitedStorage` | Extension storage is capped at 10 MB without it, and people who save thousands of tabs go past that. |
| `contextMenus` | Adds TabStore's save options (this tab, all but this tab, tabs to the left or right, selected tabs, the tab group, all windows) and "Never save tabs from this site" to the right-click menu of web pages. The toolbar button's right-click menu gets a shorter set: open TabStore, the tab group, selected tabs, this tab, all but this tab, and all windows. |

**Remote code:** No, I am not using remote code. (All code ships in the package; there is no `eval` and nothing is loaded from the network.)

**Data usage.** Tick what the extension handles, even though none of it reaches the developer:

- [x] **Web history**: titles and URLs of the tabs the user chooses to save.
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
- Data collection is already declared in the manifest (`data_collection_permissions: none`), because nothing is sent to the developer.
- AMO asks for source code because the release zip is checked against it; the release workflow uploads `source-<tag>.zip` for that.

## Microsoft Edge Add-ons differences

- Same zip, name, description, icon and privacy policy URL.
- Category: **Productivity**.
- Store logo (300×300): `logo-300.png`.

## When sync ships

Don't use any of this until a release actually syncs. Then update the manifest `description`, this listing, `PRIVACY.md` and the promo tiles together, in the same PR.

**Permissions sync adds:**

| Permission | Justification |
| --- | --- |
| `alarms` | Runs the periodic background sync (every 15 minutes by default) when the user has turned sync on. |
| Host permission (`optional_host_permissions`) | **Requested at runtime, only for the bucket endpoint the user types into the settings page.** The extension signs S3 requests to that one endpoint itself, so the user's bucket needs no CORS rules. No other site is contacted and no page content is read. |

Decisions for the sync PR:

- **Host access is optional and endpoint-only.** Declare `optional_host_permissions` (for example `"https://*/*"`) and call `permissions.request()` for the narrowest pattern that covers the user's endpoint (Firefox match patterns can't name a port, so check the exact origin before each request and send it with `redirect: 'error'`), from the click that saves the sync settings. No `host_permissions` at install time, so installing still shows no "read and change your data" warning.
- **The 15-minute sync runs on `alarms`, not `setTimeout`.** The background script is a service worker in Chromium and an event page in Firefox; both are shut down after about 30 seconds idle, which cancels any pending timer. An alarm survives that and wakes the background script. Recreate the alarm on startup if sync is on and it is missing. Debouncing the sync after a change with `setTimeout` is best effort; the next alarm or startup sync catches anything it misses.

**Summary:**

> Save open tabs into collections and sync them, end-to-end encrypted, through your own S3-compatible bucket.

**Description bullets to add:**

> • Optional sync between browsers through a bucket you own: Cloudflare R2, AWS S3, Backblaze B2, MinIO or any other S3-compatible storage.
> • Collections are encrypted in your browser (AES-256-GCM, with a key derived from your passphrase) before they leave it, so the bucket provider sees only ciphertext.

Also change the last sentence of the first paragraph to "Your collections are kept in your browser, and only leave it encrypted, for a bucket you choose."

**Single purpose:**

> Save open tabs into collections and restore them later, with optional encrypted sync of those collections through the user's own storage bucket.

**Data usage:** also tick **Authentication information** (the user's own bucket access keys and sync passphrase, kept in `storage.local` and used only to talk to their bucket).

**`PRIVACY.md`:** delete the "TabStore doesn't send any of this anywhere" paragraph, and replace the "Sync" section with:

> Sync is optional and off by default. When you turn it on, TabStore uploads your collections to **an S3-compatible bucket that you own and configure** (for example Cloudflare R2, AWS S3, Backblaze B2 or MinIO). Nothing is sent to us.
>
> Before upload, your collections are encrypted in the browser with AES-256-GCM, using a key derived from your passphrase with PBKDF2-SHA256. Your bucket provider sees only ciphertext and the object's size and timestamps. Your access keys are used only to sign requests to your bucket.
>
> Your bucket provider's own privacy policy applies to the bucket and its access logs.

and add the sync settings back under "What the extension stores": your bucket endpoint, bucket name, access key ID, secret access key and sync passphrase, kept in `storage.local` on that device and never synced or sent anywhere except to sign requests to your bucket.
