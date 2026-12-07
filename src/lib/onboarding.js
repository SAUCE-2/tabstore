// Pure logic for the onboarding flow: step order, S3-compatible provider presets and setup
// summary. No browser APIs, so it is unit-tested in test/onboarding.test.js.

import { formatImportSummary } from './collections.js';
import { endpointOrigin } from './s3.js';

export const STEPS = ['preferences', 'sync', 'done'];

export const S3_PROVIDERS = [
  {
    id: 'r2',
    name: 'Cloudflare R2',
    region: 'auto',
    endpointPlaceholder: 'https://<account-id>.r2.cloudflarestorage.com',
  },
  {
    id: 'aws',
    name: 'AWS S3',
    region: 'us-east-1',
    endpointPlaceholder: 'https://s3.us-east-1.amazonaws.com',
  },
  {
    id: 'b2',
    name: 'Backblaze B2',
    region: 'us-west-004',
    endpointPlaceholder: 'https://s3.us-west-004.backblazeb2.com',
  },
  {
    id: 'custom',
    name: 'MinIO / Other',
    region: 'us-east-1',
    endpointPlaceholder: 'https://minio.example.com',
  },
];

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

export function providerById(id) {
  return S3_PROVIDERS.find((p) => p.id === id) ?? S3_PROVIDERS[0];
}

const PROVIDER_DOMAINS = [
  ['r2', 'r2.cloudflarestorage.com'],
  ['aws', 'amazonaws.com'],
  ['aws', 'amazonaws.com.cn'],
  ['b2', 'backblazeb2.com'],
];

// Guesses which provider preset matches an existing endpoint URL, so reopening onboarding
// highlights the right card. Matches on the hostname, so a domain in the path or query, or
// as a prefix of another host, does not count.
export function detectProvider(endpoint) {
  const value = (endpoint ?? '').trim();
  if (!value) return 'r2';
  let hostname;
  try {
    hostname = new URL(endpointOrigin(value)).hostname;
  } catch {
    return 'custom';
  }
  const match = PROVIDER_DOMAINS.find(
    ([, domain]) => hostname === domain || hostname.endsWith(`.${domain}`),
  );
  return match ? match[0] : 'custom';
}

// Short summary lines for the final step of onboarding.
export function summariseSetup({
  keepAfterRestore = false,
  importedTabs = 0,
  importedCollections = 0,
  importedFolders = 0,
  syncEnabled = false,
  syncBucket = '',
  syncEncrypted = false,
} = {}) {
  const items = [
    `Keep collections after restoring: ${keepAfterRestore ? 'on' : 'off'}`,
  ];
  const importSummary = formatImportSummary({
    tabs: importedTabs,
    collections: importedCollections,
    folders: importedFolders,
  });
  if (importSummary) items.push(importSummary);
  items.push(
    syncEnabled && syncBucket.trim()
      ? `Sync: on (${syncBucket.trim()}${syncEncrypted ? ', encrypted' : ''})`
      : 'Sync: off',
  );
  return items;
}
