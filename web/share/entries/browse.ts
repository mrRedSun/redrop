// Entry for the code browser (browse.html): folder expansion, the file
// view's tools and highlighting, and rendered Markdown. The server-rendered
// page is complete without it. Each feature mounts only when its page data
// decodes; none of them touches artifact content outside this page.
import '../styles/pages/browse.css'
import { decodeBrowsePage, decodeFile, decodeMarkdownSlot, decodeReadme, type BrowsePageData, type FileData } from '../browse/page-data.ts'
import { mountFileView } from '../browse/file-view.ts'
import { mountMarkdownView, type MarkdownViewOptions } from '../browse/markdown-view.ts'
import { mountTree, RequestBudget } from '../browse/tree.ts'
import { isLineFragment } from '../code/anchors.ts'
import { readRenderedSource } from '../code/source-view.ts'
import { browserTimers, Scope } from '../lifecycle.ts'
import { browserPanelEnv, mountPanelFeatures } from '../panel/index.ts'
import { moduleWorker } from '../preview/worker-job.ts'

const fetcher = window.fetch.bind(window)

function storage(): Storage | null {
  try {
    return window.localStorage
  } catch {
    return null
  }
}

function pageStatus(message: string): void {
  const status = document.getElementById('rd-status')
  if (status) status.textContent = message
}

// readmeStatus is a status line of the README's own, added below it.
function readmeStatus(scope: Scope, section: HTMLElement): (message: string) => void {
  const status = document.createElement('p')
  status.className = 'rd-state'
  status.setAttribute('role', 'status')
  status.hidden = true
  section.append(status)
  scope.add(() => status.remove())
  return message => {
    status.textContent = message
    status.hidden = !message
  }
}

// The folder column starts closed where it stacks above the document; the
// stylesheet says where that is (--browse-stacked), so the breakpoint has
// one source.
function collapseStackedTree(): void {
  const tree = document.getElementById('rd-tree')
  if (tree instanceof HTMLDetailsElement && getComputedStyle(tree).getPropertyValue('--browse-stacked').trim() === '1') tree.open = false
}

// mountFeatures mounts the folder column and the file view for the page's
// lifetime.
function mountFeatures(page: BrowsePageData, file: FileData | null, scope: Scope): void {
  const treeRoot = page.main.querySelector<HTMLElement>('[data-tree-root]')
  if (treeRoot) scope.add(mountTree({ root: treeRoot, fetch: fetcher, timers: browserTimers, budget: new RequestBudget(), say: pageStatus }))
  if (!file) return
  scope.add(mountFileView({
    page, file, win: window, timers: browserTimers, fetch: fetcher, clipboard: navigator.clipboard, storage,
    highlighter: page.highlightWorker ? moduleWorker(page.highlightWorker) : null,
  }))
  file.section.querySelector<HTMLElement>('[data-markdown-note]')?.setAttribute('hidden', '')
}

// mountMarkdown starts the Markdown renderings the page asks for: the file's
// (unless a line link needs the numbered source) and the README's.
function mountMarkdown(page: BrowsePageData, file: FileData | null, scope: Scope): void {
  const worker = page.markdownWorker
  if (!worker) return
  const shared = { version: page.version, worker: moduleWorker(worker), win: window, timers: browserTimers, fetch: fetcher }
  const fileSlot = file ? decodeMarkdownSlot(file.section) : null
  if (file && fileSlot && file.code && file.region && !isLineFragment(location.hash)) {
    const code = file.code
    scope.add(mountMarkdownView({
      ...shared, text: file, slot: fileSlot, namespace: 'doc', say: pageStatus,
      inline: () => readRenderedSource(code).source, replaces: [file.region, ...(file.truncated ? [file.truncated] : [])],
    } satisfies MarkdownViewOptions))
  }
  const readme = decodeReadme(page.main)
  const readmeSlot = readme ? decodeMarkdownSlot(readme.section) : null
  if (readme && readmeSlot) {
    const notes = [...readme.section.querySelectorAll<HTMLElement>('.rd-state')]
    scope.add(mountMarkdownView({
      ...shared, text: readme, slot: readmeSlot, namespace: 'readme', say: readmeStatus(scope, readme.section),
      inline: () => readme.pre.textContent, replaces: [readme.pre, ...notes],
    }))
  }
}

const page = decodeBrowsePage(document)
if (page) {
  // Feedback is about the artifact page this view shows, not this URL.
  mountPanelFeatures(document, null, browserPanelEnv(() => page.page))
  collapseStackedTree()
  const file = decodeFile(page.main)
  const features = new Scope()
  mountFeatures(page, file, features)
  // Renderings stop when the page is hidden. One restored from the
  // back/forward cache starts again any that had not finished.
  let markdown = new Scope()
  mountMarkdown(page, file, markdown)
  window.addEventListener('pagehide', (event: PageTransitionEvent) => {
    markdown.dispose()
    if (!event.persisted) features.dispose()
  })
  window.addEventListener('pageshow', (event: PageTransitionEvent) => {
    if (!event.persisted) return
    markdown = new Scope()
    mountMarkdown(page, file, markdown)
  })
}
