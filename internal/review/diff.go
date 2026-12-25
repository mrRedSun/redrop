package review

import (
	"fmt"
	"regexp"
	"strconv"
	"strings"
	"unicode/utf8"
)

// A strict parser for the change as `git diff` writes it: `diff --git` file
// headers with renames, copies, mode changes and binary markers, hunks
// numbered on both sides, and "\ No newline at end of file" markers. Input
// is untrusted, so anything else stops the parse at its line: a preamble,
// plain unified diffs without git headers, combined diffs, binary patch
// payloads, hunks whose lines don't match their header, overlapping or
// out-of-order hunks, unsafe paths and two entries for one file.

// FileStatus is what happened to a file.
type FileStatus string

const (
	StatusAdded    FileStatus = "added"
	StatusDeleted  FileStatus = "deleted"
	StatusModified FileStatus = "modified"
	StatusRenamed  FileStatus = "renamed"
	StatusCopied   FileStatus = "copied"
)

// LineKind is a hunk line's marker.
type LineKind byte

const (
	LineContext LineKind = ' '
	LineAdd     LineKind = '+'
	LineDel     LineKind = '-'
)

// DiffLine is one line of a hunk. Old and New are its 1-based numbers on
// each side, 0 where the line is not on that side.
type DiffLine struct {
	Kind      LineKind
	Text      string // without its marker and line break
	Old, New  int
	NoNewline bool
}

// On returns the line's number on side, or 0.
func (l *DiffLine) On(side Side) int {
	if side == SideOld {
		return l.Old
	}
	return l.New
}

// Hunk is one @@ block.
type Hunk struct {
	OldStart, OldLines int
	NewStart, NewLines int
	Lines              []DiffLine
}

// DiffFile is one file of the change. Path is its canonical key, the new
// path or, for a deletion, the old one: guides name files by it, on both
// sides, including the old lines of a renamed file.
type DiffFile struct {
	OldPath    string // "" for an added file
	NewPath    string // "" for a deleted file
	Path       string
	Status     FileStatus
	Binary     bool
	OldMode    string
	NewMode    string
	Similarity int // percent, for renames and copies; -1 otherwise
	Hunks      []Hunk
	Additions  int
	Deletions  int

	rows [2]map[int]rowRef // line number -> hunk and index, per side (old, new)
}

type rowRef struct{ hunk, index int }

// Row returns the diff line numbered n on side, or nil.
func (f *DiffFile) Row(side Side, n int) *DiffLine {
	r, ok := f.rows[sideIndex(side)][n]
	if !ok {
		return nil
	}
	return &f.Hunks[r.hunk].Lines[r.index]
}

func (f *DiffFile) row(side Side, n int) (rowRef, bool) {
	r, ok := f.rows[sideIndex(side)][n]
	return r, ok
}

func sideIndex(s Side) int {
	if s == SideOld {
		return 0
	}
	return 1
}

// Diff is a parsed change.
type Diff struct {
	Files     []*DiffFile
	Additions int
	Deletions int
	byPath    map[string]*DiffFile
}

// File returns the file whose canonical key is path, or nil.
func (d *Diff) File(path string) *DiffFile { return d.byPath[path] }

var (
	// The section text after the second @@ is the rest of the line, any
	// character but \n (TypeScript: [^\n]*): git copies the function line,
	// which may hold a CR, U+2028 or U+2029.
	hunkHeaderRE = regexp.MustCompile(`^@@ -(\d{1,9})(?:,(\d{1,9}))? \+(\d{1,9})(?:,(\d{1,9}))? @@(?: [^\n]*)?$`)
	modeRE       = regexp.MustCompile(`^[0-7]{6}$`)
	indexRE      = regexp.MustCompile(`^[0-9a-f]{7,64}\.\.[0-9a-f]{7,64}(?: [0-7]{6})?$`)
	percentRE    = regexp.MustCompile(`^(\d{1,3})%$`)
)

const noNewlineMarker = `\ No newline at end of file`

