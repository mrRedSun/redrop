package content

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/mrRedSun/redrop/internal/domain"
	"github.com/mrRedSun/redrop/internal/store"
)

// addArtifact stores a one-version plaintext artifact with browsing off.
func (f *browseFixture) addArtifact(id string, kind domain.Kind, entry string, files map[string]string) {
	f.t.Helper()
	f.publish(publication{NewArtifact: store.NewArtifact{ID: id, Title: "Rule fixture"}, Kind: kind, Entry: entry, Files: files})
}

func (f *browseFixture) setBrowseFiles(id string, on bool) {
	f.update(id, store.ArtifactUpdate{BrowseFiles: &on})
}

// openOldVersions lets viewers open id's older versions.
func (f *browseFixture) openOldVersions(id string) {
	f.update(id, store.ArtifactUpdate{OldVersions: ptr(true)})
}

// isMissRecorder reports whether w is exactly the uniform miss.
func (f *browseFixture) isMissRecorder(w *httptest.ResponseRecorder) bool {
	want := f.get("", "/", "document")
	return w.Code == want.Code && w.Body.String() == want.Body.String()
}

// closedPaths are every code browser request that could reveal a name.
var closedPaths = []struct{ target, dest string }{
	{"/__redrop/browse/", "document"},
	{"/__redrop/browse/src/", "document"},
	{"/__redrop/browse/src/main.go", "document"},
	{"/__redrop/browse/README.md", "document"},
	{"/__redrop/browse/docs/", "document"}, // its README preview
	{"/__redrop/browse/?redrop-format=tree", "empty"},
	{"/__redrop/browse/src/?redrop-format=tree", "empty"},
	{"/__redrop/browse/?redrop-version=1", "document"},
	{"/__redrop/browse/?redrop-format=tree&redrop-version=1", "empty"},
	{"/__redrop/source/src/main.go?redrop-version=1", "empty"},
	{"/__redrop/source/.env?redrop-version=1", "empty"},
	{"/__redrop/source/missing?redrop-version=1", "empty"},
}

func entryBundleFiles() map[string]string {
	files := browseFiles()
	files[".env"] = "SECRET=1"
	return files
}

// TestBrowseEntryBundleClosed: a bundle with an entry page answers every
// code browser request with the uniform miss until its owner turns on
// browse_files, and the change applies at once to every version.
func TestBrowseEntryBundleClosed(t *testing.T) {
	f := newBrowseFixture(t)
	f.addArtifact("site", "bundle", "index.html", entryBundleFiles())
	f.addVersion("site", "bundle", "index.html", map[string]string{"index.html": "v2", "src/main.go": "package v2\n", "README.md": readmeSource, "docs/Readme.md": "mixed readme"})
	f.openOldVersions("site")
	before := f.views("site")
	for _, p := range closedPaths {
		if w := f.get("site", p.target, p.dest); !f.isMissRecorder(w) {
			t.Errorf("closed %s: status %d, not the uniform miss", p.target, w.Code)
		}
	}
	if got := f.views("site"); got != before {
		t.Fatalf("misses counted %d views", got-before)
	}
	// No link offers it: not the viewer panel. A subdirectory without an
	// index page is the uniform miss too: its listing would name the files.
	if body := f.get("site", "/", "document").Body.String(); strings.Contains(body, "Browse files") || strings.Contains(body, "/__redrop/browse/") {
		t.Fatal("the viewer panel links a closed code browser")
	}
	if w := f.get("site", "/__redrop/v/1/docs/", "iframe"); !f.isMissRecorder(w) {
		t.Fatalf("closed subdirectory listing: %d, not the uniform miss", w.Code)
	}
	// The artifact's own URLs answer as before.
	if w := f.get("site", "/src/main.go", "iframe"); w.Code != http.StatusOK || w.Body.String() != "package v2\n" {
		t.Fatalf("own URL changed: %d", w.Code)
	}

	// Turning it on opens every view, including older versions, at once.
	f.setBrowseFiles("site", true)
	for _, p := range closedPaths[:10] {
		if w := f.get("site", p.target, p.dest); w.Code != http.StatusOK {
			t.Errorf("open %s: status %d", p.target, w.Code)
		}
	}
	if w := f.get("site", "/__redrop/source/.env?redrop-version=1", "empty"); w.Code != http.StatusOK || w.Body.String() != "SECRET=1" {
		t.Fatalf("open source: %d", w.Code)
	}
	if body := f.get("site", "/", "document").Body.String(); !strings.Contains(body, `<a href="/__redrop/browse/">Browse files</a>`) {
		t.Fatal("open: the viewer panel has no browse link")
	}
	if body := f.get("site", "/__redrop/v/1/docs/", "iframe").Body.String(); !strings.Contains(body, `<a href="/__redrop/browse/docs/?redrop-version=1">Browse files</a>`) {
		t.Fatal("open: the subdirectory listing has no browse link")
	}
	if got := f.views("site"); got <= before {
		t.Fatal("open views were not counted")
	}

	// Turning it off closes them again, with no restart.
	f.setBrowseFiles("site", false)
	for _, p := range closedPaths {
		if w := f.get("site", p.target, p.dest); !f.isMissRecorder(w) {
			t.Errorf("closed again %s: status %d", p.target, w.Code)
		}
	}
}

