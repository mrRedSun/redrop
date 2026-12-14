// The parsed form of a git diff: what a review guide's excerpts,
// notes and line comments point into. Line numbers are 1-based, as in the
// hunk headers and in every editor.

export type DiffSide = 'old' | 'new'

export type FileStatus = 'added' | 'deleted' | 'modified' | 'renamed' | 'copied'

export type LineKind = 'context' | 'add' | 'del'

export interface DiffLine {
  readonly kind: LineKind
  /** The line without its one-character marker. */
  readonly text: string
  /** Set for context and deleted lines. */
  readonly oldLine: number | null
  /** Set for context and added lines. */
  readonly newLine: number | null
  /** The diff marked this line "\ No newline at end of file". */
  readonly noNewline: boolean
}

export interface DiffHunk {
  readonly oldStart: number
  readonly oldLines: number
  readonly newStart: number
  readonly newLines: number
  /** The text after the closing `@@`: usually the enclosing function. */
  readonly section: string
  readonly lines: readonly DiffLine[]
}

export interface DiffFile {
  /** Null for an added file. */
  readonly oldPath: string | null
  /** Null for a deleted file. */
  readonly newPath: string | null
  /** The path a reader knows the file by: the new path, or the old one for a deleted file. */
  readonly path: string
  readonly status: FileStatus
  readonly binary: boolean
  readonly oldMode: string | null
  readonly newMode: string | null
  /** Percent, for renames and copies. */
  readonly similarity: number | null
  readonly hunks: readonly DiffHunk[]
  readonly additions: number
  readonly deletions: number
}

export interface ParsedDiff {
  readonly files: readonly DiffFile[]
  readonly additions: number
  readonly deletions: number
}

/** The same codes as internal/review's DiffError. */
export type DiffParseFailure =
  | 'too_large'
  | 'empty_diff'
  | 'header'
  | 'path'
  | 'hunk_header'
  | 'hunk_line'
  | 'truncated_hunk'
  | 'hunk_order'
  | 'unexpected_line'
  | 'duplicate_file'
  | 'binary_patch'
  | 'combined_diff'
  | 'encoding'

export interface DiffParseError {
  readonly reason: DiffParseFailure
  /** 1-based line of the diff text where parsing stopped. */
  readonly line: number
  readonly message: string
}

export type DiffParseResult =
  | { readonly ok: true; readonly diff: ParsedDiff }
  | { readonly ok: false; readonly error: DiffParseError }

/** The side and number a reader means by a line: new for context and additions, old for deletions. */
export function lineAnchor(line: DiffLine): { readonly side: DiffSide; readonly line: number } {
  return line.kind === 'del' ? { side: 'old', line: line.oldLine! } : { side: 'new', line: line.newLine! }
}

/** The number of a line on one side, or null when the line does not exist on that side. */
export function lineNumberOn(line: DiffLine, side: DiffSide): number | null {
  return side === 'old' ? line.oldLine : line.newLine
}
