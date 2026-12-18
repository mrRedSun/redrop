package content

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"reflect"
	"sort"
	"strings"
	"testing"
	"time"

	"github.com/mrRedSun/redrop/internal/brand"
	"github.com/mrRedSun/redrop/internal/content/ui/uitest"
	"github.com/mrRedSun/redrop/internal/security"
	"github.com/mrRedSun/redrop/internal/sharing"
	"github.com/mrRedSun/redrop/internal/store"
	"github.com/mrRedSun/redrop/internal/webcontract"
)

const routeTestContent = "<!doctype html><p>owner preview bytes</p>"

// reservedRouteFixture exercises the real handler and services without
// opening a listening socket: one framed page per state an artifact link can
// be in, keyed by that state.
// reservedRouteFixture returns the handler, its store, one artifact per
// state, and the service, for the owner operations a test performs.
func reservedRouteFixture(t *testing.T) (*Handler, *store.Store, map[string]*store.Artifact, *sharing.Service) {
	t.Helper()
	f := newFixture(t, uitest.Assets(t))
	ctx := context.Background()
	long := time.Unix(946684800, 0) // an absolute date avoids waits and expiry-boundary assertions
	artifacts := map[string]*store.Artifact{}
	for state, na := range map[string]store.NewArtifact{
		"active": {}, "revoked": {}, "expired": {ExpiresAt: &long}, "exhausted": {MaxViews: 1},
	} {
		na.ID = state
		artifacts[state] = f.publish(publication{NewArtifact: na, Kind: "html", Entry: "index.html", Files: map[string]string{"index.html": routeTestContent}})
	}
	f.update("revoked", store.ArtifactUpdate{Revoked: ptr(true)})
	if _, err := f.db.Views().ConsumeView(ctx, "exhausted", "", ""); err != nil {
		t.Fatal(err)
	}
	for state := range artifacts {
		artifacts[state] = f.artifact(state)
	}
	return f.h, f.db, artifacts, f.sharing
}

func reservedRequest(h *Handler, a *store.Artifact, method, target, body, site string) *httptest.ResponseRecorder {
	host := "zzzzzzzzzzzzzzzzzzzzzzzzzz.usercontent.example"
	if a != nil {
		host = a.Slug + ".usercontent.example"
	}
	r := httptest.NewRequest(method, "https://"+host+target, strings.NewReader(body))
	r.RemoteAddr = "192.0.2.1:12345"
	r.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	r.Header.Set("Sec-Fetch-Site", site)
	w := httptest.NewRecorder()
	h.ServeHTTP(w, r)
	return w
}

func sameReservedResponse(t *testing.T, got, want *httptest.ResponseRecorder) {
	t.Helper()
	if got.Code != want.Code || !reflect.DeepEqual(got.Header(), want.Header()) || got.Body.String() != want.Body.String() {
		t.Errorf("response differs: status=%d want=%d; headers_equal=%t; body_equal=%t; Location=%q; body_bytes=%d want=%d",
			got.Code, want.Code, reflect.DeepEqual(got.Header(), want.Header()), got.Body.String() == want.Body.String(),
			got.Header().Get("Location"), got.Body.Len(), want.Body.Len())
	}
}

func TestReservedRoutesUnavailableUniform(t *testing.T) {
	h, _, artifacts, _ := reservedRouteFixture(t)
	// Every dynamic route, malformed version form and unknown reserved path
	// must be the ordinary miss. Static assets intentionally remain available.
	paths := []string{
		webcontract.ReservedPrefix, webcontract.ReservedPrefix + "missing", webcontract.ReservedPrefix + "preview", webcontract.ReservedPrefix + "preview?t=invalid",
		webcontract.ReservedPrefix + "open", webcontract.ReservedPrefix + "v", webcontract.ReservedPrefix + "v/", webcontract.ReservedPrefix + "v/1",
		webcontract.ReservedPrefix + "v/1/", webcontract.ReservedPrefix + "v/1/index.html", webcontract.ReservedPrefix + "v/0/",
		webcontract.ReservedPrefix + "v/01/", webcontract.ReservedPrefix + "v/nope/",
		// The retired legacy viewer and e2e assets.
		webcontract.ReservedPrefix + "viewer.js", webcontract.ReservedPrefix + "viewer.css", webcontract.ReservedPrefix + "e2e.js",
		// Code browser routes of an artifact that is not browsable here.
		webcontract.ReservedPrefix + "browse", webcontract.ReservedPrefix + "browse/", webcontract.ReservedPrefix + "browse/index.html",
		webcontract.ReservedPrefix + "browse/?redrop-format=tree", webcontract.ReservedPrefix + "source/index.html?redrop-version=1",
	}
	invariant := map[string]bool{webcontract.E2EHelperScriptPath: true}
	paths = append(paths, webcontract.E2EHelperScriptPath)
	for _, p := range brand.Paths {
		p = webcontract.ReservedPrefix + strings.TrimPrefix(p, "/")
		paths = append(paths, p)
		invariant[p] = true
	}
	sort.Strings(paths)
	for _, p := range paths {
		for _, method := range []string{http.MethodGet, http.MethodHead} {
			t.Run(method+" "+p, func(t *testing.T) {
				want := reservedRequest(h, nil, method, p, "", "")
				if invariant[p] {
					if want.Code != http.StatusOK {
						t.Fatalf("slug-independent asset: status=%d, want 200", want.Code)
					}
				} else {
					sameReservedResponse(t, want, reservedRequest(h, nil, method, "/", "", ""))
					if want.Code != http.StatusNotFound {
						t.Fatalf("unknown reserved route: status=%d, want 404", want.Code)
					}
				}
				for _, state := range []string{"expired", "revoked", "exhausted"} {
					t.Run(state, func(t *testing.T) {
						sameReservedResponse(t, reservedRequest(h, artifacts[state], method, p, "", ""), want)
					})
				}
			})
		}
	}
	for _, tc := range []struct{ name, body, site string }{
		{"form", "next=%2F&password=invalid", "same-origin"},
		{"cross-site", "next=%2F", "cross-site"},
		{"malformed form", "password=%zz", "same-origin"},
		{"oversized form", "password=" + strings.Repeat("x", 4096), "same-origin"},
	} {
		t.Run("POST open/"+tc.name, func(t *testing.T) {
			want := reservedRequest(h, nil, http.MethodPost, webcontract.ReservedPrefix+"open", tc.body, tc.site)
			sameReservedResponse(t, want, reservedRequest(h, nil, http.MethodGet, "/", "", ""))
			for _, state := range []string{"expired", "revoked", "exhausted"} {
				t.Run(state, func(t *testing.T) {
					sameReservedResponse(t, reservedRequest(h, artifacts[state], http.MethodPost, webcontract.ReservedPrefix+"open", tc.body, tc.site), want)
				})
			}
		})
	}
}

