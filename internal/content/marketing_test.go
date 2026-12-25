package content

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"regexp"
	"strings"
	"testing"
	"time"

	"github.com/mrRedSun/redrop/internal/config"
	"github.com/mrRedSun/redrop/internal/content/marketing"
	"github.com/mrRedSun/redrop/internal/content/ui"
	"github.com/mrRedSun/redrop/internal/content/ui/uitest"
)

const (
	noindexMeta      = `<meta name="robots" content="noindex,nofollow">`
	robotsDisallow   = "User-agent: *\nDisallow: /\n"
	robotsMarketing  = "User-agent: *\nAllow: /$\nAllow: /examples$\nAllow: /__redrop/assets/\nAllow: /__redrop/marketing/\nAllow: /favicon.ico\nAllow: /favicon.svg\nDisallow: /\n"
	contentRobotsTag = "noindex, nofollow, noarchive, nosnippet, noimageindex"
)

func marketingOn(cfg *config.Config) { cfg.MarketingPage = true }

// The marketing page's policy: the marketing entry's exact files, its lazy
// islands chunk included, the fonts its stylesheet names, the three root
// icons, nothing to connect to, no worker, no form, never framed.
func TestMarketingPolicy(t *testing.T) {
	const o = "https://usercontent.example"
	e := uitest.Entry(t, ui.MarketingEntry)
	want := "default-src 'none'" +
		"; script-src " + o + "/__redrop/assets/islands-12345678.js " + o + "/__redrop/assets/marketing-12345678.js " + o + "/__redrop/assets/theme-12345678.js" +
		"; style-src " + o + "/__redrop/assets/marketing-12345678.css" +
		"; font-src " + o + "/__redrop/assets/sans-12345678.woff2" +
		"; img-src " + o + "/apple-touch-icon.png " + o + "/favicon.ico " + o + "/favicon.svg" +
		"; form-action 'none'; base-uri 'none'; frame-ancestors 'none'"
	if got := marketingPolicy(o, e); got != want {
		t.Fatalf("policy\n got %s\nwant %s", got, want)
	}
	for _, forbidden := range []string{"'self'", "connect-src", "frame-src", "worker-src", "'unsafe-inline'", "https:;", "*"} {
		if strings.Contains(want, forbidden) {
			t.Fatalf("policy has %q", forbidden)
		}
	}
}

