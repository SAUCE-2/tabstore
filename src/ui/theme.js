// Syncs the browser's prefers-color-scheme preference to Kumo's data-mode attribute so both
// Kumo's light-dark() tokens and [data-mode="dark"] rules track light/dark mode live.
export function initTheme() {
  const media = window.matchMedia('(prefers-color-scheme: dark)');
  const apply = () => {
    document.documentElement.dataset.mode = media.matches ? 'dark' : 'light';
  };
  apply();
  media.addEventListener('change', apply);
  return () => media.removeEventListener('change', apply);
}
