package app

import (
	"bytes"
	"context"
	"io"
	"log/slog"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"testing"
	"testing/fstest"

	"github.com/mrRedSun/redrop/internal/accounts"
	"github.com/mrRedSun/redrop/internal/client"
	"github.com/mrRedSun/redrop/internal/dashpaths"
)

// syncBuffer is a goroutine-safe log sink.
type syncBuffer struct {
	mu  sync.Mutex
	buf bytes.Buffer
}

func (b *syncBuffer) Write(p []byte) (int, error) {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.buf.Write(p)
}

func (b *syncBuffer) String() string {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.buf.String()
}

// Security review A6: one-time secrets in paths (invites, resets, setup)
// and in request bodies never reach the log, from any logger: redrop's own,
// Fuego's (which logs through the default slog logger the server installs),
// or net/http's (which the default slog logger receives too). The capture
// runs at debug level, below what the server logs in production.
func TestSecretPathsAreNeverLogged(t *testing.T) {
	var out syncBuffer
	log := slog.New(slog.NewTextHandler(&out, &slog.HandlerOptions{Level: slog.LevelDebug}))
	prev := slog.Default()
	t.Cleanup(func() { slog.SetDefault(prev) })
	dashboard := fstest.MapFS{"index.html": {Data: []byte("<!doctype html><title>redrop</title>")}}
	h := newHarnessWith(t, log, Options{Dashboard: dashboard})
	ctx := context.Background()
	setup, err := h.app.Accounts.Bootstrap(ctx)
	if err != nil {
		t.Fatal(err)
	}
	setupTok := setup[strings.LastIndex(setup, "/")+1:]
	expectStatus(t, h.raw("POST", "/api/v1/setup", "application/json", strings.NewReader(`{"token":"`+setupTok+`","username":"admin","password":"long-enough-password"}`)), 200, "setup")
	admin := h.app.Accounts.Administration()
	inv, err := admin.CreateInvite(ctx, "", accounts.InviteRequest{})
	if err != nil {
		t.Fatal(err)
	}
	adminID, err := admin.UserIDByUsername(ctx, "admin")
	if err != nil {
		t.Fatal(err)
	}
	reset, err := admin.CreateResetLink(ctx, "", adminID, false)
	if err != nil {
		t.Fatal(err)
	}
	last := func(u string) string { return u[strings.LastIndex(u, "/")+1:] }
	invite, resetTok := last(inv.URL), last(reset.URL)
	const fake = "zzzzfaketokenzzzzzzzzzzzzzzzzzzzzzzzzzzz"
	secrets := []string{invite, resetTok, fake}

	for _, tok := range secrets {
		// Dashboard paths (served by the SPA) for every prefix.
		for _, pre := range []string{dashpaths.Invite, dashpaths.Reset, dashpaths.Setup} {
			expectStatus(t, h.raw("GET", pre+tok, "", nil), 200, "dashboard "+pre)
		}
		// An end-to-end encrypted link's intake page names a slug, the
		// link's secret; one that isn't a slug is a 404, which is logged.
		h.raw("GET", "/e/"+tok, "", nil)
		// API paths: reads, then the writes that redeem them.
		h.raw("GET", "/api/v1/invites/"+tok, "", nil)
		h.raw("GET", "/api/v1/reset/"+tok, "", nil)
	}
	expectStatus(t, h.raw("POST", "/api/v1/invites/"+invite+"/accept", "application/json", strings.NewReader(`{"username":"carol","password":"carol-password-123"}`)), 200, "accept invite")
	expectStatus(t, h.raw("POST", "/api/v1/reset/"+resetTok, "application/json", strings.NewReader(`{"password":"new-admin-password-123"}`)), 200, "reset password")
	h.raw("POST", "/api/v1/invites/"+fake+"/accept", "application/json", strings.NewReader(`{"username":"dave","password":"dave-password-123"}`))
	h.raw("POST", "/api/v1/reset/"+fake, "application/json", strings.NewReader(`{"password":"whatever-password"}`))

	logged := out.String()
	for _, secret := range append(secrets, setupTok, "long-enough-password", "carol-password-123", "new-admin-password-123") {
		if strings.Contains(logged, secret) {
			t.Errorf("a secret reached the log:\n%s", logged)
			break
		}
	}
	for _, pre := range dashpaths.SecretPrefixes {
		if pre == dashpaths.Setup || pre == dashpaths.Invite || pre == dashpaths.Reset {
			continue // dashboard pages are logged only on failure
		}
		if !strings.Contains(logged, "path="+pre+"…") {
			t.Errorf("the capture missed redrop's redacted request log for %s", pre)
		}
	}
}

