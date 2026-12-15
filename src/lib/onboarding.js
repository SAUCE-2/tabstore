// Pure logic for the onboarding flow: step order, S3-compatible provider presets and setup
// summary. No browser APIs, so it is unit-tested in test/onboarding.test.js.

import { formatImportSummary } from './collections.js';
import { endpointOrigin } from './s3.js';
import { readSyncForm } from './sync-form.js';

export const STEPS = ['preferences', 'sync', 'done'];
const CREDENTIAL_FIELDS = ['endpoint', 'bucket', 'accessKeyId', 'secretAccessKey'];
const ALL_SYNC_FIELDS = ['endpoint', 'region', 'bucket', 'folder', 'accessKeyId', 'secretAccessKey'];

export const SYNC_GUIDE_URL = 'https://github.com/SAUCE-2/tabstore/blob/main/docs/sync-setup.md';

// The first preset is the default. `domains` are the hostnames (and their subdomains) of the
// provider's endpoints.
export const S3_PROVIDERS = [
  {
    id: 'r2',
    name: 'Cloudflare R2',
    region: 'auto',
    endpointPlaceholder: 'https://<account-id>.r2.cloudflarestorage.com',
    domains: ['r2.cloudflarestorage.com'],
    guideHash: '#cloudflare-r2',
  },
  {
    id: 'aws',
    name: 'AWS S3',
    region: 'us-east-1',
    endpointPlaceholder: 'https://s3.us-east-1.amazonaws.com',
    domains: ['amazonaws.com', 'amazonaws.com.cn'],
    guideHash: '#aws-s3',
  },
  {
    id: 'b2',
    name: 'Backblaze B2',
    region: 'us-west-004',
    endpointPlaceholder: 'https://s3.us-west-004.backblazeb2.com',
    domains: ['backblazeb2.com'],
    guideHash: '#backblaze-b2',
  },
  {
    id: 'custom',
    name: 'MinIO / Other',
    region: 'us-east-1',
    endpointPlaceholder: 'https://minio.example.com',
    domains: [],
    guideHash: '#minio--other',
  },
];
const CUSTOM = S3_PROVIDERS.at(-1);

export function stepIndex(step) {
  const index = STEPS.indexOf(step);
  return index === -1 ? 0 : index;
}

export function nextStep(step) {
  return STEPS[Math.min(stepIndex(step) + 1, STEPS.length - 1)];
}

export function prevStep(step) {
  return STEPS[Math.max(stepIndex(step) - 1, 0)];
}

// Guesses which provider preset matches an existing endpoint URL, so reopening onboarding
// highlights the right card. Matches on the hostname, so a domain in the path or query, or
// as a prefix of another host, does not count.
export function detectProvider(endpoint) {
  const value = endpoint.trim();
  if (!value) return S3_PROVIDERS[0];
  let hostname;
  try {
    hostname = new URL(endpointOrigin(value)).hostname;
  } catch {
    return CUSTOM;
  }
  const serves = (domain) => hostname === domain || hostname.endsWith(`.${domain}`);
  return S3_PROVIDERS.find((provider) => provider.domains.some(serves)) || CUSTOM;
}

// The region after switching from one provider preset to another: the new preset's, unless
// someone typed their own.
export function switchRegion(region, from, to) {
  const typed = region.trim();
  return !typed || typed === from.region ? to.region : region;
}

// Short summary lines for the final step of onboarding. `imports` are the counts of each import
// (readImport); `sync` is null while sync is off.
export function summariseSetup({ keepAfterRestore, imports, sync }) {
  const total = (key) => imports.reduce((sum, counts) => sum + counts[key], 0);
  return [
    `Keep collections after restoring: ${keepAfterRestore ? 'on' : 'off'}`,
    formatImportSummary({ tabs: total('tabs'), collections: total('collections'), folders: total('folders') }),
    sync ? `Sync: on (${sync.bucket}${sync.encrypted ? ', encrypted' : ''})` : 'Sync: off',
  ].filter(Boolean);
}

// Whether clicking Next on the sync step should save and enable sync rather than advancing as-is:
// details were entered (beyond the default region/folder) and differ from the last saved config, or
// a passphrase was typed.
export function shouldSubmitSync({ saved, form, provider, passphrase, confirm }) {
  const hasInput = Boolean(passphrase || confirm) || CREDENTIAL_FIELDS.some((field) => form[field].trim() !== '');
  if (!hasInput) return false;
  if (passphrase || confirm) return true;
  const current = readSyncForm(form, provider);
  const baseline = readSyncForm(saved, detectProvider(saved.endpoint));
  return ALL_SYNC_FIELDS.some((field) => current[field] !== baseline[field]);
}
