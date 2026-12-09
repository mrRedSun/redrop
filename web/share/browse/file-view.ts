// The code browser's file view: toolbar (copy, links, wrap, go to lines),
// line selection, user-triggered loading beyond the SSR preview, bidi
// warnings and lazy highlighting. Go rendered a usable page; everything
// here is an addition that is undone by the returned disposer.
import { formatLinePermalink, type LineRange } from '../code/anchors.ts'
import { detectSourceWarnings } from '../code/bidi.ts'
import { copyText, type ClipboardLike } from '../code/clipboard.ts'
import { highlight } from '../code/highlight-client.ts'
import { languageForFilename } from '../code/languages.ts'
import { copyLineRange, splitSourceLines, type SourceLines } from '../code/lines.ts'
import { PREVIEW_LIMITS } from '../code/policy.ts'
import { mountLineSelection } from '../code/selection.ts'
import { displayLineCount, lineElements, paintLines, readRenderedSource, showLines, spansByLine } from '../code/source-view.ts'
import { loadSource, type SourceResult } from '../code/source-stream.ts'
import type { CreateWorker } from '../code/worker-job.ts'
import { mountWrap } from '../code/wrap.ts'
import { Scope, type Dispose, type Timers } from '../lifecycle.ts'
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

const BIDI_CHARACTER = /[؜‎‏‪-‮⁦-⁩]/

function button(doc: Document, label: string): HTMLButtonElement {
  const element = doc.createElement('button')
  element.type = 'button'
  element.className = 'btn secondary'
  element.textContent = label
  return element
}

export function sourceMessage(result: SourceResult): string {
  switch (result.kind) {
    case 'changed': return 'This file changed after the page loaded. Reload the page to see the current version.'
    case 'binary': return 'The rest of this file is not text: it is binary or not valid UTF-8. Download it instead.'
    case 'timeout': return 'Loading took too long and was stopped. Try again, or download the file.'
    case 'offline': return 'The file could not be loaded. Check your connection and try again.'
    case 'unavailable': return 'This file is no longer available here. Reload the page.'
    default: return ''
  }
}

