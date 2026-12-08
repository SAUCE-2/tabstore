import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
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
    // Ignore transient storage failures on teardown.
  }
}

// The saved collections and folders, the URL display setting and cached favicons, kept up to date
// as storage changes. `onLoad` (stable) gets the first { collections, folders } in the render that
// sets `initialised`, and html[data-ready] marks that render for the browser tests.
export function useTabStoreData(onLoad) {
  const [initialised, setInitialised] = useState(false);
  const [saved, setSaved] = useState({ collections: [], folders: [] });
  const [favicons, setFavicons] = useState(emptyFaviconCache);
  const [urlDisplay, setUrlDisplay] = useState('full');
  const reads = useRef(0);

  // A read that a later one overtook returns its tree but doesn't show it.
  const loadTree = useCallback(async () => {
    const read = ++reads.current;
    const next = sorted(await getTree());
    if (read === reads.current) setSaved(next);
    return next;
  }, []);

  useEffect(() => {
    let live = true;
    const read = ++reads.current;
    Promise.all([getSettings(), getTree(), loadFavicons()])
      .then(([settings, tree, icons]) => {
        if (!live) return;
        const next = sorted(tree);
        setUrlDisplay(settings.urlDisplay);
        if (read === reads.current) setSaved(next);
        setFavicons(icons);
        onLoad(next);
        setInitialised(true);
      })
      .catch(() => {
        if (live) setInitialised(true);
      });
    const unsubscribe = onStorageChanged((changes) => follow(changes, { setUrlDisplay, setFavicons, loadTree }));
    return () => {
      live = false;
      unsubscribe();
    };
  }, [loadTree, onLoad]);

  useLayoutEffect(() => {
    document.body.dataset.urlDisplay = urlDisplay;
  }, [urlDisplay]);

  useEffect(() => {
    if (initialised) document.documentElement.dataset.ready = 'true';
  }, [initialised]);

  return { initialised, ...saved, setSaved, favicons, urlDisplay, loadTree };
}
