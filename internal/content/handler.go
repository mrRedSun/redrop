// Package content serves artifacts on their own subdomains of the content
// domain (https://<slug>.<content-domain>/) plus the content apex. Access
// rules live in the sharing service; this package only speaks HTTP.
//
// Every miss on an artifact host (malformed, unknown, deleted, expired,
// exhausted, or revoked slug) gets the same 404 page and spends one token of
// the client's miss budget. A client that has spent its budget gets 429 for
// every artifact-host request until it refills; hits never spend budget.
// Fallback icon requests (/favicon.ico, /apple-touch-icon.png) are exempt:
// they are free, so they answer every slug identically unless the visitor
// has proven access to the artifact (see favicon).
package content

import (
	"log/slog"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/mrRedSun/redrop/internal/apperr"
	"github.com/mrRedSun/redrop/internal/config"
	"github.com/mrRedSun/redrop/internal/content/ui"
	"github.com/mrRedSun/redrop/internal/headers"
	"github.com/mrRedSun/redrop/internal/hostclass"
	"github.com/mrRedSun/redrop/internal/ids"
	"github.com/mrRedSun/redrop/internal/netutil"
	"github.com/mrRedSun/redrop/internal/security"
	"github.com/mrRedSun/redrop/internal/sharing"
	"github.com/mrRedSun/redrop/internal/store"
	"github.com/mrRedSun/redrop/internal/tunnel"
)

// maxMissClients bounds the miss limiter's memory (roughly 100 bytes each).
const maxMissClients = 100_000

// Handler serves the content domain. It is the transport's one entry
// point: it sets the headers every content response carries, answers the
// preconditions every content host shares (routes.go), and hands the request
// to the apex (ApexHandler) or to an artifact host (ArtifactHandler).
type Handler struct {
	*ArtifactHandler
	apex *ApexHandler
}

// ArtifactHandler serves artifact hosts, https://<slug>.<content domain>/,
// through the route table in routes.go, and the reserved paths every
// content host shares (share assets, redrop's icons, the key helper script).
type ArtifactHandler struct {
	access   linkAccess
	files    fileReader
	comments viewerFeedback
	rounds   reviewRoom
	reload   liveReload
	cfg      *config.Config
	hosts    hostclass.Classifier
	clients  *netutil.ClientResolver
	log      *slog.Logger
	pages    *pages
	misses   *security.TokenBucket
	posts    *security.TokenBucket // viewer feedback posts per client
	reviews  *security.TokenBucket // review state reads and responses per client
	tunnels  *tunnel.Registry      // live tunnel connections (DESIGN.md "Tunnels")
}

func New(sh *sharing.Service, tunnels *tunnel.Registry, cfg *config.Config, clients *netutil.ClientResolver, log *slog.Logger, installers http.Handler, assets *ui.Assets) *Handler {
	p := newPages(cfg, assets)
	return &Handler{
		ArtifactHandler: &ArtifactHandler{
			access: sh.Access(), files: sh.Files(), comments: sh.Feedback(), rounds: sh.Reviews(), reload: sh.Live(),
			tunnels: tunnels, cfg: cfg, hosts: hostclass.New(cfg.ContentHost()), clients: clients, log: log, pages: p,
			misses:  security.NewTokenBucket(cfg.ContentMisses.Burst, cfg.ContentMisses.PerMinute, maxMissClients),
			posts:   security.NewTokenBucket(cfg.Feedback.Burst, cfg.Feedback.PerMinute, maxMissClients),
			reviews: security.NewTokenBucket(cfg.Review.Burst, cfg.Review.PerMinute, maxMissClients),
		},
		apex: &ApexHandler{cfg: cfg, pages: p, install: installers},
	}
}

func (h *Handler) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	h.setHeaders(w)
	if h.servePrecondition(w, r) {
		return
	}
	host := h.hosts.Classify(r.Host)
	switch host.Kind {
	case hostclass.ContentApex:
		h.apex.ServeHTTP(w, r)
	case hostclass.Artifact:
		h.serveArtifactHost(w, r, host.Label)
	default:
		// Nested or empty labels under the content domain, and any host the
		// router should never have sent here: the uniform miss.
		h.miss(w, r)
	}
}

// serveArtifactHost answers a request on one label under the content domain.
// A label that is not a well-formed slug is a miss on every path except the
// free fallback icons, which answer every such host identically.
func (h *ArtifactHandler) serveArtifactHost(w http.ResponseWriter, r *http.Request, label string) {
	if !ids.ValidSlug(label) {
		if isFallbackIcon(r) {
			h.favicon(w, r, "")
			return
		}
		h.miss(w, r)
		return
	}
	h.route(w, r, label)
}

// miss answers a request for a slug that does not resolve to an available
// artifact. All misses look the same, whatever the reason.
func (h *ArtifactHandler) miss(w http.ResponseWriter, r *http.Request) {
	if !h.misses.Take(h.clients.Network(r)) {
		h.tooManyMisses(w, r)
		return
	}
	h.notFound(w, r)
}

