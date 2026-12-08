package content

import (
	"context"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/mrRedSun/redrop/internal/content/ui"
)

func TestShareAssetDispatch(t *testing.T) {
	h, db, artifacts := reservedRouteFixture(t)
	entry := h.pages.assets.Entry("page")
	for _, state := range []string{"active", "expired", "revoked", "exhausted", "unknown"} {
		a := artifacts[state]
		w := reservedRequest(h, a, "GET", entry.Script, "", "")
		if w.Code != 200 || w.Header().Get("Location") != "" || strings.Contains(w.Body.String(), "owner preview bytes") {
			t.Fatalf("static asset depends on artifact: %s", state)
		}
		for _, target := range []string{ui.Prefix, ui.Prefix + "../viewer.js", ui.Prefix + "%2e%2e/viewer.js", ui.Prefix + "%70age-12345678.js", ui.Prefix + "page-12345678.js/", ui.Prefix + "page-12345678.js?x", ui.Prefix + "missing-12345678.js", ui.Prefix + "index.html"} {
			got := reservedRequest(h, a, "GET", target, "", "")
			want := httptest.NewRecorder()
			h.setHeaders(want)
			h.pages.notFound(want)
			sameReservedResponse(t, got, want)
		}
		if w := reservedRequest(h, a, "POST", entry.Script, "", ""); w.Code != 405 || w.Header().Get("Allow") != "GET, HEAD" {
			t.Fatal("static method policy")
		}
	}
	for _, header := range []string{"Service-Worker", "Sec-Fetch-Dest"} {
		r := httptest.NewRequest("GET", "https://usercontent.example"+entry.Script, nil)
		if header == "Service-Worker" {
			r.Header.Set(header, "script")
		} else {
			r.Header.Set(header, "serviceworker")
		}
		w := httptest.NewRecorder()
		h.ServeHTTP(w, r)
		if w.Code != 404 {
			t.Fatal("new asset bypasses worker ban")
		}
	}
	a, err := db.ArtifactByID(context.Background(), "active")
	if err != nil || a.Views != 0 {
		t.Fatal("assets consumed views", err)
	}
}

func TestShareManifestPolicyAndTags(t *testing.T) {
	h, _, _ := reservedRouteFixture(t)
	w := httptest.NewRecorder()
	h.pages.apex(w)
	csp := w.Header().Get("Content-Security-Policy")
	for _, path := range append(h.pages.assets.Entry("page").Scripts, h.pages.assets.Entry("page").Styles...) {
		if !strings.Contains(csp, "https://usercontent.example"+path) || !strings.Contains(w.Body.String(), path) {
			t.Fatal("manifest policy/tag mismatch", path)
		}
	}
	for _, forbidden := range []string{"script-src 'self'", "unsafe-eval", "strict-dynamic", "viewer.js", "worker-src", "blob:", "https://usercontent.example/__redrop/assets/;"} {
		if strings.Contains(csp, forbidden) {
			t.Fatalf("broad or legacy policy source: %s", forbidden)
		}
	}
	if !strings.Contains(w.Body.String(), `type="module"`) {
		t.Fatal("entry is not an external module")
	}
	w = httptest.NewRecorder()
	h.pages.notFound(w)
	if strings.Contains(w.Body.String(), ui.Prefix) || strings.Contains(w.Header().Get("Content-Security-Policy"), ui.Prefix) {
		t.Fatal("neutral message loads share/viewer code")
	}
}

// Each page kind's policy lists exactly its entry's closure on the
// artifact origin; the encrypted viewer keeps its legacy scripts only.
func TestEntryPolicies(t *testing.T) {
	h, _, _ := reservedRouteFixture(t)
	const self = "https://aaaaaaaaaaaaaaaaaaaaaaaaaa.usercontent.example"
	frame := h.pages.entry(ui.FrameEntry)
	file := h.pages.entry(ui.FileEntry)
	directives := []string{"img-src 'self'", "connect-src " + self + feedbackPath}

	got := entryPolicy(self, self+viewerCSS, frame, directives...)
	want := "default-src 'none'; style-src " + self + viewerCSS + "; script-src " + exactSources(self, frame.Scripts)[1:] + "; img-src 'self'; connect-src " + self + feedbackPath
	if got != want {
		t.Errorf("frame policy\n got %s\nwant %s", got, want)
	}
	got = entryPolicy(self, "'unsafe-inline' "+self+viewerCSS, file, "img-src 'self'")
	if !strings.Contains(got, "script-src "+exactSources(self, file.Scripts)[1:]+";") || len(file.Scripts) != 3 {
		t.Errorf("file policy must list the entry, its import and the lazy media chunk: %s", got)
	}
	for _, policy := range []string{entryPolicy(self, "", frame), entryPolicy(self, "", file)} {
		for _, forbidden := range []string{viewerJS, "'self'", "unsafe-eval", "strict-dynamic", "*"} {
			if strings.Contains(policy, forbidden) {
				t.Errorf("entry policy has %s: %s", forbidden, policy)
			}
		}
	}
	// Without a build (offline administration) a page runs no script.
	if got := entryPolicy(self, self+viewerCSS, ui.Entry{}); strings.Contains(got, "script-src") {
		t.Errorf("policy without a build allows scripts: %s", got)
	}
	got = legacyViewerPolicy(self, []string{e2eJS}, "img-src 'self'")
	want = "default-src 'none'; style-src " + self + viewerCSS + "; script-src " + self + e2eJS + " " + self + viewerJS + "; img-src 'self'"
	if got != want || strings.Contains(got, ui.Prefix) {
		t.Errorf("encrypted viewer policy\n got %s\nwant %s", got, want)
	}
}
