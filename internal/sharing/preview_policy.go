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
// web/design/preview-policy.json is its single source: npm run gen:policy in
// web/ generates DefaultSharePreviewPolicy (preview_policy_gen.go) and the
// frontend's PREVIEW_LIMITS from it, and the build fails on drift.
//
// The Go side enforces SSR, Enhanced, DirectoryEntries and MarkdownImages. The
// frontend enforces the remaining fields; worker deadlines start after worker
// readiness.
type SharePreviewPolicy struct {
	// SSR bounds the server-rendered source preview.
	SSR PreviewLimits
	// Enhanced bounds user-triggered streaming of a whole file.
	Enhanced PreviewLimits
	// LinesPerAction is the most lines one enhancement action may append.
	LinesPerAction int
	// SelectedLines is the most lines one #L10-L20 selection may cover.
	SelectedLines int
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
	// Rendered HTML may be at most MarkdownHTMLPerSource characters per
	// source character plus MarkdownHTMLSlack, so a short source that repeats
	// one long URL can't render to megabytes.
	MarkdownBytes         int64
	MarkdownOutputNodes   int
	MarkdownHTMLPerSource int
	MarkdownHTMLSlack     int
	MarkdownDeadline      time.Duration
	// MarkdownImages bounds the snapshot image files rendered Markdown may show.
	MarkdownImages int
	// WorkerStart bounds a preview worker's loading, before its deadline starts.
	WorkerStart time.Duration
	// SourceFetch bounds one source or tree request in the browser.
	SourceFetch time.Duration
	// PathBytes bounds an artifact path a preview page names or links, in UTF-8 bytes.
	PathBytes int
}

// Validate rejects any policy that is not the documented one, including the
// zero value.
func (p SharePreviewPolicy) Validate() error {
	if p != DefaultSharePreviewPolicy() {
		return ErrPreviewLimits
	}
	return nil
}
