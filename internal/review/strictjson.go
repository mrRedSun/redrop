package review

import (
	"errors"
	"fmt"
	"strconv"
	"strings"
	"unicode/utf16"
	"unicode/utf8"

	"github.com/mrRedSun/redrop/internal/textsafe"
)

// A strict JSON reader for untrusted guide and event documents. Unlike
// encoding/json it refuses duplicate keys, invalid UTF-8, lone surrogate
// escapes (which encoding/json turns into U+FFFD), nesting deeper than a
// bound and anything after the value. Field names then match exactly,
// case included (see fields).

type jsonKind int

const (
	jsonNull jsonKind = iota
	jsonBool
	jsonNumber
	jsonString
	jsonArray
	jsonObject
)

func (k jsonKind) String() string {
	return [...]string{"null", "a boolean", "a number", "a string", "an array", "an object"}[k]
}

// jsonValue is one parsed value. Numbers keep their text.
type jsonValue struct {
	kind    jsonKind
	boolean bool
	text    string // a string's value or a number's literal
	items   []*jsonValue
	members []jsonMember
}

type jsonMember struct {
	key   string
	value *jsonValue
}

// jsonSyntaxError is a document that is not strict JSON.
type jsonSyntaxError struct {
	offset int
	code   string // CodeJSON, CodeEncoding or CodeDuplicateKey
	msg    string
}

func (e *jsonSyntaxError) Error() string { return fmt.Sprintf("byte %d: %s", e.offset, e.msg) }

type jsonParser struct {
	data     []byte
	pos      int
	maxDepth int
}

// parseJSON reads exactly one value from data.
func parseJSON(data []byte, maxDepth int) (*jsonValue, error) {
	if !utf8.Valid(data) {
		return nil, &jsonSyntaxError{offset: invalidUTF8At(data), code: CodeEncoding, msg: "not valid UTF-8"}
	}
	p := &jsonParser{data: data, maxDepth: maxDepth}
	p.space()
	v, err := p.value(0)
	if err != nil {
		return nil, err
	}
	p.space()
	if p.pos != len(p.data) {
		return nil, p.fail("unexpected data after the JSON value")
	}
	return v, nil
}

func invalidUTF8At(b []byte) int {
	for i := 0; i < len(b); {
		r, n := utf8.DecodeRune(b[i:])
		if r == utf8.RuneError && n <= 1 {
			return i
		}
		i += n
	}
	return len(b)
}

func (p *jsonParser) fail(format string, a ...any) error {
	return &jsonSyntaxError{offset: p.pos, code: CodeJSON, msg: fmt.Sprintf(format, a...)}
}

func (p *jsonParser) space() {
	for p.pos < len(p.data) {
		switch p.data[p.pos] {
		case ' ', '\t', '\n', '\r':
			p.pos++
		default:
			return
		}
	}
}

func (p *jsonParser) value(depth int) (*jsonValue, error) {
	if p.pos >= len(p.data) {
		return nil, p.fail("unexpected end of JSON")
	}
	switch c := p.data[p.pos]; {
	case c == '{' || c == '[':
		if depth >= p.maxDepth {
			return nil, p.fail("nested more than %d levels deep", p.maxDepth)
		}
		if c == '{' {
			return p.object(depth + 1)
		}
		return p.array(depth + 1)
	case c == '"':
		s, err := p.str()
		if err != nil {
			return nil, err
		}
		return &jsonValue{kind: jsonString, text: s}, nil
	case c == 't':
		return p.literal("true", &jsonValue{kind: jsonBool, boolean: true})
	case c == 'f':
		return p.literal("false", &jsonValue{kind: jsonBool})
	case c == 'n':
		return p.literal("null", &jsonValue{kind: jsonNull})
	case c == '-' || (c >= '0' && c <= '9'):
		return p.number()
	}
	return nil, p.fail("unexpected character")
}

func (p *jsonParser) literal(word string, v *jsonValue) (*jsonValue, error) {
	if !strings.HasPrefix(string(p.data[p.pos:min(len(p.data), p.pos+len(word))]), word) {
		return nil, p.fail("unexpected character")
	}
	p.pos += len(word)
	return v, nil
}

