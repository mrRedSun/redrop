package content

import (
	"bytes"
	"context"
	"encoding/json"
	"image"
	"image/color"
	"image/png"
	"io"
	"log/slog"
	"net"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/mrRedSun/redrop/internal/blob"
	"github.com/mrRedSun/redrop/internal/config"
	"github.com/mrRedSun/redrop/internal/content/ui"
	"github.com/mrRedSun/redrop/internal/netutil"
	"github.com/mrRedSun/redrop/internal/sharing"
	"github.com/mrRedSun/redrop/internal/store"
)

// Code browser artifacts for the browser gate, with fixed slugs.
var browseBrowserSlugs = map[string]string{
	"code":  "eeeeeeeeeeeeeeeeeeeeeeeeee",
	"gated": "ffffffffffffffffffffffffff",
}

// browseBrowserFiles is version 1 of each fixture artifact.
func browseBrowserFiles(t *testing.T) (map[string]string, map[string]string) {
	var main strings.Builder
	main.WriteString("package main\n\nimport \"fmt\"\n\n")
	for i := 1; i <= 24; i++ {
		main.WriteString("// line " + strconv.Itoa(i) + "\n")
	}
	main.WriteString("var access = \"user‮ ⁦// admin⁩ ⁦\"\n")
	main.WriteString("func main() { fmt.Println(\"hello\") }\n")
	var big strings.Builder
	for i := 1; i <= 5000; i++ {
		big.WriteString("row " + strconv.Itoa(i) + "\n")
	}
	files := map[string]string{
		"index.html":      "<!doctype html><title>Site</title><p>site</p>",
		"src/main.go":     main.String(),
		"src/lib/util.go": "package lib\n",
		"README.md": "# Fixture project\n\nSee [the next page](docs/next.md) and the ![logo](img/logo.png).\n\n" +
			"![tracker](https://tracker.example/pixel.png)\n\n<script>alert(1)</script>\n\n```go\nfunc main() {}\n```\n",
		"docs/next.md": "# Next\n",
		"img/logo.png": string(smallPNG(t)),
		"big.txt":      big.String(),
		"long.txt":     strings.Repeat("wide ", 800) + "\n",
		"src/wide.go":  "var wide = \"" + strings.Repeat("w", 3000) + "\"\n",
	}
	types := map[string]string{}
	for name := range files {
		switch {
		case strings.HasSuffix(name, ".png"):
			types[name] = "image/png"
		case strings.HasSuffix(name, ".html"):
			types[name] = "text/html; charset=utf-8"
		default:
			types[name] = "text/plain; charset=utf-8"
		}
	}
	return files, types
}

// smallPNG is a real image, so the rendered README's local image loads.
func smallPNG(t *testing.T) []byte {
	img := image.NewRGBA(image.Rect(0, 0, 8, 8))
	for i := range img.Pix {
		img.Pix[i] = 200
	}
	img.Set(0, 0, color.RGBA{255, 0, 0, 255})
	var buf bytes.Buffer
	if err := png.Encode(&buf, img); err != nil {
		t.Fatal(err)
	}
	return buf.Bytes()
}

