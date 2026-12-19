// The code browser's file view: toolbar (copy, links, wrap, go to lines),
// line selection, user-triggered loading beyond the SSR preview, bidi
// warnings and lazy highlighting. Go rendered a usable page; everything
// here is an addition that is undone by the returned disposer.
import { formatLinePermalink, type LineRange } from '@redrop/render-workers/code/anchors'
import { detectSourceWarnings, hasBidiControl } from '@redrop/render-workers/code/bidi'
import { copyText, type ClipboardLike } from '@redrop/render-workers/code/clipboard'
import { highlight } from '@redrop/render-workers/code/highlight-client'
import { languageForFilename } from '@redrop/render-workers/code/languages'
import { copyLineRange, splitSourceLines, type SourceLines } from '@redrop/render-workers/code/lines'
import { mountLineSelection, type LineSelection } from '@redrop/render-workers/code/selection'
import { displayLineCount, lineElements, paintLines, readRenderedSource, showLines, spansByLine } from '@redrop/render-workers/code/source-view'
import { loadSource, sourceMessage } from '@redrop/render-workers/code/source-stream'
import { mountWrap } from '@redrop/render-workers/code/wrap'
import { Scope, type Dispose, type Timers } from '@redrop/render-workers/lifecycle'
import { PREVIEW_LIMITS } from '@redrop/design/preview-policy'
import type { CreateWorker } from '@redrop/render-workers/preview/worker-job'
import { withVersion } from '@redrop/render-workers/routes'
import type { BrowsePageData, FileData } from './page-data.ts'

/** The window as the file view reads it: its address, and the line selection's. */
export interface FileViewWindow {
  readonly location: Pick<Location, 'hash' | 'origin' | 'pathname' | 'search'>
  readonly history: Pick<History, 'replaceState'>
  addEventListener: Window['addEventListener']
  removeEventListener: Window['removeEventListener']
}

/**
 * The absolute link "Copy link" copies for a line range (or the file when
 * null), pinned to the page's version or not. The encrypted code browser
 * keeps its path in the fragment, so it builds its own.
 */
export type LineLink = (range: LineRange | null, pinned: boolean) => string

export interface FileViewOptions {
  readonly page: BrowsePageData
  readonly file: FileData
  readonly win: FileViewWindow
  readonly timers: Timers
  readonly fetch: typeof fetch
  readonly clipboard: ClipboardLike | undefined
  readonly highlighter: CreateWorker | null
  readonly storage: () => Pick<Storage, 'getItem' | 'setItem'> | null
  /** Defaults to this page's own URL with the line fragment. */
  readonly link?: LineLink
}

/** Lines painted per task, so no enhancement task holds the main thread long. */
const PAINT_BATCH = 250

function button(doc: Document, label: string): HTMLButtonElement {
  const element = doc.createElement('button')
  element.type = 'button'
  element.className = 'rd-button rd-button-secondary'
  element.textContent = label
  return element
}

// What the code block shows: display lines 1..shown of source, which is the
// SSR preview or, once loaded, the streamed file.
class ShownSource {
  source: SourceLines
  shown: number
  complete: boolean
  // The streamed file, once one action loaded it.
  loaded: { text: SourceLines; complete: boolean } | null = null

  constructor(code: HTMLElement, complete: boolean) {
    this.source = readRenderedSource(code)
    this.shown = displayLineCount(this.source)
    this.complete = complete
  }

  text(): string {
    const end = this.shown < this.source.lines.length ? this.source.lines[this.shown]!.start : this.source.source.length
    return this.source.source.slice(0, end)
  }
}

// The parts of the view each feature uses.
interface FileView {
  readonly options: FileViewOptions
  readonly doc: Document
  readonly code: HTMLElement
  readonly state: ShownSource
  readonly scope: Scope
  say(message: string): void
}

export function mountFileView(options: FileViewOptions): Dispose {
  const scope = new Scope()
  const { file } = options
  // Empty and binary files have nothing to copy, select, wrap or highlight.
  if (!file.code) return scope.dispose
  const view: FileView = {
    options, scope, code: file.code,
    doc: file.section.ownerDocument,
    state: new ShownSource(file.code, file.complete),
    say: message => { file.status.textContent = message },
  }
  const selection = mountLineSelection({
    code: view.code, lineCount: () => view.state.shown, complete: () => view.state.complete, say: view.say,
    location: options.win.location, history: options.win.history, win: options.win,
  })
  scope.add(selection.dispose)
  const toolbar = mountToolbar(view, selection)
  const warn = mountBidiWarning(view)
  const highlightShown = mountHighlighting(view)
  mountLoadMore(view, () => {
    toolbar.labelCopyFile()
    selection.refresh()
    warn()
    highlightShown()
  })
  warn()
  highlightShown()
  return scope.dispose
}