export function mountFileView(options: FileViewOptions): Dispose {
  const scope = new Scope()
  const { file, page, win } = options
  const doc = file.section.ownerDocument
  const code = file.code
  // Empty and binary files have nothing to copy, select, wrap or highlight.
  if (!code) return scope.dispose
  const say = (message: string) => { file.status.textContent = message }
  const prose = /\.(md|markdown|txt|text|log)$/i.test(file.name)

  // What the block shows: display lines 1..shown of source.
  let source: SourceLines = readRenderedSource(code)
  let shown = displayLineCount(source)
  let complete = file.complete
  let loaded: { text: SourceLines; complete: boolean } | null = null
  let highlightJob: AbortController | null = null
  const aborter = new AbortController()
  scope.add(() => {
    aborter.abort()
    highlightJob?.abort()
  })

  const shownEnd = () => (shown < source.lines.length ? source.lines[shown]!.start : source.source.length)
  const shownText = () => source.source.slice(0, shownEnd())

  // The copy fallback: a read-only field the visitor can select by hand.
  const fallback = doc.createElement('textarea')
  fallback.className = 'rd-copy-fallback'
  fallback.readOnly = true
  fallback.hidden = true
  fallback.setAttribute('aria-label', 'Text to copy')
  file.status.after(fallback)
  scope.add(() => fallback.remove())

  const toolbar = doc.createElement('div')
  toolbar.className = 'rd-code-tools'
  toolbar.setAttribute('role', 'group')
  toolbar.setAttribute('aria-label', 'Source tools')
  const copyFile = button(doc, '')
  const copyLines = button(doc, 'Copy lines')
  const copyLink = button(doc, 'Copy link')
  const pinned = page.pin ? button(doc, 'Copy link to this version') : null
  const wrap = button(doc, 'Wrap lines')
  const goto = doc.createElement('form')
  goto.className = 'rd-goto'
  const gotoLabel = doc.createElement('label')
  gotoLabel.textContent = 'Lines '
  const gotoInput = doc.createElement('input')
  gotoInput.inputMode = 'numeric'
  gotoInput.placeholder = '10 or 10-20'
  gotoInput.size = 9
  gotoLabel.append(gotoInput)
  const gotoButton = doc.createElement('button')
  gotoButton.type = 'submit'
  gotoButton.className = 'btn secondary'
  gotoButton.textContent = 'Select'
  goto.append(gotoLabel, gotoButton)

  const copy = async (text: string, done: string) => {
    const result = await copyText(text, options.clipboard, fallback)
    say(result === 'copied' ? done : 'Copying was blocked. The text is selected below: copy it with your keyboard.')
  }

  const labelCopyFile = () => {
    copyFile.textContent = complete ? 'Copy file' : 'Copy loaded text'
  }
  scope.listen(copyFile, 'click', () => {
    void copy(complete ? source.source : shownText(), complete ? 'Copied the file.' : `Copied the ${shown} lines loaded so far.`)
  })

  const selection = mountLineSelection({
    code, lineCount: () => shown, complete: () => complete, say,
    location: win.location, history: win.history, win,
  })
  scope.add(selection.dispose)

  const rangeLabel = (range: LineRange) => (range.start === range.end ? `line ${range.start}` : `lines ${range.start}–${range.end}`)
  const view = () => win.location.pathname + win.location.search
  const link: LineLink = options.link ?? ((range, pin) => {
    const url = new URL(view(), win.location.origin)
    if (pin) url.searchParams.set('redrop-version', String(page.version))
    const here = url.pathname + url.search
    return win.location.origin + (range ? formatLinePermalink(here, range) : here)
  })
  scope.listen(copyLines, 'click', () => {
    const range = selection.current()
    if (!range) {
      say('Select a line first: click its number, or type it in Lines.')
      return
    }
    void copy(copyLineRange(source, range.start, range.end), `Copied ${rangeLabel(range)}.`)
  })
  scope.listen(copyLink, 'click', () => {
    const range = selection.current()
    void copy(link(range, false), range ? `Copied a link to ${rangeLabel(range)}. It shows the current version of this file.` : 'Copied a link to this file.')
  })
  if (pinned) {
    scope.listen(pinned, 'click', () => {
      void copy(link(selection.current(), true), `Copied a link to version ${page.version}. It works only while the owner lets viewers open older versions.`)
    })
  }
  scope.listen<SubmitEvent>(goto, 'submit', event => {
    event.preventDefault()
    if (selection.select(gotoInput.value)) say('')
  })
  scope.add(mountWrap({ button: wrap, target: file.region ?? code, prose, storage: options.storage }))

  // Bidi and invisible control characters: a warning, and a marker on each
  // line with a reordering control. The text itself is never changed.
  const warning = doc.createElement('p')
  warning.className = 'rd-warning'
  warning.setAttribute('role', 'note')
  warning.hidden = true
  file.region?.before(warning)
  scope.add(() => warning.remove())
  const warn = () => {
    const found = detectSourceWarnings(shownText())
    const parts: string[] = []
    if (found.bidiCount) parts.push(`${found.bidiCount} bidirectional control character${found.bidiCount === 1 ? '' : 's'} that can make code read differently from how it runs`)
    if (found.controlCount) parts.push(`${found.controlCount} invisible control character${found.controlCount === 1 ? '' : 's'}`)
    warning.hidden = parts.length === 0
    warning.textContent = parts.length ? `This file contains ${parts.join(' and ')}. Marked lines contain bidirectional controls; copying keeps the text unchanged.` : ''
    if (!found.bidiCount) return
    lineElements(code).forEach((line, index) => {
      if (index < shown) line.toggleAttribute('data-bidi', BIDI_CHARACTER.test(line.textContent ?? ''))
    })
  }

  // Highlighting runs after first paint, in the worker, within its bounds.
  const paint = (lines: SourceLines, pieces: ReturnType<typeof spansByLine>, from: number, signal: AbortSignal) => {
    if (signal.aborted || lines !== source) return
    paintLines(code, pieces.slice(from, from + PAINT_BATCH), from)
    if (from + PAINT_BATCH < pieces.length) options.timers.setTimeout(() => paint(lines, pieces, from + PAINT_BATCH, signal), 0)
  }
  const scheduleHighlight = () => {
    highlightJob?.abort()
    if (!options.highlighter) return
    const job = new AbortController()
    highlightJob = job
    const text = shownText()
    const lines = source
    const count = shown
    options.timers.setTimeout(() => {
      if (job.signal.aborted) return
      void highlight(text, languageForFilename(file.name), { create: options.highlighter!, timers: options.timers, signal: job.signal })
        .then(outcome => {
          if (!outcome.ok || job.signal.aborted || lines !== source) return
          paint(lines, spansByLine(splitSourceLines(text), outcome.spans, 0, count), 0, job.signal)
        })
    }, 0)
  }

  // Loading beyond the SSR preview, 2,000 lines per action.
  let more: HTMLButtonElement | null = null
  const finish = (message: string) => {
    more?.remove()
    more = null
    if (message) say(message)
  }
  const updateNote = () => {
    if (!file.truncated) return
    if (complete) {
      file.truncated.hidden = true
    } else if (loaded && shown === displayLineCount(loaded.text)) {
      // Everything the preview may show is on the page.
      file.truncated.textContent = `Showing the first ${shown.toLocaleString('en')} lines, the most a preview shows. Open the raw file or download it for the rest.`
      finish('')
    } else {
      file.truncated.textContent = `Showing the first ${shown.toLocaleString('en')} lines.`
    }
  }
  const loadMore = async () => {
    if (!more) return
    if (!loaded) {
      more.disabled = true
      say('Loading…')
      const result = await loadSource({ url: file.source, etag: file.etag, size: file.size }, { fetch: options.fetch, timers: options.timers, signal: aborter.signal })
      if (more) more.disabled = false
      if (result.kind !== 'complete' && result.kind !== 'capped') {
        finish(sourceMessage(result))
        return
      }
      if (!result.text.startsWith(source.source)) {
        finish(sourceMessage({ kind: 'changed' }))
        return
      }
      loaded = { text: splitSourceLines(result.text), complete: result.kind === 'complete' }
    }
    const total = displayLineCount(loaded.text)
    source = loaded.text
    shown = Math.min(total, shown + PREVIEW_LIMITS.appendLines)
    showLines(code, source, shown)
    complete = loaded.complete && shown === total
    labelCopyFile()
    updateNote()
    if (complete) finish('')
    say(`Showing ${shown.toLocaleString('en')} lines.`)
    selection.refresh()
    warn()
    scheduleHighlight()
  }
  if (!complete && file.truncated) {
    more = button(doc, 'Show more lines')
    more.classList.add('rd-more')
    scope.listen(more, 'click', () => { void loadMore() })
    file.truncated.after(more)
    scope.add(() => more?.remove())
  }

  labelCopyFile()
  toolbar.append(copyFile, copyLines, copyLink, ...(pinned ? [pinned] : []), wrap, goto)
  file.actions.after(toolbar)
  scope.add(() => toolbar.remove())
  warn()
  scheduleHighlight()
  return scope.dispose
}
