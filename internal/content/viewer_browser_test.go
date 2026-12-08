package content

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/binary"
	"encoding/hex"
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
	"sync/atomic"
	"testing"
	"time"

	"github.com/mrRedSun/redrop/internal/blob"
	"github.com/mrRedSun/redrop/internal/config"
	"github.com/mrRedSun/redrop/internal/content/ui"
	"github.com/mrRedSun/redrop/internal/netutil"
	"github.com/mrRedSun/redrop/internal/sharing"
	"github.com/mrRedSun/redrop/internal/store"
)

// viewerFixture is one disposable content server for the viewer browser
// gates: the production handler, embedded share build and CSP, on a temp
// data directory. Artifact hosts are <slug>.localhost, which browsers
// resolve to loopback; the control routes answer only on 127.0.0.1.
type viewerFixture struct {
	t       *testing.T
	cfg     *config.Config
	db      *store.Store
	blobs   *blob.Store
	assets  *ui.Assets
	current atomic.Pointer[Handler]
}

const (
	browserOwner   = "owner"
	browserSession = "browser-watch-session"
	browserSecret  = "viewer-browser-fixture-secret-0123456789"
)

// Artifact IDs and their fixed legacy-format slugs.
var browserSlugs = map[string]string{
	"site":  "aaaaaaaaaaaaaaaaaaaaaaaaaa",
	"audio": "bbbbbbbbbbbbbbbbbbbbbbbbbb",
	"video": "cccccccccccccccccccccccccc",
	"image": "dddddddddddddddddddddddddd",
}

func siteFile(n int, name string) string {
	switch name {
	case "second.html":
		return "<!doctype html><title>Second</title><h1 id=\"part\">Second page</h1><p>Totals for version " + strconv.Itoa(n) + " are wrong here.</p>"
	}
	return "<!doctype html><title>Site</title><h1>Version " + strconv.Itoa(n) + " text</h1><p><a id=\"next\" href=\"second.html#part\">Second</a></p>"
}