func TestReservedRouteMissBudget(t *testing.T) {
	h, _, artifacts, _ := reservedRouteFixture(t)
	for _, p := range []string{webcontract.ReservedPrefix, webcontract.ReservedPrefix + "missing", webcontract.ReservedPrefix + "preview?t=invalid", webcontract.ReservedPrefix + "open", webcontract.ReservedPrefix + "v/1/", webcontract.ReservedPrefix + "v/01/", webcontract.ReservedPrefix + "browse/", webcontract.ReservedPrefix + "source/index.html?redrop-version=1"} {
		for _, state := range []string{"unknown", "expired", "revoked", "exhausted"} {
			t.Run(p+"/"+state, func(t *testing.T) {
				// No refill in this test, so exhaustion is independent of time.
				h.misses = security.NewTokenBucket(1, 0, maxMissClients)
				first := reservedRequest(h, artifacts[state], http.MethodGet, p, "", "")
				if first.Code != http.StatusNotFound {
					t.Errorf("first miss: status=%d, want 404", first.Code)
				}
				second := reservedRequest(h, artifacts[state], http.MethodGet, p, "", "")
				if second.Code != http.StatusTooManyRequests || second.Header().Get("Retry-After") == "" {
					t.Errorf("miss did not spend budget: status=%d, want 429 with Retry-After", second.Code)
				}
			})
		}
	}
}

func TestInvalidPreviewIsUniformMiss(t *testing.T) {
	h, _, artifacts, _ := reservedRouteFixture(t)
	signer := security.NewSigner([]byte(testSecret), "preview")
	active := artifacts["active"]
	payload := fmt.Sprintf("%s|%d", active.ID, active.AccessGen)
	future := time.Unix(4102444800, 0) // 2100-01-01
	for name, token := range map[string]string{
		"missing": "", "invalid": "invalid",
		"expired":         signer.Sign(payload, time.Unix(946684800, 0)),
		"other artifact":  signer.Sign("other|1", future),
		"old generation":  signer.Sign("active|0", future),
		"cookie as token": signer.Sign(payload+"|preview", future),
	} {
		t.Run(name, func(t *testing.T) {
			want := reservedRequest(h, nil, http.MethodGet, "/", "", "")
			for _, state := range []string{"active", "expired", "revoked", "exhausted"} {
				t.Run(state, func(t *testing.T) {
					sameReservedResponse(t, reservedRequest(h, artifacts[state], http.MethodGet, webcontract.ReservedPrefix+"preview?t="+url.QueryEscape(token), "", ""), want)
				})
			}
		})
	}
}

func TestOwnerPreviewExpiredContent(t *testing.T) {
	h, db, artifacts, sh := reservedRouteFixture(t)
	a := artifacts["expired"]
	link, err := sh.Artifacts().Preview(context.Background(), sharing.Actor{UserID: "owner"}, a.ID)
	if err != nil {
		t.Fatal(err)
	}
	u, err := url.Parse(link.URL)
	if err != nil {
		t.Fatal(err)
	}
	w := reservedRequest(h, a, http.MethodGet, u.RequestURI(), "", "")
	if w.Code != http.StatusSeeOther || w.Header().Get("Location") != "/" {
		t.Fatalf("owner preview redemption: status=%d Location=%q", w.Code, w.Header().Get("Location"))
	}
	cookies := w.Result().Cookies()
	if len(cookies) != 1 || cookies[0].Name != h.cookieName(cookiePreview) {
		t.Fatalf("owner preview did not set its grant cookie")
	}
	r := httptest.NewRequest(http.MethodGet, "https://"+a.Slug+".usercontent.example/", nil)
	r.AddCookie(cookies[0])
	r.Header.Set("Sec-Fetch-Dest", "iframe")
	w = httptest.NewRecorder()
	h.ServeHTTP(w, r)
	if w.Code != http.StatusOK || w.Body.String() != routeTestContent {
		t.Fatalf("expired owner content: status=%d exact_bytes=%t", w.Code, w.Body.String() == routeTestContent)
	}
	after, err := db.Artifacts().ArtifactByID(context.Background(), a.ID)
	if err != nil {
		t.Fatal(err)
	}
	if after.Views != a.Views || after.Previews != a.Previews {
		t.Fatalf("owner preview changed counters: views=%d previews=%d", after.Views, after.Previews)
	}
}
