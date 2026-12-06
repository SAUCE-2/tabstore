# Security

TabStore keeps your tab collections and settings in your browser's extension storage, and makes no network requests of its own. Anything that lets a web page or another extension read or change that data, sends tab data anywhere, or makes TabStore open pages you didn't ask for, is a security problem. So is a release that doesn't match the source in this repository.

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
