import assert from 'node:assert/strict'
import { test } from 'node:test'
import { parseUnifiedDiff } from './parse.ts'
import { lineAnchor, type DiffParseResult, type ParsedDiff } from './types.ts'

function parsed(text: string): ParsedDiff {
  const result = parseUnifiedDiff(text)
  assert.ok(result.ok, result.ok ? '' : `${result.error.reason} at ${result.error.line}: ${result.error.message}`)
  return result.diff
}

function failure(result: DiffParseResult) {
  assert.ok(!result.ok, 'expected a parse failure')
  return result.error
}

const lines = (...rows: string[]) => rows.join('\n') + '\n'

await test('a modified file numbers both sides of every hunk', () => {
  const diff = parsed(lines(
    'diff --git a/src/app.go b/src/app.go',
    'index 1111111..2222222 100644',
    '--- a/src/app.go',
    '+++ b/src/app.go',
    '@@ -1,3 +1,4 @@ package app',
    ' one',
    '-two',
    '+TWO',
    '+two and a half',
    ' three',
    '@@ -10 +11,2 @@ func main() {',
    ' ten',
    '+eleven',
  ))
  assert.equal(diff.files.length, 1)
  const [file] = diff.files
  assert.equal(file!.path, 'src/app.go')
  assert.equal(file!.status, 'modified')
  assert.equal(file!.additions, 3)
  assert.equal(file!.deletions, 1)
  assert.deepEqual([diff.additions, diff.deletions], [3, 1])
  const [first, second] = file!.hunks
  assert.equal(first!.section, 'package app')
  assert.deepEqual(first!.lines.map(line => [line.kind, line.oldLine, line.newLine, line.text]), [
    ['context', 1, 1, 'one'],
    ['del', 2, null, 'two'],
    ['add', null, 2, 'TWO'],
    ['add', null, 3, 'two and a half'],
    ['context', 3, 4, 'three'],
  ])
  assert.deepEqual([second!.oldStart, second!.oldLines, second!.newStart, second!.newLines], [10, 1, 11, 2])
  assert.deepEqual(second!.lines.map(line => [line.oldLine, line.newLine]), [[10, 11], [null, 12]])
  assert.deepEqual(lineAnchor(first!.lines[1]!), { side: 'old', line: 2 })
  assert.deepEqual(lineAnchor(first!.lines[0]!), { side: 'new', line: 1 })
})

await test('added and deleted files have one path and the right status', () => {
  const diff = parsed(lines(
    'diff --git a/new.txt b/new.txt',
    'new file mode 100644',
    'index 0000000..3b18e51',
    '--- /dev/null',
    '+++ b/new.txt',
    '@@ -0,0 +1,2 @@',
    '+hello',
    '+world',
    'diff --git a/old.txt b/old.txt',
    'deleted file mode 100755',
    'index 3b18e51..0000000',
    '--- a/old.txt',
    '+++ /dev/null',
    '@@ -1 +0,0 @@',
    '-bye',
  ))
  const [added, deleted] = diff.files
  assert.deepEqual([added!.status, added!.oldPath, added!.newPath, added!.newMode], ['added', null, 'new.txt', '100644'])
  assert.deepEqual(added!.hunks[0]!.lines.map(line => line.newLine), [1, 2])
  assert.deepEqual([deleted!.status, deleted!.oldPath, deleted!.newPath, deleted!.path], ['deleted', 'old.txt', null, 'old.txt'])
  assert.deepEqual(deleted!.hunks[0]!.lines.map(line => line.oldLine), [1])
})