// wav is a few seconds of 8 kHz mono PCM silence: deterministic, playable
// metadata for the player.
func wav(seconds int) []byte {
	data := 8000 * 2 * seconds
	b := make([]byte, 44+data)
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
	binary.LittleEndian.PutUint32(b[40:], uint32(data))
	return b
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

func (f *viewerFixture) exec(query string, args ...any) {
	f.t.Helper()
	if _, err := f.db.DB.Exec(query, args...); err != nil {
		f.t.Fatal(err)
	}
}

// putVersion stores version n of artifact id with the given files.
func (f *viewerFixture) putVersion(id, kind, entry string, n int, files map[string]string, types map[string]string) {
	total := 0
	for _, body := range files {
		total += len(body)
	}
	f.exec(`INSERT INTO versions (artifact_id, number, kind, size, files, entry, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)`, id, n, kind, total, len(files), entry, time.Now().Unix())
	for name, body := range files {
		hash, size, err := f.blobs.Put(bytes.NewReader([]byte(body)), int64(len(body)))
		if err != nil {
			f.t.Fatal(err)
		}
		f.exec(`INSERT INTO files (artifact_id, version, path, blob, size, content_type) VALUES (?, ?, ?, ?, ?, ?)`, id, n, name, hash, size, types[name])
	}
}

func (f *viewerFixture) putArtifact(id, kind, entry string, files, types map[string]string, feedback bool) {
	f.exec(`INSERT INTO artifacts (id, slug, user_id, title, current_version, created_at, updated_at, last_version, info_button, viewer_old_versions, feedback)
		VALUES (?, ?, ?, ?, 1, 1, 1, 1, 1, 1, ?)`, id, browserSlugs[id], browserOwner, "Fixture "+id, feedback)
	f.putVersion(id, kind, entry, 1, files, types)
}

// service starts a sharing service on the fixture's state and holds the
// site's live lease, as a restarted server whose watch renewed it would.
func (f *viewerFixture) service() *sharing.Service {
	sh, err := sharing.New(f.db, f.blobs, f.cfg, []byte(browserSecret), slog.New(slog.NewTextHandler(io.Discard, nil)))
	if err != nil {
		f.t.Fatal(err)
	}
	f.t.Cleanup(sh.Close)
	if _, err := sh.HoldLive(context.Background(), sharing.Actor{UserID: browserOwner}, "site", browserSession); err != nil {
		f.t.Fatal(err)
	}
	return sh
}

func (f *viewerFixture) start(sh *sharing.Service) {
	f.current.Store(New(sh, f.cfg, &netutil.ClientResolver{}, slog.New(slog.NewTextHandler(io.Discard, nil)), http.NotFoundHandler(), f.assets))
}

// control answers the browser script's fixture actions. Only the script
// calls them, on the loopback address; artifact hosts never reach them.
func (f *viewerFixture) control(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	actor := sharing.Actor{UserID: browserOwner}
	h := f.current.Load()
	switch r.URL.Path {
	case "/control/publish": // the owner's watch publishes the next site version
		var n int
		if err := f.db.DB.QueryRow(`SELECT MAX(number) + 1 FROM versions WHERE artifact_id = 'site'`).Scan(&n); err != nil {
			f.t.Error(err)
			return
		}
		f.putVersion("site", "bundle", "index.html", n, map[string]string{"index.html": siteFile(n, "index.html"), "second.html": siteFile(n, "second.html")},
			map[string]string{"index.html": "text/html; charset=utf-8", "second.html": "text/html; charset=utf-8"})
		f.exec(`UPDATE artifacts SET last_version = ? WHERE id = 'site'`, n)
		if _, err := h.sharing.ActivateVersion(ctx, actor, "site", n); err != nil {
			f.t.Error(err)
		}
	case "/control/restart": // the server shuts down and a new one starts
		h.sharing.EndLiveStreams()
		f.start(f.service())
	case "/control/views":
		var views int
		if err := f.db.DB.QueryRow(`SELECT views FROM artifacts WHERE id = ?`, r.URL.Query().Get("id")).Scan(&views); err != nil {
			f.t.Error(err)
		}
		json.NewEncoder(w).Encode(map[string]int{"views": views})
		return
	case "/control/feedback":
		comments, err := h.sharing.Feedback(ctx, actor, "site", sharing.FeedbackFilter{})
		if err != nil {
			f.t.Error(err)
		}
		json.NewEncoder(w).Encode(comments)
		return
	default:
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
	f.putArtifact("site", "bundle", "index.html", map[string]string{"index.html": siteFile(1, "index.html"), "second.html": siteFile(1, "second.html")},
		map[string]string{"index.html": "text/html; charset=utf-8", "second.html": "text/html; charset=utf-8"}, true)
	media := map[string]struct {
		name, mime string
		body       []byte
	}{
		"audio": {"tone.wav", "audio/wav", wav(6)},
		"video": {"broken.mp4", "video/mp4", []byte("\x00\x00\x00\x18ftypmp42 not a playable video")},
		"image": {"wide.png", "image/png", widePNG(t)},
	}
	hashes := map[string]string{"site": sum([]byte(siteFile(1, "index.html")))}
	for id, m := range media {
		// The audio page has the feedback form, whose field must keep its keys.
		f.putArtifact(id, "file", m.name, map[string]string{m.name: string(m.body)}, map[string]string{m.name: m.mime}, id == "audio")
		hashes[id] = sum(m.body)
	}
	f.start(f.service())

	server := &http.Server{
		Handler: http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if host, _, _ := net.SplitHostPort(r.Host); host == "127.0.0.1" {
				f.control(w, r)
				return
			}
			f.current.Load().ServeHTTP(w, r)
		}),
		ReadHeaderTimeout: 10 * time.Second,
	}
	go server.Serve(listener)
	defer server.Close()

	urls := map[string]string{"control": "http://127.0.0.1:" + port}
	for id := range browserSlugs {
		urls[id] = f.cfg.ArtifactURL(browserSlugs[id])
	}
	fixture, _ := json.Marshal(map[string]any{"urls": urls, "sha256": hashes, "nextSiteText": "Version 2 text"})
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Minute)
	defer cancel()
	out := os.Getenv("REDROP_SCREENSHOTS")
	if out == "" {
		out = t.TempDir()
	}
	cmd := exec.CommandContext(ctx, "node", filepath.Join(root, "web/scripts/run.mjs"), "viewer", string(fixture), out)
	cmd.Env = append(os.Environ(), "REDROP_CONFIG="+filepath.Join(t.TempDir(), "config.json"))
	output, err := cmd.CombinedOutput()
	if err != nil {
		t.Fatalf("viewer browser gates: %v\n%s", err, output)
	}
	t.Log(string(output))
}
