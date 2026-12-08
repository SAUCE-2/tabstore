// Pure decisions behind the import forms on the Options and setup pages.

import { formatImportSummary, parseImport } from './collections.js';

export const importFormat = (file) =>
  file.name.toLowerCase().endsWith('.json') || file.type === 'application/json' ? 'json' : 'auto';

// The collections and folders importing `text` adds, how many, and the line saying so; or
// { error } with the reason it adds nothing.
export function readImport(text, format = 'auto') {
  let imported;
  try {
    imported = parseImport(text, { format });
  } catch (error) {
    return { error: error.message };
  }
  const { collections, folders } = imported;
  if (!collections.length && !folders.length) return { error: 'No valid links found to import.' };
  const counts = {
    tabs: collections.reduce((sum, c) => sum + c.tabs.length, 0),
    collections: collections.length,
    folders: folders.length,
  };
  return { collections, folders, counts, summary: formatImportSummary(counts) };
}