// With the flag on, the bare apex serves the marketing page under its own
// policy and robots rules; without it, the neutral page. Either way artifact
// hosts keep their robots.txt, the robots meta and X-Robots-Tag.
func TestApexMarketingFlag(t *testing.T) {
	const apex = "usercontent.example"
	for _, on := range []bool{false, true} {
		var modify []func(*config.Config)
		if on {
			modify = append(modify, marketingOn)
		}
		f := newFixture(t, uitest.Assets(t), modify...)
		slug := f.publish(publication{Kind: "html", Entry: "index.html", Files: map[string]string{"index.html": routeTestContent}}).Slug
		artifact := slug + "." + apex

		w := page(f.h, apex, "/", true)
		body, csp := w.Body.String(), w.Header().Get("Content-Security-Policy")
		if w.Code != 200 {
			t.Fatalf("on=%v: apex status %d", on, w.Code)
		}
		assertPageMatchesPolicy(t, body, csp)
		if on {
			if csp != marketingPolicy("https://"+apex, f.h.pages.assets.Entry(ui.MarketingEntry)) {
				t.Fatalf("marketing policy %s", csp)
			}
			if strings.Contains(body, noindexMeta) || strings.Contains(body, `name="robots"`) || w.Header().Get("X-Robots-Tag") != "" {
				t.Fatalf("marketing page is not indexable: X-Robots-Tag %q", w.Header().Get("X-Robots-Tag"))
			}
			for _, tag := range []string{
				`<meta name="description" content="`,
				`<link rel="canonical" href="https://usercontent.example/">`,
				`<meta property="og:title" content="`, `<meta property="og:description" content="`,
				`<meta property="og:type" content="website">`, `<meta property="og:url" content="https://usercontent.example/">`,
				`<meta name="twitter:card" content="summary_large_image">`,
				`<meta property="og:image" content="https://usercontent.example` + marketing.OG().Path + `">`,
				`<meta property="og:image:width" content="1200">`, `<meta property="og:image:height" content="630">`,
				// The real info panel for the first fixture artifact.
				`id="rd-info"`, `id="rd-fb"`, "2 of 5 views left", "Password-protected", `href="#mk-v2"`,
				// The link bar names the version and expiry the panel shows.
				"Shared link · v3 · expires in 6 days",
				// The fallbacks the islands mount over.
				`id="mk-review" data-mk-island="review"`, "Encode once at startup",
				`id="mk-dashboard" data-mk-island="dashboard"`, "Checkout redesign on localhost:5173", "tunnel, online", "3 / 5",
				`id="mk-history" data-mk-island="history"`, "Adds Dec 12 to 15 and the y axis unit",
				`href="https://redrop.example.com/report"`,
				`href="/examples"`,
				"Explore live examples",
				"Browse live examples",
				"usercontent.example hosts links shared by users",
			} {
				if !strings.Contains(body, tag) {
					t.Fatalf("marketing page lacks %s", tag)
				}
			}
		} else {
			if csp != neutralPolicy("https://"+apex, f.h.pages.assets.Entry(ui.PageEntry), f.h.pages.embedders) {
				t.Fatalf("neutral policy %s", csp)
			}
			if !strings.Contains(body, noindexMeta) || w.Header().Get("X-Robots-Tag") != contentRobotsTag {
				t.Fatal("neutral apex page lost noindex")
			}
			if strings.Contains(body, "og:title") || strings.Contains(body, "canonical") {
				t.Fatal("neutral apex page has marketing tags")
			}
		}

		wantRobots := robotsDisallow
		if on {
			wantRobots = robotsMarketing
		}
		if w := page(f.h, apex, "/robots.txt", false); w.Code != 200 || w.Body.String() != wantRobots {
			t.Fatalf("on=%v: apex robots.txt %d %q", on, w.Code, w.Body.String())
		}
		if w := page(f.h, artifact, "/robots.txt", false); w.Code != 200 || w.Body.String() != robotsDisallow {
			t.Fatalf("on=%v: artifact robots.txt %d %q", on, w.Code, w.Body.String())
		}
		if w := page(f.h, artifact, "/", true); w.Code != 200 || !strings.Contains(w.Body.String(), noindexMeta) || w.Header().Get("X-Robots-Tag") != contentRobotsTag {
			t.Fatalf("on=%v: artifact page %d, X-Robots-Tag %q", on, w.Code, w.Header().Get("X-Robots-Tag"))
		}
		if w := page(f.h, apex, "/__redrop/missing", false); w.Code != 404 || !strings.Contains(w.Body.String(), noindexMeta) {
			t.Fatalf("on=%v: apex miss %d", on, w.Code)
		}
	}
}

// The flag changes only "/" and "/robots.txt" on the apex: installers,
// security.txt, icons and share assets answer the same either way.
func TestMarketingFlagKeepsApexRoutes(t *testing.T) {
	off := newFixture(t, uitest.Assets(t)).h
	on := newFixture(t, uitest.Assets(t), marketingOn).h
	asset := on.pages.assets.Entry(ui.MarketingEntry).CSS[0]
	for _, target := range []string{"/install.sh", "/install.ps1", "/.well-known/security.txt", "/favicon.ico", "/favicon.svg", "/apple-touch-icon.png", asset, "/__redrop/favicon.svg"} {
		a, b := httptest.NewRecorder(), httptest.NewRecorder()
		off.ServeHTTP(a, httptest.NewRequest("GET", "https://usercontent.example"+target, nil))
		on.ServeHTTP(b, httptest.NewRequest("GET", "https://usercontent.example"+target, nil))
		if (target == "/favicon.ico" || target == "/favicon.svg") && b.Code != 200 {
			t.Errorf("%s: %d, want 200: the marketing robots.txt allows it", target, b.Code)
		}
		if a.Code != b.Code || a.Body.String() != b.Body.String() || a.Header().Get("Content-Type") != b.Header().Get("Content-Type") || a.Header().Get("X-Robots-Tag") != b.Header().Get("X-Robots-Tag") {
			t.Errorf("%s: off %d %q, on %d %q", target, a.Code, a.Header().Get("Content-Type"), b.Code, b.Header().Get("Content-Type"))
		}
	}
}