func (p *jsonParser) object(depth int) (*jsonValue, error) {
	p.pos++ // {
	v := &jsonValue{kind: jsonObject}
	seen := map[string]bool{}
	p.space()
	if p.pos < len(p.data) && p.data[p.pos] == '}' {
		p.pos++
		return v, nil
	}
	for {
		p.space()
		if p.pos >= len(p.data) || p.data[p.pos] != '"' {
			return nil, p.fail("expected a member name")
		}
		at := p.pos
		key, err := p.str()
		if err != nil {
			return nil, err
		}
		if seen[key] {
			return nil, &jsonSyntaxError{offset: at, code: CodeDuplicateKey, msg: fmt.Sprintf("member %q appears twice", truncateRunes(textsafe.Clean(key, false), 64))}
		}
		seen[key] = true
		p.space()
		if p.pos >= len(p.data) || p.data[p.pos] != ':' {
			return nil, p.fail("expected ':'")
		}
		p.pos++
		p.space()
		val, err := p.value(depth)
		if err != nil {
			return nil, err
		}
		v.members = append(v.members, jsonMember{key: key, value: val})
		p.space()
		if p.pos >= len(p.data) {
			return nil, p.fail("unexpected end of JSON")
		}
		switch p.data[p.pos] {
		case ',':
			p.pos++
		case '}':
			p.pos++
			return v, nil
		default:
			return nil, p.fail("expected ',' or '}'")
		}
	}
}

func (p *jsonParser) array(depth int) (*jsonValue, error) {
	p.pos++ // [
	v := &jsonValue{kind: jsonArray}
	p.space()
	if p.pos < len(p.data) && p.data[p.pos] == ']' {
		p.pos++
		return v, nil
	}
	for {
		p.space()
		item, err := p.value(depth)
		if err != nil {
			return nil, err
		}
		v.items = append(v.items, item)
		p.space()
		if p.pos >= len(p.data) {
			return nil, p.fail("unexpected end of JSON")
		}
		switch p.data[p.pos] {
		case ',':
			p.pos++
		case ']':
			p.pos++
			return v, nil
		default:
			return nil, p.fail("expected ',' or ']'")
		}
	}
}

func (p *jsonParser) number() (*jsonValue, error) {
	start := p.pos
	if p.data[p.pos] == '-' {
		p.pos++
	}
	digits := func() int {
		n := 0
		for p.pos < len(p.data) && p.data[p.pos] >= '0' && p.data[p.pos] <= '9' {
			p.pos++
			n++
		}
		return n
	}
	switch {
	case p.pos < len(p.data) && p.data[p.pos] == '0':
		p.pos++
	case digits() == 0:
		return nil, p.fail("invalid number")
	}
	if p.pos < len(p.data) && p.data[p.pos] == '.' {
		p.pos++
		if digits() == 0 {
			return nil, p.fail("invalid number")
		}
	}
	if p.pos < len(p.data) && (p.data[p.pos] == 'e' || p.data[p.pos] == 'E') {
		p.pos++
		if p.pos < len(p.data) && (p.data[p.pos] == '+' || p.data[p.pos] == '-') {
			p.pos++
		}
		if digits() == 0 {
			return nil, p.fail("invalid number")
		}
	}
	return &jsonValue{kind: jsonNumber, text: string(p.data[start:p.pos])}, nil
}

// str reads a string literal at p.pos. Escaped surrogates must pair.
func (p *jsonParser) str() (string, error) {
	p.pos++ // "
	var b strings.Builder
	for {
		if p.pos >= len(p.data) {
			return "", p.fail("unterminated string")
		}
		c := p.data[p.pos]
		switch {
		case c == '"':
			p.pos++
			return b.String(), nil
		case c < 0x20:
			return "", p.fail("control character in a string")
		case c != '\\':
			b.WriteByte(c)
			p.pos++
			continue
		}
		if p.pos+1 >= len(p.data) {
			return "", p.fail("unterminated string")
		}
		esc := p.data[p.pos+1]
		p.pos += 2
		switch esc {
		case '"', '\\', '/':
			b.WriteByte(esc)
		case 'b':
			b.WriteByte('\b')
		case 'f':
			b.WriteByte('\f')
		case 'n':
			b.WriteByte('\n')
		case 'r':
			b.WriteByte('\r')
		case 't':
			b.WriteByte('\t')
		case 'u':
			r, err := p.hex4()
			if err != nil {
				return "", err
			}
			switch {
			case utf16.IsSurrogate(r) && r < 0xDC00:
				if p.pos+1 >= len(p.data) || p.data[p.pos] != '\\' || p.data[p.pos+1] != 'u' {
					return "", p.lone()
				}
				p.pos += 2
				lo, err := p.hex4()
				if err != nil {
					return "", err
				}
				if lo < 0xDC00 || lo > 0xDFFF {
					return "", p.lone()
				}
				r = utf16.DecodeRune(r, lo)
			case utf16.IsSurrogate(r):
				return "", p.lone()
			}
			b.WriteRune(r)
		default:
			return "", p.fail("invalid escape")
		}
	}
}

