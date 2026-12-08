// Wording shared by the pages: counts, dates, collection names and status lines.

export const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });
export const formatDate = (time) => dateFormat.format(time);

export const collectionLabel = (collection) => collection.name || formatDate(collection.createdAt);

// A line of status text on a page, shown in red when it reports a failure.
export const info = (text) => ({ text, isError: false });
export const failure = (text) => ({ text, isError: true });
