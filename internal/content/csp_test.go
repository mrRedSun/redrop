package content

import (
	"net/http"
	"net/http/httptest"
	"regexp"
	"strings"
	"testing"

	"github.com/mrRedSun/redrop/internal/content/ui"
	"github.com/mrRedSun/redrop/internal/content/ui/uitest"
	"github.com/mrRedSun/redrop/internal/store"
)

// profileFixture adds, beside reservedRouteFixture's framed page
// ("active"), a gated link, a text file page with and without feedback, and
// a bundle without an entry, which lists its folders, and an end-to-end
// encrypted bundle. It returns the handler and each artifact's slug by name.
func profileFixture(t *testing.T) (*Handler, map[string]string) {
	t.Helper()
	f := newFixture(t, uitest.Assets(t))
	text := map[string]string{"notes.txt": "plain notes"}
	slugs := map[string]string{}
	for name, p := range map[string]publication{
		"active": {Kind: "html", Entry: "index.html", Files: map[string]string{"index.html": routeTestContent}},
		"gated":  {NewArtifact: store.NewArtifact{MaxViews: 5}, Kind: "html", Entry: "index.html", Files: map[string]string{"index.html": routeTestContent}},
		"text":   {Kind: "file", Entry: "notes.txt", Files: text},
		"talk":   {NewArtifact: store.NewArtifact{Feedback: true}, Kind: "file", Entry: "notes.txt", Files: text},
		"tree":   {Files: map[string]string{"docs/guide/a.txt": "a"}},
		"sealed": {NewArtifact: store.NewArtifact{E2E: true, E2EKeyCheck: "fixture-key-check"}, Entry: "index.html", Files: map[string]string{}},
	} {
		slugs[name] = f.publish(p).Slug
	}
	return f.h, slugs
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
	h, slugs := profileFixture(t)
	const (
		app   = "https://redrop.example.com"
		apex  = "https://usercontent.example"
		embed = "frame-ancestors 'self' " + app
		tail  = "form-action 'none'; base-uri 'none'; "
	)
	host := func(name string) string { return slugs[name] + ".usercontent.example" }
	origin := func(name string) string { return "https://" + host(name) }
	asset := func(o, name string) string { return o + "/__redrop/assets/" + name }
	a, g, x, k, r, e := origin("active"), origin("gated"), origin("text"), origin("talk"), origin("tree"), origin("sealed")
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
		{"gate", host("gated"), "/", true, 200,
			"default-src 'none'; script-src " + asset(g, "gate-12345678.js") + "; style-src " + asset(g, "card-12345678.css") + "; img-src 'self'; form-action 'self'; base-uri 'none'; " + embed},
		{"file page", host("text"), "/", true, 200,
			"default-src 'none'; script-src " + fileScripts(x) + "; style-src " + asset(x, "file-12345678.css") + "; img-src 'self'; media-src 'self'; frame-src 'self'; " + tail + embed},
		{"file page with feedback", host("talk"), "/", true, 200,
			"default-src 'none'; script-src " + fileScripts(k) + "; style-src " + asset(k, "file-12345678.css") + "; img-src 'self'; media-src 'self'; frame-src 'self'; connect-src " + k + "/__redrop/feedback; " + tail + embed},
		{"plain frame", host("active"), "/", true, 200,
			"default-src 'none'; script-src " + asset(a, "frame-12345678.js") + " " + asset(a, "panel-12345678.js") + "; style-src " + asset(a, "frame-12345678.css") + "; img-src 'self'; frame-src 'self' https:; " + tail + "frame-ancestors 'none'"},
		{"encrypted frame", host("sealed"), "/", true, 200,
			"default-src 'none'; script-src " + asset(e, "encrypted-12345678.js") + " " + asset(e, "guard-12345678.js") + " " + asset(e, "panel-12345678.js") + "; style-src " + asset(e, "frame-12345678.css") + "; img-src 'self'; frame-src 'self' https:; connect-src " + e + "/__redrop/v/; worker-src " + e + "/__redrop/e2e-sw.js; " + tail + "frame-ancestors 'none'"},
		{"listing", host("tree"), "/docs/", false, 200,
			"default-src 'none'; style-src " + asset(r, "card-12345678.css") + "; img-src 'self'; " + tail + embed},
		{"code browser folder", host("tree"), "/__redrop/browse/docs/", true, 200,
			"default-src 'none'; script-src " + browseScripts(r) + "; style-src " + asset(r, "browse-12345678.css") + "; img-src 'self'; worker-src " + browseWorkers(r) + "; connect-src " + r + "/__redrop/browse/ " + r + "/__redrop/source/; " + tail + embed},
		{"code browser file", host("tree"), "/__redrop/browse/docs/guide/a.txt", true, 200,
			"default-src 'none'; script-src " + browseScripts(r) + "; style-src " + asset(r, "browse-12345678.css") + "; img-src 'self'; worker-src " + browseWorkers(r) + "; connect-src " + r + "/__redrop/browse/ " + r + "/__redrop/source/; " + tail + embed},
		{"code browser with feedback", host("talk"), "/__redrop/browse/notes.txt", true, 200,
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

// The key intake page on the app origin, and its helper on an artifact's.
func TestIntakePolicies(t *testing.T) {
	cfg, assets := testConfig(t.TempDir()), uitest.Assets(t)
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
			(&ArtifactHandler{cfg: cfg, pages: i.pages}).e2eIntakeHelper(w, r, slug)
		} else {
			i.Page(w, r)
		}
		if got := w.Header().Get("Content-Security-Policy"); got != want {
			t.Fatalf("%s policy\n got %s\nwant %s", name, got, want)
		}
		assertPageMatchesPolicy(t, w.Body.String(), want)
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
		// A JSON data island is a data block: it never runs, and the policy
		// has no say over it. It may not name a source.
		if src == nil && strings.HasPrefix(tag, `<script type="application/json" `) {
			continue
		}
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

// A review page's policy: the review entry's exact files, lazy chunk
// included, the fonts its stylesheet names, its workers, the two members
// and, on the current round's page only, the two endpoints; no frame or
// form, never framed.
func TestReviewPolicy(t *testing.T) {
	o := "https://" + strings.Repeat("r", 26) + ".usercontent.example"
	e := uitest.Entry(t, ui.ReviewEntry)
	head := "default-src 'none'; script-src " + uitest.Sources(o, e.Scripts) + "; style-src " + uitest.Sources(o, e.Styles) +
		"; font-src " + o + "/__redrop/assets/sans-12345678.woff2" +
		"; img-src " + o + "/__redrop/apple-touch-icon.png " + o + "/__redrop/favicon.ico " + o + "/__redrop/favicon.svg" +
		"; worker-src " + uitest.Sources(o, e.Workers) + "; connect-src " + o + "/change.diff " + o + "/guide.json"
	const tail = "; form-action 'none'; base-uri 'none'; frame-ancestors 'none'"
	for writable, want := range map[bool]string{
		true:  head + " " + o + "/__redrop/review/events " + o + "/__redrop/review/state" + tail,
		false: head + tail,
	} {
		got := reviewPolicy(o, e, writable)
		if got != want {
			t.Fatalf("writable %v policy\n got %s\nwant %s", writable, got, want)
		}
		if !strings.Contains(got, o+"/__redrop/assets/finish-12345678.js") {
			t.Fatal("the lazy chunk is not listed")
		}
	}
	// The page renders exactly the tags the policy allows.
	h := newFixture(t, uitest.Assets(t)).h
	w := httptest.NewRecorder()
	h.pages.review(w, o, reviewPageData{Title: "Review guide", Version: 1, CurrentVersion: 1, Current: true})
	assertPageMatchesPolicy(t, w.Body.String(), w.Header().Get("Content-Security-Policy"))
}
