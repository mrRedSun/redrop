package review

import (
	"encoding/json"
	"errors"
	"strings"
	"testing"
	"unicode/utf8"

	"github.com/mrRedSun/redrop/internal/textsafe"
)

// A duplicate member name is quoted cleaned and bounded, like an unknown
// one: the message reaches terminals, agents and the page.
func TestDuplicateKeyMessageIsCleaned(t *testing.T) {
	key := "a\u001b[2J\u202E\u200F" + strings.Repeat("x", 200)
	name, _ := json.Marshal(key) // escaped, as JSON must carry controls
	_, err := parseJSON([]byte(`{`+string(name)+`:1,`+string(name)+`:2}`), JSONDepth)
	var se *jsonSyntaxError
	if !errors.As(err, &se) || se.code != CodeDuplicateKey {
		t.Fatalf("err %v", err)
	}
	if strings.ContainsFunc(se.msg, textsafe.Unsafe) || strings.Contains(se.msg, "\\x1b") || strings.Contains(se.msg, "\\u202e") || utf8.RuneCountInString(se.msg) > 100 {
		t.Fatalf("message %q", se.msg)
	}
}
