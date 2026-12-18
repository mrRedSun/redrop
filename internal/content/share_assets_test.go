package content

import (
	"context"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/mrRedSun/redrop/internal/webcontract"
)

func TestShareAssetDispatch(t *testing.T) {
	h, db, artifacts, _ := reservedRouteFixture(t)
	entry := h.pages.assets.Entry("page")
	for _, state := range []string{"active", "expired", "revoked", "exhausted", "unknown"} {
		a := artifacts[state]
		w := reservedRequest(h, a, "GET", entry.Script, "", "")
		if w.Code != 200 || w.Header().Get("Location") != "" || strings.Contains(w.Body.String(), "owner preview bytes") {
			t.Fatalf("static asset depends on artifact: %s", state)
		}
		for _, target := range []string{webcontract.AssetsPath, webcontract.AssetsPath + "../viewer.js", webcontract.AssetsPath + "%2e%2e/viewer.js", webcontract.AssetsPath + "%70age-12345678.js", webcontract.AssetsPath + "page-12345678.js/", webcontract.AssetsPath + "page-12345678.js?x", webcontract.AssetsPath + "missing-12345678.js", webcontract.AssetsPath + "index.html"} {
			got := reservedRequest(h, a, "GET", target, "", "")
			want := httptest.NewRecorder()
			h.setHeaders(want)
			h.pages.notFound(want, h.pages.artifactHosts())
			sameReservedResponse(t, got, want)
		}
		if w := reservedRequest(h, a, "POST", entry.Script, "", ""); w.Code != 405 || w.Header().Get("Allow") != "GET, HEAD" {
			t.Fatal("static method policy")
		}
	}
	// The ban holds whatever the case of the header values.
	for _, header := range [][2]string{
		{"Service-Worker", "script"}, {"Service-Worker", "Script"}, {"Service-Worker", "SCRIPT"},
		{"Sec-Fetch-Dest", "serviceworker"}, {"Sec-Fetch-Dest", "ServiceWorker"}, {"Sec-Fetch-Dest", "SERVICEWORKER"},
	} {
		r := httptest.NewRequest("GET", "https://usercontent.example"+entry.Script, nil)
		r.Header.Set(header[0], header[1])
		w := httptest.NewRecorder()
		h.ServeHTTP(w, r)
		if w.Code != 404 {
			t.Fatalf("%s: %s bypasses the worker ban", header[0], header[1])
		}
	}
	a, err := db.Artifacts().ArtifactByID(context.Background(), "active")
	if err != nil || a.Views != 0 {
		t.Fatal("assets consumed views", err)
	}
}

// Reserved paths on the apex that no exact route answers are the uniform
// not found page, never the installers' mux, whose path cleaning would
// redirect them to an asset.
func TestApexReservedMisses(t *testing.T) {
	h, _, _, _ := reservedRouteFixture(t)
	want := httptest.NewRecorder()
	h.setHeaders(want)
	h.pages.notFound(want, "https://usercontent.example")
	asset := strings.TrimPrefix(h.pages.assets.Entry("page").Script, webcontract.AssetsPath)
	for _, target := range []string{
		"/__redrop", "/__redrop//assets/" + asset, "/__redrop/x/../assets/" + asset, "/__redrop/./assets/" + asset,
		"/__redrop/assets/../viewer.js", "/__redrop/e2e-intake", "/__redrop/v/1/", "/__redrop/missing",
	} {
		r := httptest.NewRequest("GET", "https://usercontent.example/", nil)
		r.URL.Path = target
		got := httptest.NewRecorder()
		h.ServeHTTP(got, r)
		if got.Code != 404 || got.Header().Get("Location") != "" || got.Body.String() != want.Body.String() {
			t.Errorf("%s: status %d, Location %q", target, got.Code, got.Header().Get("Location"))
		}
	}
}

func TestShareManifestPolicyAndTags(t *testing.T) {
	h, _, _, _ := reservedRouteFixture(t)
	w := httptest.NewRecorder()
	h.pages.apex(w)
	csp := w.Header().Get("Content-Security-Policy")
	for _, path := range append(h.pages.assets.Entry("page").Scripts, h.pages.assets.Entry("page").Styles...) {
		if !strings.Contains(csp, "https://usercontent.example"+path) || !strings.Contains(w.Body.String(), path) {
			t.Fatal("manifest policy/tag mismatch", path)
		}
	}
	if !strings.Contains(w.Body.String(), `type="module"`) {
		t.Fatal("entry is not an external module")
	}
	w = httptest.NewRecorder()
	h.pages.notFound(w, "https://usercontent.example")
	if strings.Contains(w.Body.String(), "<script") || strings.Contains(w.Header().Get("Content-Security-Policy"), "script-src") {
		t.Fatal("neutral message loads a script")
	}
}
