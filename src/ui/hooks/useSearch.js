import { useCallback, useEffect, useRef, useState } from 'react';
import { shouldFocusSearch } from '../../lib/shortcuts.js';

// The search the page opened with (tabstore.html?search=…, from the address bar keyword), taken
// out of the address so a reload doesn't repeat it.
function takeSearchParam() {
  const params = new URLSearchParams(location.search);
  if (!params.has('search')) return '';
  history.replaceState(null, '', location.pathname + location.hash);
  return params.get('search');
}

// The search field's text, and "/" to focus it.
export function useSearch() {
  const [initial] = useState(takeSearchParam);
  const [query, setQuery] = useState(initial);
  const inputRef = useRef(null);

  const clear = useCallback(() => {
    if (inputRef.current) inputRef.current.value = '';
    setQuery('');
  }, []);

  useEffect(() => {
    const onKeyDown = (event) => {
      if (!shouldFocusSearch(event)) return;
      event.preventDefault();
      inputRef.current?.focus();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  return { initial, query, setQuery, clear, inputRef };
}
