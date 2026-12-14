package textsafe

import (
	"strings"
	"testing"
	"unicode"
)

func TestCleanRemovesEveryBidiControl(t *testing.T) {
	for _, r := range []rune{'\u061C', '\u200E', '\u200F', '\u202A', '\u202B', '\u202C', '\u202D', '\u202E', '\u2066', '\u2067', '\u2068', '\u2069'} {
		in := "a" + string(r) + "b"
		for _, multi := range []bool{false, true} {
			if got := Clean(in, multi); got != "ab" {
				t.Errorf("Clean(%U, %v) = %q, want %q", r, multi, got, "ab")
			}
		}
		if !Unsafe(r) || !Bidi(r) {
			t.Errorf("%U is not unsafe", r)
		}
	}
	// Every character of the Unicode property, not just the list above.
	for _, rng := range unicode.Bidi_Control.R16 {
		for r := rune(rng.Lo); r <= rune(rng.Hi); r += rune(rng.Stride) {
			if strings.ContainsRune(Clean(string(r), true), r) {
				t.Errorf("Clean keeps %U", r)
			}
		}
	}
}

func TestCleanKeepsJoinersAndText(t *testing.T) {
	in := "\u05E9\u05DC\u05D5\u05DD\u200D \u0645\u0631\u062D\u0628\u0627\u200C 👩\u200D💻\tx"
	if got := Clean(in, true); got != in {
		t.Errorf("Clean(%q) = %q", in, got)
	}
}

func TestCleanLineBreaks(t *testing.T) {
	in := "a\r\nb\rc\u2028d\u2029e\u0085f"
	if got := Clean(in, true); got != "a\nb\nc\nd\ne\nf" {
		t.Errorf("multiline: %q", got)
	}
	if got := Clean(in, false); got != "abcdef" {
		t.Errorf("single line: %q", got)
	}
}
