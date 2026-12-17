package app

import (
	"log/slog"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/mrRedSun/redrop/internal/config"
	"github.com/mrRedSun/redrop/internal/content/ui/uitest"
	"github.com/mrRedSun/redrop/internal/headers"
)

// hostApp builds the whole server for the given scheme without listening.
func hostApp(t *testing.T, scheme string) http.Handler {
	t.Helper()
	t.Setenv("REDROP_DATA_DIR", t.TempDir())
	t.Setenv("REDROP_PUBLIC_URL", scheme+"://app.test")
	t.Setenv("REDROP_CONTENT_URL", scheme+"://content.test")
	cfg, err := config.Load()
	if err != nil {
		t.Fatal(err)
	}
	a, err := New(cfg, slog.New(slog.DiscardHandler), Options{ShareAssets: uitest.FS()})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { a.Close() })
	return a.Handler()
}

// Every Host header form reaches the transport its class names, with that
// origin's security headers: one classifier decides for the router, the
// content handler and its logs.
func TestHostMatrix(t *testing.T) {
	const (
		app      = "app"      // the API and dashboard
		apex     = "apex"     // the content apex
		artifact = "artifact" // an artifact host's own route
		miss     = "miss"     // the content transport's uniform miss
	)
	for _, scheme := range []string{"http", "https"} {
		t.Run(scheme, func(t *testing.T) {
			h := hostApp(t, scheme)
			for _, tc := range []struct {
				host string
				want string
			}{
				{"app.test", app},
				{"APP.TEST:8080", app},
				{"app.test.", app},
				{"127.0.0.1", app},
				{"[::1]:80", app},
				{"evilcontent.test", app},
				{"content.test.evil", app},
				{"content.test", apex},
				{"CONTENT.TEST", apex},
				{"content.test:8443", apex},
				{"content.test.", apex},
				{"amber-otter-quilt-river.content.test", artifact},
				{"AMBER-OTTER-QUILT-RIVER.Content.Test:443", artifact},
				{"amber-otter-quilt-river.content.test.", artifact},
				{"a.amber-otter-quilt-river.content.test", miss},
				{"a.b.content.test", miss},
				{".content.test", miss},
				{"not_a_slug.content.test", miss},
			} {
				// robots.txt exists on every origin: the app's, the apex's and
				// each artifact host's. A miss is the content 404.
				req := httptest.NewRequest(http.MethodGet, "/robots.txt", nil)
				req.Host = tc.host
				rec := httptest.NewRecorder()
				h.ServeHTTP(rec, req)
				hd := rec.Header()
				wantStatus := http.StatusOK
				if tc.want == miss {
					wantStatus = http.StatusNotFound
				}
				if rec.Code != wantStatus {
					t.Errorf("%s: status %d, want %d", tc.host, rec.Code, wantStatus)
				}
				if tc.want == app {
					if hd.Get(headers.FrameOptions) != "DENY" || hd.Get(headers.ReferrerPolicy) != headers.ReferrerApp || hd.Get(headers.RobotsTag) != headers.RobotsApp {
						t.Errorf("%s: not answered by the app origin: %v", tc.host, hd)
					}
				} else {
					if hd.Get(headers.RobotsTag) != headers.RobotsContent || hd.Get(headers.ReferrerPolicy) != headers.ReferrerContent ||
						hd.Get(headers.CacheControl) != headers.CacheContent || hd.Get(headers.CrossOriginResourcePolicy) != "same-site" || hd.Get(headers.FrameOptions) != "" {
						t.Errorf("%s: not answered by the content transport: %v", tc.host, hd)
					}
				}
				if hd.Get(headers.ContentTypeOptions) != headers.NoSniff || hd.Get(headers.PermissionsPolicy) != headers.DenyDevices {
					t.Errorf("%s: baseline headers missing: %v", tc.host, hd)
				}
				// "/" tells the apex (its landing page) from an artifact host
				// (an unknown slug: the uniform miss).
				if tc.want == apex || tc.want == artifact {
					root := httptest.NewRequest(http.MethodGet, "/", nil)
					root.Host = tc.host
					rr := httptest.NewRecorder()
					h.ServeHTTP(rr, root)
					if want := map[string]int{apex: http.StatusOK, artifact: http.StatusNotFound}[tc.want]; rr.Code != want {
						t.Errorf("%s /: status %d, want %d (%s)", tc.host, rr.Code, want, tc.want)
					}
				}
				if got, want := hd.Get(headers.StrictTransportSecurity), map[string]string{"http": "", "https": headers.HSTS}[scheme]; got != want {
					t.Errorf("%s: HSTS %q, want %q", tc.host, got, want)
				}
			}
		})
	}
}
