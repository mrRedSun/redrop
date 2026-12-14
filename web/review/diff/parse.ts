// A strict parser for unified diffs as `git diff` writes them: file headers
// with renames, copies, mode changes and binary files, hunks with line
// numbers on both sides, and "\ No newline at end of file" markers. Plain
// unified diffs (`--- a` / `+++ b` with no `diff --git` line) parse too.
// Input is untrusted: anything unexpected stops the parse with the line
// where it happened, rather than being guessed at.
import { REVIEW_LIMITS } from '../contract/limits.ts'
import { parseHeaderPath, splitGitHeaderPaths, stripPrefix } from './git-path.ts'
import type {
  DiffFile, DiffHunk, DiffLine, DiffParseError, DiffParseFailure, DiffParseResult, FileStatus, ParsedDiff,
} from './types.ts'

const HUNK_HEADER = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(?: ?(.*))?$/
const NO_NEWLINE = '\\'
const DEV_NULL = '/dev/null'

interface FileBuilder {
  oldPath: string | null
  newPath: string | null
  status: FileStatus
  binary: boolean
  oldMode: string | null
  newMode: string | null
  similarity: number | null
  hunks: DiffHunk[]
  /** True after `---`/`+++` or a binary marker: no more extended headers. */
  headerDone: boolean
  /** Skipping a `GIT binary patch` body. */
  skippingBinary: boolean
}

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

function newFile(oldPath: string | null, newPath: string | null): FileBuilder {
  return {
    oldPath, newPath, status: 'modified', binary: false, oldMode: null, newMode: null, similarity: null,
    hunks: [], headerDone: false, skippingBinary: false,
  }
}

function finishFile(builder: FileBuilder, lineNumber: number): DiffFile {
  const path = builder.newPath ?? builder.oldPath
  if (path === null) fail('invalid-header', lineNumber, 'A file in the diff has no path')
  let additions = 0
  let deletions = 0
  for (const hunk of builder.hunks) {
    for (const line of hunk.lines) {
      if (line.kind === 'add') additions++
      else if (line.kind === 'del') deletions++
    }
  }
  return {
    oldPath: builder.oldPath, newPath: builder.newPath, path, status: builder.status, binary: builder.binary,
    oldMode: builder.oldMode, newMode: builder.newMode, similarity: builder.similarity,
    hunks: builder.hunks, additions, deletions,
  }
}

function headerPath(raw: string, prefix: 'a/' | 'b/', lineNumber: number): string | null {
  const path = parseHeaderPath(raw)
  if (path === null) fail('invalid-path', lineNumber, `Unreadable path "${raw}"`)
  return path === DEV_NULL ? null : stripPrefix(path, prefix)
}

function exactPath(raw: string, lineNumber: number): string {
  const path = parseHeaderPath(raw)
  if (path === null) fail('invalid-path', lineNumber, `Unreadable path "${raw}"`)
  return path
}

/** Apply one extended header line of a `diff --git` file. Returns false when the line is not one. */
function applyExtendedHeader(file: FileBuilder, line: string, lineNumber: number): boolean {
  const [keyword, value] = splitKeyword(line)
  switch (keyword) {
    case 'old mode': file.oldMode = value; return true
    case 'new mode': file.newMode = value; return true
    case 'deleted file mode': file.oldMode = value; file.status = 'deleted'; file.newPath = null; return true
    case 'new file mode': file.newMode = value; file.status = 'added'; file.oldPath = null; return true
    case 'rename from': file.oldPath = exactPath(value, lineNumber); file.status = 'renamed'; return true
    case 'rename to': file.newPath = exactPath(value, lineNumber); file.status = 'renamed'; return true
    case 'copy from': file.oldPath = exactPath(value, lineNumber); file.status = 'copied'; return true
    case 'copy to': file.newPath = exactPath(value, lineNumber); file.status = 'copied'; return true
    case 'similarity index':
    case 'dissimilarity index': {
      const percent = /^(\d{1,3})%$/.exec(value)
      if (!percent) fail('invalid-header', lineNumber, `Unreadable ${keyword} "${value}"`)
      file.similarity = keyword === 'similarity index' ? Number(percent[1]) : 100 - Number(percent[1])
      return true
    }
    case 'index': return true
  }
  return false
}

const KEYWORDS = [
  'old mode', 'new mode', 'deleted file mode', 'new file mode', 'rename from', 'rename to',
  'copy from', 'copy to', 'similarity index', 'dissimilarity index', 'index',
] as const

function splitKeyword(line: string): readonly [string, string] {
  for (const keyword of KEYWORDS) {
    if (line.startsWith(keyword + ' ')) return [keyword, line.slice(keyword.length + 1)]
  }
  return ['', line]
}

interface HunkRead {
  readonly hunk: DiffHunk
  /** Index of the first line after the hunk. */
  readonly next: number
}

