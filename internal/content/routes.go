package content

import (
	"net/http"
	"slices"
	"strings"

	"github.com/mrRedSun/redrop/internal/brand"
	"github.com/mrRedSun/redrop/internal/hostclass"
	"github.com/mrRedSun/redrop/internal/store"
	"github.com/mrRedSun/redrop/internal/webcontract"
)

// The content transport's routing, as two tables read top to bottom. The
// first row that matches answers; nothing else decides where a request goes.
//
//  1. preconditions run on every content host before the host is looked at:
//     paths no artifact has, the service worker ban, and the public assets
//     every host shares.
//  2. artifactRoutes run on a well-formed artifact host. Each row names the
//     methods it takes (any other method falls through to later rows),
//     whether a spent miss budget refuses it (budget), and whether the slug
//     is resolved before the row's handler runs (lookup; a miss or a failed
//     lookup answers instead). The last rows catch every path, so every
//     request gets exactly one answer.
//
// The content apex has its own, smaller table in apex.go.

// precondition is one row of the host-independent table.
type precondition struct {
	name   string
	when   func(h *ArtifactHandler, r *http.Request) bool
	answer func(h *ArtifactHandler, w http.ResponseWriter, r *http.Request)
}

var preconditions = []precondition{
	// "//host/x" and "/\host/x" would become protocol-relative URLs
	// wherever a path is echoed (redirects, the frame, panel links). They
	// are never artifact paths: the uniform miss, before gates and routing.
	{"not a single leading slash", func(_ *ArtifactHandler, r *http.Request) bool { return !singleSlash(r.URL.Path) }, (*ArtifactHandler).miss},
	// A service worker would outlive revocation and could answer the viewer
	// page's own navigations, so no content host serves one, not even
	// redrop's own scripts. The one exception is the decrypting worker, on
	// end-to-end encrypted artifacts' hosts only (e2eWorkerScript), which is
	// built to do neither.
	{"service worker script", func(_ *ArtifactHandler, r *http.Request) bool {
		return isServiceWorkerScript(r) && r.URL.Path != webcontract.E2EWorkerPath
	}, (*ArtifactHandler).notFound},
	{"share assets", func(_ *ArtifactHandler, r *http.Request) bool {
		return strings.HasPrefix(r.URL.Path, webcontract.AssetsPath)
	}, (*ArtifactHandler).serveShareAsset},
	{"redrop icon", func(h *ArtifactHandler, r *http.Request) bool { return h.serverIcon(r) != "" }, (*ArtifactHandler).serveServerIcon},
	{"key helper script", (*ArtifactHandler).isHelperScript, (*ArtifactHandler).serveHelperScript},
}

// servePrecondition answers r if a precondition row matches, and reports
// whether it did.
func (h *ArtifactHandler) servePrecondition(w http.ResponseWriter, r *http.Request) bool {
	for _, p := range preconditions {
		if p.when(h, r) {
			p.answer(h, w, r)
			return true
		}
	}
	return false
}

// artifactRoute is one row of the artifact host's table. A row with lookup
// has an artifact handler; a row without has a slug handler.
type artifactRoute struct {
	path     string   // the exact path, or with prefix every path starting with it
	prefix   bool     //
	methods  []string // the methods it takes; nil takes every method
	budget   bool     // a client whose miss budget is spent gets 429 instead
	lookup   bool     // resolve the slug first; a miss or a failed lookup answers instead
	slug     func(h *ArtifactHandler, w http.ResponseWriter, r *http.Request, slug string)
	artifact func(h *ArtifactHandler, w http.ResponseWriter, r *http.Request, a *store.Artifact)
}

var (
	readMethods       = []string{http.MethodGet, http.MethodHead}
	postMethod        = []string{http.MethodPost}
	readOrPostMethods = []string{http.MethodGet, http.MethodHead, http.MethodPost}
)