await test('renames and copies keep both paths and their similarity', () => {
  const diff = parsed(lines(
    'diff --git a/docs/old name.md b/docs/new name.md',
    'similarity index 100%',
    'rename from docs/old name.md',
    'rename to docs/new name.md',
    'diff --git a/a.go b/b.go',
    'similarity index 90%',
    'rename from a.go',
    'rename to b.go',
    'index 1111111..2222222 100644',
    '--- a/a.go',
    '+++ b/b.go',
    '@@ -1 +1 @@',
    '-x',
    '+y',
    'diff --git a/c.go b/d.go',
    'dissimilarity index 25%',
    'copy from c.go',
    'copy to d.go',
  ))
  assert.deepEqual(diff.files.map(file => [file.status, file.oldPath, file.newPath, file.similarity, file.hunks.length]), [
    ['renamed', 'docs/old name.md', 'docs/new name.md', 100, 0],
    ['renamed', 'a.go', 'b.go', 90, 1],
    ['copied', 'c.go', 'd.go', 75, 0],
  ])
})

await test('binary files are marked and their patch data is skipped', () => {
  const diff = parsed(lines(
    'diff --git a/logo.png b/logo.png',
    'index 1111111..2222222 100644',
    'Binary files a/logo.png and b/logo.png differ',
    'diff --git a/icon.png b/icon.png',
    'new file mode 100644',
    'index 0000000..2222222',
    'GIT binary patch',
    'literal 5',
    'McmZQzWMXCj00C0}',
    '',
    'literal 0',
    'HcmV?d00001',
    '',
    'diff --git a/x.txt b/x.txt',
    '--- a/x.txt',
    '+++ b/x.txt',
    '@@ -1 +1 @@',
    '-a',
    '+b',
  ))
  assert.deepEqual(diff.files.map(file => [file.path, file.binary, file.status, file.hunks.length]), [
    ['logo.png', true, 'modified', 0],
    ['icon.png', true, 'added', 0],
    ['x.txt', false, 'modified', 1],
  ])
})

await test('"No newline at end of file" marks the line before it, on either side', () => {
  const diff = parsed(lines(
    'diff --git a/f b/f',
    '--- a/f',
    '+++ b/f',
    '@@ -1,2 +1,2 @@',
    ' keep',
    '-old',
    '\\ No newline at end of file',
    '+new',
    '\\ No newline at end of file',
  ))
  const hunkLines = diff.files[0]!.hunks[0]!.lines
  assert.deepEqual(hunkLines.map(line => [line.kind, line.noNewline]), [['context', false], ['del', true], ['add', true]])
})

await test('quoted paths decode C escapes as UTF-8 bytes', () => {
  const diff = parsed(lines(
    'diff --git "a/caf\\303\\251 \\"menu\\".txt" "b/caf\\303\\251 \\"menu\\".txt"',
    'index 1111111..2222222 100644',
    '--- "a/caf\\303\\251 \\"menu\\".txt"',
    '+++ "b/caf\\303\\251 \\"menu\\".txt"',
    '@@ -1 +1 @@',
    '-a',
    '+b',
    'diff --git a/tab\\there b/tab\\there',
    'old mode 100644',
    'new mode 100755',
  ))
  assert.equal(diff.files[0]!.path, 'caf\u00e9 "menu".txt')
  assert.deepEqual([diff.files[1]!.path, diff.files[1]!.oldMode, diff.files[1]!.newMode], ['tab\\there', '100644', '100755'])
})

await test('unquoted paths with spaces split symmetrically, and mode-only changes have no hunks', () => {
  const diff = parsed(lines(
    'diff --git a/my dir/b c.txt b/my dir/b c.txt',
    'old mode 100644',
    'new mode 100755',
  ))
  assert.deepEqual([diff.files[0]!.path, diff.files[0]!.hunks.length], ['my dir/b c.txt', 0])
})

await test('plain unified diffs without git headers parse, timestamps ignored', () => {
  const diff = parsed(lines(
    '--- a/one.txt\t2026-01-01 10:00:00.000000000 +0000',
    '+++ b/one.txt\t2026-01-02 10:00:00.000000000 +0000',
    '@@ -1 +1 @@',
    '-1',
    '+one',
    '--- /dev/null',
    '+++ b/two.txt',
    '@@ -0,0 +1 @@',
    '+two',
  ))
  assert.deepEqual(diff.files.map(file => [file.path, file.status]), [['one.txt', 'modified'], ['two.txt', 'added']])
})

