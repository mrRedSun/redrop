// Package docpaths holds a test that the repository paths the docs quote
// exist, so moved or renamed files cannot leave stale references behind.
package docpaths

import (
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"testing"
	"unicode"
)

// root is the repository root, relative to this package.
const root = "../.."

// prefixes are the top-level directories whose quoted paths are checked.
// Paths relative to something else (`src/main.tsx` in a section about the
// dashboard) are not.
var prefixes = []string{"internal/", "cmd/", "pkg/", "web/", "docs/", "scripts/", "system-e2e/"}

// examples are quoted paths that intentionally name no real file, keyed by
// the doc that quotes them. Keep it small: prefer quoting a real path.
var examples = map[string][]string{}

// codeSpan matches an inline code span without whitespace.
var codeSpan = regexp.MustCompile("`([^`\\s]+)`")

func TestQuotedRepositoryPathsExist(t *testing.T) {
	docs, err := filepath.Glob(filepath.Join(root, "docs", "*.md"))
	if err != nil {
		t.Fatal(err)
	}
	docs = append(docs, filepath.Join(root, "README.md"))
	checked := 0
	for _, doc := range docs {
		name, _ := filepath.Rel(root, doc)
		b, err := os.ReadFile(doc)
		if err != nil {
			t.Fatal(err)
		}
		for _, q := range quotedPaths(string(b)) {
			checked++
			if isExample(name, q.path) {
				continue
			}
			if !exists(q.path) {
				t.Errorf("%s:%d: `%s` does not exist", name, q.line, q.path)
			}
		}
	}
	if checked == 0 {
		t.Fatal("no quoted paths found: is the doc set or the matcher broken?")
	}
}

type quoted struct {
	path string
	line int
}

// quotedPaths returns the inline code spans of a Markdown document that
// start with a checked prefix (after an optional "./"), outside fenced code
// blocks.
func quotedPaths(md string) []quoted {
	var out []quoted
	fence := ""
	for i, line := range strings.Split(md, "\n") {
		trimmed := strings.TrimSpace(line)
		if fence != "" {
			if strings.HasPrefix(trimmed, fence) {
				fence = ""
			}
			continue
		}
		if strings.HasPrefix(trimmed, "```") || strings.HasPrefix(trimmed, "~~~") {
			fence = trimmed[:3]
			continue
		}
		for _, m := range codeSpan.FindAllStringSubmatch(line, -1) {
			p := strings.TrimPrefix(m[1], "./")
			for _, pre := range prefixes {
				if strings.HasPrefix(p, pre) {
					out = append(out, quoted{p, i + 1})
					break
				}
			}
		}
	}
	return out
}

func isExample(doc, path string) bool {
	for _, e := range examples[doc] {
		if e == path {
			return true
		}
	}
	return false
}

// exists reports whether every expansion of a quoted path names something:
// a file or directory (shell globs and {a,b} alternatives allowed), or a Go
// identifier quoted as package.Name (`internal/ids.ValidSlug`).
func exists(path string) bool {
	for _, p := range expandBraces(path) {
		if !globMatches(p) && !goIdentifier(p) {
			return false
		}
	}
	return true
}

func globMatches(p string) bool {
	m, err := filepath.Glob(filepath.Join(root, filepath.FromSlash(strings.TrimSuffix(p, "/"))))
	return err == nil && len(m) > 0
}

// goIdentifier reports whether p is dir.Name for a Go package directory
// whose non-test files mention the exported Name.
func goIdentifier(p string) bool {
	slash := strings.LastIndex(p, "/")
	pkg, name, ok := strings.Cut(p[slash+1:], ".")
	if !ok || name == "" || !unicode.IsUpper([]rune(name)[0]) {
		return false
	}
	dir := filepath.Join(root, filepath.FromSlash(p[:slash+1]+pkg))
	files, _ := filepath.Glob(filepath.Join(dir, "*.go"))
	word := regexp.MustCompile(`\b` + regexp.QuoteMeta(name) + `\b`)
	for _, f := range files {
		if strings.HasSuffix(f, "_test.go") {
			continue
		}
		if b, err := os.ReadFile(f); err == nil && word.Match(b) {
			return true
		}
	}
	return false
}

// expandBraces expands {a,b} alternatives, as a shell does.
func expandBraces(p string) []string {
	open := strings.Index(p, "{")
	if open < 0 {
		return []string{p}
	}
	end := strings.Index(p[open:], "}")
	if end < 0 {
		return []string{p}
	}
	end += open
	var out []string
	for _, alt := range strings.Split(p[open+1:end], ",") {
		out = append(out, expandBraces(p[:open]+alt+p[end+1:])...)
	}
	return out
}

func TestMatcher(t *testing.T) {
	md := "See `internal/store/` and `./cmd/redrop/main.go`, not `src/x.ts`, `go test ./...` or `--flag`.\n" +
		"```sh\n`internal/fenced/missing.go`\n```\n" +
		"After the fence: `web/apps/{a,b}.css`."
	var got []string
	for _, q := range quotedPaths(md) {
		got = append(got, q.path)
	}
	want := []string{"internal/store/", "cmd/redrop/main.go", "web/apps/{a,b}.css"}
	if strings.Join(got, " ") != strings.Join(want, " ") {
		t.Errorf("quotedPaths = %q, want %q", got, want)
	}
	for p, want := range map[string]bool{
		"internal/store/":                    true,
		"internal/store/*.go":                true,
		"internal/store/{store,review}.go":   true,
		"internal/store/{store,nope}.go":     false,
		"internal/ids.ValidSlug":             true,
		"internal/ids.NoSuchThing":           false,
		"internal/no-such-package.Name":      false,
		"web/no-such-dir/":                   false,
		"docs/ARCHITECTURE.md":               true,
		"internal/store/artifacts.go.Ignore": false,
	} {
		if got := exists(p); got != want {
			t.Errorf("exists(%q) = %v, want %v", p, got, want)
		}
	}
}
