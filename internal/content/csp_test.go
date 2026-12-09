package content

import (
	"net/http"
	"net/http/httptest"
	"regexp"
	"strings"
	"testing"

	"github.com/mrRedSun/redrop/internal/content/ui"
	"github.com/mrRedSun/redrop/internal/store"
)

// profileFixture adds, beside reservedRouteFixture's framed page
// ("active"), a gated link, a text file page with and without feedback, and
// a bundle without an entry, which lists its folders, and an end-to-end
// encrypted bundle.
func profileFixture(t *testing.T) *Handler {
	t.Helper()
	h, db, _ := reservedRouteFixture(t)
	var blob string
	var size int64
	if err := db.DB.QueryRow(`SELECT blob, size FROM files WHERE artifact_id = 'active'`).Scan(&blob, &size); err != nil {
		t.Fatal(err)
	}
	add := func(id, slug, kind, path, contentType, extra string) {
		mustExec(t, db, `INSERT INTO artifacts (id, slug, user_id, current_version, created_at, updated_at, last_version) VALUES (?, ?, 'owner', 1, 1, 1, 1)`, id, slug)
		mustExec(t, db, `INSERT INTO versions (artifact_id, number, kind, size, files, entry, created_at) VALUES (?, 1, ?, ?, 1, ?, 1)`, id, kind, size, map[bool]string{true: path, false: ""}[kind == "file"])
		mustExec(t, db, `INSERT INTO files (artifact_id, version, path, blob, size, content_type) VALUES (?, 1, ?, ?, ?, ?)`, id, path, blob, size, contentType)
		if extra != "" {
			mustExec(t, db, `UPDATE artifacts SET `+extra+` WHERE id = ?`, id)
		}
	}
	add("gated", strings.Repeat("g", 26), "html", "index.html", "text/html", "max_views = 5")
	add("text", strings.Repeat("t", 26), "file", "notes.txt", "text/plain; charset=utf-8", "")
	add("talk", strings.Repeat("k", 26), "file", "notes.txt", "text/plain; charset=utf-8", "feedback = 1")
	add("tree", strings.Repeat("r", 26), "bundle", "docs/guide/a.txt", "text/plain; charset=utf-8", "")
	add("sealed", strings.Repeat("e", 26), "bundle", "index.html", "application/octet-stream", "e2e = 1, e2e_key_check = 'fixture-key-check'")
	mustExec(t, db, `UPDATE versions SET e2e = 1 WHERE artifact_id = 'sealed'`)
	return h
}

func mustExec(t *testing.T, db *store.Store, query string, args ...any) {
	t.Helper()
	if _, err := db.DB.Exec(query, args...); err != nil {
		t.Fatal(err)
	}
}

// page requests target on host as a browser would: a top-level navigation,
// or a request without Fetch Metadata when document is false.
func page(h http.Handler, host, target string, document bool) *httptest.ResponseRecorder {
	r := httptest.NewRequest("GET", "https://"+host+target, nil)
	r.RemoteAddr = "192.0.2.1:12345"
	if document {
		r.Header.Set("Sec-Fetch-Dest", "document")
		r.Header.Set("Sec-Fetch-Mode", "navigate")
		r.Header.Set("Sec-Fetch-Site", "none")
	}
	w := httptest.NewRecorder()
	h.ServeHTTP(w, r)
	return w
}

