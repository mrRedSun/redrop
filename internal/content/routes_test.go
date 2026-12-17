package content

import (
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"

	"github.com/mrRedSun/redrop/internal/headers"
	"github.com/mrRedSun/redrop/internal/webcontract"
)

// Every row names exactly the handler its lookup flag calls for, and only
// the free rows skip the miss budget.
func TestArtifactRoutesWellFormed(t *testing.T) {
	free := map[string]bool{"/robots.txt": true, "/favicon.ico": true, "/apple-touch-icon.png": true}
	for i, rt := range artifactRoutes {
		if rt.lookup != (rt.artifact != nil) || rt.lookup == (rt.slug != nil) {
			t.Errorf("row %d (%s): lookup=%v with artifact=%v slug=%v", i, rt.path, rt.lookup, rt.artifact != nil, rt.slug != nil)
		}
		if rt.budget == free[rt.path] {
			t.Errorf("row %d (%s): budget=%v", i, rt.path, rt.budget)
		}
		if !strings.HasPrefix(rt.path, "/") {
			t.Errorf("row %d: path %q", i, rt.path)
		}
		if rt.path != "/" && rt.path != "/robots.txt" && !free[rt.path] && !strings.HasPrefix(rt.path, webcontract.ReservedPrefix) {
			t.Errorf("row %d: %q is outside the reserved space", i, rt.path)
		}
	}
	last := artifactRoutes[len(artifactRoutes)-1]
	if last.path != "/" || !last.prefix || last.methods != nil {
		t.Error("the last row must take every path and method")
	}
}

// Every method on every reserved route and on artifact paths matches a row,
// and the row is the one the reserved-space rules call for.
func TestArtifactRoutesDispatch(t *testing.T) {
	row := func(method, p string) *artifactRoute {
		r := httptest.NewRequest(method, "http://x.content.test/", nil)
		r.URL.Path = p
		for i := range artifactRoutes {
			if artifactRoutes[i].matches(r) {
				return &artifactRoutes[i]
			}
		}
		return nil
	}
	methods := []string{http.MethodGet, http.MethodHead, http.MethodPost, http.MethodPut, http.MethodDelete, http.MethodOptions, "PROPFIND"}
	paths := []string{"/", "/index.html", "/robots.txt", "/favicon.ico", webcontract.ReservedPrefix + "unknown", previewPath,
		webcontract.OpenPath, webcontract.E2EWorkerPath, webcontract.E2EHelperPath, webcontract.LivePath, webcontract.FeedbackPath,
		webcontract.ReviewStatePath, webcontract.ReviewEventsPath, webcontract.VersionsPath + "2/x", webcontract.BrowsePath, webcontract.SourcePath + "a"}
	for _, m := range methods {
		for _, p := range paths {
			rt := row(m, p)
			if rt == nil {
				t.Fatalf("%s %s matches no row", m, p)
			}
			reserved := strings.HasPrefix(p, webcontract.ReservedPrefix)
			read := m == http.MethodGet || m == http.MethodHead
			switch {
			case p == "/robots.txt":
				if rt.budget {
					t.Errorf("%s %s spends budget", m, p)
				}
			case reserved && !read && !(m == http.MethodPost && slices.Contains([]string{webcontract.OpenPath, webcontract.FeedbackPath, webcontract.ReviewStatePath, webcontract.ReviewEventsPath}, p)):
				// Other methods in the reserved space: 405 without a lookup.
				if rt.lookup || rt.path != webcontract.ReservedPrefix || rt.methods != nil {
					t.Errorf("%s %s routed to %q, want the reserved 405 row", m, p, rt.path)
				}
			case !reserved && !read && p != "/robots.txt":
				// Outside it, only tunnels take other methods.
				if rt.path != "/" || rt.lookup {
					t.Errorf("%s %s routed to %q, want otherMethod", m, p, rt.path)
				}
			}
		}
	}
}

// The tunnel proxy drops an app's copy of every header the content handler
// forces, and the content handler sets each of them.
func TestContentForcedHeadersAreSet(t *testing.T) {
	cfg := testConfig(t.TempDir())
	cfg.ContentURL.Scheme = "https"
	h := &ArtifactHandler{cfg: cfg}
	w := httptest.NewRecorder()
	h.setHeaders(w)
	for _, k := range headers.ContentForced {
		if w.Header().Get(k) == "" {
			t.Errorf("content responses lack forced header %s", k)
		}
	}
}
