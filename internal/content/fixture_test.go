package content

import (
	"context"
	"encoding/binary"
	"encoding/json"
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
	"sync/atomic"
	"testing"
	"time"

	"github.com/mrRedSun/redrop/internal/blob"
	"github.com/mrRedSun/redrop/internal/config"
	"github.com/mrRedSun/redrop/internal/content/ui"
	"github.com/mrRedSun/redrop/internal/contenttype"
	"github.com/mrRedSun/redrop/internal/domain"
	"github.com/mrRedSun/redrop/internal/netutil"
	"github.com/mrRedSun/redrop/internal/sharing"
	"github.com/mrRedSun/redrop/internal/store"
	"github.com/mrRedSun/redrop/internal/tunnel"
)

// The one fixture every content test builds on: a real handler, sharing
// service, store and blob store on disposable state, with artifacts published
// through store.CreateArtifact and AddVersion, never raw SQL.

const (
	testOwner  = "owner"
	testSecret = "content-test-signing-secret-0123456789"
)

// testConfig is the server configuration of every content test: https hosts
// on the documented example domains, and limits roomy enough that no test
// trips one by accident. Tests that need another shape pass modifiers.
func testConfig(dir string, modify ...func(*config.Config)) *config.Config {
	cfg := &config.Config{
		DataDir:    dir,
		PublicURL:  &url.URL{Scheme: "https", Host: "redrop.example.com"},
		ContentURL: &url.URL{Scheme: "https", Host: "usercontent.example"},

		ContentMisses:     config.RateBurst{Burst: 10_000, PerMinute: 1},
		Views:             config.Views{WindowLimited: time.Hour, WindowPassword: 12 * time.Hour},
		InfoButtonDefault: true,
		Live:              config.Live{Lease: time.Minute, KeepAlive: 20 * time.Second, MaxStreams: 1000, MaxStreamsPerArtifact: 100},
		Feedback:          config.Feedback{RateBurst: config.RateBurst{Burst: 20, PerMinute: 60}, MaxPerArtifact: 100},
	}
	for _, m := range modify {
		m(cfg)
	}
	return cfg
}

// loopbackHosts serves the app at 127.0.0.1:port and artifacts at
// <slug>.localhost:port over http, which browsers resolve to loopback.
func loopbackHosts(port string) func(*config.Config) {
	return func(cfg *config.Config) {
		cfg.PublicURL = &url.URL{Scheme: "http", Host: "127.0.0.1:" + port}
		cfg.ContentURL = &url.URL{Scheme: "http", Host: "localhost:" + port}
		cfg.Live.Lease, cfg.Live.MaxStreams, cfg.Live.MaxStreamsPerArtifact = time.Hour, 100, 10
	}
}

type fixture struct {
	t       *testing.T
	cfg     *config.Config
	db      *store.Store
	blobs   *blob.Store
	assets  *ui.Assets
	sharing *sharing.Service
	h       *Handler
	// current is the handler a browser fixture serves, and currentSharing
	// its service; start replaces both while requests are in flight.
	current        atomic.Pointer[Handler]
	currentSharing atomic.Pointer[sharing.Service]
}

// newFixture starts a handler on empty state with one owner, serving the
// share build assets.
func newFixture(t *testing.T, assets *ui.Assets, modify ...func(*config.Config)) *fixture {
	t.Helper()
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
	if _, err := db.DB.Exec(`INSERT INTO users (id, username, quota_bytes, created_at) VALUES (?, ?, 0, 1)`, testOwner, testOwner); err != nil {
		t.Fatal(err)
	}
	f := &fixture{t: t, cfg: testConfig(dir, modify...), db: db, blobs: blobs, assets: assets}
	f.start()
	return f
}

// start builds a new service and handler on the fixture's state, as after a
// restart or a settings change.
func (f *fixture) start() {
	f.t.Helper()
	log := slog.New(slog.NewTextHandler(io.Discard, nil))
	sh, err := sharing.New(f.db, f.blobs, f.cfg, []byte(testSecret), log)
	if err != nil {
		f.t.Fatal(err)
	}
	f.t.Cleanup(sh.Close)
	f.sharing = sh
	tunnels := tunnel.New(f.cfg.Tunnels, log)
	f.t.Cleanup(tunnels.Close)
	f.h = New(sh, tunnels, f.cfg, &netutil.ClientResolver{}, log, http.NotFoundHandler(), f.assets)
	f.currentSharing.Store(sh)
	f.current.Store(f.h)
}

// listenLoopback opens the listener a browser fixture serves on, and returns
// its port for loopbackHosts.
func listenLoopback(t *testing.T) (net.Listener, string) {
	t.Helper()
	l, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { l.Close() })
	return l, strconv.Itoa(l.Addr().(*net.TCPAddr).Port)
}