// A content host's server errors are logged, with the status, method,
// duration and host class only: never the slug, host, path or query. A
// failed artifact lookup (the database, not a miss) is that neutral 500 for
// every slug and spends no miss budget.
func TestContentServerErrorsAreLoggedPrivately(t *testing.T) {
	t.Setenv("REDROP_CONTENT_MISS_BURST", "2")
	var out syncBuffer
	log := slog.New(slog.NewTextHandler(&out, &slog.HandlerOptions{Level: slog.LevelDebug}))
	h := newHarnessWith(t, log, Options{})
	c := client.New(h.srv.URL, h.setupAdmin())
	a := h.share(c, "private content", client.PublishOptions{})
	u, err := url.Parse(a.URL)
	if err != nil {
		t.Fatal(err)
	}
	slug := strings.SplitN(u.Host, ".", 2)[0]
	const secretPath, secretQuery = "/private-dir/page.html", "token=sekret-query-value"
	visit := func(host string) *http.Response {
		t.Helper()
		req, _ := http.NewRequest("GET", h.srv.URL+secretPath+"?"+secretQuery, nil)
		req.Host = host
		req.Header.Set("Accept", "text/html")
		resp, err := h.srv.Client().Do(req)
		if err != nil {
			t.Fatal(err)
		}
		io.Copy(io.Discard, resp.Body)
		resp.Body.Close()
		return resp
	}
	if _, err := h.app.db.DB.Exec(`ALTER TABLE artifacts RENAME TO artifacts_unavailable`); err != nil {
		t.Fatal(err)
	}
	before := out.String()
	// More lookups than the miss burst, on the real slug and an unknown one:
	// every answer is the same 500, never the miss page or 429.
	for i := 0; i < 4; i++ {
		for _, host := range []string{u.Host, "s3eybdkc67r7zegmb7qbugpmvy.content.test"} {
			if r := visit(host); r.StatusCode != http.StatusInternalServerError {
				t.Fatalf("lookup failure on %s: status %d, want 500", host, r.StatusCode)
			}
		}
	}
	if _, err := h.app.db.DB.Exec(`ALTER TABLE artifacts_unavailable RENAME TO artifacts`); err != nil {
		t.Fatal(err)
	}
	if r := visit("s3eybdkc67r7zegmb7qbugpmvy.content.test"); r.StatusCode != http.StatusNotFound {
		t.Fatalf("a miss after the outage: status %d, want 404 (the outage spent miss budget)", r.StatusCode)
	}
	logged := strings.TrimPrefix(out.String(), before)
	if !strings.Contains(logged, `msg="content http" status=500 method=GET`) || !strings.Contains(logged, "host_class=artifact") {
		t.Fatalf("content server errors were not logged:\n%s", logged)
	}
	if !strings.Contains(logged, `msg="artifact lookup"`) {
		t.Errorf("the lookup failure was not logged:\n%s", logged)
	}
	for _, secret := range []string{slug, "s3eybdkc67r7zegmb7qbugpmvy", "content.test", "private-dir", "page.html", "sekret", "token="} {
		if strings.Contains(logged, secret) {
			t.Errorf("%q reached the log:\n%s", secret, logged)
		}
	}
}