// The data islands are JSON html/template wrote into script data blocks:
// they decode to the fixtures byte for byte, and no fixture text can close
// the element or start markup.
func TestMarketingDataIslands(t *testing.T) {
	f := newFixture(t, uitest.Assets(t), marketingOn)
	body := page(f.h, "usercontent.example", "/", true).Body.String()
	island := func(id string) string {
		m := regexp.MustCompile(`<script type="application/json" id="` + id + `">([^<]*)</script>`).FindStringSubmatch(body)
		if m == nil {
			t.Fatalf("no data island %s, or it holds '<'", id)
		}
		return m[1]
	}
	fx := marketing.Load()
	var review struct {
		Guide, Diff string
		Replies     json.RawMessage
	}
	if err := json.Unmarshal([]byte(island("mk-review-data")), &review); err != nil {
		t.Fatal(err)
	}
	if review.Guide != fx.Guide || review.Diff != fx.Diff || !json.Valid(review.Replies) {
		t.Fatal("the review island is not the fixture")
	}
	var board marketing.Dashboard
	if err := json.Unmarshal([]byte(island("mk-dashboard-data")), &board); err != nil {
		t.Fatal(err)
	}
	if len(board.Artifacts) != len(fx.Dashboard.Artifacts) || !board.Now.Equal(fx.Dashboard.Now) {
		t.Fatal("the dashboard island is not the fixture")
	}
	if n := strings.Count(body, "<script"); n != 3 {
		t.Fatalf("want the entry and two data islands, got %d scripts", n)
	}
}

// The link preview image: on the apex with the page on, at its exact hashed
// path, cacheable forever and embeddable cross-origin. Anything else under
// the prefix, and the image itself with the page off, is the uniform miss.
func TestMarketingImage(t *testing.T) {
	img := marketing.OG()
	if !regexp.MustCompile(`^/__redrop/marketing/og-[0-9a-f]{8}\.png$`).MatchString(img.Path) || img.Width != 1200 || img.Height != 630 {
		t.Fatalf("og image %s %dx%d", img.Path, img.Width, img.Height)
	}
	on := newFixture(t, uitest.Assets(t), marketingOn).h
	off := newFixture(t, uitest.Assets(t)).h
	serve := func(h http.Handler, method, host, target string, header map[string]string) *httptest.ResponseRecorder {
		r := httptest.NewRequest(method, "https://"+host+target, nil)
		for k, v := range header {
			r.Header.Set(k, v)
		}
		w := httptest.NewRecorder()
		h.ServeHTTP(w, r)
		return w
	}
	w := serve(on, "GET", "usercontent.example", img.Path, nil)
	h := w.Header()
	if w.Code != 200 || h.Get("Content-Type") != "image/png" || w.Body.Len() != len(img.Body) ||
		h.Get("Cross-Origin-Resource-Policy") != "cross-origin" || h.Get("Cache-Control") != "public, max-age=31536000, immutable" ||
		h.Get("X-Content-Type-Options") != "nosniff" || h.Get("ETag") != img.ETag {
		t.Fatalf("og image: %d %v", w.Code, h)
	}
	if w := serve(on, "HEAD", "usercontent.example", img.Path, nil); w.Code != 200 || w.Body.Len() != 0 {
		t.Fatalf("HEAD: %d, %d bytes", w.Code, w.Body.Len())
	}
	if w := serve(on, "GET", "usercontent.example", img.Path, map[string]string{"If-None-Match": img.ETag}); w.Code != http.StatusNotModified {
		t.Fatalf("revalidation: %d", w.Code)
	}
	miss := serve(off, "GET", "usercontent.example", "/__redrop/missing", nil)
	for _, c := range []struct {
		h              http.Handler
		method, target string
	}{
		{off, "GET", img.Path},
		{on, "POST", img.Path},
		{on, "GET", img.Path + "?v=1"},
		{on, "GET", "/__redrop/marketing/og-00000000.png"},
		{on, "GET", "/__redrop/marketing/"},
	} {
		w := serve(c.h, c.method, "usercontent.example", c.target, nil)
		if w.Code != http.StatusNotFound || w.Body.String() != miss.Body.String() {
			t.Errorf("%s %s: %d, want the uniform miss", c.method, c.target, w.Code)
		}
	}
	// An artifact host never serves it.
	fx := newFixture(t, uitest.Assets(t), marketingOn)
	slug := fx.publish(publication{Kind: "html", Entry: "index.html", Files: map[string]string{"index.html": routeTestContent}}).Slug
	if w := serve(fx.h, "GET", slug+".usercontent.example", img.Path, nil); w.Header().Get("Content-Type") == "image/png" {
		t.Fatalf("an artifact host serves the marketing image: %d", w.Code)
	}
}