// serve answers a browser script on l until the test ends: the production
// handler on every artifact host, and control on 127.0.0.1, the app origin,
// where only the script's fixture actions live.
func (f *fixture) serve(l net.Listener, control http.HandlerFunc) {
	server := &http.Server{
		Handler: http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if host, _, _ := net.SplitHostPort(r.Host); host == "127.0.0.1" {
				control(w, r)
				return
			}
			f.current.Load().ServeHTTP(w, r)
		}),
		ReadHeaderTimeout: 10 * time.Second,
	}
	go server.Serve(l)
	f.t.Cleanup(func() { server.Close() })
}

// browserGatesEnv names the variable that turns on the tests that drive a
// real browser; web's test:browser sets it, after npm run build.
const browserGatesEnv = "REDROP_BROWSER_TESTS"

// runBrowserScript runs one web browser script (web/scripts/run.mjs NAME)
// against a served fixture, passing the argument the script reads (its base
// URL or its JSON description) and a directory for screenshots.
func runBrowserScript(t *testing.T, name, arg string, timeout time.Duration) {
	t.Helper()
	root, err := filepath.Abs("../..")
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), timeout)
	defer cancel()
	out := os.Getenv("REDROP_SCREENSHOTS")
	if out == "" {
		out = t.TempDir()
	}
	cmd := exec.CommandContext(ctx, "node", filepath.Join(root, "web/scripts/run.mjs"), name, arg, out)
	cmd.Env = append(os.Environ(), "REDROP_CONFIG="+filepath.Join(t.TempDir(), "config.json"))
	output, err := cmd.CombinedOutput()
	if err != nil {
		t.Fatalf("%s browser gates: %v\n%s", name, err, output)
	}
	t.Log(string(output))
}

// jsonArg encodes a browser script's fixture description.
func jsonArg(t *testing.T, v any) string {
	t.Helper()
	b, err := json.Marshal(v)
	if err != nil {
		t.Fatal(err)
	}
	return string(b)
}

// requireBrowserGates skips a test that needs the built share assets and a
// browser unless the environment asks for it.
func requireBrowserGates(t *testing.T) {
	t.Helper()
	if os.Getenv(browserGatesEnv) != "1" {
		t.Skip("run npm run test:browser in web after npm run build")
	}
}

// A publication is one artifact: the store's own options, the first version's
// kind and entry, and its files by path. Content types follow the upload
// rule (contenttype.For). Kind defaults to a bundle.
type publication struct {
	store.NewArtifact
	Kind  domain.Kind
	Entry string
	Files map[string]string
}

// publish creates the artifact and its first version through the store.
func (f *fixture) publish(p publication) *store.Artifact {
	f.t.Helper()
	p.UserID = testOwner
	v := f.version(p.Kind, p.Entry, p.Files)
	v.E2E = p.E2E
	id, err := f.db.Artifacts().CreateArtifact(context.Background(), &p.NewArtifact, v, 0)
	if err != nil {
		f.t.Fatal(err)
	}
	return f.artifact(id)
}

// addVersion publishes the next version of id and makes it current.
func (f *fixture) addVersion(id string, kind domain.Kind, entry string, files map[string]string) int {
	f.t.Helper()
	n, err := f.db.Artifacts().AddVersion(context.Background(), id, testOwner, f.version(kind, entry, files), 0, 0)
	if err != nil {
		f.t.Fatal(err)
	}
	return n
}

// version stores files' blobs and describes the version holding them.
func (f *fixture) version(kind domain.Kind, entry string, files map[string]string) *store.NewVersion {
	f.t.Helper()
	if kind == "" {
		kind = domain.KindBundle
	}
	v := &store.NewVersion{Kind: kind, Entry: entry}
	for name, body := range files {
		hash, size, err := f.blobs.Put(strings.NewReader(body), int64(len(body)))
		if err != nil {
			f.t.Fatal(err)
		}
		v.Files = append(v.Files, store.File{Path: name, Blob: hash, Size: size, ContentType: contenttype.For(name, []byte(body[:min(len(body), contenttype.SniffLen)]))})
	}
	return v
}

// update applies owner-style changes to id.
func (f *fixture) update(id string, u store.ArtifactUpdate) {
	f.t.Helper()
	if err := f.db.Artifacts().UpdateArtifact(context.Background(), id, u); err != nil {
		f.t.Fatal(err)
	}
}

// setCurrent makes version n of id the current one.
func (f *fixture) setCurrent(id string, n int) {
	f.t.Helper()
	if err := f.db.Artifacts().SetCurrentVersion(context.Background(), id, n); err != nil {
		f.t.Fatal(err)
	}
}

func (f *fixture) artifact(id string) *store.Artifact {
	f.t.Helper()
	a, err := f.db.Artifacts().ArtifactByID(context.Background(), id)
	if err != nil {
		f.t.Fatal(err)
	}
	return a
}

func (f *fixture) views(id string) int { return f.artifact(id).Views }

// ptr points at v, for the optional fields of store.ArtifactUpdate.
func ptr[T any](v T) *T { return &v }

// wav is a few seconds of 8 kHz mono PCM silence: deterministic, playable
// metadata for the media player.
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
