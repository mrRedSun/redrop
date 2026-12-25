package app

import (
	"context"
	"encoding/json"
	"log/slog"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/mrRedSun/redrop/internal/client"
	"github.com/mrRedSun/redrop/internal/config"
)

// TestE2EBrowser runs web/scripts/e2e-security-browser.mjs in Chromium,
// Firefox and WebKit against the real app with the embedded share build, on
// disposable state: the encrypted viewer's no-JS page, fail-closed and
// storage-failure behaviour, and the navigation guard and the encrypted code
// browser where an engine opens the page. Every request URI the server sees
// and every log line it writes are kept, and must hold no browsed name,
// source text or key. Run it with npm run test:browser:e2e in web/ after npm run build.
// The content origin is http://localhost:<port>, so artifact hosts are
// <slug>.localhost, which browsers resolve to loopback and treat as secure.
func TestE2EBrowser(t *testing.T) {
	if os.Getenv("REDROP_E2E_BROWSER") != "1" {
		t.Skip("run npm run test:browser:e2e in web after npm run build")
	}
	root, err := filepath.Abs("../..")
	if err != nil {
		t.Fatal(err)
	}
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	port := ln.Addr().(*net.TCPAddr).Port
	t.Setenv("REDROP_DATA_DIR", t.TempDir())
	t.Setenv("REDROP_PUBLIC_URL", "http://127.0.0.1:"+itoa(port))
	t.Setenv("REDROP_CONTENT_URL", "http://localhost:"+strconv.Itoa(port))
	cfg, err := config.Load()
	if err != nil {
		t.Fatal(err)
	}
	var logs syncBuffer
	a, err := New(cfg, slog.New(slog.NewTextHandler(&logs, &slog.HandlerOptions{Level: slog.LevelDebug})), Options{}) // the embedded build
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { a.Close() })
	var seen syncBuffer
	handler := a.Handler()
	srv := httptest.NewUnstartedServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		seen.Write([]byte(r.Method + " " + r.Host + r.RequestURI + " " + r.Header.Get("Referer") + "\n"))
		handler.ServeHTTP(w, r)
	}))
	srv.Listener.Close()
	srv.Listener = ln
	srv.Start()
	t.Cleanup(srv.Close)
	h := &harness{t: t, srv: srv, app: a}
	c := client.New(srv.URL, h.setupAdmin())
	dir := t.TempDir()
	writeFile(t, dir, "site/index.html", `<!doctype html><title>Guarded</title><p id="text">e2e-browser-7731</p><a id="rel" href="docs/two.html">two</a>`)
	writeFile(t, dir, "site/docs/two.html", `<!doctype html><title>Two</title><p id="text">two-7732</p>`)
	// Browsed files: their names and text must stay in the browser.
	writeFile(t, dir, "site/README.md", "# Readme heading 4419\n\nSee [the code](src/main.go).\n")
	writeFile(t, dir, "site/src/main.go", "package main\n\n// browse-src-4419\nfunc main() {}\n")
	art, key, err := c.ShareE2E(context.Background(), &client.Source{Path: filepath.Join(dir, "site")}, client.PublishOptions{BrowseFiles: true}, func(string, client.E2EKey) error { return nil }, nil)
	if err != nil {
		t.Fatal(err)
	}
	// The full link holds the key: it goes to the script in a 0600 file,
	// never in arguments or output.
	links := filepath.Join(t.TempDir(), "links.json")
	b, _ := json.Marshal(map[string]string{"link": client.E2ELink(art.E2ELink, key), "content": art.URL, "app": cfg.PublicOrigin()})
	if err := os.WriteFile(links, b, 0o600); err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 8*time.Minute)
	defer cancel()
	cmd := exec.CommandContext(ctx, "node", filepath.Join(root, "web/scripts/e2e-security-browser.mjs"), links)
	cmd.Dir = filepath.Join(root, "web")
	cmd.Env = append(os.Environ(), "REDROP_CONFIG="+filepath.Join(t.TempDir(), "config.json"))
	out, err := cmd.CombinedOutput()
	t.Log(string(out))
	if err != nil {
		t.Fatalf("browser checks: %v", err)
	}
	for _, secret := range []string{"main.go", "README", "browse-src-4419", "Readme heading 4419", "two.html", key.String()} {
		if strings.Contains(seen.String(), secret) {
			t.Errorf("a request the server received holds %q", secret)
		}
		if strings.Contains(logs.String(), secret) {
			t.Errorf("the server's log holds %q", secret)
		}
	}
	if !strings.Contains(seen.String(), "/__redrop/browse/?redrop-e2e=1") {
		t.Error("the browser never opened the encrypted code browser")
	}
}
