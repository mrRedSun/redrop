package content

import (
	"context"
	"crypto/sha256"
	"encoding/base64"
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
	"github.com/mrRedSun/redrop/internal/sharing"
	"github.com/mrRedSun/redrop/internal/store"
	"github.com/mrRedSun/redrop/internal/webui"
)

func TestSharedStyleHashes(t *testing.T) {
	cfg := &config.Config{PublicURL: &url.URL{Scheme: "https", Host: "redrop.example.com"}, ContentURL: &url.URL{Scheme: "https", Host: "usercontent.example"}}
	i := NewIntake(cfg, nil)
	for _, name := range []string{"intake.html", "e2e-intake.html"} {
		w := httptest.NewRecorder()
		slug := "amber-unsafe-quilt-river"
		r := httptest.NewRequest("GET", "https://redrop.example.com/e/"+slug, nil)
		r.SetPathValue("slug", slug)
		if name == "e2e-intake.html" {
			h := &Handler{cfg: cfg, pages: i.pages}
			h.e2eIntakeHelper(w, r, slug)
		} else {
			i.Page(w, r)
		}
		_, style, found := strings.Cut(w.Body.String(), "<style>")
		style, _, closed := strings.Cut(style, "</style>")
		if !found || !closed {
			t.Fatal("missing inline stylesheet")
		}
		sum := sha256.Sum256([]byte(style))
		hash := "sha256-" + base64.StdEncoding.EncodeToString(sum[:])
		if !strings.Contains(w.Header().Get("Content-Security-Policy"), "style-src '"+hash+"'") || hash != styleHash(i.pages) {
			t.Fatal("shared intake stylesheet does not match its CSP hash")
		}
		if strings.Contains(w.Header().Get("Content-Security-Policy"), "unsafe-inline") {
			t.Fatal("intake styling broadened CSP")
		}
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
	mux := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if strings.HasPrefix(r.URL.Path, ui.Prefix) {
			// Use production reserved dispatch, not a test filesystem server.
			(&Handler{cfg: p.cfg, pages: p}).ServeHTTP(w, r)
			return
		}
		if serveViewerAsset(w, r) {
			return
		}
		directives := []string{"img-src 'self'", "media-src 'self'", "frame-src 'self'", "form-action 'self'", "base-uri 'none'", "frame-ancestors 'none'"}
		fileEntry, frameEntry := p.entry(ui.FileEntry), p.entry(ui.FrameEntry)
		filePolicy := entryPolicy(server.URL, "'unsafe-inline' "+server.URL+viewerCSS, fileEntry, directives...)
		framePolicy := entryPolicy(server.URL, server.URL+viewerCSS, frameEntry, directives...)
		info := panelFor(sharing.ViewerInfo{Title: "Shared fixture", Version: 1, Current: 1, Published: time.Date(2026, 12, 1, 12, 0, 0, 0, time.UTC)}, &url.URL{Path: "/"})
		switch r.URL.Path {
		case "/fixtures/apex":
			p.apex(w)
		case "/fixtures/gate":
			p.gate(w, 200, &store.Artifact{PasswordHash: "fixture"}, "", "/")
		case "/fixtures/text", "/fixtures/image", "/fixtures/audio":
			d := fileData{Name: "Fixture", Type: "text/plain", Size: 1024, Text: "Escaped source <script> is text.\nSecond line.", Raw: "/fixtures/raw.svg", Download: "/fixtures/raw.svg?download", Info: &info}
			if strings.HasSuffix(r.URL.Path, "image") {
				d.Text, d.Image, d.Type = "", true, "image/svg+xml"
			}
			if strings.HasSuffix(r.URL.Path, "audio") {
				d.Text, d.Audio, d.Type, d.Raw = "", true, "audio/wav", "/fixtures/raw.wav"
			}
			p.renderAssets(w, 200, "file.html", "Fixture", "", d, filePolicy, fileEntry)
		case "/fixtures/frame":
			p.renderAssets(w, 200, "viewer.html", "Fixture", "", viewerData{FrameSrc: "/fixtures/artifact", Panel: true, Info: info}, framePolicy, frameEntry)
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
			p.renderWithCSP(w, 200, "intake.html", "redrop", "", intakeData{Content: server.URL}, "default-src 'none'; style-src '"+styleHash(p)+"'")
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