// TestBrowseListableOpen: names that are already public through the
// artifact's own URLs are browsable with the setting off: a single file, an
// HTML page, and a bundle whose root is a directory listing (no entry, or an
// entry that is not stored). The rule follows each version.
func TestBrowseListableOpen(t *testing.T) {
	f := newBrowseFixture(t)
	f.addArtifact("single", "file", "notes.txt", map[string]string{"notes.txt": "hello"})
	f.addArtifact("page", "html", "index.html", map[string]string{"index.html": "<p>page</p>"})
	f.addArtifact("listing", "bundle", "", map[string]string{"README.md": "# Read me", "src/a.go": "package a"})
	f.addArtifact("noentry", "bundle", "index.html", map[string]string{"src/a.go": "package a"})
	for id, file := range map[string]string{"single": "notes.txt", "page": "index.html", "listing": "src/a.go", "noentry": "src/a.go"} {
		if w := f.get(id, "/__redrop/browse/", "document"); w.Code != http.StatusOK {
			t.Errorf("%s: browse root %d", id, w.Code)
		}
		if w := f.get(id, "/__redrop/browse/?redrop-format=tree", "empty"); w.Code != http.StatusOK || !strings.Contains(w.Body.String(), `"entries":[`) {
			t.Errorf("%s: tree %d", id, w.Code)
		}
		if w := f.get(id, "/__redrop/browse/"+file, "document"); w.Code != http.StatusOK {
			t.Errorf("%s: file view %d", id, w.Code)
		}
		if w := f.get(id, "/__redrop/source/"+file+"?redrop-version=1", "empty"); w.Code != http.StatusOK {
			t.Errorf("%s: source %d", id, w.Code)
		}
	}
	if body := f.get("listing", "/__redrop/browse/", "document").Body.String(); !strings.Contains(body, `data-text># Read me`) {
		t.Fatal("a listing bundle's README preview is missing")
	}
	// The root listing links the code browser.
	if body := f.get("listing", "/", "iframe").Body.String(); !strings.Contains(body, `<a href="/__redrop/browse/">Browse files</a>`) {
		t.Fatal("listing: no browse link")
	}
	// A single file's page links its file's code view; an HTML page has no
	// file page, and its viewer panel offers none (bundles only).
	if body := f.get("single", "/", "document").Body.String(); !strings.Contains(body, `<a class="rd-button rd-button-secondary" href="/__redrop/browse/notes.txt">Browse files</a>`) {
		t.Fatal("file page: no browse link")
	}
	if body := f.get("page", "/", "document").Body.String(); strings.Contains(body, "Browse files") {
		t.Fatal("an HTML page's viewer links the code browser")
	}
	// A binary file's page keeps Open raw and Download only.
	f.addArtifact("picture", "file", "logo.png", map[string]string{"logo.png": "\x89PNG\r\n"})
	if body := f.get("picture", "/", "document").Body.String(); !strings.Contains(body, "Download") || strings.Contains(body, "Browse files") {
		t.Fatal("an image's file page links the code browser")
	}
	// An older version's file page links the view pinned to that version.
	f.addVersion("single", "file", "notes.txt", map[string]string{"notes.txt": "hello again"})
	f.openOldVersions("single")
	if body := f.get("single", "/__redrop/v/1/", "document").Body.String(); !strings.Contains(body, `href="/__redrop/browse/notes.txt?redrop-version=1">Browse files</a>`) {
		t.Fatalf("older file page: no pinned browse link: %s", body)
	}

	// Each version follows its own shape: a later version with an entry
	// page is closed while the earlier listing stays open.
	f.addVersion("listing", "bundle", "index.html", map[string]string{"index.html": "site", "hidden.txt": "x"})
	f.openOldVersions("listing")
	if w := f.get("listing", "/__redrop/browse/", "document"); !f.isMissRecorder(w) {
		t.Fatalf("entry version: %d, not the miss", w.Code)
	}
	if w := f.get("listing", "/__redrop/browse/?redrop-version=1", "document"); w.Code != http.StatusOK {
		t.Fatalf("listing version: %d", w.Code)
	}
}

// TestBrowseClosedGate: a gated link shows its gate for a closed code
// browser exactly as for an open one, and typed fetches get no gate page.
func TestBrowseClosedGate(t *testing.T) {
	f := newBrowseFixture(t)
	f.setBrowseFiles("gated", false)
	before := f.artifact("gated").Previews
	w := f.get("gated", "/__redrop/browse/src/main.go", "document", "User-Agent", "Slackbot-LinkExpanding 1.0")
	if w.Code != http.StatusOK || !strings.Contains(w.Body.String(), `name="next" value="/__redrop/browse/src/main.go"`) {
		t.Fatalf("gate: %d", w.Code)
	}
	if f.artifact("gated").Previews != before+1 {
		t.Fatal("the gate impression changed")
	}
	if w := f.get("gated", "/__redrop/source/src/main.go?redrop-version=1", "empty"); w.Code != http.StatusForbidden {
		t.Fatalf("typed fetch: %d", w.Code)
	}
}

// TestFilePageTextStates: the file page tells an empty or binary text file
// what the code browser tells, and keeps its own links either way.
func TestFilePageTextStates(t *testing.T) {
	f := newBrowseFixture(t)
	for id, tc := range map[string]struct{ body, want string }{
		"empty":  {"", "This file is empty."},
		"binary": {"abc\x00def", "it is binary or not valid UTF-8."},
		"text":   {"hello", "<pre>hello</pre>"},
	} {
		f.publish(publication{NewArtifact: store.NewArtifact{ID: id}, Kind: "file", Entry: id + ".txt", Files: map[string]string{id + ".txt": tc.body}})
		page := f.get(id, "/", "document").Body.String()
		if !strings.Contains(page, tc.want) || !strings.Contains(page, "?download") {
			t.Errorf("%s: file page lacks %q or its download link", id, tc.want)
		}
	}
}
