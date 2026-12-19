import { Fragment } from 'react'
import type { DiffFile, DiffLine } from '../../diff/types.ts'
import { useHighlightedFile } from '../../hooks/use-rendered.ts'
import { useGutter } from '../../hooks/use-line-selection.ts'
import { useReadOnly, useReviewModel, useSessionSnapshot } from '../../hooks/review-context.ts'
import { lineKey } from '../../guide/anchors.ts'
import { lineThreads } from '../../responses/selectors.ts'
import { DiffLineRow } from './diff-line-row.tsx'
import { LineExtras } from './line-extras.tsx'

export interface DiffSegment {
  /** A hunk header, or null for an excerpt's run of lines. */
  readonly header: string | null
  readonly lines: readonly DiffLine[]
}

export interface DiffTableProps {
  readonly file: DiffFile
  readonly segments: readonly DiffSegment[]
  /** The stop new comments belong to. */
  readonly stopId: string
  /** Names the table for assistive technology. */
  readonly label: string
}

/**
 * Lines of one file with both line numbers, guide notes and the reviewer's threads under their
 * lines, and a comment button in the gutter. The table scrolls sideways inside its box.
 */
export function DiffTable({ file, segments, stopId, label }: DiffTableProps) {
  const review = useReviewModel()
  const { state } = useSessionSnapshot()
  const readOnly = useReadOnly()
  const highlighted = useHighlightedFile(file)
  const gutter = useGutter(file.path, segments)
  const threads = lineThreads(state)

  return (
    <div className="@container overflow-x-auto" tabIndex={readOnly ? 0 : -1}>
      {gutter.error && <p role="alert" className="sticky left-0 p-2 text-sm text-destructive">{gutter.error}</p>}
      <table aria-label={label} className="w-full border-collapse font-mono text-[13px] leading-6">
        <tbody>
          {segments.map((segment, index) => (
            <Fragment key={index}>
              {(segment.header !== null || index > 0) && (
                <tr className="bg-muted/60 text-muted-foreground">
                  <td colSpan={2} className="px-3 py-1 whitespace-pre">
                    <span className="sticky left-3">{segment.header ?? '⋯'}</span>
                  </td>
                </tr>
              )}
              {segment.lines.map((line, position) => {
                const key = lineKey(file, line)
                return (
                  <Fragment key={key + line.kind}>
                    <DiffLineRow
                      file={file}
                      line={line}
                      spans={line.kind === 'del' ? highlighted?.old.get(line.oldLine!) : highlighted?.new.get(line.newLine!)}
                      selection={gutter.selection}
                      readOnly={readOnly}
                      gutter={gutter.props(gutter.offsets[index]! + position)}
                    />
                    <LineExtras
                      file={file}
                      line={line}
                      stopId={stopId}
                      table={gutter.table}
                      notes={review.notesByLine.get(key) ?? []}
                      comments={threads.get(key) ?? []}
                    />
                  </Fragment>
                )
              })}
            </Fragment>
          ))}
        </tbody>
      </table>
    </div>
  )
}