// mountToolbar adds the copy, link, wrap and go-to-lines tools after the
// file's actions. labelCopyFile relabels Copy file after more lines load.
function mountToolbar(view: FileView, selection: LineSelection): { labelCopyFile(): void } {
  const { doc, scope, state, say, options } = view
  const { file, page, win } = options

  // The copy fallback: a read-only field the visitor can select by hand.
  const fallback = doc.createElement('textarea')
  fallback.className = 'rd-copy-fallback'
  fallback.readOnly = true
  fallback.hidden = true
  fallback.setAttribute('aria-label', 'Text to copy')
  file.status.after(fallback)
  scope.add(() => fallback.remove())
  const copy = async (text: string, done: string) => {
    const result = await copyText(text, options.clipboard, fallback)
    say(result === 'copied' ? done : 'Copying was blocked. The text is selected below: copy it with your keyboard.')
  }

  const copyFile = button(doc, '')
  const labelCopyFile = () => {
    copyFile.textContent = state.complete ? 'Copy file' : 'Copy loaded text'
  }
  scope.listen(copyFile, 'click', () => {
    void copy(state.complete ? state.source.source : state.text(), state.complete ? 'Copied the file.' : `Copied the ${state.shown} lines loaded so far.`)
  })

  const rangeLabel = (range: LineRange) => (range.start === range.end ? `line ${range.start}` : `lines ${range.start}–${range.end}`)
  const currentView = () => win.location.pathname + win.location.search
  const link: LineLink = options.link ?? ((range, pin) => {
    const here = pin ? withVersion(currentView(), page.version) : currentView()
    return win.location.origin + (range ? formatLinePermalink(here, range) : here)
  })

  const copyLines = button(doc, 'Copy lines')
  scope.listen(copyLines, 'click', () => {
    const range = selection.current()
    if (!range) {
      say('Select a line first: click its number, or type it in Lines.')
      return
    }
    void copy(copyLineRange(state.source, range.start, range.end), `Copied ${rangeLabel(range)}.`)
  })
  const copyLink = button(doc, 'Copy link')
  scope.listen(copyLink, 'click', () => {
    const range = selection.current()
    void copy(link(range, false), range ? `Copied a link to ${rangeLabel(range)}. It shows the current version of this file.` : 'Copied a link to this file.')
  })
  const pinned = page.pin ? button(doc, 'Copy link to this version') : null
  if (pinned) {
    scope.listen(pinned, 'click', () => {
      void copy(link(selection.current(), true), `Copied a link to version ${page.version}. It works only while the owner lets viewers open older versions.`)
    })
  }

  const wrap = button(doc, 'Wrap lines')
  scope.add(mountWrap({ button: wrap, target: file.region ?? view.code, prose: file.prose, storage: options.storage }))

  const toolbar = doc.createElement('div')
  toolbar.className = 'rd-code-tools'
  toolbar.setAttribute('role', 'group')
  toolbar.setAttribute('aria-label', 'Source tools')
  toolbar.append(copyFile, copyLines, copyLink, ...(pinned ? [pinned] : []), wrap, gotoForm(view, selection))
  labelCopyFile()
  file.actions.after(toolbar)
  scope.add(() => toolbar.remove())
  return { labelCopyFile }
}

// gotoForm selects typed lines, such as "10" or "10-20".
function gotoForm(view: FileView, selection: LineSelection): HTMLFormElement {
  const { doc } = view
  const form = doc.createElement('form')
  form.className = 'rd-goto'
  const label = doc.createElement('label')
  label.textContent = 'Lines '
  const input = doc.createElement('input')
  input.inputMode = 'numeric'
  input.placeholder = '10 or 10-20'
  input.size = 9
  label.append(input)
  const submit = doc.createElement('button')
  submit.type = 'submit'
  submit.className = 'rd-button rd-button-secondary'
  submit.textContent = 'Select'
  form.append(label, submit)
  view.scope.listen<SubmitEvent>(form, 'submit', event => {
    event.preventDefault()
    if (selection.select(input.value)) view.say('')
  })
  return form
}

