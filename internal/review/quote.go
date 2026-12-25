package review

import (
	"strings"
	"unicode/utf8"
)

// Quote is the code a line comment points at, taken from the stored diff:
// just that side's lines, without +/- markers, joined by \n, indentation
// intact. It is display evidence, not a byte-exact replacement: a quote
// longer than QuoteBytes is cut on a character boundary and marked.
type Quote struct {
	Text      string `json:"text"`
	Truncated bool   `json:"truncated"`
}

// SelectLines checks that start..end on side are real, contiguous lines of
// the file the diff shows, as a line comment needs, and returns them.
func (f *DiffFile) SelectLines(side Side, start, end int) ([]*DiffLine, bool) {
	if f.Binary || start < 1 || end < start || end-start >= CommentLines {
		return nil, false
	}
	out := make([]*DiffLine, 0, end-start+1)
	for n := start; n <= end; n++ {
		l := f.Row(side, n)
		if l == nil {
			return nil, false
		}
		out = append(out, l)
	}
	return out, true
}

// QuoteLines builds the quote of lines.
func QuoteLines(lines []*DiffLine) Quote {
	var b strings.Builder
	for i, l := range lines {
		if i > 0 {
			b.WriteByte('\n')
		}
		b.WriteString(l.Text)
		if b.Len() > QuoteBytes {
			break
		}
	}
	text := b.String()
	if len(text) <= QuoteBytes {
		return Quote{Text: text}
	}
	cut := QuoteBytes
	for cut > 0 && !utf8.RuneStart(text[cut]) {
		cut--
	}
	return Quote{Text: text[:cut], Truncated: true}
}