// Every page kind's exact policy, from default-src 'none', on the unit
// fixture build (uitest). The browser gate checks the same profiles against
// the real build.
func TestPageProfiles(t *testing.T) {
	h := profileFixture(t)
	const (
		app   = "https://redrop.example.com"
		apex  = "https://usercontent.example"
		embed = "frame-ancestors 'self' " + app
		tail  = "form-action 'none'; base-uri 'none'; "
	)
	origin := func(c byte) string { return "https://" + strings.Repeat(string(c), 26) + ".usercontent.example" }
	asset := func(o, name string) string { return o + "/__redrop/assets/" + name }
	a, g, x, k, r, e := origin('a'), origin('g'), origin('t'), origin('k'), origin('r'), origin('e')
	fileScripts := func(o string) string {
		return asset(o, "file-12345678.js") + " " + asset(o, "media-12345678.js") + " " + asset(o, "panel-12345678.js")
	}
	browseScripts := func(o string) string {
		return asset(o, "browse-12345678.js") + " " + asset(o, "panel-12345678.js") + " " + asset(o, "render-12345678.js")
	}
	browseWorkers := func(o string) string {
		return asset(o, "highlight-worker-12345678.js") + " " + asset(o, "markdown-worker-12345678.js") + " " + asset(o, "policy-12345678.js")
	}
	for _, tc := range []struct {
		name, host, target string
		document           bool
		status             int
		want               string
	}{
		{"apex", "usercontent.example", "/", false, 200,
			"default-src 'none'; script-src " + asset(apex, "page-12345678.js") + "; style-src " + asset(apex, "card-12345678.css") + "; img-src 'self'; " + tail + embed},
		{"apex miss", "usercontent.example", "/__redrop/missing", false, 404,
			"default-src 'none'; style-src " + asset(apex, "card-12345678.css") + "; img-src 'self'; " + tail + embed},
		// Misses name no host: one artifact-host source with the exact path.
		{"artifact host miss", "zzzzzzzzzzzzzzzzzzzzzzzzzz.usercontent.example", "/", true, 404,
			"default-src 'none'; style-src " + asset("https://*.usercontent.example", "card-12345678.css") + "; img-src 'self'; " + tail + embed},
		{"miss on a malformed host", "a.not-a-slug.usercontent.example", "/", true, 404,
			"default-src 'none'; style-src " + asset("https://*.usercontent.example", "card-12345678.css") + "; img-src 'self'; " + tail + embed},
		{"gate", strings.Repeat("g", 26) + ".usercontent.example", "/", true, 200,
			"default-src 'none'; script-src " + asset(g, "gate-12345678.js") + "; style-src " + asset(g, "card-12345678.css") + "; img-src 'self'; form-action 'self'; base-uri 'none'; " + embed},
		{"file page", strings.Repeat("t", 26) + ".usercontent.example", "/", true, 200,
			"default-src 'none'; script-src " + fileScripts(x) + "; style-src " + asset(x, "file-12345678.css") + "; img-src 'self'; media-src 'self'; frame-src 'self'; " + tail + embed},
		{"file page with feedback", strings.Repeat("k", 26) + ".usercontent.example", "/", true, 200,
			"default-src 'none'; script-src " + fileScripts(k) + "; style-src " + asset(k, "file-12345678.css") + "; img-src 'self'; media-src 'self'; frame-src 'self'; connect-src " + k + "/__redrop/feedback; " + tail + embed},
		{"plain frame", strings.Repeat("a", 26) + ".usercontent.example", "/", true, 200,
			"default-src 'none'; script-src " + asset(a, "frame-12345678.js") + " " + asset(a, "panel-12345678.js") + "; style-src " + asset(a, "frame-12345678.css") + "; img-src 'self'; frame-src 'self' https:; " + tail + "frame-ancestors 'none'"},
		{"encrypted frame", strings.Repeat("e", 26) + ".usercontent.example", "/", true, 200,
			"default-src 'none'; script-src " + asset(e, "encrypted-12345678.js") + " " + asset(e, "panel-12345678.js") + "; style-src " + asset(e, "frame-12345678.css") + "; img-src 'self'; frame-src 'self' https:; connect-src " + e + "/__redrop/v/; worker-src " + e + "/__redrop/e2e-sw.js; " + tail + "frame-ancestors 'none'"},
		{"listing", strings.Repeat("r", 26) + ".usercontent.example", "/docs/", false, 200,
			"default-src 'none'; style-src " + asset(r, "card-12345678.css") + "; img-src 'self'; " + tail + embed},
		{"code browser folder", strings.Repeat("r", 26) + ".usercontent.example", "/__redrop/browse/docs/", true, 200,
			"default-src 'none'; script-src " + browseScripts(r) + "; style-src " + asset(r, "browse-12345678.css") + "; img-src 'self'; worker-src " + browseWorkers(r) + "; connect-src " + r + "/__redrop/browse/ " + r + "/__redrop/source/; " + tail + embed},
		{"code browser file", strings.Repeat("r", 26) + ".usercontent.example", "/__redrop/browse/docs/guide/a.txt", true, 200,
			"default-src 'none'; script-src " + browseScripts(r) + "; style-src " + asset(r, "browse-12345678.css") + "; img-src 'self'; worker-src " + browseWorkers(r) + "; connect-src " + r + "/__redrop/browse/ " + r + "/__redrop/source/; " + tail + embed},
		{"code browser with feedback", strings.Repeat("k", 26) + ".usercontent.example", "/__redrop/browse/notes.txt", true, 200,
			"default-src 'none'; script-src " + browseScripts(k) + "; style-src " + asset(k, "browse-12345678.css") + "; img-src 'self'; worker-src " + browseWorkers(k) + "; connect-src " + k + "/__redrop/browse/ " + k + "/__redrop/source/ " + k + "/__redrop/feedback; " + tail + embed},
	} {
		t.Run(tc.name, func(t *testing.T) {
			w := page(h, tc.host, tc.target, tc.document)
			if w.Code != tc.status {
				t.Fatalf("status %d, want %d", w.Code, tc.status)
			}
			if got := w.Header().Get("Content-Security-Policy"); got != tc.want {
				t.Fatalf("policy\n got %s\nwant %s", got, tc.want)
			}
			assertPageMatchesPolicy(t, w.Body.String(), tc.want)
		})
	}
}

