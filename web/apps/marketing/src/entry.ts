// The content apex's landing page (internal/content/templates/marketing.html,
// REDROP_MARKETING_PAGE). This eager entry stays small: the theme switch, the
// copy buttons, the hero CLI command switcher, and the real info panel in the
// hero, whose feedback form posts to an in-page endpoint (local-feedback.ts)
// and whose older versions show the real version notice. The live components
// below the hero are a lazy chunk (islands.tsx), fetched when the first one
// nears the viewport or the browser is idle. Without JavaScript the page keeps
// its server-rendered fallbacks.
import './marketing.css'
import { browserTimers } from '@redrop/render-workers/lifecycle'
import { mountPanelFeatures } from '@redrop/share/panel'
import { toggleTheme } from '@redrop/share/theme'
import { commentStore } from './comments.ts'
import { mountCmdSwitcher, mountExampleFilter, mountVersionSync, scheduleIslands } from './hero-controls.ts'
import { localFeedback } from './local-feedback.ts'

const doc = document
const fixtureNow = Date.parse(doc.body.dataset.mkNow ?? '')
const now = () => (Number.isNaN(fixtureNow) ? Date.now() : fixtureNow)
const comments = commentStore(doc)

// The theme switch: an origin-local, per-page choice, as on the apex card.
const themeButton = doc.querySelector<HTMLButtonElement>('[data-mk-theme]')
if (themeButton) {
  themeButton.hidden = false
  themeButton.addEventListener('click', () => toggleTheme(doc.documentElement, matchMedia('(prefers-color-scheme: dark)').matches))
}

// Copy buttons: the text of the element they name. When the clipboard
// refuses, the text is selected for a manual copy instead.
const copyStatus = doc.querySelector<HTMLElement>('[data-mk-copy-status]')
for (const button of doc.querySelectorAll<HTMLButtonElement>('[data-mk-copy]')) {
  const source = doc.getElementById(button.dataset.mkCopy ?? '')
  if (!source) continue
  button.hidden = false
  const label = button.textContent
  button.addEventListener('click', async () => {
    let said = 'Copied'
    try {
      await navigator.clipboard.writeText(source.textContent ?? '')
    } catch {
      doc.getSelection()?.selectAllChildren(source)
      said = 'Selected, press Ctrl+C'
    }
    button.textContent = said
    if (copyStatus) copyStatus.textContent = said
    window.setTimeout(() => { button.textContent = label }, 2000)
  })
}

// Hero CLI switcher (/) and category filter bar (/examples).
mountCmdSwitcher(doc)
mountExampleFilter(doc)

// The hero's info panel (present on /, absent on /examples).
if (doc.getElementById('rd-info')) {
  const panel = mountPanelFeatures(doc, null, {
    win: window, fetch: localFeedback(doc, now), timers: browserTimers, now, page: () => '/',
  })
  mountVersionSync(doc, panel)
}

// The live components, once, and only on pages that declare data islands.
scheduleIslands(doc, window, () => {
  // No dependencies: the islands' styles are in this entry's stylesheet.
  import('./islands.tsx').then(module => module.mountIslands(doc, comments), () => {
    // A failed chunk leaves the server-rendered fallbacks.
  })
})
