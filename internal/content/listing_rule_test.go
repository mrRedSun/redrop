package content

import (
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/mrRedSun/redrop/internal/store"
)

func (f *fixture) getPath(a *store.Artifact, target string) *httptest.ResponseRecorder {
	f.t.Helper()
	r := httptest.NewRequest(http.MethodGet, "https://"+a.Slug+".usercontent.example"+target, nil)
	r.RemoteAddr = "192.0.2.1:12345"
	r.Header.Set("Sec-Fetch-Dest", "iframe")
	w := httptest.NewRecorder()
	f.h.ServeHTTP(w, r)
	return w
}

var listingFiles = map[string]string{
	"index.html":        "<p>hi</p>",
	"assets/app.js":     "x",
	"assets/app.js.map": "{}",
	"backup/.env.bak":   "SECRET=1",
	"Docs/readme.txt":   "upper",
}

// A site (a bundle with an entry page) keeps the names of files no link
// leads to undiscoverable while browse_files is off: a subdirectory without
// an index page answers as a miss, not as a listing or a redirect to one.
// Turning browse_files on, or a bundle without an entry page, lists it.
// Directory matches are case-sensitive, like the paths themselves.
func TestSubdirectoryListingFollowsBrowseRule(t *testing.T) {
	f := newFixture(t, nil)
	closed := f.publish(publication{NewArtifact: store.NewArtifact{Title: "site"}, Entry: "index.html", Files: listingFiles})
	open := f.publish(publication{NewArtifact: store.NewArtifact{Title: "site", BrowseFiles: true}, Entry: "index.html", Files: listingFiles})
	folder := f.publish(publication{NewArtifact: store.NewArtifact{Title: "folder"}, Files: listingFiles})

	for _, p := range []string{"/assets/", "/assets", "/backup/", "/Docs/", "/docs/"} {
		w := f.getPath(closed, p)
		if w.Code != http.StatusNotFound || strings.Contains(w.Body.String(), ".env.bak") || strings.Contains(w.Body.String(), "app.js.map") {
			t.Errorf("closed site %s: %d %q", p, w.Code, w.Header().Get("Location"))
		}
	}
	if w := f.getPath(closed, "/assets/app.js"); w.Code != http.StatusOK {
		t.Errorf("closed site file: %d", w.Code)
	}
	for _, a := range []*store.Artifact{open, folder} {
		if w := f.getPath(a, "/backup/"); w.Code != http.StatusOK || !strings.Contains(w.Body.String(), ".env.bak") {
			t.Errorf("%s listing: %d", a.Title, w.Code)
		}
		if w := f.getPath(a, "/Docs/"); w.Code != http.StatusOK || !strings.Contains(w.Body.String(), "readme.txt") {
			t.Errorf("%s exact-case listing: %d", a.Title, w.Code)
		}
		if w := f.getPath(a, "/docs/"); w.Code != http.StatusNotFound {
			t.Errorf("%s other-case directory: %d, want 404", a.Title, w.Code)
		}
	}
}

// A listing longer than the page shows says it stops short.
func TestLongListingSaysItIsPartial(t *testing.T) {
	f := newFixture(t, nil)
	files := map[string]string{}
	for i := range 5001 {
		files[fmt.Sprintf("many/f%05d.txt", i)] = "x"
	}
	a := f.publish(publication{NewArtifact: store.NewArtifact{Title: "folder"}, Files: files})
	w := f.getPath(a, "/many/")
	if w.Code != http.StatusOK || !strings.Contains(w.Body.String(), "Showing the first 5000 items") || strings.Contains(w.Body.String(), "f05000.txt") {
		t.Fatalf("long listing: %d", w.Code)
	}
}