// DiffError is where and why a diff was refused.
type DiffError struct {
	Line int // 1-based line of change.diff, 0 for the whole file
	Code string
	Msg  string
}

func (e *DiffError) Error() string {
	if e.Line == 0 {
		return e.Msg
	}
	return fmt.Sprintf("line %d: %s", e.Line, e.Msg)
}

// ParseDiff parses change.diff.
func ParseDiff(data []byte) (*Diff, error) {
	if len(data) > DiffBytes {
		return nil, &DiffError{Code: CodeTooLarge, Msg: fmt.Sprintf("change.diff is larger than %d bytes", DiffBytes)}
	}
	if !utf8.Valid(data) {
		return nil, &DiffError{Line: 1 + strings.Count(string(data[:invalidUTF8At(data)]), "\n"), Code: CodeEncoding, Msg: "not valid UTF-8"}
	}
	lines, err := splitDiffLines(string(data))
	if err != nil {
		return nil, err
	}
	p := &diffParser{lines: lines, diff: &Diff{byPath: map[string]*DiffFile{}}}
	if err := p.run(); err != nil {
		return nil, err
	}
	return p.diff, nil
}

func splitDiffLines(text string) ([]string, error) {
	if text == "" {
		return nil, &DiffError{Code: CodeEmptyDiff, Msg: "the diff is empty; review a change of at least one file"}
	}
	lines := strings.Split(strings.TrimSuffix(text, "\n"), "\n")
	if len(lines) > DiffLines {
		return nil, &DiffError{Code: CodeTooLarge, Msg: fmt.Sprintf("the diff has more than %d lines", DiffLines)}
	}
	for i, l := range lines {
		if len(l) > DiffLineBytes {
			return nil, &DiffError{Line: i + 1, Code: CodeTooLarge, Msg: fmt.Sprintf("a line is longer than %d bytes", DiffLineBytes)}
		}
		// CRLF diffs: the CR belongs to the line break, not to the code.
		lines[i] = strings.TrimSuffix(l, "\r")
	}
	return lines, nil
}

type diffParser struct {
	lines []string
	pos   int // index of the next line
	diff  *Diff
	hunks int
	// ambiguous: the current file's diff --git line could not be split;
	// renamedFrom and renamedTo: a rename or copy line named that side.
	ambiguous, renamedFrom, renamedTo bool
}

func (p *diffParser) fail(line int, code, format string, a ...any) error {
	return &DiffError{Line: line, Code: code, Msg: fmt.Sprintf(format, a...)}
}

func (p *diffParser) run() error {
	for p.pos < len(p.lines) {
		line := p.lines[p.pos]
		switch {
		case strings.HasPrefix(line, "diff --git "):
			if err := p.file(); err != nil {
				return err
			}
		case strings.HasPrefix(line, "diff --cc ") || strings.HasPrefix(line, "diff --combined "):
			return p.fail(p.pos+1, CodeCombined, "combined (merge) diffs are not supported; diff the merge base against the head")
		case len(p.diff.Files) == 0:
			return p.fail(p.pos+1, CodeUnexpected, "the diff must start with a `diff --git` line, with no preamble")
		default:
			return p.fail(p.pos+1, CodeUnexpected, "unexpected line between files")
		}
	}
	if len(p.diff.Files) == 0 {
		return p.fail(0, CodeEmptyDiff, "the diff has no files")
	}
	return nil
}

