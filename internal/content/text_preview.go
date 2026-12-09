package content

import "github.com/mrRedSun/redrop/internal/sharing"

// textPreview is a stored file's bounded text as a page renders it: the file
// page's preview and the code browser's file and README views map a
// sharing.TextPreviewResult the same way, so every page tells a binary or an
// empty file the same way (templates "text-state").
type textPreview struct {
	sharing.PreviewSummary
	// Decoded is the preview's text, empty unless the state is text. It is
	// plain text: templates escape it, or escapeSource does for lines.
	Decoded string
	// Raw and Download are the file's own links, offered in every state.
	Raw, Download string
}

func newTextPreview(r sharing.TextPreviewResult, raw string) textPreview {
	return textPreview{PreviewSummary: r.PreviewSummary, Decoded: r.Text, Raw: raw, Download: downloadHref(raw)}
}

// Complete reports a preview holding the whole file.
func (t textPreview) Complete() bool {
	return t.State == sharing.PreviewEmpty || (t.State == sharing.PreviewText && !t.Truncated)
}