var artifactRoutes = []artifactRoute{
	// Free routes: no miss budget, no lookup, the same answer for every slug.
	{path: "/robots.txt", slug: func(_ *ArtifactHandler, w http.ResponseWriter, r *http.Request, _ string) { RobotsTxt(w, r) }},
	{path: "/favicon.ico", methods: readMethods, slug: (*ArtifactHandler).favicon},
	{path: "/apple-touch-icon.png", methods: readMethods, slug: (*ArtifactHandler).favicon},

	// Reserved routes that resolve the slug themselves, because their answer
	// for an unavailable link is not always the plain miss.
	{path: webcontract.E2EHelperPath, methods: readMethods, budget: true, slug: (*ArtifactHandler).serveE2EHelper},
	{path: webcontract.FeedbackPath, methods: postMethod, budget: true, slug: (*ArtifactHandler).feedback},
	{path: webcontract.ReviewStatePath, methods: postMethod, budget: true, slug: (*ArtifactHandler).reviewPost},
	{path: webcontract.ReviewEventsPath, methods: postMethod, budget: true, slug: (*ArtifactHandler).reviewPost},

	// Reserved routes of an available link. Only the gate form posts.
	{path: previewPath, methods: readMethods, budget: true, lookup: true, artifact: (*ArtifactHandler).preview},
	{path: webcontract.OpenPath, methods: readOrPostMethods, budget: true, lookup: true, artifact: (*ArtifactHandler).open},
	{path: webcontract.E2EWorkerPath, methods: readMethods, budget: true, lookup: true, artifact: (*ArtifactHandler).e2eWorkerScript},
	{path: webcontract.LivePath, methods: readMethods, budget: true, lookup: true, artifact: (*ArtifactHandler).live},
	{path: webcontract.VersionsPath, prefix: true, methods: readMethods, budget: true, lookup: true, artifact: func(h *ArtifactHandler, w http.ResponseWriter, r *http.Request, a *store.Artifact) {
		h.serveOldVersion(w, r, a, strings.TrimPrefix(r.URL.Path, webcontract.VersionsPath))
	}},
	{path: webcontract.BrowsePath, prefix: true, methods: readMethods, budget: true, lookup: true, artifact: (*ArtifactHandler).browse},
	{path: webcontract.SourcePath, prefix: true, methods: readMethods, budget: true, lookup: true, artifact: (*ArtifactHandler).source},
	// Every other reserved path is the uniform miss, after the same lookup
	// as the known ones, so it costs and answers what they do.
	{path: webcontract.ReservedPrefix, prefix: true, methods: readMethods, budget: true, lookup: true, artifact: func(h *ArtifactHandler, w http.ResponseWriter, r *http.Request, _ *store.Artifact) {
		h.miss(w, r)
	}},
	{path: webcontract.ReservedPrefix, prefix: true, budget: true, slug: func(_ *ArtifactHandler, w http.ResponseWriter, _ *http.Request, _ string) {
		methodNotAllowed(w)
	}},

	// The artifact's own paths. Only tunnels take other methods.
	{path: "/", prefix: true, methods: readMethods, budget: true, lookup: true, artifact: (*ArtifactHandler).serve},
	{path: "/", prefix: true, budget: true, slug: (*ArtifactHandler).otherMethod},
}

// matches reports whether the row takes r's path and method.
func (rt *artifactRoute) matches(r *http.Request) bool {
	p := r.URL.Path
	if rt.prefix && !strings.HasPrefix(p, rt.path) || !rt.prefix && p != rt.path {
		return false
	}
	return rt.methods == nil || slices.Contains(rt.methods, r.Method)
}

// route answers r on slug's host by the first matching row.
func (h *ArtifactHandler) route(w http.ResponseWriter, r *http.Request, slug string) {
	for i := range artifactRoutes {
		rt := &artifactRoutes[i]
		if !rt.matches(r) {
			continue
		}
		if rt.budget && h.misses.Exhausted(h.clients.Network(r)) {
			h.tooManyMisses(w, r)
			return
		}
		if !rt.lookup {
			rt.slug(h, w, r, slug)
			return
		}
		a, err := h.sharing.Lookup(r.Context(), slug)
		if err != nil {
			h.lookupFailed(w, r, err)
			return
		}
		rt.artifact(h, w, r, a)
		return
	}
	h.miss(w, r) // unreachable: the last row takes every path and method
}

// reservedRoot is redrop's own path space without its closing slash
// (webcontract.ReservedPrefix: gates, previews, share assets, icons and older
// versions' files). Artifacts can't upload under it.
const reservedRoot = "/" + webcontract.ReservedSegment

// inReservedSpace reports p, as given, as the reserved space's root or below
// it.
func inReservedSpace(p string) bool {
	return p == reservedRoot || strings.HasPrefix(p, webcontract.ReservedPrefix)
}

// previewPath redeems an owner preview link. It is the one reserved route
// the web frontend never names.
const previewPath = webcontract.ReservedPrefix + "preview"

// fallbackIcons are the paths browsers request without being told to. On an
// artifact origin they fall back to the redrop icon when the artifact has none.
var fallbackIcons = map[string]bool{"/favicon.ico": true, "/apple-touch-icon.png": true}

// isFallbackIcon reports a read of a path browsers request an icon from.
func isFallbackIcon(r *http.Request) bool { return fallbackIcons[r.URL.Path] && readMethod(r) }

// cacheFallbackIcon keeps the default icon out of shared caches on artifact
// origins: a CDN must not pin it over an artifact's own icon once a visitor
// unlocks the artifact or its owner uploads one.
const cacheFallbackIcon = "private, max-age=86400"

// serverIcon names the redrop icon r asks for that never depends on an
// artifact, or "": /__redrop/<icon> on any content host (linked by
// server-rendered pages) and the root icons on the apex.
func (h *ArtifactHandler) serverIcon(r *http.Request) string {
	if !readMethod(r) {
		return ""
	}
	name, reserved := strings.CutPrefix(r.URL.Path, webcontract.ReservedPrefix)
	if !reserved {
		if h.hosts.Classify(r.Host).Kind != hostclass.ContentApex {
			return ""
		}
		name = strings.TrimPrefix(r.URL.Path, "/")
	}
	if !brand.Has(name) {
		return ""
	}
	return name
}

// serveServerIcon answers a request serverIcon names an icon for.
func (h *ArtifactHandler) serveServerIcon(w http.ResponseWriter, r *http.Request) {
	brand.Serve(w, r, h.serverIcon(r), brand.CacheShared)
}
