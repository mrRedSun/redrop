package sharing

import (
	"errors"
	"time"
)

// ErrPreviewLimits reports a byte/line budget outside the share-preview
// contract, or a policy that differs from DefaultSharePreviewPolicy.
var ErrPreviewLimits = errors.New("invalid share preview limits")

// PreviewLimits bounds original UTF-8 bytes and logical lines. LF, CRLF and
// lone CR terminate lines. A final unterminated line counts; an empty file and
// the empty position after a final newline do not add a line.
type PreviewLimits struct {
	Bytes int64
	Lines int
}

// validate accepts positive budgets up to the enhanced preview cap, the largest
// amount of source any share page may read.
func (l PreviewLimits) validate() error {
	ceiling := DefaultSharePreviewPolicy().Enhanced
	if l.Bytes < 1 || l.Bytes > ceiling.Bytes || l.Lines < 1 || l.Lines > ceiling.Lines {
		return ErrPreviewLimits
	}
	return nil
}

// SharePreviewPolicy is the single share-page resource contract from
// docs/design/share-frontend.md ("Source, lines, and large files"). These are
// preview budgets, not upload limits. The policy is fixed rather than operator
// configuration: change it only together with that document and its tests.
// Frontend adapters consume the policy instead of choosing limits themselves.
//
// The Go side enforces SSR, Enhanced and DirectoryEntries. The frontend enforces
// the remaining fields; worker deadlines start after worker readiness.
type SharePreviewPolicy struct {
	// SSR bounds the server-rendered source preview.
	SSR PreviewLimits
	// Enhanced bounds user-triggered streaming of a whole file.
	Enhanced PreviewLimits
	// LinesPerAction is the most lines one enhancement action may append.
	LinesPerAction int
	// DirectoryEntries is the most entries in one directory response.
	DirectoryEntries int
	// DirectoryRequests is the most open enhancement requests per tab.
	DirectoryRequests int
	// Highlighting is skipped, leaving escaped plain source, beyond these bounds.
	HighlightBytes      int64
	HighlightLineBytes  int
	HighlightTokenSpans int
	HighlightDeadline   time.Duration
	// Markdown keeps source when the input or rendered output exceeds these.
	MarkdownBytes       int64
	MarkdownOutputNodes int
	MarkdownDeadline    time.Duration
}

// DefaultSharePreviewPolicy returns the policy by value, so callers cannot
// mutate a process-wide default.
func DefaultSharePreviewPolicy() SharePreviewPolicy {
	return SharePreviewPolicy{
		SSR:                 PreviewLimits{Bytes: 128 << 10, Lines: 2_000},
		Enhanced:            PreviewLimits{Bytes: 8 << 20, Lines: 20_000},
		LinesPerAction:      2_000,
		DirectoryEntries:    200,
		DirectoryRequests:   2,
		HighlightBytes:      256 << 10,
		HighlightLineBytes:  16 << 10,
		HighlightTokenSpans: 100_000,
		HighlightDeadline:   200 * time.Millisecond,
		MarkdownBytes:       512 << 10,
		MarkdownOutputNodes: 50_000,
		MarkdownDeadline:    500 * time.Millisecond,
	}
}

// Validate rejects any policy that is not the documented one, including the
// zero value.
func (p SharePreviewPolicy) Validate() error {
	if p != DefaultSharePreviewPolicy() {
		return ErrPreviewLimits
	}
	return nil
}
