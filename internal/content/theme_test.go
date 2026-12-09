package content

import (
	"fmt"
	"io/fs"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/mrRedSun/redrop/internal/content/ui"
	"github.com/mrRedSun/redrop/internal/content/ui/uitest"
	"github.com/mrRedSun/redrop/internal/webui"
)

// The app-origin intake serves the card stylesheet under its own exact URL,
// byte for byte the build's, and none without a build.
func TestIntakeStyles(t *testing.T) {
	cfg, assets := testConfig(t.TempDir()), uitest.Assets(t)
	i, err := NewIntake(cfg, assets)
	if err != nil {
		t.Fatal(err)
	}
	card := assets.Entry(ui.PageEntry).CSS[0]
	w := httptest.NewRecorder()
	i.Style(w, httptest.NewRequest("GET", "https://redrop.example.com/e2e/intake.css", nil))
	body, etag, _ := assets.Stylesheet(card)
	if w.Code != 200 || w.Body.String() != string(body) || w.Header().Get("ETag") != etag ||
		w.Header().Get("Content-Type") != "text/css; charset=utf-8" || w.Header().Get("X-Content-Type-Options") != "nosniff" {
		t.Fatalf("intake stylesheet: %d %v", w.Code, w.Header())
	}
	// Offline administration has no build: no stylesheet, and none in policy.
	offline, err := NewIntake(cfg, nil)
	if err != nil {
		t.Fatal(err)
	}
	w = httptest.NewRecorder()
	offline.Style(w, httptest.NewRequest("GET", "https://redrop.example.com/e2e/intake.css", nil))
	if w.Code != 404 || strings.Contains(offline.csp, "style-src") {
		t.Fatalf("offline intake: %d %s", w.Code, offline.csp)
	}
}

// TestThemeBrowser runs web/scripts/browser.mjs: light/dark, JS/no-JS
// screenshots of the dashboard's login and of the gate, file and viewer pages
// the production content handler serves on TestViewerBrowser's fixture, then
// the share gates on its apex in every engine. The app origin serves the built
// dashboard with a signed-out API; it needs no account, CLI config, persistent
// state or shared service.
func TestThemeBrowser(t *testing.T) {
	requireBrowserGates(t)
	dist, err := fs.Sub(webui.Dist, "dist")
	if err != nil {
		t.Fatal(err)
	}
	index, err := fs.ReadFile(dist, "index.html")
	if err != nil || !strings.Contains(string(index), "/assets/") {
		t.Fatal("build the dashboard before browser tests")
	}
	dashboard := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/api/v1/auth/config":
			w.Header().Set("Content-Type", "application/json")
			fmt.Fprint(w, `{"version":"fixture","setup_required":false,"password_login":true,"providers":[],"admin_requires_sso":false,"mail":false,"public_url":"https://redrop.example.com","content_url":"https://usercontent.example"}`)
		case "/api/v1/me":
			w.Header().Set("Content-Type", "application/json")
			w.WriteHeader(http.StatusUnauthorized)
			fmt.Fprint(w, `{"title":"unauthorized","status":401}`)
		case "/login":
			w.Header().Set("Content-Type", "text/html")
			w.Write(index)
		default:
			http.FileServerFS(dist).ServeHTTP(w, r)
		}
	})
	runBrowserScript(t, "browser", jsonArg(t, startViewerFixture(t, dashboard)), 6*time.Minute)
}
