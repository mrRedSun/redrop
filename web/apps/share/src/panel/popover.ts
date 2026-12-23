// The info panel's open state. Browsers with the Popover API open it natively
// through the button's popovertarget; this module only reports the native
// toggle events. Without the API, CSS swaps the button for a details toggle
// that opens the panel without JS; the fallback here keeps the details, the
// panel's hidden state (for browsers whose CSS can't tell) and the button in
// step, and adds Escape and outside clicks, with the same notifications.
import { Scope, type Dispose } from '@redrop/render-workers/lifecycle'
import type { PanelPageData } from '../page-data.ts'

export interface PanelToggle {
  isOpen(): boolean
  // onToggle calls fn with the new state after every open and close.
  onToggle(fn: (open: boolean) => void): Dispose
}

export interface MountedPanel {
  toggle: PanelToggle
  dispose: Dispose
}

function supportsPopover(panel: HTMLElement): boolean {
  return typeof panel.showPopover === 'function'
}

export function mountPanel(data: PanelPageData, doc: Document): MountedPanel {
  return supportsPopover(data.panel) ? nativePanel(data) : fallbackPanel(data, doc)
}

function nativePanel({ panel }: PanelPageData): MountedPanel {
  const scope = new Scope()
  return {
    toggle: {
      isOpen: () => panel.matches(':popover-open'),
      onToggle(fn) {
        const listener = (event: ToggleEvent) => fn(event.newState === 'open')
        panel.addEventListener('toggle', listener)
        const remove = () => panel.removeEventListener('toggle', listener)
        scope.add(remove)
        return remove
      },
    },
    dispose: scope.dispose,
  }
}

function fallbackPanel({ button, toggle: details, panel }: PanelPageData, doc: Document): MountedPanel {
  const scope = new Scope()
  const listeners = new Set<(open: boolean) => void>()
  const summary = details.querySelector('summary')
  let open = details.open
  const sync = (next: boolean) => {
    panel.hidden = !next
    button.setAttribute('aria-expanded', String(next))
    if (details.open !== next) details.open = next
    if (next === open) return
    open = next
    for (const fn of [...listeners]) fn(open)
  }
  sync(open)
  button.setAttribute('aria-controls', panel.id)
  // A click on the summary toggles the details natively; its toggle event
  // arrives after the change.
  scope.listen(details, 'toggle', () => sync(details.open))
  scope.listen(button, 'click', () => sync(!open))
  scope.listen(doc, 'keydown', (event: KeyboardEvent) => {
    if (!open || event.key !== 'Escape') return
    sync(false)
    // Focus returns to whichever control the page shows.
    ;(summary && summary.getClientRects().length > 0 ? summary : button).focus()
  })
  scope.listen(doc, 'pointerdown', (event: PointerEvent) => {
    const target = event.target
    if (open && target instanceof Node && !panel.contains(target) && !button.contains(target) && !details.contains(target)) sync(false)
  })
  scope.add(() => {
    listeners.clear()
    panel.hidden = false
    button.removeAttribute('aria-expanded')
    button.removeAttribute('aria-controls')
  })
  return {
    toggle: {
      isOpen: () => open,
      onToggle(fn) {
        listeners.add(fn)
        return () => listeners.delete(fn)
      },
    },
    dispose: scope.dispose,
  }
}
