import { ThemeToggleButton } from '@redrop/ui/components/theme-toggle-button'
import { useTheme } from '../../hooks/use-theme.ts'

export function ThemeToggle() {
  const { shown, toggle } = useTheme()
  return <ThemeToggleButton theme={shown} onToggle={toggle} />
}
