// Origin-local, non-persistent preference. No session, transport or artifact DOM.
export function toggleTheme(root: Pick<HTMLElement, 'dataset'>, systemDark: boolean): void {
  const dark = root.dataset.theme === 'dark' || (!root.dataset.theme && systemDark)
  root.dataset.theme = dark ? 'light' : 'dark'
}