// file reads one `diff --git` entry.
func (p *diffParser) file() error {
	headerLine := p.pos + 1
	// Unquoted paths with spaces can make the header ambiguous; then the
	// rename, copy or ---/+++ lines must name the paths.
	oldPath, newPath, ok := splitGitHeader(strings.TrimPrefix(p.lines[p.pos], "diff --git "))
	f := &DiffFile{OldPath: oldPath, NewPath: newPath, Status: StatusModified, Similarity: -1}
	p.ambiguous, p.renamedFrom, p.renamedTo = !ok, false, false
	p.pos++
	// Extended headers, then `---`/`+++` with hunks, a binary marker, or nothing.
	for p.pos < len(p.lines) {
		line := p.lines[p.pos]
		if strings.HasPrefix(line, "diff --git ") || strings.HasPrefix(line, "--- ") {
			break
		}
		if line == "GIT binary patch" {
			return p.fail(p.pos+1, CodeBinaryPatch, "binary patch data is not supported; diff without --binary")
		}
		if strings.HasPrefix(line, "Binary files ") && strings.HasSuffix(line, " differ") {
			f.Binary = true
			p.pos++
			break
		}
		if err := p.extended(f, line); err != nil {
			return err
		}
		p.pos++
	}
	if !f.Binary && p.pos < len(p.lines) && strings.HasPrefix(p.lines[p.pos], "--- ") {
		if err := p.pathLines(f); err != nil {
			return err
		}
		for p.pos < len(p.lines) && strings.HasPrefix(p.lines[p.pos], "@@") {
			if err := p.hunk(f); err != nil {
				return err
			}
		}
		if len(f.Hunks) == 0 {
			return p.fail(p.pos, CodeHunkHeader, "a file with ---/+++ lines needs at least one hunk")
		}
	}
	return p.add(f, headerLine)
}

func (p *diffParser) extended(f *DiffFile, line string) error {
	n := p.pos + 1
	key, value, found := cutKeyword(line)
	if !found {
		return p.fail(n, CodeUnexpected, "unexpected line in a file header")
	}
	switch key {
	case "old mode", "new mode", "deleted file mode", "new file mode":
		if !modeRE.MatchString(value) {
			return p.fail(n, CodeHeader, "unreadable file mode")
		}
	}
	switch key {
	case "old mode":
		f.OldMode = value
	case "new mode":
		f.NewMode = value
	case "deleted file mode":
		f.OldMode, f.Status, f.NewPath = value, StatusDeleted, ""
	case "new file mode":
		f.NewMode, f.Status, f.OldPath = value, StatusAdded, ""
	case "rename from", "rename to", "copy from", "copy to":
		path, ok := parseHeaderPath(value)
		if !ok {
			return p.fail(n, CodeHeader, "unreadable path")
		}
		if strings.HasSuffix(key, "from") {
			f.OldPath = path
		} else {
			f.NewPath = path
		}
		p.renamedFrom, p.renamedTo = p.renamedFrom || strings.HasSuffix(key, "from"), p.renamedTo || strings.HasSuffix(key, "to")
		f.Status = StatusRenamed
		if strings.HasPrefix(key, "copy") {
			f.Status = StatusCopied
		}
	case "similarity index", "dissimilarity index":
		m := percentRE.FindStringSubmatch(value)
		if m == nil {
			return p.fail(n, CodeHeader, "unreadable %s", key)
		}
		pct, _ := strconv.Atoi(m[1])
		if pct > 100 {
			return p.fail(n, CodeHeader, "unreadable %s", key)
		}
		if key == "dissimilarity index" {
			pct = 100 - pct
		}
		f.Similarity = pct
	case "index":
		if !indexRE.MatchString(value) {
			return p.fail(n, CodeHeader, "unreadable index line")
		}
	}
	return nil
}

var headerKeywords = []string{"old mode", "new mode", "deleted file mode", "new file mode", "rename from", "rename to",
	"copy from", "copy to", "similarity index", "dissimilarity index", "index"}

func cutKeyword(line string) (string, string, bool) {
	for _, k := range headerKeywords {
		if v, ok := strings.CutPrefix(line, k+" "); ok {
			return k, v, true
		}
	}
	return "", "", false
}

