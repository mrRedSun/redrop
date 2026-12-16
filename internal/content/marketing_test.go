package content

import (
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/mrRedSun/redrop/internal/config"
	"github.com/mrRedSun/redrop/internal/content/ui"
	"github.com/mrRedSun/redrop/internal/content/ui/uitest"
)

const (
	noindexMeta      = `<meta name="robots" content="noindex,nofollow">`
	robotsDisallow   = "User-agent: *\nDisallow: /\n"
	robotsMarketing  = "User-agent: *\nAllow: /$\nAllow: /__redrop/assets/\nAllow: /favicon.ico\nAllow: /favicon.svg\nDisallow: /\n"
	contentRobotsTag = "noindex, nofollow, noarchive, nosnippet, noimageindex"
)

func marketingOn(cfg *config.Config) { cfg.MarketingPage = true }

// The marketing page's policy: the marketing entry's exact files, the fonts
// its stylesheet names, the three root icons, nothing to connect to, no
// form, never framed.
func TestMarketingPolicy(t *testing.T) {
	const o = "https://usercontent.example"
	e := uitest.Entry(t, ui.MarketingEntry)
	want := "default-src 'none'" +
		"; script-src " + o + "/__redrop/assets/marketing-12345678.js " + o + "/__redrop/assets/theme-12345678.js" +
		"; style-src " + o + "/__redrop/assets/marketing-12345678.css" +
		"; font-src " + o + "/__redrop/assets/sans-12345678.woff2" +
		"; img-src " + o + "/apple-touch-icon.png " + o + "/favicon.ico " + o + "/favicon.svg" +
		"; form-action 'none'; base-uri 'none'; frame-ancestors 'none'"
	if got := marketingPolicy(o, e); got != want {
		t.Fatalf("policy\n got %s\nwant %s", got, want)
	}
	for _, forbidden := range []string{"'self'", "connect-src", "frame-src", "worker-src", "https:;", "*"} {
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
				`<meta name="twitter:card" content="summary">`,
				`href="https://redrop.example.com/report"`,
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
