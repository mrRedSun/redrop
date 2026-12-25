// Hero controls shared between the eager marketing entry (entry.ts) and its
// unit tests (marketing.test.tsx): the five-mode CLI tab switcher and version
// synchronization between the hero info panel and HistoryIsland.
import { formatBytes } from '@redrop/artifact-views/format'
import type { PanelFeatures } from '@redrop/share/panel'

type PanelVersion = Parameters<PanelFeatures['showVersion']>[0]

interface RawVersion {
  number?: unknown
  size?: unknown
  files?: unknown
  created_at?: unknown
}

function readVersions(doc: Document): Map<number, PanelVersion> {
  const map = new Map<number, PanelVersion>()
  const raw = doc.getElementById('mk-dashboard-data')?.textContent
  if (raw) {
    try {
      const parsed = JSON.parse(raw) as { versions?: RawVersion[] }
      if (Array.isArray(parsed.versions)) {
        for (const v of parsed.versions) {
          if (typeof v.number === 'number' && Number.isInteger(v.number) &&
            typeof v.size === 'number' && typeof v.files === 'number' &&
            typeof v.created_at === 'string') {
            map.set(v.number, {
              version: v.number,
              published: v.created_at,
              size: formatBytes(v.size),
              files: v.files,
            })
          }
        }
      }
    } catch {
      // Fall back to DOM metadata below.
    }
  }
  return map
}

function fallbackVersion(doc: Document, version: number): PanelVersion {
  const rel = doc.querySelector(`.rd-revs li[data-rev="${version}"] [data-rel]`)?.getAttribute('data-rel')
  const published = rel || doc.body.dataset.mkNow || new Date().toISOString()
  const sizeText = doc.getElementById('rd-size')?.textContent ?? ''
  const match = /^(.*?) in (\d+) files?$/.exec(sizeText.trim())
  return {
    version,
    published,
    size: match?.[1] ?? '0 B',
    files: match ? Number(match[2]) : 1,
  }
}

