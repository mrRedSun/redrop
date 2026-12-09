package content

import (
	"bytes"
	"encoding/json"
	"image"
	"image/color"
	"image/png"
	"net/http"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/mrRedSun/redrop/internal/content/ui"
	"github.com/mrRedSun/redrop/internal/store"
)

// browseBrowserFiles is version 1 of each fixture artifact.
func browseBrowserFiles(t *testing.T) map[string]string {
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
	return files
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
	requireBrowserGates(t)
	assets, err := ui.Embedded()
	if err != nil {
		t.Fatal(err)
	}
	listener, port := listenLoopback(t)
	f := newFixture(t, assets, loopbackHosts(port))
	files := browseBrowserFiles(t)
	urls := map[string]string{"control": "http://127.0.0.1:" + port}
	for _, id := range []string{"code", "gated"} {
		// Sites (bundles with an entry page) are browsable only with browse_files on.
		urls[id] = f.cfg.ArtifactURL(f.publish(publication{
			NewArtifact: store.NewArtifact{ID: id, Title: "Fixture " + id, OldVersions: true, Feedback: true, BrowseFiles: true, MaxViews: map[bool]int{true: 5}[id == "gated"]},
			Entry:       "index.html", Files: files,
		}).Slug)
	}
	f.serve(listener, func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/control/views":
			json.NewEncoder(w).Encode(map[string]int{"views": f.views(r.URL.Query().Get("id"))})
		case "/control/browse-files": // the owner's setting, ?on=0 or ?on=1
			f.update("code", store.ArtifactUpdate{BrowseFiles: ptr(r.URL.Query().Get("on") == "1")})
			w.WriteHeader(http.StatusNoContent)
		case "/control/publish": // version 2 becomes current; older versions close
			f.addVersion("code", "bundle", "index.html", map[string]string{"index.html": "v2", "big.txt": "v2\n"})
			f.update("code", store.ArtifactUpdate{OldVersions: ptr(false)})
			w.WriteHeader(http.StatusNoContent)
		default:
			http.NotFound(w, r)
		}
	})
	runBrowserScript(t, "browse", jsonArg(t, map[string]any{"urls": urls, "mainGo": files["src/main.go"]}), 5*time.Minute)
}
