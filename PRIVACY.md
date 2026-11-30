# Privacy policy

_Last updated: 30 November 2026_

TabStore is a browser extension that saves your open tabs into lists. This policy covers the extension as published on the Chrome Web Store, Firefox Add-ons and Microsoft Edge Add-ons.

## The short version

TabStore has no servers and no analytics. We (the developers) never receive, see or store any of your data.

## What the extension stores, and where

- **Your tab lists**: the titles and URLs of the tabs you save, plus the names you give your lists. They are kept in your browser's extension storage on your own device.
- **Sync settings, if you turn sync on**: your bucket endpoint, bucket name, access key ID, secret access key and sync passphrase. They are kept in your browser's local extension storage (`storage.local`) on that device and are never synced or sent anywhere except as described below.

## Sync

Sync is optional and off by default. When you turn it on, TabStore uploads your lists to **an S3-compatible bucket that you own and configure** (for example Cloudflare R2, AWS S3, Backblaze B2 or MinIO). Nothing is sent to us.

Before upload, your lists are encrypted in the browser with AES-256-GCM, using a key derived from your passphrase with PBKDF2-SHA256. Your bucket provider sees only ciphertext and the object's size and timestamps. Your access keys are used only to sign requests to your bucket.

Your bucket provider's own privacy policy applies to the bucket and its access logs.

## What we don't do

- No telemetry, analytics, crash reporting or tracking.
- No advertising.
- We don't sell, rent or share your data with anyone, because we never have it.
- The extension does not read the content of web pages.

## Removing your data

Uninstalling TabStore deletes everything it stored in your browser. Synced data stays in your bucket until you delete it there.

## Contact

Questions or concerns: open an issue at <https://github.com/SAUCE-2/tabstore/issues>. For security problems, follow [SECURITY.md](SECURITY.md).