/** Wires the hero CLI switcher tabs, panels, and keyboard navigation. */
export function mountCmdSwitcher(doc: Document): void {
  const cmdTabs = [...doc.querySelectorAll<HTMLButtonElement>('[data-mk-cmd-tab]')]
  const cmdCode = doc.getElementById('mk-cmd-share')
  const cmdPanels = [...doc.querySelectorAll<HTMLElement>('[data-mk-cmd-panel]')]
  if (cmdTabs.length <= 1 || !cmdCode) return

  const selectTab = (next: HTMLButtonElement, focus = false) => {
    const key = next.dataset.mkCmdTab
    const cmd = next.dataset.mkCmd
    if (!key || !cmd) return
    cmdCode.textContent = cmd
    for (const tab of cmdTabs) {
      const active = tab === next
      tab.setAttribute('aria-selected', active ? 'true' : 'false')
      tab.tabIndex = active ? 0 : -1
    }
    for (const panel of cmdPanels) panel.hidden = panel.dataset.mkCmdPanel !== key
    if (focus) next.focus()
  }

  cmdTabs.forEach((tab, index) => {
    tab.hidden = false
    tab.tabIndex = index === 0 ? 0 : -1
    tab.addEventListener('click', () => selectTab(tab))
    tab.addEventListener('keydown', event => {
      if (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft' && event.key !== 'Home' && event.key !== 'End') return
      event.preventDefault()
      const delta = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0
      const target = event.key === 'Home' ? 0 : event.key === 'End' ? cmdTabs.length - 1 : (index + delta + cmdTabs.length) % cmdTabs.length
      selectTab(cmdTabs[target]!, true)
    })
  })
}

function syncRevisions(doc: Document, viewing: number, live: number): void {
  for (const item of doc.querySelectorAll<HTMLElement>('.rd-revs > li[data-rev]')) {
    const rev = Number(item.dataset.rev)
    if (!Number.isInteger(rev)) continue
    const rel = item.querySelector('[data-rel]')
    const note = item.querySelector('.rd-note')
    const nodes: (Node | string)[] = []
    if (rev === viewing) {
      nodes.push(`Version ${rev}`)
      item.setAttribute('aria-current', 'page')
    } else {
      const link = doc.createElement('a')
      link.setAttribute('href', `#mk-v${rev}`)
      link.textContent = `Version ${rev}`
      nodes.push(link)
      item.removeAttribute('aria-current')
    }
    if (rev === live) {
      const tag = doc.createElement('span')
      tag.className = 'rd-tag'
      tag.textContent = 'current'
      nodes.push(' ', tag)
    } else if (rev === viewing) {
      const tag = doc.createElement('span')
      tag.className = 'rd-tag'
      tag.textContent = 'viewing'
      nodes.push(' ', tag)
    }
    if (rel) nodes.push(' · ', rel)
    if (note) nodes.push(note)
    item.replaceChildren(...nodes)
  }
}

/**
 * Syncs hero report snapshots, viewer metadata, panel version state, feedback
 * version tagging, and revision links on `#mk-vN` clicks and `mk:version`
 * rollback events.
 */
export function mountVersionSync(doc: Document, panel: Pick<PanelFeatures, 'showVersion'>): () => void {
  const notice = doc.getElementById('mk-notice')
  const shown = doc.getElementById('mk-notice-shown')
  const latest = Number(doc.getElementById('mk-notice-back')?.getAttribute('href')?.replace('#mk-v', ''))
  const viewerMeta = doc.querySelector<HTMLElement>('.mk-viewer .mk-viewer-meta')
  const versions = readVersions(doc)
  let live = Number.isInteger(latest) ? latest : 0

  const showVersion = (version: number, markLive: boolean) => {
    if (!notice || !shown || !Number.isInteger(version)) return
    if (markLive) live = version
    notice.hidden = version === latest
    shown.textContent = String(version)
    for (const part of doc.querySelectorAll<Element>('[data-mk-since]')) {
      part.classList.toggle('mk-off', version < Number(part.getAttribute('data-mk-since')))
    }
    for (const part of doc.querySelectorAll<Element>('[data-mk-until]')) {
      part.classList.toggle('mk-off', version > Number(part.getAttribute('data-mk-until')))
    }
    if (viewerMeta?.textContent) {
      viewerMeta.textContent = viewerMeta.textContent.replace(/\bv\d+\b/, `v${version}`)
    }
    const meta = versions.get(version) ?? fallbackVersion(doc, version)
    panel.showVersion(meta)
    syncRevisions(doc, version, live)
  }

  const onClick = (event: Event) => {
    const win = doc.defaultView
    const link = win && event.target instanceof win.Element ? event.target.closest<HTMLAnchorElement>('a[href^="#mk-v"]') : null
    if (!link) return
    event.preventDefault()
    showVersion(Number(link.getAttribute('href')!.slice('#mk-v'.length)), false)
  }
  const onVersion = (event: Event) => {
    const version = (event as CustomEvent<number>).detail
    if (Number.isInteger(version)) showVersion(version, true)
  }

  doc.addEventListener('click', onClick)
  doc.addEventListener('mk:version', onVersion)
  return () => {
    doc.removeEventListener('click', onClick)
    doc.removeEventListener('mk:version', onVersion)
  }
}

/** Wires the /examples category filter buttons, visible count, and keyboard navigation. */
export function mountExampleFilter(doc: Document): void {
  const group = doc.querySelector<HTMLElement>('[data-mk-filter-group]')
  const buttons = [...doc.querySelectorAll<HTMLButtonElement>('[data-mk-filter]')]
  const cards = [...doc.querySelectorAll<HTMLElement>('[data-mk-example-category]')]
  if (buttons.length <= 1 || cards.length === 0) return
  if (group) group.hidden = false
  const countEl = doc.querySelector<HTMLElement>('[data-mk-filter-count]')
  const total = cards.length

  const select = (next: HTMLButtonElement, focus = false) => {
    const category = next.dataset.mkFilter ?? 'all'
    let visible = 0
    for (const card of cards) {
      const show = category === 'all' || card.dataset.mkExampleCategory === category
      card.hidden = !show
      if (show) visible++
    }
    for (const button of buttons) {
      button.setAttribute('aria-pressed', button === next ? 'true' : 'false')
    }
    if (countEl) {
      countEl.textContent = `Showing ${visible} of ${total} ${total === 1 ? 'example' : 'examples'}`
    }
    if (focus) next.focus()
  }

  buttons.forEach((button, index) => {
    button.addEventListener('click', () => select(button))
    button.addEventListener('keydown', event => {
      if (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft' && event.key !== 'Home' && event.key !== 'End') return
      event.preventDefault()
      const delta = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0
      const target = event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1 : (index + delta + buttons.length) % buttons.length
      select(buttons[target]!, true)
    })
  })
}

/**
 * Schedules the lazy islands loader only when the page has `[data-mk-island]`
 * elements. Pages with none (such as /examples) never fetch the lazy React chunk.
 */
export function scheduleIslands(
  doc: Document,
  win: Pick<Window, 'setTimeout'> & {
    IntersectionObserver?: typeof IntersectionObserver
    requestIdleCallback?: Window['requestIdleCallback']
  },
  load: () => void,
): boolean {
  const islands = [...doc.querySelectorAll('[data-mk-island]')]
  if (islands.length === 0) return false
  let started = false
  const start = () => {
    if (started) return
    started = true
    observer?.disconnect()
    load()
  }
  const observer = typeof win.IntersectionObserver === 'function'
    ? new win.IntersectionObserver(entries => { if (entries.some(entry => entry.isIntersecting)) start() }, { rootMargin: '800px 0px' })
    : null
  for (const island of islands) observer?.observe(island)
  if (typeof win.requestIdleCallback === 'function') win.requestIdleCallback(start, { timeout: 4000 })
  else win.setTimeout(start, 2000)
  return true
}
