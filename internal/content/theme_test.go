package content

import (
	"context"
	"encoding/binary"
	"fmt"
	"io/fs"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/mrRedSun/redrop/internal/config"
	"github.com/mrRedSun/redrop/internal/content/ui"
	"github.com/mrRedSun/redrop/internal/content/ui/uitest"
	"github.com/mrRedSun/redrop/internal/sharing"
	"github.com/mrRedSun/redrop/internal/store"
	"github.com/mrRedSun/redrop/internal/webcontract"
	"github.com/mrRedSun/redrop/internal/webui"
)

// The app-origin intake page and the artifact-origin helper link the card
// stylesheet by exact URL; the intake page's copy is the build's exact bytes.
func TestIntakeStyles(t *testing.T) {
	cfg := &config.Config{PublicURL: &url.URL{Scheme: "https", Host: "redrop.example.com"}, ContentURL: &url.URL{Scheme: "https", Host: "usercontent.example"}}
	assets, err := ui.Load(uitest.FS())
	if err != nil {
		t.Fatal(err)
	}
	i, err := NewIntake(cfg, assets)
	if err != nil {
		t.Fatal(err)
	}
	const slug = "amber-unsafe-quilt-river"
	self := "https://" + slug + ".usercontent.example"
	card := assets.Entry(ui.PageEntry).CSS[0]
	for name, want := range map[string]string{
		"intake": "default-src 'none'; script-src https://redrop.example.com/e2e/intake.js; style-src https://redrop.example.com/e2e/intake.css; form-action 'none'; base-uri 'none'; frame-ancestors 'none'",
		"helper": "default-src 'none'; script-src " + self + "/__redrop/e2e-intake.js; style-src " + self + card + "; form-action 'none'; base-uri 'none'; frame-ancestors 'none'",
	} {
		w := httptest.NewRecorder()
		r := httptest.NewRequest("GET", "https://redrop.example.com/e/"+slug, nil)
		r.SetPathValue("slug", slug)
		if name == "helper" {
			(&Handler{cfg: cfg, pages: i.pages}).e2eIntakeHelper(w, r, slug)
		} else {
			i.Page(w, r)
		}
		if got := w.Header().Get("Content-Security-Policy"); got != want {
			t.Fatalf("%s policy\n got %s\nwant %s", name, got, want)
		}
		assertPageMatchesPolicy(t, w.Body.String(), want)
	}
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

// The browser fixture uses the production templates, embedded assets and CSP
// builder. It needs no account, CLI config, persistent state or shared service.
func TestThemeBrowser(t *testing.T) {
	if os.Getenv("REDROP_THEME_BROWSER") != "1" {
		t.Skip("run npm run test:browser in web after npm run build")
	}
	root, err := filepath.Abs("../..")
	if err != nil {
		t.Fatal(err)
	}
	dist, err := fs.Sub(webui.Dist, "dist")
	if err != nil {
		t.Fatal(err)
	}
	index, err := fs.ReadFile(dist, "index.html")
	if err != nil || !strings.Contains(string(index), "/assets/") {
		t.Fatal("build the dashboard before browser tests")
	}
	assets, err := ui.Embedded()
	if err != nil {
		t.Fatal(err)
	}
	var server *httptest.Server
	var p *pages
	var intake *Intake
	mux := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if strings.HasPrefix(r.URL.Path, webcontract.AssetsPath) {
			// Use production reserved dispatch, not a test filesystem server.
			(&Handler{cfg: p.cfg, pages: p}).ServeHTTP(w, r)
			return
		}
		fileEntry, frameEntry := p.entry(ui.FileEntry), p.entry(ui.FrameEntry)
		info := panelFor(sharing.ViewerInfo{Title: "Shared fixture", Version: 1, Current: 1, Published: time.Date(2026, 12, 1, 12, 0, 0, 0, time.UTC)}, &url.URL{Path: "/"})
		switch r.URL.Path {
		case "/fixtures/apex":
			p.apex(w)
		case "/fixtures/gate":
			p.gate(w, server.URL, 200, &store.Artifact{PasswordHash: "fixture"}, "", "/")
		case "/fixtures/text", "/fixtures/image", "/fixtures/audio":
			d := fileData{Name: "Fixture", Type: "text/plain", Size: 1024, Actions: fileActions{Raw: "/fixtures/raw.svg", Download: downloadHref("/fixtures/raw.svg")}, Info: &info}
			text := newTextPreview(sharing.TextPreviewResult{PreviewSummary: sharing.PreviewSummary{State: sharing.PreviewText}, Text: "Escaped source <script> is text.\nSecond line."}, "/fixtures/raw.svg")
			d.Text = &text
			if strings.HasSuffix(r.URL.Path, "image") {
				d.Text, d.Image, d.Type = nil, true, "image/svg+xml"
			}
			if strings.HasSuffix(r.URL.Path, "audio") {
				d.Text, d.Audio, d.Type, d.Actions = nil, true, "audio/wav", fileActions{Raw: "/fixtures/raw.wav", Download: downloadHref("/fixtures/raw.wav")}
			}
			p.render(w, 200, "file.html", pageData{layout{Title: "Fixture"}.loads(fileEntry), d}, filePolicy(server.URL, fileEntry, false, srcNone))
		case "/fixtures/frame":
			p.render(w, 200, "viewer.html", pageData{layout{Title: "Fixture", BodyClass: "rd-viewer"}.loads(frameEntry), viewerData{FrameSrc: "/fixtures/artifact", Panel: true, Info: info}}, framePolicy(server.URL, frameEntry, "http:", nil))
		case "/fixtures/artifact":
			w.Header().Set("Content-Type", "text/html")
			fmt.Fprint(w, "<!doctype html><title>Uploaded bytes</title><p>Unmodified artifact document</p>")
		case "/fixtures/raw.svg":
			w.Header().Set("Content-Type", "image/svg+xml")
			fmt.Fprint(w, `<svg xmlns="http://www.w3.org/2000/svg" width="640" height="360"><rect width="640" height="360" fill="currentColor"/><text x="160" y="180" fill="white" font-size="32">Image fixture</text></svg>`)
		case "/fixtures/raw.wav":
			// One second of PCM silence gives the player deterministic metadata.
			b := make([]byte, 44+16000)
			copy(b, "RIFF")
			binary.LittleEndian.PutUint32(b[4:], uint32(len(b)-8))
			copy(b[8:], "WAVEfmt ")
			binary.LittleEndian.PutUint32(b[16:], 16)
			binary.LittleEndian.PutUint16(b[20:], 1)
			binary.LittleEndian.PutUint16(b[22:], 1)
			binary.LittleEndian.PutUint32(b[24:], 8000)
			binary.LittleEndian.PutUint32(b[28:], 16000)
			binary.LittleEndian.PutUint16(b[32:], 2)
			binary.LittleEndian.PutUint16(b[34:], 16)
			copy(b[36:], "data")
			binary.LittleEndian.PutUint32(b[40:], 16000)
			w.Header().Set("Content-Type", "audio/wav")
			w.Write(b)
		case "/fixtures/intake":
			r.SetPathValue("slug", "amber-unsafe-quilt-river")
			intake.Page(w, r)
		case "/e2e/intake.css":
			intake.Style(w, r)
		case "/e2e/intake.js":
			intake.Script(w, r)
		case "/api/v1/auth/config":
			w.Header().Set("Content-Type", "application/json")
			fmt.Fprint(w, `{"version":"fixture","setup_required":false,"password_login":true,"providers":[],"admin_requires_sso":false,"mail":false,"public_url":"https://redrop.example.com","content_url":"https://usercontent.example"}`)
		case "/api/v1/me":
			w.Header().Set("Content-Type", "application/json")
			w.WriteHeader(401)
			fmt.Fprint(w, `{"title":"unauthorized","status":401}`)
		case "/login":
			w.Header().Set("Content-Type", "text/html")
			w.Write(index)
		default:
			http.FileServerFS(dist).ServeHTTP(w, r)
		}
	})
	server = httptest.NewUnstartedServer(mux)
	self, _ := url.Parse("http://" + server.Listener.Addr().String())
	p = newPages(&config.Config{PublicURL: self, ContentURL: self}, assets)
	intake, err = NewIntake(p.cfg, assets)
	if err != nil {
		t.Fatal(err)
	}
	server.Start()
	defer server.Close()
	ctx, cancel := context.WithTimeout(context.Background(), 4*time.Minute)
	defer cancel()
	out := os.Getenv("REDROP_SCREENSHOTS")
	if out == "" {
		out = t.TempDir()
	}
	cmd := exec.CommandContext(ctx, "node", filepath.Join(root, "web/scripts/run.mjs"), "browser", server.URL, out)
	cmd.Env = append(os.Environ(), "REDROP_CONFIG="+filepath.Join(t.TempDir(), "config.json"))
	if output, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("browser screenshots: %v\n%s", err, output)
	} else {
		t.Log(string(output))
	}
}
