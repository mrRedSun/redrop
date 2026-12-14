import { MoonIcon, SunIcon } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useTheme } from '../../hooks/use-theme.ts'

export function ThemeToggle() {
  const { shown, toggle } = useTheme()
  const label = shown === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'
  return (
    <Button variant="ghost" size="icon-sm" aria-label={label} title={label} onClick={toggle}>
      {shown === 'dark' ? <SunIcon /> : <MoonIcon />}
    </Button>
  )
}
