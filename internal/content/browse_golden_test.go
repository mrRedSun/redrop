package content

import (
	"flag"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"

	"github.com/mrRedSun/redrop/internal/content/ui/uitest"
)

// The golden files are what the web tests load instead of a hand copy of
// browse.html: the real server-rendered code browser, so a template change
// that the browser code can't read fails there. Regenerate them with
//
//	go test ./internal/content -run TestBrowseGolden -update
//
// from the repository root's go module, and commit the result.
var updateGolden = flag.Bool("update", false, "rewrite the golden files of the code browser")

const goldenDir = "../../web/packages/share-core/src/browse/testdata"

// goldenFiles is a small project: a README, source in nested folders, an
// image, and a text file longer than the server-rendered preview.
func goldenFiles() map[string]string {
	var big strings.Builder
	for i := 1; i <= 2500; i++ {
		big.WriteString("line " + strconv.Itoa(i) + "\n")
	}
	return map[string]string{
		"README.md":     "# Title\n\nSee [main](src/main.go).\n",
		"src/main.go":   "package main\n",
		"src/util/a.go": "package util\n",
		"docs/x.md":     "x\n",
		"logo.png":      "\x89PNG\r\n\x1a\n",
		"big.txt":       big.String(),
	}
}

func TestBrowseGolden(t *testing.T) {
	f := newFixture(t, uitest.Assets(t))
	slug := f.publish(publication{Files: goldenFiles()}).Slug
	get := func(target, dest string) string {
		t.Helper()
		w := page(f.h, slug+".usercontent.example", target, dest == "document")
		if w.Code != http.StatusOK {
			t.Fatalf("GET %s: %d", target, w.Code)
		}
		return w.Body.String()
	}
	for name, got := range map[string]string{
		"dir.golden.html":      mainElement(t, get("/__redrop/browse/", "document")),
		"file.golden.html":     mainElement(t, get("/__redrop/browse/big.txt", "document")),
		"markdown.golden.html": mainElement(t, get("/__redrop/browse/README.md", "document")),
		"tree.golden.json":     get("/__redrop/browse/src/?redrop-format=tree", "empty"),
	} {
		path := filepath.Join(goldenDir, name)
		if *updateGolden {
			if err := os.MkdirAll(goldenDir, 0o755); err != nil {
				t.Fatal(err)
			}
			if err := os.WriteFile(path, []byte(got), 0o644); err != nil {
				t.Fatal(err)
			}
			continue
		}
		want, err := os.ReadFile(path)
		if err != nil {
			t.Fatalf("%v: regenerate with -update", err)
		}
		if string(want) != got {
			t.Errorf("%s differs from the rendered page; regenerate with -update and commit it", name)
		}
	}
}

// mainElement is the page's <main>: the rest of a document carries only the
// layout, hashes and URLs of the build.
func mainElement(t *testing.T, doc string) string {
	t.Helper()
	start := strings.Index(doc, "<main")
	end := strings.Index(doc, "</main>")
	if start < 0 || end < start {
		t.Fatal("no <main> in the page")
	}
	return doc[start:end+len("</main>")] + "\n"
}
