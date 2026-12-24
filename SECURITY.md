# Security

TabStore keeps your tab collections, folders and settings in your browser's extension storage. It makes network requests only for sync, which is off by default, and only to the endpoint you enter:

- **With sync on**, it uploads your collections, folders and settings to your bucket and downloads changes from it: when you save the sync settings, press "Sync now" or "Retry", or resolve a conflict; a few seconds after a change; when the browser starts; and every 15 minutes, or the interval you choose. They are encrypted first if you set a passphrase, and plain JSON if you don't. Setting a passphrase (in the setup guide, just before sync turns on) and opening Options also contact the bucket, to read or write its encryption details.
- **"Test connection"** lists the bucket folder and writes a small object named `tabstore-connection-test` to it, even with sync off. It sends no tab data.

Every request carries your access key ID and a signature made with your secret access key, never the secret itself. [PRIVACY.md](PRIVACY.md) has the details.

Anything that lets a web page or another extension read or change what TabStore stores (including your bucket keys and encryption key), sends tab data anywhere other than your bucket, uploads it unencrypted to a folder you set a passphrase for, or makes TabStore open pages you didn't ask for, is a security problem. So is a release that doesn't match the source in this repository.

## Reporting

Report privately through [GitHub security advisories](https://github.com/SAUCE-2/tabstore/security/advisories/new). Please don't open a public issue. Expect a first reply within a week.

## Supported versions

Only the latest release gets fixes.

## Checking a release

Each zip attached to a [GitHub release](https://github.com/SAUCE-2/tabstore/releases) after v0.1.0 has a signed build provenance attestation. To verify that a zip was built by the release workflow in this repository:

```sh
gh attestation verify tabstore-0.2.0.zip \
  --repo SAUCE-2/tabstore \
  --signer-workflow SAUCE-2/tabstore/.github/workflows/release.yml
```

This checks the Sigstore signature and confirms the file was produced by `.github/workflows/release.yml` in `SAUCE-2/tabstore` (recording the triggering `main` commit in the provenance). The store copies are re-signed by Google and Mozilla, so the attestation covers the GitHub release files only.
