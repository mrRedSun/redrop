// Package textsafe cleans untrusted text that redrop stores and shows back to
// people and agents: viewer feedback, abuse reports and review responses
// (DESIGN.md "Viewer feedback", "Review guides"). One rule set serves every
// input, so text that renders differently from what a reader receives is
// removed the same way everywhere.
package textsafe

import (
	"strings"
	"unicode"
)

// LineBreak reports the line breaks other than \n and \r that consumers may
// split on: LINE SEPARATOR, PARAGRAPH SEPARATOR and NEXT LINE.
func LineBreak(r rune) bool { return r == '\u2028' || r == '\u2029' || r == '\u0085' }

// Invisible reports characters that render as nothing but that a reader (an
// agent in particular) still receives: the tag block, which can spell hidden
// ASCII text, and invisible format characters. ZERO WIDTH JOINER and
// NON-JOINER stay; emoji sequences and several scripts need them.
func Invisible(r rune) bool {
	return (r >= 0xE0000 && r <= 0xE007F) || r == '\u200B' || (r >= '\u2060' && r <= '\u2064') || r == '\uFEFF' || r == '\u180E'
}

// Bidi reports the bidirectional controls (unicode.Bidi_Control): the
// embedding, override and isolate controls and the implicit marks (LEFT-TO-
// RIGHT MARK, RIGHT-TO-LEFT MARK, ARABIC LETTER MARK). Text that keeps them
// can render in a misleading order (a file name that reads one way here and
// another elsewhere), and the review page refuses them, so they are removed
// everywhere.
func Bidi(r rune) bool { return unicode.Is(unicode.Bidi_Control, r) }

// Clean makes s valid UTF-8 without control characters (C0, DEL, C1),
// invisible characters or bidirectional controls. Multiline text keeps tabs,
// and every line break (\r\n, \r, U+2028, U+2029, U+0085) becomes \n;
// single-line text has no line breaks at all.
func Clean(s string, multiline bool) string {
	s = strings.ReplaceAll(strings.ToValidUTF8(s, "�"), "\r\n", "\n")
	return strings.Map(func(r rune) rune {
		switch {
		case r == '\n' || r == '\r' || LineBreak(r):
			if multiline {
				return '\n'
			}
			return -1
		case multiline && r == '\t':
			return r
		case unicode.IsControl(r), Invisible(r), Bidi(r):
			return -1
		}
		return r
	}, s)
}

// Unsafe reports a character that Clean would remove or change in
// single-line text: a control, a line break, an invisible character or a
// bidirectional control. Identifiers and paths that must be shown exactly
// as stored are refused when they hold one, rather than cleaned.
func Unsafe(r rune) bool {
	return unicode.IsControl(r) || LineBreak(r) || Invisible(r) || Bidi(r)
}
