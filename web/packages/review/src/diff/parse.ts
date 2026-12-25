// A strict parser for the change as `git diff` writes it: `diff --git` file
// headers with renames, copies, mode changes and binary markers, hunks
// numbered on both sides, and "\ No newline at end of file" markers. Input
// is untrusted, so anything else stops the parse at its line: a preamble,
// plain unified diffs without git headers, combined diffs, binary patch
// payloads, hunks that don't match their header or overlap, unsafe paths and
// two entries for one file. internal/review/diff.go applies the same rules
// with the same codes.
import { REVIEW_LIMITS } from '@redrop/design/review-limits'
import { isRepositoryPath } from '../contract/text.ts'
import { parseHeaderPath, splitGitHeaderPaths, stripPrefix } from './git-path.ts'
import type {
  DiffFile, DiffHunk, DiffLine, DiffParseError, DiffParseFailure, DiffParseResult, FileStatus, ParsedDiff,
} from './types.ts'

// The section text is the rest of the line, any character but \n (Go's .): git copies the
// function line, which may hold a CR, U+2028 or U+2029, which JavaScript's . doesn't match.
const HUNK_HEADER = /^@@ -(\d{1,9})(?:,(\d{1,9}))? \+(\d{1,9})(?:,(\d{1,9}))? @@(?: ([^\n]*))?$/
const NO_NEWLINE = '\\ No newline at end of file'
const MODE = /^[0-7]{6}$/
const INDEX = /^[0-9a-f]{7,64}\.\.[0-9a-f]{7,64}(?: [0-7]{6})?$/
const KEYWORDS = [
  'old mode', 'new mode', 'deleted file mode', 'new file mode', 'rename from', 'rename to',
  'copy from', 'copy to', 'similarity index', 'dissimilarity index', 'index',
] as const

class ParseStop extends Error {
  readonly detail: DiffParseError
  constructor(detail: DiffParseError) {
    super(detail.message)
    this.detail = detail
  }
}

function fail(reason: DiffParseFailure, line: number, message: string): never {
  throw new ParseStop({ reason, line, message })
}

interface FileBuilder {
  oldPath: string | null
  newPath: string | null
  status: FileStatus
  binary: boolean
  oldMode: string | null
  newMode: string | null
  similarity: number | null
  hunks: DiffHunk[]
  /** The diff --git line could not be split; rename, copy or ---/+++ lines must name the paths. */
  ambiguous: boolean
  renamedFrom: boolean
  renamedTo: boolean
  lastOld: number
  lastNew: number
}

/** Parse change.diff's text (already decoded as UTF-8, with errors fatal). */
export function parseUnifiedDiff(text: string): DiffParseResult {
  if (text.length > REVIEW_LIMITS.diffBytes || new TextEncoder().encode(text).byteLength > REVIEW_LIMITS.diffBytes) {
    return { ok: false, error: { reason: 'too_large', line: 0, message: `The diff is larger than ${REVIEW_LIMITS.diffBytes} bytes` } }
  }
  try {
    return { ok: true, diff: new Parser(splitLines(text)).run() }
  } catch (error) {
    if (error instanceof ParseStop) return { ok: false, error: error.detail }
    throw error
  }
}

function splitLines(text: string): string[] {
  if (text === '') fail('empty_diff', 0, 'The diff is empty; review a change of at least one file')
  const lines = (text.endsWith('\n') ? text.slice(0, -1) : text).split('\n')
  if (lines.length > REVIEW_LIMITS.diffLines) fail('too_large', 0, `The diff has more than ${REVIEW_LIMITS.diffLines} lines`)
  const encoder = new TextEncoder()
  return lines.map((line, index) => {
    if (line.length > REVIEW_LIMITS.diffLineBytes / 3 && encoder.encode(line).byteLength > REVIEW_LIMITS.diffLineBytes) {
      fail('too_large', index + 1, `A line is longer than ${REVIEW_LIMITS.diffLineBytes} bytes`)
    }
    // CRLF diffs: the CR belongs to the line break, not to the code.
    return line.endsWith('\r') ? line.slice(0, -1) : line
  })
}

