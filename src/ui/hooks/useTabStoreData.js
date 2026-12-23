import { useCallback, useEffect, useLayoutEffect, useReducer, useRef, useState } from 'react';
import { isFirefox } from '../../lib/actions.js';
import { starredFirst } from '../../lib/collections.js';
import { emptyFaviconCache } from '../../lib/favicons.js';
import { FAVICONS_KEY, getFavicons, getSettings, getTree, onStorageChanged, touchesTree } from '../../lib/store.js';

// Only Firefox caches favicons in storage; Chromium serves them from _favicon.
const loadFavicons = () => (isFirefox ? getFavicons() : Promise.resolve(emptyFaviconCache()));
const sorted = ({ collections, folders }) => ({ collections: starredFirst(collections), folders });

// Re-reads what a storage change touched.
async function follow(changes, { setUrlDisplay, setFavicons, loadTree }) {
  try {
    if ('settings' in changes) setUrlDisplay((await getSettings()).urlDisplay);
    if (isFirefox && FAVICONS_KEY in changes) setFavicons(await getFavicons());
    if (touchesTree(changes)) await loadTree();
  } catch {
    // loadTree has marked the tree unread; the rest keeps what it last showed.
  }
}

// The saved collections and folders, the URL display setting and cached favicons, kept up to date
// as storage changes. `onLoad` (stable) gets the first { collections, folders } in the render that
// sets `initialised`, and html[data-ready] marks that render for the browser tests. While the tree
// can't be read, `failed` is set, so the page never shows it as empty or passes an old one off as
// current, and `retry` reads it all again.
export function useTabStoreData(onLoad) {
  const [initialised, setInitialised] = useState(false);
  const [failed, setFailed] = useState(false);
  const [attempt, retry] = useReducer((n) => n + 1, 0);
  const [saved, setSaved] = useState({ collections: [], folders: [] });
  const [favicons, setFavicons] = useState(emptyFaviconCache);
  const [urlDisplay, setUrlDisplay] = useState('full');
  const reads = useRef(0);

  // A read that a later one overtook returns its tree but doesn't show it.
  const loadTree = useCallback(async () => {
    const read = ++reads.current;
    try {
      const next = sorted(await getTree());
      if (read === reads.current) {
        setSaved(next);
        setFailed(false);
      }
      return next;
    } catch (error) {
      if (read === reads.current) setFailed(true);
      throw error;
    }
  }, []);

  useEffect(() => {
    let live = true;
    let unread = false;
    const read = ++reads.current;
    Promise.all([getSettings(), getTree(), loadFavicons().catch(emptyFaviconCache)])
      .then(([settings, tree, icons]) => {
        if (!live) return;
        const next = sorted(tree);
        setUrlDisplay(settings.urlDisplay);
        if (read === reads.current) setSaved(next);
        setFavicons(icons);
        onLoad(next);
        setFailed(false);
        setInitialised(true);
      })
      .catch(() => {
        if (!live) return;
        unread = true;
        setFailed(true);
      });
    const unsubscribe = onStorageChanged((changes) => (unread ? retry() : follow(changes, { setUrlDisplay, setFavicons, loadTree })));
    return () => {
      live = false;
      unsubscribe();
    };
  }, [loadTree, onLoad, attempt]);

  useLayoutEffect(() => {
    document.body.dataset.urlDisplay = urlDisplay;
  }, [urlDisplay]);

  useEffect(() => {
    if (initialised || failed) document.documentElement.dataset.ready = 'true';
  }, [initialised, failed]);

  return { initialised, failed, retry, ...saved, setSaved, favicons, urlDisplay, loadTree };
}
