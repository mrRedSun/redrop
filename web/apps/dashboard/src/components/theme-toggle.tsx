import { useSyncExternalStore } from 'react'
import { useTheme } from 'next-themes'
import { ThemeToggleButton } from '@redrop/ui/components/theme-toggle-button'

const subscribe = () => () => {}

/** Header light/dark toggle backed by next-themes. */
export function ThemeToggle({ className }: { className?: string }) {
  const { resolvedTheme, setTheme } = useTheme()
  const mounted = useSyncExternalStore(subscribe, () => true, () => false)
  const current: 'light' | 'dark' = mounted && resolvedTheme === 'dark' ? 'dark' : 'light'
  return (
    <ThemeToggleButton
      theme={current}
      onToggle={() => setTheme(current === 'dark' ? 'light' : 'dark')}
      className={className}
    />
  )
}
