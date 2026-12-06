# Store listing

Copy these into the Chrome Web Store developer dashboard. The same text works for Firefox Add-ons (AMO) and Microsoft Edge Add-ons; differences are noted at the end.

## Store listing tab

**Name:** TabStore (comes from `src/manifest.json`)

**Summary** (132 characters max, from the manifest `description`):

> Save open tabs into lists and sync them, end-to-end encrypted, through your own S3-compatible bucket.

**Description:**

> TabStore saves your open tabs into lists so you can close them and get them back later. It is free, open source and has no account, no servers and no tracking.
>
> • Save every tab in a window as a list with one click, then restore one tab or the whole list.
> • Rename, search and delete lists.
> • Import and export lists as plain text, one `URL | title` per line.
> • Optional sync between browsers through a bucket you own: Cloudflare R2, AWS S3, Backblaze B2, MinIO or any other S3-compatible storage.
> • Lists are encrypted in your browser (AES-256-GCM, with a key derived from your passphrase) before they leave it, so the bucket provider sees only ciphertext.
>
> Source code and issue tracker: https://github.com/SAUCE-2/tabstore

**Category:** Productivity → Workflow & Planning

**Language:** English (United Kingdom)

**Graphic assets** (in this folder):

| Asset | Size | File |
| --- | --- | --- |
| Store icon | 128×128 | `icon-128.png` |
| Small promo tile | 440×280 | `promo-440x280.png` |
| Screenshots (1 to 5) | 1280×800 | To do: take them once the popup and settings pages exist |

**Official URL / homepage:** https://github.com/SAUCE-2/tabstore

**Support URL:** https://github.com/SAUCE-2/tabstore/issues

## Privacy tab

**Single purpose:**

> Save open tabs into lists and restore them later, with optional encrypted sync of those lists through the user's own storage bucket.

**Permission justifications.** Check these against `src/manifest.json` before submitting; drop any the manifest no longer asks for.

| Permission | Justification |
| --- | --- |
| `tabs` | Reads the titles and URLs of open tabs so they can be saved into a list, and opens them again on restore. |
| `storage` | Keeps the saved lists and the sync settings in the browser's extension storage. |
| `unlimitedStorage` | Lists can grow past the default storage quota for people who save thousands of tabs. |
| `alarms` | Runs the periodic background sync when the user has turned sync on. |
| Host permission (`optional_host_permissions`) | **Requested at runtime, only for the bucket endpoint the user types into the settings page.** The extension signs S3 requests to that one endpoint itself, so the user's bucket needs no CORS rules. No other site is contacted and no page content is read. |

**Remote code:** No, I am not using remote code. (All code ships in the package; there is no `eval` and nothing is loaded from the network.)

**Data usage.** Tick what the extension handles, even though none of it reaches the developer:

- [x] **Web history**: titles and URLs of the tabs the user chooses to save.
- [x] **Authentication information**: the user's own bucket access keys and sync passphrase, kept in `storage.local` and used only to talk to their bucket.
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
