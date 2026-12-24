# Privacy policy

_Last updated: 24 December 2026_

TabStore is a browser extension that saves your open tabs into collections. This policy covers the extension as published on the Chrome Web Store, Firefox Add-ons and Microsoft Edge Add-ons.

## The short version

TabStore has no servers and no analytics. We (the developers) never receive, see or store any of your data. If you turn on sync, your collections, folders and settings go to a storage bucket that you own, and nowhere else.

## What the extension stores, and where

- **Your tab collections and folders**: the titles and URLs of the tabs you save, plus the names you give your collections and folders. They are kept in your browser's extension storage on your own device.
- **Site icons**: on Chromium, TabStore reads icons from your browser's local favicon cache. On Firefox, small icon images reported by your open tabs are cached in extension storage on that device so saved tabs can show them, are removed when those tabs are deleted, and are never synced. TabStore never contacts third-party icon services or makes network requests to load icons.
- **Your settings**, such as whether restored collections are kept and the sites whose tabs are never saved. They are kept in the same place, and are synced with your collections and folders if you turn on sync.
- **Your sync settings**, if you set up sync: the bucket endpoint, region, bucket name, folder, access key ID and secret access key. They are kept in the same place on that device and are never synced. The secret access key never leaves your browser: it only signs requests. The access key ID is sent to your bucket with each request, as S3 requires.
- **Your sync encryption key**, if you set a sync passphrase: a key derived from the passphrase (not the passphrase itself). It is kept in the same place, or only until the browser closes if you choose that, and is never synced or uploaded.

With sync off, TabStore makes no network requests of its own, except when you click Test connection, which lists your bucket folder and writes a small test object with none of your data in it; the only pages it loads are the tabs you restore.

## Sync

Sync is optional and off by default. When you turn it on, TabStore uploads your collections, folders and settings to **an S3-compatible bucket that you own and configure** (for example Cloudflare R2, AWS S3 or MinIO), and downloads changes from it. It contacts only the endpoint you enter, after your browser asks you to allow it. Nothing is sent to us.

If you set a sync passphrase, TabStore encrypts each collection, folder and your settings in your browser (AES-256-GCM, with a key derived from the passphrase by PBKDF2-SHA256) before uploading them, so whoever can read the bucket can't read the titles, URLs, folder names or settings in those encrypted copies. They can still see how many collections and folders you have, roughly how big they are and when they change. Copies uploaded before you set the passphrase may survive as older versions if the bucket keeps versions; delete those there. Encryption doesn't protect against anyone who can write to the bucket: they can delete collections, folders or settings, put back older copies or add unencrypted ones, which TabStore accepts and encrypts. Without a passphrase, collections, folders and settings are uploaded as plain JSON and anyone who can read the bucket can read them. Either way, keep the bucket private, and use an `https://` endpoint for any bucket that isn't on your own machine. Your bucket provider's own privacy policy applies to the bucket and its access logs.

Turning sync off stops all uploads and downloads. TabStore doesn't delete what is already in your bucket; to remove it, turn sync off in every browser that uses the bucket first (otherwise one of them uploads your collections, folders and settings again), then delete it there, including any older versions if the bucket keeps them.

## What we don't do

- No telemetry, analytics, crash reporting or tracking.
- No advertising.
- We don't sell, rent or share your data with anyone, because we never have it.
- The extension does not read the content of web pages.

## Removing your data

Uninstalling TabStore deletes everything it stored in your browser. Anything you synced stays in your bucket until you delete it. Files you exported (JSON or text) are yours, and stay wherever you saved them.

## Contact

Questions or concerns: open an issue at <https://github.com/SAUCE-2/tabstore/issues>. For security problems, follow [SECURITY.md](SECURITY.md).
