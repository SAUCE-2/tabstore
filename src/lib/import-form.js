// Pure decisions behind the import forms on the Options and setup pages.

import { formatImportSummary, parseImport } from './collections.js';
import { plural } from './format.js';

export const importFormat = (file) =>
  file.name.toLowerCase().endsWith('.json') || file.type === 'application/json' ? 'json' : 'auto';

// The collections and folders importing `text` adds, how many, and the line saying so, with how many
// of a backup's tabs were left out; or
// { error } with the reason it adds nothing.
export function readImport(text, format = 'auto') {
  let imported;
  try {
    imported = parseImport(text, { format });
  } catch (error) {
    return { error: error.message };
  }
  const { collections, folders, skipped } = imported;
  const leftOut = skipped ? ` Left out ${plural(skipped, 'unsupported tab')}.` : '';
  if (!collections.length && !folders.length) return { error: leftOut ? `No tabs imported.${leftOut}` : 'No valid links found to import.' };
  const counts = {
    tabs: collections.reduce((sum, c) => sum + c.tabs.length, 0),
    collections: collections.length,
    folders: folders.length,
  };
  return { collections, folders, counts, summary: formatImportSummary(counts) + leftOut };
}
