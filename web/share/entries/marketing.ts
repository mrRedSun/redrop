import '../styles/pages/marketing.css'
import { toggleTheme } from '../theme.ts'

// Entry for the product landing page on the content apex, served only when
// REDROP_MARKETING_PAGE is on. The page works without it: the showcase tabs
// are anchor links over :target, the commands are selectable text, and the
// theme follows the system. This script adds a theme switch, ARIA tabs with
// arrow-key navigation, and copy buttons. It fetches nothing and holds no
// URL; every link is in the Go template.

function themeSwitch(): void {
  const button = document.querySelector<HTMLButtonElement>('[data-share-theme]')
  if (!button) return
  button.hidden = false
  button.addEventListener('click', () => {
    toggleTheme(document.documentElement, matchMedia('(prefers-color-scheme: dark)').matches)
  })
}

// showcase turns the tab links into an ARIA tab list: one panel shown at a
// time, the selected tab in the tab order, arrows, Home and End moving
// between tabs. A link's own fragment (#show-review) picks the first panel.
function showcase(root: HTMLElement): void {
  const list = root.querySelector<HTMLElement>('[data-tabs]')
  const tabs = [...root.querySelectorAll<HTMLAnchorElement>('[data-tab]')]
  const panels = tabs.map(tab => document.getElementById(tab.dataset.tab ?? ''))
  if (!list || tabs.length === 0 || panels.some(panel => !panel)) return
  list.setAttribute('role', 'tablist')
  tabs.forEach((tab, i) => {
    const panel = panels[i]!
    tab.id = `tab-${panel.id}`
    tab.setAttribute('role', 'tab')
    tab.setAttribute('aria-controls', panel.id)
    panel.setAttribute('role', 'tabpanel')
    panel.setAttribute('aria-labelledby', tab.id)
    panel.removeAttribute('aria-label')
    panel.tabIndex = 0
  })
  const select = (index: number, focus: boolean) => {
    tabs.forEach((tab, i) => {
      const on = i === index
      tab.setAttribute('aria-selected', String(on))
      tab.tabIndex = on ? 0 : -1
      panels[i]!.hidden = !on
    })
    if (focus) tabs[index]!.focus()
  }
  list.addEventListener('click', event => {
    const tab = (event.target as Element).closest<HTMLAnchorElement>('[data-tab]')
    if (!tab) return
    event.preventDefault()
    select(tabs.indexOf(tab), false)
  })
  list.addEventListener('keydown', event => {
    const current = tabs.indexOf(document.activeElement as HTMLAnchorElement)
    if (current < 0) return
    const next = { ArrowRight: current + 1, ArrowDown: current + 1, ArrowLeft: current - 1, ArrowUp: current - 1, Home: 0, End: tabs.length - 1 }[event.key]
    if (next === undefined) return
    event.preventDefault()
    select((next + tabs.length) % tabs.length, true)
  })
  const linked = panels.findIndex(panel => `#${panel!.id}` === location.hash)
  select(Math.max(linked, 0), false)
  root.dataset.ready = ''
}

// copyButtons shows each copy button whose source exists, and copies that
// element's text. Where the clipboard is refused, it selects the text for
// the visitor to copy. status announces the result to screen readers.
function copyButtons(status: HTMLElement | null): void {
  for (const button of document.querySelectorAll<HTMLButtonElement>('[data-copy]')) {
    const source = document.getElementById(button.dataset.copy ?? '')
    if (!source) continue
    const label = button.textContent
    let reset: number | undefined
    const say = (text: string) => {
      button.textContent = text
      if (status) status.textContent = text
      clearTimeout(reset)
      reset = window.setTimeout(() => { button.textContent = label }, 1800)
    }
    button.hidden = false
    button.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(source.textContent ?? '')
        say('Copied')
      } catch {
        getSelection()?.selectAllChildren(source)
        say('Selected')
      }
    })
  }
}

themeSwitch()
const root = document.querySelector<HTMLElement>('[data-showcase]')
if (root) showcase(root)
copyButtons(document.querySelector<HTMLElement>('[data-copy-status]'))
