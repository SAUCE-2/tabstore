import { failure, info, plural } from '../../lib/format.js';
import { prepareSyncEndpoint, testSyncConnection } from '../../lib/sync.js';
import { TextField } from './Controls.jsx';

const FIELDS = [
  { field: 'endpoint', id: 'endpoint', label: 'Endpoint', type: 'url' },
  { field: 'region', id: 'region', label: 'Region' },
  { field: 'bucket', id: 'bucket', label: 'Bucket' },
  { field: 'folder', id: 'folder', label: 'Folder' },
  { field: 'accessKeyId', id: 'access-key', label: 'Access key ID' },
  { field: 'secretAccessKey', id: 'secret-key', label: 'Secret access key', type: 'password' },
];

// The bucket settings of a sync form, with the provider preset's endpoint and region as placeholders.
export function SyncFields({ idPrefix, form, provider, onChange }) {
  const placeholders = { endpoint: provider.endpointPlaceholder, region: provider.region };
  return FIELDS.map(({ field, id, label, type = 'text' }) => (
    <TextField
      key={field}
      id={idPrefix + id}
      label={label}
      type={type}
      autoComplete="off"
      placeholder={placeholders[field]}
      value={form[field]}
      onChange={(event) => onChange({ [field]: event.target.value })}
    />
  ));
}

// Call it from a click handler before any await: Firefox asks for the endpoint permission only
// during the click.
export async function endpointReady(config, show) {
  const check = await prepareSyncEndpoint(config);
  if (!check.ok) show(failure(check.error));
  return check.ok;
}

export async function testConnection(config, show) {
  if (!(await endpointReady(config, show))) return;
  show(info('Testing connection…'));
  try {
    const { count } = await testSyncConnection(config);
    show(info(`Connection succeeded (${plural(count, 'object')} in folder).`));
  } catch (error) {
    show(failure(`Connection failed: ${error.message}`));
  }
}