// pathLines reads `--- a/x` and `+++ b/y`; they must agree with the header.
func (p *diffParser) pathLines(f *DiffFile) error {
	n := p.pos + 1
	if p.pos+1 >= len(p.lines) || !strings.HasPrefix(p.lines[p.pos+1], "+++ ") {
		return p.fail(n, CodeHeader, "a --- line must be followed by a +++ line")
	}
	// An absent side is /dev/null and reads as ""; a path that is empty
	// without its prefix (`--- a/`) is refused, never taken for absent.
	side := func(raw, prefix string, line int) (string, error) {
		path, ok := parseHeaderPath(raw)
		if !ok {
			return "", p.fail(line, CodeHeader, "unreadable path")
		}
		if path == "/dev/null" {
			return "", nil
		}
		stripped, ok := stripPrefix(path, prefix)
		if !ok {
			return "", p.fail(line, CodeHeader, "paths must have git's %s prefix", prefix)
		}
		if stripped == "" {
			return "", p.fail(line, CodeHeader, "an empty path")
		}
		return stripped, nil
	}
	oldPath, err := side(strings.TrimPrefix(p.lines[p.pos], "--- "), "a/", n)
	if err != nil {
		return err
	}
	newPath, err := side(strings.TrimPrefix(p.lines[p.pos+1], "+++ "), "b/", n+1)
	if err != nil {
		return err
	}
	if p.ambiguous && f.Status != StatusRenamed && f.Status != StatusCopied {
		f.OldPath, f.NewPath, p.ambiguous = oldPath, newPath, false
	}
	if oldPath != f.OldPath || newPath != f.NewPath {
		return p.fail(n, CodeHeader, "the ---/+++ paths disagree with the diff --git line")
	}
	p.pos += 2
	return nil
}

// hunk reads one hunk; its header's counts say exactly how many lines follow.
func (p *diffParser) hunk(f *DiffFile) error {
	n := p.pos + 1
	if p.hunks++; p.hunks > DiffHunks {
		return p.fail(n, CodeTooLarge, "the diff has more than %d hunks", DiffHunks)
	}
	m := hunkHeaderRE.FindStringSubmatch(p.lines[p.pos])
	if m == nil {
		return p.fail(n, CodeHunkHeader, "unreadable hunk header")
	}
	num := func(s string, def int) int {
		if s == "" {
			return def
		}
		v, _ := strconv.Atoi(s)
		return v
	}
	h := Hunk{OldStart: num(m[1], 0), OldLines: num(m[2], 1), NewStart: num(m[3], 0), NewLines: num(m[4], 1)}
	for _, s := range [][2]int{{h.OldStart, h.OldLines}, {h.NewStart, h.NewLines}} {
		if (s[1] > 0 && (s[0] < 1 || s[0]+s[1]-1 > MaxLine)) || s[0] > MaxLine {
			return p.fail(n, CodeHunkHeader, "hunk lines must lie between 1 and %d", MaxLine)
		}
	}
	if h.OldLines == 0 && h.NewLines == 0 {
		return p.fail(n, CodeHunkHeader, "a hunk needs at least one line")
	}
	if err := p.checkOrder(f, h, n); err != nil {
		return err
	}
	p.pos++
	oldNum, newNum := h.OldStart, h.NewStart
	oldLeft, newLeft := h.OldLines, h.NewLines
	afterLine := false
	for oldLeft > 0 || newLeft > 0 || (p.pos < len(p.lines) && p.lines[p.pos] == noNewlineMarker && afterLine) {
		if p.pos >= len(p.lines) {
			return p.fail(p.pos, CodeTruncatedHunk, "the hunk at line %d expects %d more old and %d more new lines", n, oldLeft, newLeft)
		}
		line := p.lines[p.pos]
		marker, text := byte(' '), ""
		if line != "" {
			marker, text = line[0], line[1:]
		}
		switch {
		case line == noNewlineMarker && afterLine:
			h.Lines[len(h.Lines)-1].NoNewline = true
			afterLine = false
			p.pos++
			continue
		case marker == ' ' && oldLeft > 0 && newLeft > 0:
			h.Lines = append(h.Lines, DiffLine{Kind: LineContext, Text: text, Old: oldNum, New: newNum})
			oldNum, newNum, oldLeft, newLeft = oldNum+1, newNum+1, oldLeft-1, newLeft-1
		case marker == '-' && oldLeft > 0:
			h.Lines = append(h.Lines, DiffLine{Kind: LineDel, Text: text, Old: oldNum})
			oldNum, oldLeft = oldNum+1, oldLeft-1
			f.Deletions++
		case marker == '+' && newLeft > 0:
			h.Lines = append(h.Lines, DiffLine{Kind: LineAdd, Text: text, New: newNum})
			newNum, newLeft = newNum+1, newLeft-1
			f.Additions++
		case marker == '\\':
			return p.fail(p.pos+1, CodeHunkLine, "only %q may start with a backslash, once after a line", noNewlineMarker)
		default:
			return p.fail(p.pos+1, CodeTruncatedHunk, "the hunk at line %d expects %d more old and %d more new lines", n, oldLeft, newLeft)
		}
		afterLine = true
		p.pos++
	}
	f.Hunks = append(f.Hunks, h)
	return nil
}