func (h *ArtifactHandler) tooManyMisses(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Retry-After", strconv.Itoa((60+h.cfg.ContentMisses.PerMinute-1)/h.cfg.ContentMisses.PerMinute))
	h.message(w, r, http.StatusTooManyRequests, "Too many requests", "Too many links from your network did not work. Wait a minute and try again.")
}

// pageOrigin is where a neutral page on r's host lists its stylesheet: the
// apex's origin on the apex, and every artifact host's on any other host
// (see pages.artifactHosts). Misses must look identical on every artifact
// host, valid slug or not, so the policy never names the host; it is built
// from configuration only, never from the Host header.
func (h *ArtifactHandler) pageOrigin(r *http.Request) string {
	if h.hosts.Classify(r.Host).Kind == hostclass.ContentApex {
		return h.pages.contentOrigin()
	}
	return h.pages.artifactHosts()
}

// notFound and message render neutral pages styled for r's host.
func (h *ArtifactHandler) notFound(w http.ResponseWriter, r *http.Request) {
	h.pages.notFound(w, h.pageOrigin(r))
}

func (h *ArtifactHandler) message(w http.ResponseWriter, r *http.Request, status int, heading, body string) {
	h.pages.message(w, h.pageOrigin(r), status, heading, body)
}

// messagePage renders neutral pages for r's host, for the tunnel proxy.
func (h *ArtifactHandler) messagePage(r *http.Request) func(http.ResponseWriter, int, string, string) {
	origin := h.pageOrigin(r)
	return func(w http.ResponseWriter, status int, heading, body string) {
		h.pages.message(w, origin, status, heading, body)
	}
}

// methodNotAllowed is the answer to a method an artifact host doesn't take
// on a path, including every POST to a reserved path that isn't open.
func methodNotAllowed(w http.ResponseWriter) {
	w.Header().Set("Allow", "GET, HEAD")
	http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
}

// readMethod reports GET or HEAD, the only methods most paths take.
func readMethod(r *http.Request) bool {
	return r.Method == http.MethodGet || r.Method == http.MethodHead
}

