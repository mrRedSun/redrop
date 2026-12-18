// Light and dark: the system preference unless the reviewer picks one. The
// choice is a data-theme attribute on the root, which redrop's generated
// tokens (src/theme.gen.css, shared/tokens.css) already follow, and it is
// remembered in this browser when storage works.
export type ThemePreference = 'system' | 'light' | 'dark'
export type ResolvedTheme = 'light' | 'dark'

const STORAGE_KEY = 'redrop.review.theme'

interface PreferenceStorage {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
  removeItem(key: string): void
}

export function resolveTheme(preference: ThemePreference, systemDark: boolean): ResolvedTheme {
  return preference === 'system' ? (systemDark ? 'dark' : 'light') : preference
}

/** The toggle picks the opposite of what is shown now. */
export function toggledPreference(shown: ResolvedTheme): ThemePreference {
  return shown === 'dark' ? 'light' : 'dark'
}

export function applyTheme(root: { readonly dataset: DOMStringMap }, preference: ThemePreference): void {
  if (preference === 'system') delete root.dataset.theme
  else root.dataset.theme = preference
}

/** This origin's localStorage, or null where the browser refuses it. */
export function pageStorage(): Storage | null {
  try {
    return window.localStorage
  } catch {
    return null
  }
}

export function readPreference(storage: PreferenceStorage | null): ThemePreference {
  try {
    const value = storage?.getItem(STORAGE_KEY)
    return value === 'light' || value === 'dark' ? value : 'system'
  } catch {
    return 'system'
  }
}

export function writePreference(storage: PreferenceStorage | null, preference: ThemePreference): void {
  try {
    if (preference === 'system') storage?.removeItem(STORAGE_KEY)
    else storage?.setItem(STORAGE_KEY, preference)
  } catch {
    // The choice still applies to this page load.
  }
}