func (p *jsonParser) lone() error {
	return &jsonSyntaxError{offset: p.pos, code: CodeEncoding, msg: "a lone surrogate escape is not a character"}
}

func (p *jsonParser) hex4() (rune, error) {
	if p.pos+4 > len(p.data) {
		return 0, p.fail("invalid \\u escape")
	}
	n, err := strconv.ParseUint(string(p.data[p.pos:p.pos+4]), 16, 32)
	if err != nil {
		return 0, p.fail("invalid \\u escape")
	}
	p.pos += 4
	return rune(n), nil
}

// --- typed reading with JSON paths ---

// reader reads typed values out of a parsed document, reporting every
// problem with its JSON path to one file's problem list.
type reader struct {
	file     string
	problems *Problems
}

func (rd *reader) bad(at, code, format string, a ...any) {
	rd.problems.add(rd.file, at, code, format, a...)
}

func joinPath(at, key string) string {
	if at == "" {
		return key
	}
	return at + "." + key
}

func indexPath(at string, i int) string { return at + "[" + strconv.Itoa(i) + "]" }

// fields checks that v is an object with every required member and no
// member outside required and optional, names compared exactly. It returns
// the members by name, or nil when v is not an object.
func (rd *reader) fields(v *jsonValue, at string, required, optional []string) map[string]*jsonValue {
	if v == nil || v.kind != jsonObject {
		rd.typeErr(v, at, jsonObject)
		return nil
	}
	out := make(map[string]*jsonValue, len(v.members))
	allowed := make(map[string]bool, len(required)+len(optional))
	for _, k := range required {
		allowed[k] = true
	}
	for _, k := range optional {
		allowed[k] = true
	}
	for _, m := range v.members {
		if !allowed[m.key] {
			rd.bad(joinPath(at, m.key), CodeUnknownField, "unknown member %q (names are case-sensitive)", truncateRunes(textsafe.Clean(m.key, false), 64))
			continue
		}
		out[m.key] = m.value
	}
	for _, k := range required {
		if _, ok := out[k]; !ok {
			rd.bad(joinPath(at, k), CodeMissingField, "required member is missing")
		}
	}
	return out
}

func (rd *reader) typeErr(v *jsonValue, at string, want jsonKind) {
	got := "nothing"
	if v != nil {
		got = v.kind.String()
	}
	rd.bad(at, CodeType, "expected %s, found %s", want, got)
}

// str reads a string of at most max characters (Unicode scalar values).
func (rd *reader) str(v *jsonValue, at string, max int) (string, bool) {
	if v == nil {
		return "", false
	}
	if v.kind != jsonString {
		rd.typeErr(v, at, jsonString)
		return "", false
	}
	if n := utf8.RuneCountInString(v.text); n > max {
		rd.bad(at, CodeLength, "at most %d characters, found %d", max, n)
		return "", false
	}
	return v.text, true
}

// integer reads a whole number between lo and hi.
func (rd *reader) integer(v *jsonValue, at string, lo, hi int) (int, bool) {
	if v == nil {
		return 0, false
	}
	if v.kind != jsonNumber {
		rd.typeErr(v, at, jsonNumber)
		return 0, false
	}
	n, err := strconv.Atoi(v.text)
	if err != nil || n < lo || n > hi {
		rd.bad(at, CodeRange, "expected a whole number from %d to %d", lo, hi)
		return 0, false
	}
	return n, true
}

func (rd *reader) array(v *jsonValue, at string, lo, hi int) ([]*jsonValue, bool) {
	if v == nil {
		return nil, false
	}
	if v.kind != jsonArray {
		rd.typeErr(v, at, jsonArray)
		return nil, false
	}
	if len(v.items) < lo || len(v.items) > hi {
		if lo == hi {
			rd.bad(at, CodeCount, "expected exactly %d items, found %d", lo, len(v.items))
		} else {
			rd.bad(at, CodeCount, "expected %d to %d items, found %d", lo, hi, len(v.items))
		}
		return v.items[:min(len(v.items), hi)], false
	}
	return v.items, true
}

// errSyntax converts a parse failure into a problem of file.
func syntaxProblem(ps *Problems, file string, err error) {
	var se *jsonSyntaxError
	if errors.As(err, &se) {
		ps.add(file, "", se.code, "%s", se.Error())
		return
	}
	ps.add(file, "", CodeJSON, "not valid JSON")
}

func truncateRunes(s string, n int) string {
	if utf8.RuneCountInString(s) <= n {
		return s
	}
	r := []rune(s)
	return string(r[:n]) + "…"
}
