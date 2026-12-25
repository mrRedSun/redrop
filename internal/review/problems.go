package review

import (
	"fmt"
	"sort"
	"strconv"
	"strings"
)

// Problem is one reason a guide or a diff is refused, in terms its author
// can fix. Messages never quote source lines or text from the files: only
// paths, ids, numbers and the rule that failed.
type Problem struct {
	File    string `json:"file"`    // GuideMember or DiffMember
	At      string `json:"at"`      // a JSON path ("stops[2].excerpts[0].end"), "line N", or "" for the whole file
	Code    string `json:"code"`    // stable machine-readable code
	Message string `json:"message"` // a short corrective hint
}

func (p Problem) String() string {
	at := p.File
	if p.At != "" {
		at += ":" + p.At
	}
	return at + " [" + p.Code + "] " + p.Message
}

// Problem codes. They are part of the contract: the CLI prints them and
// tests in both languages assert them.
const (
	CodeTooLarge        = "too_large"
	CodeEncoding        = "encoding"
	CodeJSON            = "json"
	CodeDuplicateKey    = "duplicate_key"
	CodeUnknownField    = "unknown_field"
	CodeMissingField    = "missing_field"
	CodeType            = "type"
	CodeValue           = "value"
	CodeLength          = "length"
	CodeCount           = "count"
	CodeID              = "id"
	CodeDuplicateID     = "duplicate_id"
	CodePath            = "path"
	CodeDate            = "date"
	CodeRange           = "range"
	CodeDigest          = "diff_sha256"
	CodeEmptyDiff       = "empty_diff"
	CodeHeader          = "header"
	CodeHunkHeader      = "hunk_header"
	CodeHunkLine        = "hunk_line"
	CodeTruncatedHunk   = "truncated_hunk"
	CodeHunkOrder       = "hunk_order"
	CodeUnexpected      = "unexpected_line"
	CodeDuplicateFile   = "duplicate_file"
	CodeBinaryPatch     = "binary_patch"
	CodeCombined        = "combined_diff"
	CodeUnknownFile     = "unknown_file"
	CodeNotListed       = "file_not_listed"
	CodeDuplicateListed = "duplicate_file_entry"
	CodeBinaryTarget    = "binary_target"
	CodeGap             = "gap"
	CodeMissingLine     = "missing_line"
	CodeExcerptRows     = "excerpt_rows"
	CodeEmptyStop       = "empty_stop"

	// Warnings: the guide is accepted.
	WarnUncovered  = "uncovered_file"
	WarnUnverified = "unverified_ref"
	WarnLongStop   = "long_stop"
	WarnSecretPath = "secret_path"
)

// Problems collects problems in the order they are found, guide.json's
// before change.diff's, keeping the first MaxProblems and counting the rest.
type Problems struct {
	list  []Problem
	total int
}

func (ps *Problems) add(file, at, code, format string, a ...any) {
	ps.total++
	if len(ps.list) < MaxProblems*4 {
		ps.list = append(ps.list, Problem{File: file, At: at, Code: code, Message: fmt.Sprintf(format, a...)})
	}
}

// Len is the total number of problems, listed or not.
func (ps *Problems) Len() int { return ps.total }

// Report is the listed problems, sorted by file (guide.json first) and
// position, at most MaxProblems, with the total and whether some were left
// out.
func (ps *Problems) Report() (list []Problem, total int, truncated bool) {
	list = append([]Problem(nil), ps.list...)
	sort.SliceStable(list, func(i, j int) bool {
		if list[i].File != list[j].File {
			return list[i].File == GuideMember
		}
		li, lok := diffLineOf(list[i].At)
		lj, jok := diffLineOf(list[j].At)
		if lok && jok {
			return li < lj
		}
		return false
	})
	if len(list) > MaxProblems {
		list = list[:MaxProblems]
	}
	return list, ps.total, ps.total > len(list)
}

func diffLineOf(at string) (int, bool) {
	n, err := strconv.Atoi(strings.TrimPrefix(at, "line "))
	return n, err == nil && strings.HasPrefix(at, "line ")
}

// Error is a refused guide or diff: the problems found, for errors.As.
type Error struct {
	Problems  []Problem
	Total     int
	Truncated bool
}

func (e *Error) Error() string {
	if len(e.Problems) == 0 {
		return "invalid review guide"
	}
	msg := e.Problems[0].String()
	if e.Total > 1 {
		msg += fmt.Sprintf(" (and %d more)", e.Total-1)
	}
	return msg
}

func (ps *Problems) err() error {
	if ps.total == 0 {
		return nil
	}
	list, total, truncated := ps.Report()
	return &Error{Problems: list, Total: total, Truncated: truncated}
}
