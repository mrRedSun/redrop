package content

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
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
	"github.com/mrRedSun/redrop/internal/security"
	"github.com/mrRedSun/redrop/internal/sharing"
	"github.com/mrRedSun/redrop/internal/store"
	"github.com/mrRedSun/redrop/internal/webcontract"
)

// viewerFixture is one disposable content server for the viewer browser
// gates: the production handler, embedded share build and CSP, on a temp
// data directory. Artifact hosts are <slug>.localhost, which browsers
// resolve to loopback; the control routes answer only on 127.0.0.1.
type viewerFixture struct {
	*fixture
	slugs  map[string]string // artifact ID to slug
	intake *Intake           // the app origin's key intake, on the control host
	app    http.Handler      // the rest of the app origin, if a script needs it
}

const (
	browserOwner   = testOwner
	browserSession = "browser-watch-session"
)

// browserReadme and browserMainGo are the code browser fixture's files: a
// README that renders headings, emphasis, a list, a table, a local link and
// a fenced block, and a Go file the highlighter colours.
const (
	browserReadme = "# Fixture code\n\nSome *emphasis* and `inline code`.\n\n- one\n- two\n\n| a | b |\n| --- | --- |\n| 1 | 2 |\n\nSee [main](main.go).\n\n```go\nfunc main() {}\n```\n"
	browserMainGo = "package main\n\nimport \"fmt\"\n\n// main greets.\nfunc main() {\n\tfmt.Println(\"hello\", 42)\n}\n"
)

// browserPassword opens the gated fixture.
const browserPassword = "fixture-password"

func siteFile(n int, name string) string {
	switch name {
	case "second.html":
		return "<!doctype html><title>Second</title><h1 id=\"part\">Second page</h1><p>Totals for version " + strconv.Itoa(n) + " are wrong here.</p>"
	}
	return "<!doctype html><title>Site</title><h1>Version " + strconv.Itoa(n) + " text</h1><p><a id=\"next\" href=\"second.html#part\">Second</a></p>"
}

// widePNG is larger than any test viewport, so actual size scrolls.
func widePNG(t *testing.T) []byte {
	img := image.NewRGBA(image.Rect(0, 0, 2400, 1400))
	for y := 0; y < 1400; y++ {
		for x := 0; x < 2400; x++ {
			img.Set(x, y, color.RGBA{uint8(x / 10), uint8(y / 6), 160, 255})
		}
	}
	var buf bytes.Buffer
	if err := png.Encode(&buf, img); err != nil {
		t.Fatal(err)
	}
	return buf.Bytes()
}

// restart is a server shutdown and a new one, whose watch renews the site's
// live lease as the owner's would.
func (f *viewerFixture) restart() {
	f.start()
	if _, err := f.sharing.Live().HoldLive(context.Background(), sharing.Actor{UserID: browserOwner}, "site", browserSession); err != nil {
		f.t.Fatal(err)
	}
}