// checkOrder requires a file's hunks to be in order on both sides without
// overlapping the previous one.
func (p *diffParser) checkOrder(f *DiffFile, h Hunk, n int) error {
	if len(f.Hunks) == 0 {
		return nil
	}
	prev := f.Hunks[len(f.Hunks)-1]
	after := func(start, count, prevStart, prevCount int) bool {
		last := prevStart + prevCount - 1 // the previous hunk's last line on this side
		if prevCount == 0 {
			last = prevStart
		}
		if count == 0 {
			return start >= last
		}
		return start > last
	}
	if !after(h.OldStart, h.OldLines, prev.OldStart, prev.OldLines) || !after(h.NewStart, h.NewLines, prev.NewStart, prev.NewLines) {
		return p.fail(n, CodeHunkOrder, "hunks must be in order and must not overlap")
	}
	return nil
}

// add validates a finished file and indexes its lines.
func (p *diffParser) add(f *DiffFile, line int) error {
	if p.ambiguous && !(p.renamedFrom && p.renamedTo) {
		return p.fail(line, CodeHeader, "unreadable `diff --git` paths (use core.quotePath=true and the a/ b/ prefixes)")
	}
	if (f.Status == StatusRenamed || f.Status == StatusCopied) && !(p.renamedFrom && p.renamedTo) {
		return p.fail(line, CodeHeader, "a rename or copy needs both its from and to lines")
	}
	if f.OldPath == "" && f.NewPath == "" {
		return p.fail(line, CodeHeader, "a file in the diff has no path")
	}
	for _, path := range []string{f.OldPath, f.NewPath} {
		if path != "" && !ValidPath(path) {
			return p.fail(line, CodePath, "unsafe path: absolute, with . or .. segments, a backslash, or control, invisible or bidirectional characters")
		}
	}
	f.Path = f.NewPath
	if f.Path == "" {
		f.Path = f.OldPath
	}
	if f.Status == StatusAdded && len(f.Hunks) > 0 && f.Hunks[0].OldLines != 0 {
		return p.fail(line, CodeHeader, "an added file cannot have old lines")
	}
	if f.Status == StatusDeleted && len(f.Hunks) > 0 && f.Hunks[0].NewLines != 0 {
		return p.fail(line, CodeHeader, "a deleted file cannot have new lines")
	}
	if _, dup := p.diff.byPath[f.Path]; dup {
		return p.fail(line, CodeDuplicateFile, "this file appears twice in the diff")
	}
	if len(p.diff.Files) >= DiffFiles {
		return p.fail(line, CodeTooLarge, "the diff has more than %d files", DiffFiles)
	}
	f.rows = [2]map[int]rowRef{{}, {}}
	for hi, h := range f.Hunks {
		for li, l := range h.Lines {
			if l.Old > 0 {
				f.rows[0][l.Old] = rowRef{hi, li}
			}
			if l.New > 0 {
				f.rows[1][l.New] = rowRef{hi, li}
			}
		}
	}
	p.diff.byPath[f.Path] = f
	p.diff.Files = append(p.diff.Files, f)
	p.diff.Additions += f.Additions
	p.diff.Deletions += f.Deletions
	return nil
}
