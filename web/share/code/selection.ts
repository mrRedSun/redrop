// Line and range selection: #L10 and #L10-L20 fragments, click and
// Shift-click on line numbers, and a typed "lines" field as the keyboard
// equivalent. The fragment stays the state, so selections survive reloads.
import { Scope, type Dispose } from '../lifecycle.ts'
import { formatLineAnchor, parseLineAnchor, type AnchorReason, type LineRange } from './anchors.ts'
import { PREVIEW_LIMITS } from '../preview/policy.gen.ts'
import { lineElements } from './source-view.ts'

export interface SelectionOptions {
  readonly code: HTMLElement
  /** Display lines currently in the block. */
  readonly lineCount: () => number
  /** Whether the block holds the whole file, for out-of-range messages. */
  readonly complete: () => boolean
  readonly say: (message: string) => void
  readonly location: Pick<Location, 'hash'>
  readonly history: Pick<History, 'replaceState'>
  readonly win: Pick<Window, 'addEventListener' | 'removeEventListener'>
}

export interface LineSelection {
  current(): LineRange | null
  /** Select a typed range such as "10", "10-20" or "L10-L20"; false if invalid. */
  select(typed: string): boolean
  /** Re-apply the fragment, for example after more lines were loaded. */
  refresh(): void
  dispose: Dispose
}

const LINE_FRAGMENT = /^#L\d/

export function anchorMessage(reason: AnchorReason, lineCount: number, complete: boolean): string {
  switch (reason) {
    case 'out-of-bounds':
      return complete
        ? `That line is not in this file, which has ${lineCount} line${lineCount === 1 ? '' : 's'}.`
        : `That line is beyond the ${lineCount} lines shown so far. Show more lines, or open the raw file.`
    case 'range-too-large':
      return `A selection can cover at most ${PREVIEW_LIMITS.selectedLines.toLocaleString('en')} lines.`
    default:
      return 'That line link is not valid.'
  }
}

/** "10", "10-20", "L10-L20" or "#L10" as a line fragment, or null. */
export function typedFragment(typed: string): string | null {
  const match = /^#?L?([1-9][0-9]*)(?:\s*[-–]\s*L?([1-9][0-9]*))?$/i.exec(typed.trim())
  if (!match) return null
  return match[2] ? `#L${match[1]}-L${match[2]}` : `#L${match[1]}`
}

export function mountLineSelection(options: SelectionOptions): LineSelection {
  const scope = new Scope()
  const { code } = options
  let range: LineRange | null = null
  let anchorLine: number | null = null // where a Shift-click range starts
  let marked: HTMLElement[] = []

  const mark = (next: LineRange | null) => {
    for (const line of marked) line.removeAttribute('data-selected')
    marked = []
    range = next
    if (!next) return
    const lines = lineElements(code)
    for (let number = next.start; number <= next.end; number++) {
      const line = lines[number - 1]
      if (!line) break
      line.setAttribute('data-selected', '')
      marked.push(line)
    }
  }

  // apply reads a fragment. Fragments that are not line links (a Markdown
  // heading, say) are left alone.
  const apply = (fragment: string, scroll: boolean): boolean => {
    if (!LINE_FRAGMENT.test(fragment)) {
      mark(null)
      return false
    }
    const parsed = parseLineAnchor(fragment, options.lineCount())
    if (!parsed.ok) {
      mark(null)
      options.say(anchorMessage(parsed.reason, options.lineCount(), options.complete()))
      return false
    }
    mark(parsed.range)
    anchorLine = parsed.range.start
    if (scroll) lineElements(code)[parsed.range.start - 1]?.scrollIntoView({ block: 'center' })
    return true
  }

  const choose = (next: LineRange, anchor: number) => {
    const fragment = formatLineAnchor(next)
    options.history.replaceState(null, '', fragment)
    apply(fragment, false)
    anchorLine = anchor
  }

  scope.listen<MouseEvent>(code, 'click', event => {
    const target = event.target instanceof Element ? event.target.closest('a.rd-ln') : null
    if (!target || !code.contains(target)) return
    const number = Number(target.getAttribute('data-n'))
    if (!Number.isSafeInteger(number) || number < 1) return
    event.preventDefault()
    if (event.shiftKey && anchorLine !== null) {
      const next = { start: Math.min(anchorLine, number), end: Math.max(anchorLine, number) }
      if (next.end - next.start + 1 > PREVIEW_LIMITS.selectedLines) {
        options.say(anchorMessage('range-too-large', options.lineCount(), options.complete()))
        return
      }
      choose(next, anchorLine)
    } else {
      choose({ start: number, end: number }, number)
    }
  })
  scope.listen(options.win, 'hashchange', () => apply(options.location.hash, true))
  apply(options.location.hash, true)

  return {
    current: () => range,
    select(typed) {
      const fragment = typedFragment(typed)
      if (!fragment) {
        options.say('Type a line number, or a range such as 10-20.')
        return false
      }
      if (!apply(fragment, true)) return false
      options.history.replaceState(null, '', fragment)
      return true
    },
    refresh: () => apply(options.location.hash, false),
    dispose: () => {
      mark(null)
      scope.dispose()
    },
  }
}