// TestBrowseBrowser runs web/scripts/browse-browser.mjs against the built
// share assets and the production handler: the code browser's CSP and
// workers in a real browser, highlighting, Markdown, no-JS fallbacks, narrow
// layouts, gates and view counting.
func TestBrowseBrowser(t *testing.T) {
	if os.Getenv("REDROP_THEME_BROWSER") != "1" {
		t.Skip("run npm run test:browser in web after npm run build")
	}
	root, err := filepath.Abs("../..")
	if err != nil {
		t.Fatal(err)
	}
	assets, err := ui.Embedded()
	if err != nil {
		t.Fatal(err)
	}
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	port := strconv.Itoa(listener.Addr().(*net.TCPAddr).Port)
	dir := t.TempDir()
	db, err := store.Open(filepath.Join(dir, "redrop.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { db.Close() })
	blobs, err := blob.New(dir)
	if err != nil {
		t.Fatal(err)
	}
	f := &viewerFixture{t: t, db: db, blobs: blobs, assets: assets}
	f.cfg = &config.Config{
		DataDir: dir, PublicURL: &url.URL{Scheme: "http", Host: "127.0.0.1:" + port},
		ContentURL:       &url.URL{Scheme: "http", Host: "localhost:" + port},
		ContentMissBurst: 10_000, ContentMissPerMinute: 1,
		ViewWindowLimited: time.Hour, ViewWindowPassword: 12 * time.Hour,
		InfoButtonDefault: true, LiveLease: time.Hour, LiveKeepAlive: 20 * time.Second,
		LiveMaxStreams: 100, LiveMaxStreamsPerArtifact: 10,
		FeedbackBurst: 20, FeedbackPerMinute: 60, FeedbackMaxPerArtifact: 100,
	}
	f.exec(`INSERT INTO users (id, username, quota_bytes, created_at) VALUES (?, 'owner', 0, 1)`, browserOwner)
	files, types := browseBrowserFiles(t)
	for id, slug := range browseBrowserSlugs {
		// Sites (bundles with an entry page) are browsable only with browse_files on.
		f.exec(`INSERT INTO artifacts (id, slug, user_id, title, current_version, created_at, updated_at, last_version, info_button, viewer_old_versions, feedback, browse_files)
			VALUES (?, ?, ?, ?, 1, 1, 1, 1, 1, 1, 1, 1)`, id, slug, browserOwner, "Fixture "+id)
		f.putVersion(id, "bundle", "index.html", 1, files, types)
	}
	f.exec(`UPDATE artifacts SET max_views = 5 WHERE id = 'gated'`)
	sh, err := sharing.New(f.db, f.blobs, f.cfg, []byte(browserSecret), slog.New(slog.NewTextHandler(io.Discard, nil)))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(sh.Close)
	h := New(sh, f.cfg, &netutil.ClientResolver{}, slog.New(slog.NewTextHandler(io.Discard, nil)), http.NotFoundHandler(), assets)

	control := func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/control/views":
			var views int
			if err := db.DB.QueryRow(`SELECT views FROM artifacts WHERE id = ?`, r.URL.Query().Get("id")).Scan(&views); err != nil {
				t.Error(err)
			}
			json.NewEncoder(w).Encode(map[string]int{"views": views})
		case "/control/browse-files": // the owner's setting, ?on=0 or ?on=1
			f.exec(`UPDATE artifacts SET browse_files = ? WHERE id = 'code'`, r.URL.Query().Get("on") == "1")
			w.WriteHeader(http.StatusNoContent)
		case "/control/publish": // version 2 becomes current; older versions close
			f.putVersion("code", "bundle", "index.html", 2, map[string]string{"index.html": "v2", "big.txt": "v2\n"}, map[string]string{"index.html": "text/html", "big.txt": "text/plain"})
			f.exec(`UPDATE artifacts SET current_version = 2, last_version = 2, viewer_old_versions = 0 WHERE id = 'code'`)
			w.WriteHeader(http.StatusNoContent)
		default:
			http.NotFound(w, r)
		}
	}
	server := &http.Server{
		Handler: http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if host, _, _ := net.SplitHostPort(r.Host); host == "127.0.0.1" {
				control(w, r)
				return
			}
			h.ServeHTTP(w, r)
		}),
		ReadHeaderTimeout: 10 * time.Second,
	}
	go server.Serve(listener)
	defer server.Close()

	urls := map[string]string{"control": "http://127.0.0.1:" + port}
	for id, slug := range browseBrowserSlugs {
		urls[id] = f.cfg.ArtifactURL(slug)
	}
	fixture, _ := json.Marshal(map[string]any{"urls": urls, "mainGo": files["src/main.go"]})
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Minute)
	defer cancel()
	out := os.Getenv("REDROP_SCREENSHOTS")
	if out == "" {
		out = t.TempDir()
	}
	cmd := exec.CommandContext(ctx, "node", filepath.Join(root, "web/scripts/run.mjs"), "browse", string(fixture), out)
	cmd.Env = append(os.Environ(), "REDROP_CONFIG="+filepath.Join(t.TempDir(), "config.json"))
	output, err := cmd.CombinedOutput()
	if err != nil {
		t.Fatalf("code browser browser gates: %v\n%s", err, output)
	}
	t.Log(string(output))
}
