// Pure logic for the onboarding flow: step order, S3-compatible provider presets and setup
// summary. No browser APIs, so it is unit-tested in test/onboarding.test.js.

export const STEPS = ['welcome', 'preferences', 'sync', 'done'];

export const S3_PROVIDERS = [
  {
    id: 'r2',
    name: 'Cloudflare R2',
    region: 'auto',
    endpointPlaceholder: 'https://<account-id>.r2.cloudflarestorage.com',
    help: 'Create an R2 API token with Object Read & Write access for your bucket in the Cloudflare dashboard.',
  },
  {
    id: 'aws',
    name: 'AWS S3',
    region: 'us-east-1',
    endpointPlaceholder: 'https://s3.us-east-1.amazonaws.com',
    help: 'Use the regional S3 endpoint for your bucket and an IAM access key scoped to that bucket.',
  },
  {
    id: 'b2',
    name: 'Backblaze B2',
    region: 'us-west-004',
    endpointPlaceholder: 'https://s3.us-west-004.backblazeb2.com',
    help: 'Copy the S3-compatible endpoint from your bucket details and create an application key for that bucket.',
  },
  {
    id: 'custom',
    name: 'MinIO / Other',
    region: 'us-east-1',
    endpointPlaceholder: 'https://minio.example.com',
    help: 'Enter the base URL of any S3-compatible server. Path-style requests are used and no CORS rules are needed.',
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

// Guesses which provider preset matches an existing endpoint URL, so reopening onboarding
// highlights the right card.
export function detectProvider(endpoint) {
  const value = (endpoint ?? '').trim().toLowerCase();
  if (!value) return 'r2';

  const matchesHost = (host, domain) => host === domain || host.endsWith(`.${domain}`);

  let host = '';
  try {
    host = new URL(value).hostname.toLowerCase();
  } catch {
    try {
      host = new URL(`https://${value}`).hostname.toLowerCase();
    } catch {
      return 'custom';
    }
  }

  if (matchesHost(host, 'r2.cloudflarestorage.com')) return 'r2';
  if (matchesHost(host, 'amazonaws.com')) return 'aws';
  if (matchesHost(host, 'backblazeb2.com')) return 'b2';
  return 'custom';
}

const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

// Short summary lines for the final step of onboarding.
export function summariseSetup({
  keepAfterRestore = false,
  importedTabs = 0,
  importedCollections = 0,
  syncEnabled = false,
  syncBucket = '',
} = {}) {
  const items = [
    keepAfterRestore
      ? 'Restoring a collection keeps it saved in TabStore.'
      : 'Restoring a collection removes it once opened (unless it is locked).',
  ];
  if (importedCollections > 0) {
    items.push(`Imported ${plural(importedTabs, 'tab')} in ${plural(importedCollections, 'collection')}.`);
  }
  items.push(
    syncEnabled && syncBucket.trim()
      ? `S3-compatible sync is enabled for bucket “${syncBucket.trim()}”.`
      : 'S3-compatible sync is off — you can turn it on anytime in Options.',
  );
  return items;
}