class Parser {
  readonly #lines: readonly string[]
  #pos = 0
  #hunks = 0
  readonly #files: DiffFile[] = []
  readonly #paths = new Set<string>()

  constructor(lines: readonly string[]) {
    this.#lines = lines
  }

  run(): ParsedDiff {
    while (this.#pos < this.#lines.length) {
      const line = this.#lines[this.#pos]!
      if (line.startsWith('diff --git ')) this.#file()
      else if (line.startsWith('diff --cc ') || line.startsWith('diff --combined ')) {
        fail('combined_diff', this.#pos + 1, 'Combined (merge) diffs are not supported; diff the merge base against the head')
      } else if (this.#files.length === 0) {
        fail('unexpected_line', this.#pos + 1, 'The diff must start with a `diff --git` line, with no preamble')
      } else fail('unexpected_line', this.#pos + 1, 'Unexpected line between files')
    }
    if (this.#files.length === 0) fail('empty_diff', 0, 'The diff has no files')
    let additions = 0
    let deletions = 0
    for (const file of this.#files) {
      additions += file.additions
      deletions += file.deletions
    }
    return { files: this.#files, additions, deletions }
  }

  #file(): void {
    const headerLine = this.#pos + 1
    const paths = splitGitHeaderPaths(this.#lines[this.#pos]!.slice('diff --git '.length))
    const file: FileBuilder = {
      oldPath: paths?.[0] ?? null, newPath: paths?.[1] ?? null, status: 'modified', binary: false,
      oldMode: null, newMode: null, similarity: null, hunks: [], ambiguous: paths === null,
      renamedFrom: false, renamedTo: false, lastOld: 0, lastNew: 0,
    }
    this.#pos++
    while (this.#pos < this.#lines.length) {
      const line = this.#lines[this.#pos]!
      if (line.startsWith('diff --git ') || line.startsWith('--- ')) break
      if (line === 'GIT binary patch') fail('binary_patch', this.#pos + 1, 'Binary patch data is not supported; diff without --binary')
      if (line.startsWith('Binary files ') && line.endsWith(' differ')) {
        file.binary = true
        this.#pos++
        break
      }
      this.#extended(file, line)
      this.#pos++
    }
    if (!file.binary && this.#lines[this.#pos]?.startsWith('--- ')) {
      this.#pathLines(file)
      while (this.#lines[this.#pos]?.startsWith('@@')) this.#hunk(file)
      if (file.hunks.length === 0) fail('hunk_header', this.#pos, 'A file with ---/+++ lines needs at least one hunk')
    }
    this.#add(file, headerLine)
  }

  #extended(file: FileBuilder, line: string): void {
    const lineNumber = this.#pos + 1
    const keyword = KEYWORDS.find(candidate => line.startsWith(candidate + ' '))
    if (!keyword) fail('unexpected_line', lineNumber, 'Unexpected line in a file header')
    const value = line.slice(keyword.length + 1)
    if (keyword.endsWith('mode') && !MODE.test(value)) fail('header', lineNumber, 'Unreadable file mode')
    switch (keyword) {
      case 'old mode': file.oldMode = value; return
      case 'new mode': file.newMode = value; return
      case 'deleted file mode': file.oldMode = value; file.status = 'deleted'; file.newPath = null; return
      case 'new file mode': file.newMode = value; file.status = 'added'; file.oldPath = null; return
      case 'rename from': case 'rename to': case 'copy from': case 'copy to': {
        const path = parseHeaderPath(value)
        if (path === null) fail('header', lineNumber, 'Unreadable path')
        if (keyword.endsWith('from')) {
          file.oldPath = path
          file.renamedFrom = true
        } else {
          file.newPath = path
          file.renamedTo = true
        }
        file.status = keyword.startsWith('copy') ? 'copied' : 'renamed'
        return
      }
      case 'similarity index': case 'dissimilarity index': {
        const percent = /^(\d{1,3})%$/.exec(value)
        if (!percent || Number(percent[1]) > 100) fail('header', lineNumber, `Unreadable ${keyword}`)
        file.similarity = keyword === 'similarity index' ? Number(percent[1]) : 100 - Number(percent[1])
        return
      }
      case 'index':
        if (!INDEX.test(value)) fail('header', lineNumber, 'Unreadable index line')
    }
  }

  #pathLines(file: FileBuilder): void {
    const lineNumber = this.#pos + 1
    const plus = this.#lines[this.#pos + 1]
    if (!plus?.startsWith('+++ ')) fail('header', lineNumber, 'A --- line must be followed by a +++ line')
    const side = (raw: string, prefix: 'a/' | 'b/', at: number): string | null => {
      const path = parseHeaderPath(raw)
      if (path === null) fail('header', at, 'Unreadable path')
      if (path === '/dev/null') return null
      const stripped = stripPrefix(path, prefix)
      if (stripped === null) fail('header', at, `Paths must have git's ${prefix} prefix`)
      // Absent is /dev/null (null); a path empty without its prefix is refused.
      if (stripped === '') fail('header', at, 'An empty path')
      return stripped
    }
    const oldPath = side(this.#lines[this.#pos]!.slice(4), 'a/', lineNumber)
    const newPath = side(plus.slice(4), 'b/', lineNumber + 1)
    if (file.ambiguous && file.status !== 'renamed' && file.status !== 'copied') {
      file.oldPath = oldPath
      file.newPath = newPath
      file.ambiguous = false
    }
    if (oldPath !== file.oldPath || newPath !== file.newPath) fail('header', lineNumber, 'The ---/+++ paths disagree with the diff --git line')
    this.#pos += 2
  }

  #hunk(file: FileBuilder): void {
    const lineNumber = this.#pos + 1
    if (++this.#hunks > REVIEW_LIMITS.diffHunks) fail('too_large', lineNumber, `The diff has more than ${REVIEW_LIMITS.diffHunks} hunks`)
    const header = HUNK_HEADER.exec(this.#lines[this.#pos]!)
    if (!header) fail('hunk_header', lineNumber, 'Unreadable hunk header')
    const oldStart = Number(header[1])
    const oldLines = header[2] === undefined ? 1 : Number(header[2])
    const newStart = Number(header[3])
    const newLines = header[4] === undefined ? 1 : Number(header[4])
    for (const [start, count] of [[oldStart, oldLines], [newStart, newLines]] as const) {
      if ((count > 0 && (start < 1 || start + count - 1 > REVIEW_LIMITS.maxLine)) || start > REVIEW_LIMITS.maxLine) {
        fail('hunk_header', lineNumber, `Hunk lines must lie between 1 and ${REVIEW_LIMITS.maxLine}`)
      }
    }
    if (oldLines === 0 && newLines === 0) fail('hunk_header', lineNumber, 'A hunk needs at least one line')
    const after = (start: number, count: number, last: number) => (count === 0 ? start >= last : start > last)
    if (file.hunks.length > 0 && (!after(oldStart, oldLines, file.lastOld) || !after(newStart, newLines, file.lastNew))) {
      fail('hunk_order', lineNumber, 'Hunks must be in order and must not overlap')
    }
    this.#pos++
    const lines: DiffLine[] = []
    let oldNumber = oldStart
    let newNumber = newStart
    let oldLeft = oldLines
    let newLeft = newLines
    let afterLine = false
    const truncated = () => fail('truncated_hunk', this.#pos + 1, `The hunk at line ${lineNumber} expects ${oldLeft} more old and ${newLeft} more new lines`)
    while (oldLeft > 0 || newLeft > 0 || (afterLine && this.#lines[this.#pos] === NO_NEWLINE)) {
      if (this.#pos >= this.#lines.length) fail('truncated_hunk', this.#pos, `The hunk at line ${lineNumber} expects ${oldLeft} more old and ${newLeft} more new lines`)
      const line = this.#lines[this.#pos]!
      const marker = line === '' ? ' ' : line[0]
      const text = line.slice(1)
      if (line === NO_NEWLINE && afterLine) {
        lines[lines.length - 1] = { ...lines[lines.length - 1]!, noNewline: true }
        afterLine = false
        this.#pos++
        continue
      }
      if (marker === ' ' && oldLeft > 0 && newLeft > 0) {
        lines.push({ kind: 'context', text, oldLine: oldNumber++, newLine: newNumber++, noNewline: false })
        oldLeft--
        newLeft--
      } else if (marker === '-' && oldLeft > 0) {
        lines.push({ kind: 'del', text, oldLine: oldNumber++, newLine: null, noNewline: false })
        oldLeft--
      } else if (marker === '+' && newLeft > 0) {
        lines.push({ kind: 'add', text, oldLine: null, newLine: newNumber++, noNewline: false })
        newLeft--
      } else if (marker === '\\') {
        fail('hunk_line', this.#pos + 1, `Only "${NO_NEWLINE}" may start with a backslash, once after a line`)
      } else truncated()
      afterLine = true
      this.#pos++
    }
    file.lastOld = oldLines === 0 ? oldStart : oldStart + oldLines - 1
    file.lastNew = newLines === 0 ? newStart : newStart + newLines - 1
    file.hunks.push({ oldStart, oldLines, newStart, newLines, section: header[5] ?? '', lines })
  }

  #add(builder: FileBuilder, lineNumber: number): void {
    if (builder.ambiguous && !(builder.renamedFrom && builder.renamedTo)) {
      fail('header', lineNumber, 'Unreadable `diff --git` paths (use core.quotePath=true and the a/ b/ prefixes)')
    }
    if ((builder.status === 'renamed' || builder.status === 'copied') && !(builder.renamedFrom && builder.renamedTo)) {
      fail('header', lineNumber, 'A rename or copy needs both its from and to lines')
    }
    const path = builder.newPath ?? builder.oldPath
    if (path === null) fail('header', lineNumber, 'A file in the diff has no path')
    for (const candidate of [builder.oldPath, builder.newPath]) {
      if (candidate !== null && !isRepositoryPath(candidate, REVIEW_LIMITS.pathChars)) {
        fail('path', lineNumber, 'Unsafe path: absolute, with . or .. segments, a backslash, or control, invisible or bidirectional characters')
      }
    }
    const first = builder.hunks[0]
    if (builder.status === 'added' && first && first.oldLines !== 0) fail('header', lineNumber, 'An added file cannot have old lines')
    if (builder.status === 'deleted' && first && first.newLines !== 0) fail('header', lineNumber, 'A deleted file cannot have new lines')
    if (this.#paths.has(path)) fail('duplicate_file', lineNumber, `"${path}" appears twice in the diff`)
    if (this.#files.length >= REVIEW_LIMITS.diffFiles) fail('too_large', lineNumber, `The diff has more than ${REVIEW_LIMITS.diffFiles} files`)
    let additions = 0
    let deletions = 0
    for (const hunk of builder.hunks) {
      for (const line of hunk.lines) {
        if (line.kind === 'add') additions++
        else if (line.kind === 'del') deletions++
      }
    }
    this.#paths.add(path)
    this.#files.push({
      oldPath: builder.oldPath, newPath: builder.newPath, path, status: builder.status, binary: builder.binary,
      oldMode: builder.oldMode, newMode: builder.newMode, similarity: builder.similarity, hunks: builder.hunks, additions, deletions,
    })
  }
}