var (
	stylesheetTag = regexp.MustCompile(`<link rel="stylesheet" href="([^"]+)">`)
	scriptTag     = regexp.MustCompile(`<script[^>]*>`)
)

// assertPageMatchesPolicy checks a page against its policy: it links exactly
// the stylesheets style-src lists, has no inline style or script, no nonce,
// and every script tag it has loads a listed URL.
func assertPageMatchesPolicy(t *testing.T, body, csp string) {
	t.Helper()
	sources := map[string]string{}
	for _, directive := range strings.Split(csp, "; ") {
		name, list, _ := strings.Cut(directive, " ")
		sources[name] = " " + list + " "
	}
	var linked []string
	for _, m := range stylesheetTag.FindAllStringSubmatch(body, -1) {
		linked = append(linked, m[1])
	}
	styles := strings.Fields(sources["style-src"])
	if len(linked) != len(styles) {
		t.Fatalf("page links %v, style-src lists %v", linked, styles)
	}
	for i, path := range linked {
		if !strings.HasSuffix(styles[i], path) {
			t.Fatalf("stylesheet %s is not listed in style-src %v", path, styles)
		}
	}
	for _, tag := range scriptTag.FindAllString(body, -1) {
		src := regexp.MustCompile(`src="([^"]+)"`).FindStringSubmatch(tag)
		if src == nil || !strings.Contains(sources["script-src"], src[1]+" ") {
			t.Fatalf("script %s is not an exact script-src URL", tag)
		}
	}
	for _, forbidden := range []string{"<style", " style=", "nonce"} {
		if strings.Contains(body, forbidden) {
			t.Fatalf("page has %q", forbidden)
		}
	}
	for _, forbidden := range []string{"'self' 'self'", "'unsafe-", "strict-dynamic", "'nonce-", "'sha256-", "blob:", "data:"} {
		if strings.Contains(csp, forbidden) {
			t.Fatalf("policy has %q", forbidden)
		}
	}
	// The one wildcard allowed is a host wildcard on the content domain,
	// with an exact path, for a neutral page's stylesheet.
	if strings.Count(csp, "*") != strings.Count(csp, "://*.usercontent.example/__redrop/assets/card-") {
		t.Fatalf("policy has a wildcard: %s", csp)
	}
	if strings.Contains(sources["script-src"]+sources["style-src"], "'self'") {
		t.Fatal("scripts or styles allowed by 'self'")
	}
}

// The policy builder drops a directive without sources.
func TestPolicyBuilder(t *testing.T) {
	if got := newCSP().add("script-src").add("style-src", "x").String(); got != "default-src 'none'; style-src x" {
		t.Fatal(got)
	}
}

// The encrypted code browser's policy: its entry's exact files, its workers,
// the version space and nothing else; never framed.
func TestEncryptedBrowsePolicy(t *testing.T) {
	o := "https://" + strings.Repeat("e", 26) + ".usercontent.example"
	e := ui.Entry{
		Scripts: []string{"/__redrop/assets/encrypted-browse-12345678.js", "/__redrop/assets/guard-12345678.js"},
		Styles:  []string{"/__redrop/assets/encrypted-browse-12345678.css"},
		Workers: []string{"/__redrop/assets/highlight-worker-12345678.js"},
	}
	want := "default-src 'none'; script-src " + o + "/__redrop/assets/encrypted-browse-12345678.js " + o + "/__redrop/assets/guard-12345678.js; style-src " + o +
		"/__redrop/assets/encrypted-browse-12345678.css; img-src 'self'; worker-src " + o + "/__redrop/assets/highlight-worker-12345678.js; connect-src " + o +
		"/__redrop/v/; form-action 'none'; base-uri 'none'; frame-ancestors 'none'"
	if got := encryptedBrowsePolicy(o, e); got != want {
		t.Fatalf("policy\n got %s\nwant %s", got, want)
	}
}
