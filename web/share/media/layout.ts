// Media sizing: the Fit / Actual size / Theater toolbar, the remembered mode,
// and the measured preview height. CSS provides the no-JS height; after
// enhancement the actual wrapped title, mode row and controls are measured,
// including an older-version banner.
import { Scope, type BrowserWindow, type Dispose } from '../lifecycle.ts'
import type { MediaPageData } from '../page-data.ts'
import { element, setPressed, textButton } from './controls.ts'
import { fitHeight, isMode, MODE_STORAGE_KEY, MODES, type MediaMode } from './state.ts'

export interface MediaLayout {
  tools: HTMLDivElement // the toolbar above the preview
  mode(): MediaMode
  setMode(mode: MediaMode): void
  zoom(): void // toggle between actual size and the last fitted mode
  fit(): void
  setStage(stage: HTMLElement): void // the element that scrolls in actual size
  // onMode calls fn after every mode change until the returned Dispose runs.
  onMode(fn: (mode: MediaMode) => void): Dispose
  dispose: Dispose
}

// Storage is optional: blocked storage (some private windows) throws.
function savedMode(win: BrowserWindow): MediaMode | null {
  try {
    const saved = win.localStorage.getItem(MODE_STORAGE_KEY)
    return isMode(saved) ? saved : null
  } catch {
    return null
  }
}

function saveMode(win: BrowserWindow, mode: MediaMode): void {
  try {
    win.localStorage.setItem(MODE_STORAGE_KEY, mode)
  } catch {
    // Render normally when storage is blocked.
  }
}

const px = (value: string) => parseFloat(value) || 0

export function mountLayout(data: MediaPageData, win: BrowserWindow): MediaLayout {
  const { card, preview } = data
  const doc = card.ownerDocument
  const scope = new Scope()
  const choices = new Map<MediaMode, HTMLButtonElement>()
  const listeners = new Set<(mode: MediaMode) => void>()
  scope.add(() => listeners.clear())
  let mode: MediaMode = savedMode(win) ?? 'fit'
  let previousFit: MediaMode = mode === 'actual' ? 'fit' : mode
  let stage: HTMLElement = preview

  const tools = element(doc, 'div', 'rd-media-tools')
  const sizes = element(doc, 'div', 'rd-size-options')
  sizes.setAttribute('role', 'group')
  sizes.setAttribute('aria-label', 'Media size')
  for (const { mode: choice, label } of MODES) {
    const b = textButton(doc, label, label)
    scope.listen(b, 'click', () => setMode(choice))
    choices.set(choice, b)
    sizes.appendChild(b)
  }
  choices.get('theater')!.title = 'Theater (T)'
  tools.appendChild(sizes)

  const fit = () => {
    const style = (e: Element) => win.getComputedStyle(e)
    let below = px(style(doc.body).paddingBottom) + px(style(card).paddingBottom)
    const foot = card.querySelector('.foot')
    if (foot) below += foot.getBoundingClientRect().height + px(style(foot).marginTop)
    const height = fitHeight(win.innerHeight, preview.getBoundingClientRect().top, win.scrollY, below)
    preview.style.setProperty('--viewer-media-height', `${height}px`)
  }

  const setMode = (next: MediaMode) => {
    mode = next
    if (next !== 'actual') previousFit = next
    card.setAttribute('data-media-mode', next)
    for (const [choice, b] of choices) setPressed(b, choice === next)
    stage.scrollLeft = 0
    stage.scrollTop = 0
    saveMode(win, next)
    for (const fn of listeners) fn(next)
    fit()
  }

  scope.add(() => {
    tools.remove()
    doc.body.classList.remove('rd-file-media')
    card.removeAttribute('data-media-mode')
    preview.style.removeProperty('--viewer-media-height')
  })
  try {
    doc.body.classList.add('rd-file-media')
    card.insertBefore(tools, preview)
    scope.listen(win, 'resize', fit)
    if (win.visualViewport) scope.listen(win.visualViewport, 'resize', fit)
    if (typeof win.ResizeObserver === 'function') {
      const observer = new win.ResizeObserver(fit)
      scope.add(() => observer.disconnect())
      observer.observe(tools)
      const row = card.querySelector('.row')
      if (row) observer.observe(row)
    }
  } catch (error) {
    scope.dispose()
    throw error
  }

  return {
    tools,
    mode: () => mode,
    setMode,
    zoom: () => setMode(mode === 'actual' ? previousFit : 'actual'),
    fit,
    setStage: next => { stage = next },
    onMode: fn => {
      listeners.add(fn)
      return () => listeners.delete(fn)
    },
    dispose: scope.dispose,
  }
}