// control answers the browser script's fixture actions. Only the script
// calls them, on the loopback address; artifact hosts never reach them.
func (f *viewerFixture) control(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	actor := sharing.Actor{UserID: browserOwner}
	sh := f.currentSharing.Load()
	switch {
	case strings.HasPrefix(r.URL.Path, "/e/"): // the app origin's key intake page
		r.SetPathValue("slug", strings.TrimPrefix(r.URL.Path, "/e/"))
		f.intake.Page(w, r)
		return
	case r.URL.Path == webcontract.E2EIntakeScriptPath:
		f.intake.Script(w, r)
		return
	case r.URL.Path == webcontract.E2EIntakeStylePath:
		f.intake.Style(w, r)
		return
	}
	switch r.URL.Path {
	case "/control/publish": // the owner's watch publishes the next site version
		n := f.addVersion("site", "bundle", "index.html", siteFiles(f.artifact("site").LastVersion+1))
		if _, err := sh.Artifacts().ActivateVersion(ctx, actor, "site", n); err != nil {
			f.t.Error(err)
		}
	case "/control/restart": // the server shuts down and a new one starts
		sh.Live().EndLiveStreams()
		f.restart()
	case "/control/views":
		json.NewEncoder(w).Encode(map[string]int{"views": f.views(r.URL.Query().Get("id"))})
		return
	case "/control/feedback":
		comments, err := sh.Feedback().List(ctx, actor, "site", sharing.FeedbackFilter{})
		if err != nil {
			f.t.Error(err)
		}
		json.NewEncoder(w).Encode(comments)
		return
	default:
		if f.app != nil && !strings.HasPrefix(r.URL.Path, "/control/") {
			f.app.ServeHTTP(w, r)
			return
		}
		http.NotFound(w, r)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func sum(b []byte) string {
	s := sha256.Sum256(b)
	return hex.EncodeToString(s[:])
}

// TestViewerBrowser runs web/scripts/viewer-browser.mjs against the built
// share assets: plaintext viewer and file pages, live reload, feedback,
// view counting, the media player and its native fallback.
func TestViewerBrowser(t *testing.T) {
	runViewerFixture(t, "viewer")
}

// TestPagesBrowser runs web/scripts/pages-browser.mjs: the exact policy of
// every page kind, gates and fragments, one-time links, privacy, no JS, the
// popover fallback and the player under the strict policy.
func TestPagesBrowser(t *testing.T) {
	runViewerFixture(t, "pages")
}

// runViewerFixture starts the fixture server on disposable state and runs one
// browser script (scripts/run.mjs NAME) against it.
func runViewerFixture(t *testing.T, name string) {
	requireBrowserGates(t)
	runBrowserScript(t, name, jsonArg(t, startViewerFixture(t, nil)), 5*time.Minute)
}

// siteFiles are version n of the "site" artifact.
func siteFiles(n int) map[string]string {
	return map[string]string{"index.html": siteFile(n, "index.html"), "second.html": siteFile(n, "second.html")}
}

// startViewerFixture serves the fixture until the test ends and returns what
// the browser scripts need: artifact URLs, stored-byte hashes and the control
// URL, which is also the app origin. app, if not nil, answers the app
// origin's other paths.
func startViewerFixture(t *testing.T, app http.Handler) map[string]any {
	assets, err := ui.Embedded()
	if err != nil {
		t.Fatal(err)
	}
	listener, port := listenLoopback(t)
	f := &viewerFixture{fixture: newFixture(t, assets, loopbackHosts(port)), slugs: map[string]string{}, app: app}
	if f.intake, err = NewIntake(f.cfg, assets); err != nil {
		t.Fatal(err)
	}
	put := func(id string, p publication) {
		p.ID, p.Title, p.OldVersions = id, "Fixture "+id, true
		f.slugs[id] = f.publish(p).Slug
	}
	put("site", publication{Entry: "index.html", Files: siteFiles(1), NewArtifact: store.NewArtifact{Feedback: true}})
	media := map[string]struct {
		name string
		body []byte
	}{
		"audio": {"tone.wav", wav(6)},
		"video": {"broken.mp4", []byte("\x00\x00\x00\x18ftypmp42 not a playable video")},
		"image": {"wide.png", widePNG(t)},
	}
	hashes := map[string]string{"site": sum([]byte(siteFile(1, "index.html")))}
	for id, m := range media {
		// The audio page has the feedback form, whose field must keep its keys.
		put(id, publication{Kind: "file", Entry: m.name, Files: map[string]string{m.name: string(m.body)}, NewArtifact: store.NewArtifact{Feedback: id == "audio"}})
		hashes[id] = sum(m.body)
	}
	password, err := security.HashPassword(browserPassword)
	if err != nil {
		t.Fatal(err)
	}
	put("gated", publication{Entry: "index.html", Files: siteFiles(1), NewArtifact: store.NewArtifact{PasswordHash: password}})
	put("once", publication{Entry: "index.html", Files: siteFiles(1), NewArtifact: store.NewArtifact{MaxViews: 1}})
	put("text", publication{Kind: "file", Entry: "notes.txt", Files: map[string]string{"notes.txt": "<script>alert(1)</script> stays text"}})
	// Its listings are top-level pages, so it has no info button.
	put("tree", publication{Files: map[string]string{"docs/guide/a.txt": "a", "docs/b.txt": "b"}, NewArtifact: store.NewArtifact{InfoButton: ptr(false)}})
	// Browsable by default (its root is a listing), with feedback, so the
	// code browser profile names every connection it can have.
	put("code", publication{Files: map[string]string{"README.md": browserReadme, "main.go": browserMainGo}, NewArtifact: store.NewArtifact{Feedback: true}})
	put("sealed", publication{Entry: "index.html", Files: map[string]string{}, NewArtifact: store.NewArtifact{E2E: true, E2EKeyCheck: "fixture-key-check"}})
	f.restart() // holds the site's live lease, as a restarted server whose watch renewed it would
	f.serve(listener, f.control)

	urls := map[string]string{"control": "http://127.0.0.1:" + port, "apex": f.cfg.ContentURL.String() + "/"}
	for id, slug := range f.slugs {
		urls[id] = f.cfg.ArtifactURL(slug)
	}
	return map[string]any{"urls": urls, "sha256": hashes, "nextSiteText": "Version 2 text", "password": browserPassword}
}
