import type { useGutter } from '../../hooks/use-line-selection.ts'
import { MessageSquareIcon } from 'lucide-react'
import { cn } from '@redrop/ui/lib/utils'
import { isSelected, type LineSelection } from '../../diff/selection.ts'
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
  readonly gutter: ReturnType<ReturnType<typeof useGutter>['props']>
}

export function DiffLineRow({ file, line, spans, selection, readOnly, gutter }: DiffLineRowProps) {
  const anchor = lineAnchor(line)
  const selectionNumber = selection ? lineNumberOn(line, selection.side) : null
  const selected = selectionNumber !== null && isSelected(selection, file.path, selection!.side, selectionNumber)
  const coordinates =
    line.kind === 'context'
      ? `old line ${line.oldLine}, new line ${line.newLine}`
      : `${anchor.side} line ${anchor.line}`
  const name = `${file.path}, ${KIND_NAMES[line.kind]}, ${coordinates}`
  const numbers = (
    <>
      <span>{line.oldLine}</span>
      <span>{line.newLine}</span>
    </>
  )
  return (
    <tr className={cn('group', ROW_CLASSES[line.kind], selected && 'diff-row-selected')}>
      <td className={cn('w-[1%] select-none text-right tabular-nums', GUTTER_CLASSES[line.kind])}>
        {readOnly ? (
          <span className="gutter">{numbers}</span>
        ) : (
          <button
            type="button"
            data-gutter=""
            className="gutter"
            aria-label={`Comment on ${name}`}
            aria-pressed={selected}
            title="Comment on this line. Shift selects a range."
            tabIndex={gutter.tabIndex}
            onFocus={gutter.onFocus}
            onKeyDown={gutter.onKeyDown}
            onClick={(event) => gutter.onPick(event.currentTarget, event.shiftKey, event.detail === 0)}
          >
            {numbers}
            <MessageSquareIcon aria-hidden className="size-4" />
          </button>
        )}
      </td>
      <td className="diff-code whitespace-pre pr-4">
        <span aria-hidden className="inline-block w-4 select-none text-center text-muted-foreground">
          {MARKERS[line.kind]}
        </span>
        <code>
          {spans
            ? spans.map((span, index) => (
                <span key={index} className={span.role === 'plain' ? undefined : `syntax-${span.role}`}>
                  {span.text}
                </span>
              ))
            : line.text}
        </code>
        {line.noNewline && (
          <span className="ml-2 text-muted-foreground" title="No newline at end of file">
            {'␀'}
          </span>
        )}
      </td>
    </tr>
  )
}