// singleSlash reports whether p starts with exactly one slash, not followed
// by another slash or a backslash (which browsers treat as a slash).
func singleSlash(p string) bool {
	return strings.HasPrefix(p, "/") && !strings.HasPrefix(p[1:], "/") && !strings.HasPrefix(p[1:], `\`)
}

// selfRef returns ref, a path with an optional query, as a reference to this
// origin: exactly one leading slash, so it can never be read as
// protocol-relative ("//host") or with a backslash ("/\host"). Every URL the
// content handler emits for its own origin (redirects, the viewer's frame,
// panel and file page links) goes through it.
func selfRef(ref string) string {
	return "/" + strings.TrimLeft(ref, `/\`)
}

// redirect sends the visitor to ref on this origin.
func redirect(w http.ResponseWriter, r *http.Request, ref string, code int) {
	http.Redirect(w, r, selfRef(ref), code)
}

// isServiceWorkerScript reports a request for a service worker's script
// (registration or update check). Header values compare case-insensitively,
// so a client that re-cases them cannot slip past the ban.
func isServiceWorkerScript(r *http.Request) bool {
	return strings.EqualFold(r.Header.Get("Sec-Fetch-Dest"), "serviceworker") || strings.EqualFold(r.Header.Get("Service-Worker"), "script")
}

// serveShareAsset answers every request below webcontract.AssetsPath, on every content
// host, without artifact or tunnel resolution: assets are the same public
// bytes everywhere. Anything but an exact manifest path is the uniform not
// found page, never a redirect, a directory or a fallback to another file.
func (h *ArtifactHandler) serveShareAsset(w http.ResponseWriter, r *http.Request) {
	if !readMethod(r) {
		methodNotAllowed(w)
		return
	}
	if h.pages.assets == nil || !h.pages.assets.Serve(w, r, h.requestOrigin(r)) {
		h.notFound(w, r)
	}
}

// requestOrigin is the origin of a request to the content apex or an artifact
// host, as the browser serializes it, or "" for any other Host header.
func (h *ArtifactHandler) requestOrigin(r *http.Request) string {
	return h.hosts.Classify(r.Host).Origin(h.cfg.ContentURL.Scheme)
}

// setHeaders sets what every content response carries, on every host.
func (h *ArtifactHandler) setHeaders(w http.ResponseWriter) {
	hd := w.Header()
	hd.Set(headers.RobotsTag, headers.RobotsContent)
	hd.Set(headers.ReferrerPolicy, headers.ReferrerContent)
	hd.Set(headers.CacheControl, headers.CacheContent)
	hd.Set(headers.ContentTypeOptions, headers.NoSniff)
	hd.Set(headers.ContentSecurityPolicy, "frame-ancestors 'self' "+h.cfg.PublicOrigin())
	hd.Set(headers.PermissionsPolicy, headers.DenyDevices)
	hd.Set(headers.CrossOriginResourcePolicy, "same-site")
	headers.SetHSTS(hd, h.cfg.ContentURL.Scheme)
}

func (h *ArtifactHandler) visitor(r *http.Request) sharing.Visitor {
	return sharing.Visitor{Network: h.clients.Network(r), Country: h.clients.Country(r), UserAgent: r.UserAgent()}
}

// isDocument reports whether the request is a page navigation.
func isDocument(r *http.Request) bool {
	if d := r.Header.Get("Sec-Fetch-Dest"); d != "" {
		return d == "document" || d == "iframe"
	}
	accept := r.Header.Get("Accept")
	return accept == "" || accept == "*/*" || strings.Contains(accept, "text/html")
}

// topLevelLoad reports a top-level page load, the only request that counts
// a view: Sec-Fetch-Dest: document, or, without Fetch Metadata, a request
// that looks like a page load. Frames (the viewer's own included) never count.
func topLevelLoad(r *http.Request) bool {
	if d := r.Header.Get("Sec-Fetch-Dest"); d != "" {
		return d == "document"
	}
	return isDocument(r)
}

// wantsViewer reports a request that may get the viewer page: a top-level
// navigation by a browser that says so. Frames, subresources and clients
// without Fetch Metadata get the artifact itself.
func wantsViewer(r *http.Request) bool {
	return r.Header.Get("Sec-Fetch-Dest") == "document"
}

// grants are the proofs of access r carries.
func (h *ArtifactHandler) grants(r *http.Request) sharing.Grants {
	return sharing.Grants{Visit: h.cookieValue(r, cookieVisit), Preview: h.cookieValue(r, cookiePreview)}
}

// decide is the access decision for r's visitor on a, now. Every route that
// shows or streams a's content starts from it.
func (h *ArtifactHandler) decide(r *http.Request, a *store.Artifact) sharing.Decision {
	return h.access.Decide(a, h.grants(r), time.Now())
}

// lookup resolves slug and decides access to it. A slug that doesn't resolve
// is sharing.ShowGone, with a nil artifact. When the lookup itself failed it
// has answered the request (see lookupFailed) and reports false.
func (h *ArtifactHandler) lookup(w http.ResponseWriter, r *http.Request, slug string) (*store.Artifact, sharing.Decision, bool) {
	a, err := h.access.Lookup(r.Context(), slug)
	switch {
	case err == nil:
		return a, h.decide(r, a), true
	case apperr.Is(err, apperr.KindNotFound):
		return nil, sharing.ShowGone, true
	}
	h.unavailable(w, r, err)
	return nil, sharing.ShowGone, false
}

// lookupFailed answers a request whose slug did not resolve: the uniform
// miss when there is no such artifact, and unavailable when the lookup
// itself failed.
func (h *ArtifactHandler) lookupFailed(w http.ResponseWriter, r *http.Request, err error) {
	if apperr.Is(err, apperr.KindNotFound) {
		h.miss(w, r)
		return
	}
	h.unavailable(w, r, err)
}

// unavailable answers a request the server could not look up. It is the same
// neutral page for every slug, so it tells nothing about the link, and it
// spends no miss budget: visitors are not charged for the server's failure.
// The log names neither the slug nor the host.
func (h *ArtifactHandler) unavailable(w http.ResponseWriter, r *http.Request, err error) {
	h.log.Error("artifact lookup", "error", err)
	h.message(w, r, http.StatusInternalServerError, "Something went wrong", "Please try again.")
}

// admit runs the gates for a request on a. It returns false when it has
// already answered the request (a miss or a gate): a page navigation gets
// the gate page, anything else a typed refusal.
func (h *ArtifactHandler) admit(w http.ResponseWriter, r *http.Request, a *store.Artifact) (sharing.Decision, bool) {
	return h.admitAs(w, r, a, isDocument(r))
}

// admitAs is admit for a request known to want a page or a typed response.
// Only a page navigation sees the gate page and records its impression.
func (h *ArtifactHandler) admitAs(w http.ResponseWriter, r *http.Request, a *store.Artifact, page bool) (sharing.Decision, bool) {
	d := h.decide(r, a)
	switch d {
	case sharing.ShowGone:
		h.miss(w, r)
		return d, false
	case sharing.ShowGate:
		if !page {
			http.Error(w, "access required", http.StatusForbidden)
			return d, false
		}
		h.access.RecordGateImpression(r.Context(), a, h.visitor(r))
		h.pages.gate(w, h.selfOrigin(a), http.StatusOK, a, "", r.URL.RequestURI())
		return d, false
	}
	return d, true
}

// selfOrigin is the artifact's own origin, scheme://<slug>.<content domain>[:port].
func (h *ArtifactHandler) selfOrigin(a *store.Artifact) string {
	return strings.TrimSuffix(h.cfg.ArtifactURL(a.Slug), "/")
}

// blobETag is the strong validator of a stored file: its blob's hash.
func blobETag(f *store.File) string { return `"` + f.Blob + `"` }
