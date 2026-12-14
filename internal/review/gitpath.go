package review

import (
	"strings"
	"unicode/utf8"
)

// Paths as git writes them in diff headers. A path with a control
// character, a double quote, a backslash or (with core.quotePath) a
// non-ASCII byte is written as a C-style quoted string whose escapes are
// bytes; the bytes must be UTF-8.

var simpleEscapes = map[byte]byte{'a': 0x07, 'b': 0x08, 't': 0x09, 'n': 0x0a, 'v': 0x0b, 'f': 0x0c, 'r': 0x0d, '"': '"', '\\': '\\'}

// readQuoted reads one quoted path starting at in[start] == '"'. It returns
// the decoded value and the index just after the closing quote.
func readQuoted(in string, start int) (string, int, bool) {
	if start >= len(in) || in[start] != '"' {
		return "", 0, false
	}
	var b []byte
	for i := start + 1; i < len(in); {
		c := in[i]
		switch {
		case c == '"':
			if !utf8.Valid(b) {
				return "", 0, false
			}
			return string(b), i + 1, true
		case c != '\\':
			b = append(b, c)
			i++
			continue
		}
		if i+1 >= len(in) {
			return "", 0, false
		}
		if e, ok := simpleEscapes[in[i+1]]; ok {
			b = append(b, e)
			i += 2
			continue
		}
		if i+3 >= len(in) || in[i+1] < '0' || in[i+1] > '3' || !octal(in[i+2]) || !octal(in[i+3]) {
			return "", 0, false
		}
		b = append(b, (in[i+1]-'0')<<6|(in[i+2]-'0')<<3|(in[i+3]-'0'))
		i += 4
	}
	return "", 0, false
}

func octal(c byte) bool { return c >= '0' && c <= '7' }

// parseHeaderPath reads a whole `---`/`+++`/`rename from` path: quoted, or
// plain. Git writes no timestamp, so a tab is part of no valid path here.
// Git never writes an empty path, so neither form may be empty: in a
// DiffFile, "" means the side is absent and must never also be a name.
func parseHeaderPath(raw string) (string, bool) {
	if strings.HasPrefix(raw, "\"") {
		v, end, ok := readQuoted(raw, 0)
		return v, ok && end == len(raw) && v != ""
	}
	return raw, raw != "" && !strings.ContainsRune(raw, '\t')
}

func stripPrefix(p, prefix string) (string, bool) {
	return strings.CutPrefix(p, prefix)
}

// splitGitHeader returns the two paths of `diff --git <old> <new>`, without
// their a/ and b/ prefixes. Unquoted paths may hold spaces, which makes the
// line ambiguous: git writes the same path twice unless the file was renamed
// or copied (and then says so in `rename from`/`copy from` lines, which win),
// so the symmetric split is tried first. A side that is empty without its
// prefix (`a/`) is no path: the line is then unreadable.
func splitGitHeader(rest string) (string, string, bool) {
	strip := func(a, b string) (string, string, bool) {
		oa, ok1 := stripPrefix(a, "a/")
		ob, ok2 := stripPrefix(b, "b/")
		return oa, ob, ok1 && ok2 && oa != "" && ob != ""
	}
	if strings.HasPrefix(rest, "\"") {
		first, end, ok := readQuoted(rest, 0)
		if !ok || end >= len(rest) || rest[end] != ' ' {
			return "", "", false
		}
		second, ok := parseHeaderPath(rest[end+1:])
		if !ok {
			return "", "", false
		}
		return strip(first, second)
	}
	if i := strings.Index(rest, " \""); i > 0 {
		if second, end, ok := readQuoted(rest, i+1); ok && end == len(rest) {
			return strip(rest[:i], second)
		}
	}
	if len(rest)%2 == 1 {
		half := (len(rest) - 1) / 2
		if rest[half] == ' ' {
			if a, b, ok := strip(rest[:half], rest[half+1:]); ok && a == b {
				return a, b, true
			}
		}
	}
	// Different unquoted paths: only unambiguous with one " b/" separator.
	if strings.Count(rest, " b/") == 1 {
		i := strings.Index(rest, " b/")
		return strip(rest[:i], rest[i+1:])
	}
	return "", "", false
}