// The fallback table words times as the dashboard does.
func TestRelativeTo(t *testing.T) {
	now := time.Date(2026, 12, 16, 12, 0, 0, 0, time.UTC)
	for _, c := range []struct {
		at   time.Time
		want string
	}{
		{now.Add(6 * 24 * time.Hour), "in 6 days"},
		{now.Add(2 * time.Hour), "in 2 hours"},
		{now.Add(-4*24*time.Hour - 3*time.Hour), "4 days ago"},
		{now.Add(30 * 24 * time.Hour), "in 1 month"},
		{now.Add(20 * time.Second), "now"},
	} {
		if got := relativeTo(c.at, now); got != c.want {
			t.Errorf("relativeTo(%v) = %q, want %q", c.at.Sub(now), got, c.want)
		}
	}
}

func TestExamplesPage(t *testing.T) {
	const apex = "usercontent.example"

	// Off by default: /examples and /examples/ return the uniform 404 with noindex.
	t.Run("flag off returns 404", func(t *testing.T) {
		f := newFixture(t, uitest.Assets(t))
		miss := page(f.h, apex, "/__redrop/missing", false)
		for _, path := range []string{"/examples", "/examples/"} {
			w := page(f.h, apex, path, true)
			if w.Code != http.StatusNotFound || w.Body.String() != miss.Body.String() || !strings.Contains(w.Body.String(), noindexMeta) || w.Header().Get("X-Robots-Tag") != contentRobotsTag {
				t.Fatalf("%s: status=%d X-Robots-Tag=%q, want uniform 404", path, w.Code, w.Header().Get("X-Robots-Tag"))
			}
		}
	})

	// On without configured links: indexable, strict marketing CSP, zero data
	// islands, graceful fallbacks, and clean 301 from /examples/.
	t.Run("flag on unconfigured", func(t *testing.T) {
		f := newFixture(t, uitest.Assets(t), marketingOn)
		redir := page(f.h, apex, "/examples/", true)
		if redir.Code != http.StatusMovedPermanently || redir.Header().Get("Location") != "/examples" {
			t.Fatalf("/examples/: status=%d location=%q, want 301 -> /examples", redir.Code, redir.Header().Get("Location"))
		}
		postRec := httptest.NewRecorder()
		f.h.ServeHTTP(postRec, httptest.NewRequest(http.MethodPost, "https://"+apex+"/examples", nil))
		if postRec.Code != http.StatusMethodNotAllowed {
			t.Fatalf("POST /examples: status=%d, want 405", postRec.Code)
		}

		w := page(f.h, apex, "/examples", true)
		body, csp := w.Body.String(), w.Header().Get("Content-Security-Policy")
		if w.Code != http.StatusOK {
			t.Fatalf("/examples status %d", w.Code)
		}
		assertPageMatchesPolicy(t, body, csp)
		if csp != marketingPolicy("https://"+apex, f.h.pages.assets.Entry(ui.MarketingEntry)) {
			t.Fatalf("examples CSP mismatch: %s", csp)
		}
		if strings.Contains(body, noindexMeta) || strings.Contains(body, `name="robots"`) || w.Header().Get("X-Robots-Tag") != "" {
			t.Fatalf("/examples is not indexable: X-Robots-Tag=%q", w.Header().Get("X-Robots-Tag"))
		}
		if strings.Contains(body, "data-mk-island") || strings.Contains(body, `type="application/json"`) {
			t.Fatal("/examples must not declare data islands so the lazy React chunk stays unfetched")
		}
		if strings.Contains(body, `href=""`) {
			t.Fatal("/examples contains an empty href")
		}
		if strings.Contains(body, "Copy command") {
			t.Fatal("/examples must not render duplicate Copy command buttons")
		}
		for _, want := range []string{
			`<link rel="canonical" href="https://usercontent.example/examples">`,
			`<meta property="og:url" content="https://usercontent.example/examples">`,
			`<meta property="og:image" content="https://usercontent.example` + marketing.OG().Path + `">`,
			`<a href="/examples" aria-current="page">Examples</a>`,
			`Live gallery · Never expires`,
			`data-mk-filter-group hidden>`,
			`href="/#review"`,
			`Try interactive tour`,
			`data-mk-filter="all"`,
			`data-mk-filter="pages"`,
			`data-mk-filter="files"`,
			`data-mk-filter="reviews"`,
			`data-mk-filter="security"`,
			`HTML report`,
			`End-to-end encrypted link`,
			`Live CLI tunnel`,
		} {
			if !strings.Contains(body, want) {
				t.Errorf("/examples missing %s", want)
			}
		}
	})

	// On with configured live links + passphrase.
	t.Run("flag on configured live links", func(t *testing.T) {
		const htmlLive = "https://amber-cedar-river-kite.usercontent.example/"
		const gateLive = "https://coral-finch-cedar-lamp.usercontent.example/"
		const e2eLive = "https://redrop.example.com/e/copper-pine-velvet-drum#k=AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"
		f := newFixture(t, uitest.Assets(t), marketingOn, func(cfg *config.Config) {
			cfg.MarketingExamples = map[string]config.MarketingExampleLink{
				"html-report":   {URL: htmlLive},
				"password-gate": {URL: gateLive, Passphrase: "redrop-demo"},
				"e2e-encrypted": {URL: e2eLive},
			}
		})
		w := page(f.h, apex, "/examples", true)
		body, csp := w.Body.String(), w.Header().Get("Content-Security-Policy")
		if w.Code != http.StatusOK {
			t.Fatalf("/examples status %d", w.Code)
		}
		assertPageMatchesPolicy(t, body, csp)
		for _, want := range []string{
			`href="` + htmlLive + `" target="_blank" rel="noopener noreferrer"`,
			`href="` + gateLive + `" target="_blank" rel="noopener noreferrer"`,
			`href="` + e2eLive + `" target="_blank" rel="noopener noreferrer"`,
			`Demo passphrase`,
			`<code id="mk-ex-pass-password-gate">redrop-demo</code>`,
			`Open live example`,
		} {
			if !strings.Contains(body, want) {
				t.Errorf("/examples missing configured output %s", want)
			}
		}
	})
}
