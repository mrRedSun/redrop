import { MoonIcon, SunIcon } from 'lucide-react'
import { Button } from './ui/button'

export interface ThemeToggleButtonProps {
  readonly theme: 'light' | 'dark'
  readonly onToggle: () => void
  readonly className?: string
  readonly label?: string
}

/**
 * Canonical light/dark theme toggle button built on @redrop/ui Button and Lucide icons.
 * Each surface supplies its own theme state and storage rule via props.
 */
export function ThemeToggleButton({ theme, onToggle, className, label }: ThemeToggleButtonProps) {
  const text = label ?? (theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme')
  return (
    <Button
      type="button"
      variant="ghost"
      size="icon-sm"
      aria-label={text}
      title={text}
      onClick={onToggle}
      className={className}
    >
      {theme === 'dark' ? <SunIcon aria-hidden /> : <MoonIcon aria-hidden />}
    </Button>
  )
}