await test('hunk lines that look like headers are content, counted by the hunk header', () => {
  const diff = parsed(lines(
    'diff --git a/notes.md b/notes.md',
    '--- a/notes.md',
    '+++ b/notes.md',
    '@@ -1,2 +1,2 @@',
    '--- a/heading',
    '+++ b/heading',
    ' ',
  ))
  assert.deepEqual(diff.files[0]!.hunks[0]!.lines.map(line => [line.kind, line.text]), [
    ['del', '-- a/heading'], ['add', '++ b/heading'], ['context', ''],
  ])
})

await test('CRLF line breaks are not part of the code, and empty context lines are accepted', () => {
  const diff = parsed('diff --git a/w.txt b/w.txt\r\n--- a/w.txt\r\n+++ b/w.txt\r\n@@ -1,3 +1,3 @@\r\n a\r\n\r\n-b\r\n+c\r\n')
  assert.deepEqual(diff.files[0]!.hunks[0]!.lines.map(line => [line.kind, line.text]), [
    ['context', 'a'], ['context', ''], ['del', 'b'], ['add', 'c'],
  ])
})

await test('a preamble before the first file is ignored, and an empty diff has no files', () => {
  const diff = parsed(lines('commit 0123456', 'Author: someone', '', '    message', '', 'diff --git a/x b/x', '--- a/x', '+++ b/x', '@@ -1 +1 @@', '-1', '+2'))
  assert.equal(diff.files.length, 1)
  assert.deepEqual(parsed(''), { files: [], additions: 0, deletions: 0 })
})

await test('malformed diffs stop with a reason and the line', () => {
  const header = ['diff --git a/x b/x', '--- a/x', '+++ b/x']
  assert.deepEqual(failure(parseUnifiedDiff(lines(...header, '@@ -1,2 +1,2 @@', ' a'))).reason, 'truncated-hunk')
  const mismatch = failure(parseUnifiedDiff(lines(...header, '@@ -1 +1 @@', '+a', '+b')))
  assert.deepEqual([mismatch.reason, mismatch.line], ['invalid-hunk-line', 6])
  assert.equal(failure(parseUnifiedDiff(lines(...header, '@@ -a +1 @@', '+a'))).reason, 'invalid-hunk-header')
  assert.equal(failure(parseUnifiedDiff(lines('diff --git nonsense'))).reason, 'invalid-header')
  assert.equal(failure(parseUnifiedDiff(lines('diff --git a/x b/x', 'surprise'))).reason, 'unexpected-line')
  assert.equal(failure(parseUnifiedDiff(lines(...header, '@@ -1 +1 @@', '-a', '+b', 'trailing junk'))).reason, 'unexpected-line')
  assert.equal(failure(parseUnifiedDiff(lines('@@ -1 +1 @@', '-a', '+b'))).line, 1)
  assert.equal(failure(parseUnifiedDiff(lines(...header, '@@ -1 +1 @@', '-a', '+b', ...header, '@@ -1 +1 @@', '-a', '+b'))).reason, 'duplicate-file')
  assert.equal(failure(parseUnifiedDiff(lines('diff --git "a/bad\\x" b/x'))).reason, 'invalid-header')
  assert.equal(failure(parseUnifiedDiff(lines('diff --git a/x b/x', '--- "a/\\377"', '+++ b/x'))).reason, 'invalid-path')
  assert.equal(failure(parseUnifiedDiff(lines(...header, '@@ -1 +1 @@', '\\ No newline at end of file'))).reason, 'invalid-hunk-line')
})

await test('oversized diffs are refused before parsing', () => {
  const result = parseUnifiedDiff('x'.repeat(8 * 1024 * 1024 + 1))
  assert.equal(failure(result).reason, 'too-large')
})
