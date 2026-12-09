// Entry for the code browser (browse.html): folder expansion, the file
// view's tools and highlighting, and rendered Markdown. The server-rendered
// page is complete without it. Each feature mounts only when its page data
// decodes; none of them touches artifact content outside this page.
import '../styles/pages/browse.css'
import { decodeBrowsePage, decodeFile, decodeMarkdownSlot, decodeReadme } from '../browse/page-data.ts'
import { mountFileView } from '../browse/file-view.ts'
import { mountMarkdownView } from '../browse/markdown-view.ts'
import { mountTree, RequestBudget } from '../browse/tree.ts'
import { readRenderedSource } from '../code/source-view.ts'
import { moduleWorker } from '../preview/worker-job.ts'
import { browserTimers } from '../lifecycle.ts'
import { mountPanelFeatures } from '../panel/index.ts'

const page = decodeBrowsePage(document)
if (page) {
  const fetcher = window.fetch.bind(window)
  const storage = () => {
    try {
      return window.localStorage
    } catch {
      return null
    }
  }
  const say = (message: string) => {
    const status = document.getElementById('rd-status')
    if (status) status.textContent = message
  }
  // Feedback is about the artifact page this view shows, not this URL.
  mountPanelFeatures(document, null, () => page.page)

  const tree = document.getElementById('rd-tree')
  if (tree instanceof HTMLDetailsElement && window.matchMedia('(max-width: 760px)').matches) tree.open = false
  const treeRoot = page.main.querySelector<HTMLElement>('[data-tree-root]')
  if (treeRoot) mountTree({ root: treeRoot, fetch: fetcher, timers: browserTimers, budget: new RequestBudget(), say })

  const aborter = new AbortController()
  window.addEventListener('pagehide', () => aborter.abort())
  const file = decodeFile(page.main)
  if (file) {
    mountFileView({
      page, file, win: window, timers: browserTimers, fetch: fetcher, clipboard: navigator.clipboard, storage,
      highlighter: page.highlightWorker ? moduleWorker(page.highlightWorker) : null,
    })
    const slot = decodeMarkdownSlot(file.section)
    const note = file.section.querySelector<HTMLElement>('[data-markdown-note]')
    note?.setAttribute('hidden', '')
    // A line link needs the numbered source, so it keeps the source view.
    if (slot && page.markdownWorker && !/^#L\d/.test(location.hash) && file.code && file.region) {
      const code = file.code
      void mountMarkdownView({
        text: file, slot, inline: () => readRenderedSource(code).source, replaces: [file.region, ...(file.truncated ? [file.truncated] : [])],
        version: page.version, namespace: 'doc', worker: moduleWorker(page.markdownWorker), win: window,
        timers: browserTimers, fetch: fetcher, signal: aborter.signal, say,
      })
    }
  }
  const readme = decodeReadme(page.main)
  const readmeSlot = readme ? decodeMarkdownSlot(readme.section) : null
  if (readme && readmeSlot && page.markdownWorker) {
    const truncated = [...readme.section.querySelectorAll<HTMLElement>('.rd-state')]
    void mountMarkdownView({
      text: readme, slot: readmeSlot, inline: () => readme.pre.textContent, replaces: [readme.pre, ...truncated],
      version: page.version, namespace: 'readme', worker: moduleWorker(page.markdownWorker), win: window,
      timers: browserTimers, fetch: fetcher, signal: aborter.signal, say: () => {},
    })
  }
}
