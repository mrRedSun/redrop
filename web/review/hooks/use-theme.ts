// The page theme: the system's until the reviewer toggles it.
import { useCallback, useEffect, useState } from 'react'
import { applyTheme, readPreference, resolveTheme, toggledPreference, writePreference, type ResolvedTheme, type ThemePreference } from '../theme/theme.ts'

const DARK_QUERY = '(prefers-color-scheme: dark)'

function storage(): Storage | null {
  try {
    return window.localStorage
  } catch {
    return null
  }
}

export function useTheme(): { readonly shown: ResolvedTheme; readonly toggle: () => void } {
  const [preference, setPreference] = useState<ThemePreference>(() => readPreference(storage()))
  const [systemDark, setSystemDark] = useState(() => window.matchMedia(DARK_QUERY).matches)

  useEffect(() => {
    const query = window.matchMedia(DARK_QUERY)
    const onChange = () => setSystemDark(query.matches)
    query.addEventListener('change', onChange)
    return () => query.removeEventListener('change', onChange)
  }, [])

  useEffect(() => {
    applyTheme(document.documentElement, preference)
  }, [preference])

  const shown = resolveTheme(preference, systemDark)
  const toggle = useCallback(() => {
    const next = toggledPreference(shown)
    writePreference(storage(), next)
    setPreference(next)
  }, [shown])
  return { shown, toggle }
}
