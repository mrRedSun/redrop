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
