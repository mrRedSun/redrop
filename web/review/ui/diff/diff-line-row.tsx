import type { MouseEvent } from 'react'
import { PlusIcon } from 'lucide-react'
import { cn } from '@/lib/utils'
import { isSelected, type LinePick, type LineSelection } from '../../diff/selection.ts'
import { lineAnchor, lineNumberOn, type DiffFile, type DiffLine } from '../../diff/types.ts'
import type { TokenSpan } from '../../render/highlight.ts'

const MARKERS = { add: '+', del: '-', context: ' ' } as const
const ROW_CLASSES = { add: 'diff-row-add', del: 'diff-row-del', context: '' } as const
const GUTTER_CLASSES = { add: 'diff-gutter-add', del: 'diff-gutter-del', context: '' } as const
const KIND_NAMES = { add: 'added', del: 'removed', context: 'unchanged' } as const

export interface DiffLineRowProps {
  readonly file: DiffFile
  readonly line: DiffLine
  readonly spans: readonly TokenSpan[] | undefined
  readonly selection: LineSelection | null
  readonly readOnly: boolean
  readonly onPick: (pick: LinePick, extend: boolean) => void
}

export function DiffLineRow({ file, line, spans, selection, readOnly, onPick }: DiffLineRowProps) {
  const anchor = lineAnchor(line)
  const selectionNumber = selection ? lineNumberOn(line, selection.side) : null
  const selected = selectionNumber !== null && isSelected(selection, file.path, selection!.side, selectionNumber)
  const pick = (event: MouseEvent) => onPick({ path: file.path, side: anchor.side, line: anchor.line }, event.shiftKey)
  const name = `${KIND_NAMES[line.kind]} line ${anchor.line}${anchor.side === 'old' ? ' (before)' : ''}`

  return (
    <tr className={cn('group', ROW_CLASSES[line.kind], selected && 'diff-row-selected')}>
      <td
        className={cn('w-[1%] select-none px-2 text-right text-muted-foreground tabular-nums', GUTTER_CLASSES[line.kind], !readOnly && 'cursor-pointer')}
        onClick={readOnly ? undefined : pick}
      >
        {line.oldLine ?? ''}
      </td>
      <td
        className={cn('w-[1%] select-none px-2 text-right text-muted-foreground tabular-nums', GUTTER_CLASSES[line.kind], !readOnly && 'cursor-pointer')}
        onClick={readOnly ? undefined : pick}
      >
        {line.newLine ?? ''}
      </td>
      <td className={cn('w-[1%] px-0.5', GUTTER_CLASSES[line.kind])}>
        {!readOnly && (
          <button
            type="button"
            aria-label={`Comment on ${name}`}
            aria-pressed={selected}
            title="Comment (shift-click to choose a range)"
            onClick={pick}
            className="rd-focus flex size-5 items-center justify-center rounded bg-primary text-primary-foreground opacity-0 transition-opacity group-hover:opacity-100 focus-visible:opacity-100 aria-pressed:opacity-100"
          >
            <PlusIcon aria-hidden className="size-3.5" />
          </button>
        )}
      </td>
      <td className="diff-code whitespace-pre pr-4">
        <span aria-hidden className="inline-block w-4 select-none text-center text-muted-foreground">{MARKERS[line.kind]}</span>
        <code>
          {spans
            ? spans.map((span, index) => <span key={index} className={span.role === 'plain' ? undefined : `syntax-${span.role}`}>{span.text}</span>)
            : line.text}
        </code>
        {line.noNewline && <span className="ml-2 text-muted-foreground" title="No newline at end of file">{'␀'}</span>}
      </td>
    </tr>
  )
}