// mountBidiWarning warns about bidi and invisible control characters in the
// shown text, and marks each line with a reordering control. The text
// itself is never changed. Returns the check, to run again as lines arrive.
function mountBidiWarning(view: FileView): () => void {
  const { doc, code, state, scope } = view
  const warning = doc.createElement('p')
  warning.className = 'rd-warning'
  warning.setAttribute('role', 'note')
  warning.hidden = true
  view.options.file.region?.before(warning)
  scope.add(() => warning.remove())
  return () => {
    const found = detectSourceWarnings(state.text())
    const parts: string[] = []
    if (found.bidiCount) parts.push(`${found.bidiCount} bidirectional control character${found.bidiCount === 1 ? '' : 's'} that can make code read differently from how it runs`)
    if (found.controlCount) parts.push(`${found.controlCount} invisible control character${found.controlCount === 1 ? '' : 's'}`)
    warning.hidden = parts.length === 0
    warning.textContent = parts.length ? `This file contains ${parts.join(' and ')}. Marked lines contain bidirectional controls; copying keeps the text unchanged.` : ''
    if (!found.bidiCount) return
    lineElements(code).forEach((line, index) => {
      if (index < state.shown) line.toggleAttribute('data-bidi', hasBidiControl(line.textContent ?? ''))
    })
  }
}

// mountHighlighting returns a function that highlights the shown lines after
// first paint, in the worker, within its bounds, and paints the result in
// batches. A newer call cancels an older one.
function mountHighlighting(view: FileView): () => void {
  const { code, state, scope, options } = view
  let job: AbortController | null = null
  scope.add(() => job?.abort())
  const paint = (lines: SourceLines, pieces: ReturnType<typeof spansByLine>, from: number, signal: AbortSignal) => {
    if (signal.aborted || lines !== state.source) return
    paintLines(code, pieces.slice(from, from + PAINT_BATCH), from)
    if (from + PAINT_BATCH < pieces.length) options.timers.setTimeout(() => paint(lines, pieces, from + PAINT_BATCH, signal), 0)
  }
  return () => {
    job?.abort()
    const create = options.highlighter
    if (!create) return
    const current = new AbortController()
    job = current
    const text = state.text()
    const lines = state.source
    const count = state.shown
    options.timers.setTimeout(() => {
      if (current.signal.aborted) return
      void highlight(text, languageForFilename(options.file.name), { create, timers: options.timers, signal: current.signal })
        .then(outcome => {
          if (!outcome.ok || current.signal.aborted || lines !== state.source) return
          paint(lines, spansByLine(splitSourceLines(text), outcome.spans, 0, count), 0, current.signal)
        })
    }, 0)
  }
}

// mountLoadMore offers loading beyond the SSR preview, PREVIEW_LIMITS
// .appendLines per action, and calls shown after each action that showed
// more lines.
function mountLoadMore(view: FileView, shown: () => void): void {
  const { doc, code, state, scope, say, options } = view
  const { file } = options
  if (state.complete || !file.truncated) return
  const truncated = file.truncated
  const aborter = new AbortController()
  scope.add(() => aborter.abort())
  let more: HTMLButtonElement | null = button(doc, 'Show more lines')
  more.classList.add('rd-more')
  const finish = (message: string) => {
    more?.remove()
    more = null
    if (message) say(message)
  }
  const updateNote = () => {
    if (state.complete) {
      truncated.hidden = true
    } else if (state.loaded && state.shown === displayLineCount(state.loaded.text)) {
      // Everything the preview may show is on the page.
      truncated.textContent = `Showing the first ${state.shown.toLocaleString('en')} lines, the most a preview shows. Open the raw file or download it for the rest.`
      finish('')
    } else {
      truncated.textContent = `Showing the first ${state.shown.toLocaleString('en')} lines.`
    }
  }
  // load streams the file once; false when it stopped short.
  const load = async (): Promise<boolean> => {
    if (state.loaded) return true
    if (more) more.disabled = true
    say('Loading…')
    const result = await loadSource({ url: file.source, etag: file.etag, size: file.size }, { fetch: options.fetch, timers: options.timers, signal: aborter.signal })
    if (more) more.disabled = false
    if (result.kind !== 'complete' && result.kind !== 'capped') {
      finish(sourceMessage(result))
      return false
    }
    if (!result.text.startsWith(state.source.source)) {
      finish(sourceMessage({ kind: 'changed' }))
      return false
    }
    state.loaded = { text: splitSourceLines(result.text), complete: result.kind === 'complete' }
    return true
  }
  const showMore = async () => {
    if (!more || !(await load()) || !state.loaded) return
    const total = displayLineCount(state.loaded.text)
    state.source = state.loaded.text
    state.shown = Math.min(total, state.shown + PREVIEW_LIMITS.appendLines)
    showLines(code, state.source, state.shown)
    state.complete = state.loaded.complete && state.shown === total
    updateNote()
    if (state.complete) finish('')
    say(`Showing ${state.shown.toLocaleString('en')} lines.`)
    shown()
  }
  scope.listen(more, 'click', () => { void showMore() })
  truncated.after(more)
  scope.add(() => more?.remove())
}