/** Read one hunk whose header is at `start`. The header's counts say exactly how many lines follow. */
function readHunk(lines: readonly string[], start: number): HunkRead {
  const header = HUNK_HEADER.exec(lines[start]!)
  if (!header) fail('invalid-hunk-header', start + 1, `Unreadable hunk header "${lines[start]}"`)
  const oldStart = Number(header[1])
  const oldLines = header[2] === undefined ? 1 : Number(header[2])
  const newStart = Number(header[3])
  const newLines = header[4] === undefined ? 1 : Number(header[4])
  if (![oldStart, oldLines, newStart, newLines].every(Number.isSafeInteger)) {
    fail('invalid-hunk-header', start + 1, 'A hunk header number is too large')
  }
  const result: DiffLine[] = []
  let oldRemaining = oldLines
  let newRemaining = newLines
  let oldNumber = oldStart
  let newNumber = newStart
  let index = start + 1
  const markLast = () => {
    const last = result.pop()
    if (!last) fail('invalid-hunk-line', index + 1, 'A "No newline" marker with no line before it')
    result.push({ ...last, noNewline: true })
  }
  while (oldRemaining > 0 || newRemaining > 0) {
    if (index >= lines.length) fail('truncated-hunk', index, 'The diff ends inside a hunk')
    const line = lines[index]!
    const marker = line === '' ? ' ' : line[0]
    const text = line.slice(1)
    if (marker === NO_NEWLINE) {
      markLast()
    } else if (marker === ' ' && oldRemaining > 0 && newRemaining > 0) {
      result.push({ kind: 'context', text, oldLine: oldNumber++, newLine: newNumber++, noNewline: false })
      oldRemaining--
      newRemaining--
    } else if (marker === '-' && oldRemaining > 0) {
      result.push({ kind: 'del', text, oldLine: oldNumber++, newLine: null, noNewline: false })
      oldRemaining--
    } else if (marker === '+' && newRemaining > 0) {
      result.push({ kind: 'add', text, oldLine: null, newLine: newNumber++, noNewline: false })
      newRemaining--
    } else {
      fail('invalid-hunk-line', index + 1, `The hunk at line ${start + 1} does not match its header`)
    }
    index++
  }
  while (lines[index]?.startsWith(NO_NEWLINE)) {
    markLast()
    index++
  }
  const section = header[5] ?? ''
  return { hunk: { oldStart, oldLines, newStart, newLines, section, lines: result }, next: index }
}

function utf8Length(text: string): number {
  return new TextEncoder().encode(text).byteLength
}

/** Parse a unified diff. An empty diff is valid and has no files. */
export function parseUnifiedDiff(text: string): DiffParseResult {
  if (text.length > REVIEW_LIMITS.diffBytes || utf8Length(text) > REVIEW_LIMITS.diffBytes) {
    return { ok: false, error: { reason: 'too-large', line: 0, message: `The diff is larger than ${REVIEW_LIMITS.diffBytes} bytes` } }
  }
  try {
    return { ok: true, diff: parseLines(splitLines(text)) }
  } catch (error) {
    if (error instanceof ParseStop) return { ok: false, error: error.detail }
    throw error
  }
}

function splitLines(text: string): string[] {
  const lines = text.split('\n')
  if (lines[lines.length - 1] === '') lines.pop()
  // CRLF diffs: the CR belongs to the line break, not to the code.
  return lines.map(line => (line.endsWith('\r') ? line.slice(0, -1) : line))
}

function parseLines(lines: readonly string[]): ParsedDiff {
  const files: DiffFile[] = []
  const seen = new Set<string>()
  let current: FileBuilder | null = null
  const finish = (lineNumber: number) => {
    if (!current) return
    const file = finishFile(current, lineNumber)
    const key = `${file.oldPath ?? ''}\0${file.newPath ?? ''}`
    if (seen.has(key)) fail('duplicate-file', lineNumber, `"${file.path}" appears twice in the diff`)
    seen.add(key)
    files.push(file)
    if (files.length > REVIEW_LIMITS.diffFiles) fail('too-many-files', lineNumber, `The diff has more than ${REVIEW_LIMITS.diffFiles} files`)
    current = null
  }
  let index = 0
  while (index < lines.length) {
    const line = lines[index]!
    const lineNumber = index + 1
    if (line.startsWith('diff --git ')) {
      finish(lineNumber)
      const paths = splitGitHeaderPaths(line.slice('diff --git '.length))
      if (!paths) fail('invalid-header', lineNumber, `Unreadable file header "${line}"`)
      current = newFile(stripPrefix(paths[0], 'a/'), stripPrefix(paths[1], 'b/'))
      index++
      continue
    }
    const file: FileBuilder | null = current
    if (file?.skippingBinary) {
      index++
      continue
    }
    if (line.startsWith('--- ') && lines[index + 1]?.startsWith('+++ ') && (!file || !file.headerDone || file.hunks.length > 0)) {
      // A plain unified diff starts a file here; a git diff names its paths again.
      if (!file || file.headerDone) {
        finish(lineNumber)
        current = newFile(null, null)
      }
      const target: FileBuilder = current!
      target.oldPath = headerPath(line.slice(4), 'a/', lineNumber)
      target.newPath = headerPath(lines[index + 1]!.slice(4), 'b/', lineNumber + 1)
      if (target.oldPath === null) target.status = 'added'
      else if (target.newPath === null) target.status = 'deleted'
      target.headerDone = true
      index += 2
      continue
    }
    if (line.startsWith('@@')) {
      if (!file || !file.headerDone || file.binary) fail('unexpected-line', lineNumber, 'A hunk outside any file')
      const read = readHunk(lines, index)
      file.hunks.push(read.hunk)
      index = read.next
      continue
    }
    if (file && !file.headerDone) {
      if (line.startsWith('Binary files ') && line.endsWith(' differ')) {
        file.binary = true
        file.headerDone = true
      } else if (line === 'GIT binary patch') {
        file.binary = true
        file.headerDone = true
        file.skippingBinary = true
      } else if (!applyExtendedHeader(file, line, lineNumber)) {
        fail('unexpected-line', lineNumber, `Unexpected line in the header of "${file.newPath ?? file.oldPath}"`)
      }
      index++
      continue
    }
    if (!file && files.length === 0) {
      // A preamble before the first file (a commit message from `git show`) is not part of the change.
      index++
      continue
    }
    fail('unexpected-line', lineNumber, `Unexpected line "${line.slice(0, 80)}"`)
  }
  finish(lines.length)
  let additions = 0
  let deletions = 0
  for (const file of files) {
    additions += file.additions
    deletions += file.deletions
  }
  return { files, additions, deletions }
}
