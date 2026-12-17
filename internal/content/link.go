package content

import (
	"context"
	"maps"
	"math"
	"net/http"
	"net/url"
	"path"
	"strconv"
	"strings"
	"time"

	"github.com/mrRedSun/redrop/internal/apperr"
	"github.com/mrRedSun/redrop/internal/brand"
	"github.com/mrRedSun/redrop/internal/e2e"
	"github.com/mrRedSun/redrop/internal/sharing"
	"github.com/mrRedSun/redrop/internal/store"
	"github.com/mrRedSun/redrop/internal/webcontract"
)

// This file serves the artifact link itself once routes.go has chosen the
// route: the current and older versions' files, the viewer and file pages,
// gates, preview links and icons.

// otherMethod answers a method other than GET and HEAD on a path outside the
// reserved space. Only tunnels take them. For every other link the answer is
// the generic 405, as before tunnels; a link that doesn't resolve to an
// available artifact also spends miss budget, like every miss, so probing
// with other methods costs what probing with GET does.
func (h *ArtifactHandler) otherMethod(w http.ResponseWriter, r *http.Request, slug string) {
	a, d, ok := h.lookup(w, r, slug)
	switch {
	case !ok:
	case d == sharing.ShowGone:
		h.unavailableMethod(w, r)
	case !sharing.KindOf(a).LiveApp():
		methodNotAllowed(w)
	default:
		h.serve(w, r, a)
	}
}

// unavailableMethod answers a method no link takes there, for a link that
// doesn't resolve to an available artifact: the same 405, but it also spends
// miss budget, so probing with other methods costs what probing with GET does.
func (h *ArtifactHandler) unavailableMethod(w http.ResponseWriter, r *http.Request) {
	if !h.misses.Take(h.clients.Network(r)) {
		h.tooManyMisses(w, r)
		return
	}
	methodNotAllowed(w)
}

// countView records a view of an ungated link for a top-level page load,
// once per browser per window ("seen"). Gated links count at Open.
func (h *ArtifactHandler) countView(w http.ResponseWriter, r *http.Request, a *store.Artifact, d sharing.Decision) {
	if d == sharing.Serve && !sharing.Gated(a) && r.Method == http.MethodGet && topLevelLoad(r) {
		if g := h.sharing.RecordView(r.Context(), a, h.visitor(r), h.cookieValue(r, cookieSeen)); g != nil {
			h.setCookie(w, cookieSeen, g, false)
		}
	}
}

// serve answers a path of the artifact link: the viewer page, the file page,
// or the current version's files.
func (h *ArtifactHandler) serve(w http.ResponseWriter, r *http.Request, a *store.Artifact) {
	if h.damagedE2ELink(w, r, a) {
		return
	}
	kind := sharing.KindOf(a)
	if kind.ReviewPage() {
		h.serveReview(w, r, a)
		return
	}
	d, ok := h.admit(w, r, a)
	if !ok {
		return
	}
	direct := h.directView(w, r, a)
	snap := sharing.CurrentSnapshot(a)
	if v := r.URL.Query().Get(webcontract.ParamVersion); v != "" {
		var err error
		if snap, err = h.selectVersion(r.Context(), a, v); err != nil {
			// Closed, unknown or malformed: the same miss as the version path.
			h.miss(w, r)
			return
		}
	}
	if kind.LiveApp() {
		h.serveTunnel(w, r, a, snap, d, direct)
		return
	}
	if h.sharing.Mode(a, snap) == sharing.ModeEncrypted {
		h.serveE2E(w, r, a, snap, d, direct)
		return
	}
	old := snap.Version != a.CurrentVersion
	switch {
	case h.getsViewer(w, r, a, snap, direct):
		h.viewer(w, r, a, snap, d)
	case old && h.sharing.Mode(a, snap) == sharing.ModeFilePage && r.URL.Path == "/":
		h.countView(w, r, a, d)
		h.serveContent(w, r, a, snap, versionBase(snap.Version), "/", direct)
	case old:
		// Version N's files live under its own path space.
		redirect(w, r, versionBase(snap.Version)+withoutParams(r.URL, webcontract.ParamVersion), http.StatusSeeOther)
	default:
		h.countView(w, r, a, d)
		h.serveContent(w, r, a, snap, "", r.URL.Path, direct)
	}
}

// damagedE2ELink answers a top-level load of an end-to-end encrypted link
// whose key arrived in the path or the query: its "#" became "%23" (or
// "%2523", ...), or "?" (review 33 re-checks M3 and B-2b″). The answer is
// fixed and comes before the gates: no viewer, frame address or gate form
// is built from the request, and no view counts. It reports whether it
// answered.
func (h *ArtifactHandler) damagedE2ELink(w http.ResponseWriter, r *http.Request, a *store.Artifact) bool {
	if !sharing.KindOf(a).Encrypted() || !wantsViewer(r) {
		return false
	}
	var changedTo string
	switch {
	case e2e.HasEncodedFragment(r.URL.Path):
		changedTo = "%23"
	case e2e.QueryKeyAttempt(r.URL.RawQuery):
		changedTo = "?"
	default:
		return false
	}
	w.Header().Set("Cache-Control", "no-store")
	h.message(w, r, http.StatusBadRequest, "This link is damaged",
		"Its # was changed to "+changedTo+", so the key in it was sent to this server as part of the address. Nothing was opened. Ask for the link again and open it exactly as you get it.")
	return true
}

// serveOldVersion answers /__redrop/v/<N>/<path>: version N's files, only
// when the owner lets viewers open older versions; otherwise the identical
// miss. A top-level page load of a framed artifact goes to the viewer form,
// <path>?redrop-version=N.
func (h *ArtifactHandler) serveOldVersion(w http.ResponseWriter, r *http.Request, a *store.Artifact, rest string) {
	if h.damagedE2ELink(w, r, a) {
		return
	}
	kind := sharing.KindOf(a)
	if kind.ReviewPage() {
		// A review is its page and two downloads; it has no version path space.
		h.miss(w, r)
		return
	}
	num, sub, _ := strings.Cut(rest, "/")
	n, ok := parseVersion(num)
	if !ok {
		h.miss(w, r)
		return
	}
	d, ok := h.admit(w, r, a)
	if !ok {
		return
	}
	if kind.Encrypted() {
		h.serveE2EVersion(w, r, a, n, num, rest, sub)
		return
	}
	snap, err := h.sharing.OldVersion(r.Context(), a, n)
	if err != nil {
		h.miss(w, r)
		return
	}
	if !strings.HasPrefix(rest, num+"/") {
		redirect(w, r, withQuery(versionBase(n)+"/", r.URL.RawQuery), http.StatusMovedPermanently)
		return
	}
	p, direct := "/"+sub, h.directView(w, r, a)
	if h.getsViewer(w, r, a, snap, direct) {
		// The viewer form of this page: <path>?redrop-version=N.
		q := r.URL.Query()
		q.Set(webcontract.ParamVersion, strconv.Itoa(n))
		redirect(w, r, withQuery((&url.URL{Path: p}).EscapedPath(), q.Encode()), http.StatusSeeOther)
		return
	}
	h.countView(w, r, a, d)
	h.serveContent(w, r, a, snap, versionBase(n), p, direct)
}

// directView reports whether this request gets the direct, frameless view:
// ?redrop-info=0 chooses it for the visit (a signed host-only cookie, so the
// pages that view loads stay direct), ?redrop-info=1 goes back.
//
// The choice is only recorded (or cleared) by a top-level navigation the
// visitor started: typed, bookmarked, or followed from the same origin. A
// same-site subresource or page (another artifact on the content domain) can
// still get a direct response for itself, but can't switch this link's
// viewer off for the visitor's next visits.
func (h *ArtifactHandler) directView(w http.ResponseWriter, r *http.Request, a *store.Artifact) bool {
	choose := r.Method == http.MethodGet && visitorNavigation(r)
	switch r.URL.Query().Get(webcontract.ParamInfo) {
	case "0":
		if choose {
			h.setCookie(w, cookieDirect, h.sharing.DirectChoice(a), false)
		}
		return true
	case "1":
		if choose {
			h.clearCookie(w, cookieDirect)
		}
		return false
	}
	return h.sharing.Direct(a, h.cookieValue(r, cookieDirect))
}

// getsViewer reports whether this request for snap gets the viewer page: a
// framed artifact, a top-level page load, and no direct-view choice. It is
// also the one place that marks framed responses as varying with
// Sec-Fetch-Dest, since the same URL is content for frames.
func (h *ArtifactHandler) getsViewer(w http.ResponseWriter, r *http.Request, a *store.Artifact, snap sharing.Snapshot, direct bool) bool {
	if h.sharing.Mode(a, snap) != sharing.ModeFramed {
		return false
	}
	w.Header().Add("Vary", "Sec-Fetch-Dest")
	return wantsViewer(r) && !direct
}

// visitorNavigation reports a top-level page load the visitor started: from
// the address bar or a bookmark (Sec-Fetch-Site: none) or from a page of the
// same origin. Without Fetch Metadata it is never assumed.
func visitorNavigation(r *http.Request) bool {
	site := r.Header.Get("Sec-Fetch-Site")
	return r.Header.Get("Sec-Fetch-Dest") == "document" && (site == "none" || site == "same-origin")
}

// withoutParams returns u's path and query without the named parameters.
func withoutParams(u *url.URL, names ...string) string {
	return selfRef(withQuery(u.EscapedPath(), withoutValues(u.Query(), names...).Encode()))
}

// withoutValues copies v without the named parameters.
func withoutValues(v url.Values, names ...string) url.Values {
	out := maps.Clone(v)
	for _, name := range names {
		out.Del(name)
	}
	return out
}

// parseVersion reads a version number in its one canonical form, a positive
// decimal without sign, padding or leading zeros.
func parseVersion(s string) (int, bool) {
	n, err := strconv.Atoi(s)
	return n, err == nil && n > 0 && s == strconv.Itoa(n)
}

// selectVersion is the snapshot of version raw, as SelectVersion allows it;
// a malformed number is as unavailable as a closed one.
func (h *ArtifactHandler) selectVersion(ctx context.Context, a *store.Artifact, raw string) (sharing.Snapshot, error) {
	n, ok := parseVersion(raw)
	if !ok {
		return sharing.Snapshot{}, sharing.ErrVersionUnavailable
	}
	return h.sharing.SelectVersion(ctx, a, n)
}

func withQuery(p, rawQuery string) string {
	if rawQuery == "" {
		return p
	}
	return p + "?" + rawQuery
}

// versionBase is where version n's files are served:
// webcontract.VersionsPath + "<N>/<path>".
func versionBase(n int) string { return webcontract.VersionsPath + strconv.Itoa(n) }

// serveContent answers path p from snap's files: the file itself, the file
// page, a directory listing or redirect, or not found. base is where snap's
// files are served ("" for the current version); direct leaves the info
// panel off the file page.
func (h *ArtifactHandler) serveContent(w http.ResponseWriter, r *http.Request, a *store.Artifact, snap sharing.Snapshot, base, p string, direct bool) {
	t := h.sharing.ResolvePath(r.Context(), a, snap, p)
	switch t.Kind {
	case sharing.TargetFile:
		h.sendFile(w, r, t.File, r.URL.Query().Has("download"))
	case sharing.TargetViewer:
		var info *sharing.ViewerInfo
		if !direct && h.sharing.InfoShown(a) {
			v := h.sharing.ViewerInfo(r.Context(), a, snap)
			info = &v
		}
		h.pages.fileViewer(w, h.selfOrigin(a), h.fileData(r.Context(), fileInput{
			File: t.File, Base: base, Browse: h.browseLink(r.Context(), a, snap, t.File.Path),
			Info: info, Feedback: info != nil && h.sharing.FeedbackOpen(a), Report: h.reportLink(a, r),
		}))
	case sharing.TargetListing:
		entries, more := h.sharing.ListDir(r.Context(), snap, t.Dir)
		h.pages.listing(w, h.selfOrigin(a), t.Dir, entries, more, h.browseLink(r.Context(), a, snap, t.Dir))
	case sharing.TargetRedirect:
		redirect(w, r, base+t.Location, http.StatusMovedPermanently)
	default:
		h.notFound(w, r)
	}
}

// reportLink is the app origin's report form for r's page on a's host.
func (h *ArtifactHandler) reportLink(a *store.Artifact, r *http.Request) string {
	return h.pages.reportLink(h.selfOrigin(a) + selfRef(r.URL.RequestURI()))
}

func (h *ArtifactHandler) sendFile(w http.ResponseWriter, r *http.Request, f *store.File, download bool) {
	fh, err := h.sharing.OpenBlob(f)
	if err != nil {
		h.message(w, r, http.StatusInternalServerError, "Content unavailable", "The stored content could not be read.")
		return
	}
	defer fh.Close()
	hd := w.Header()
	hd.Set("Content-Type", f.ContentType)
	hd.Set("ETag", blobETag(f))
	disposition := "inline"
	if download {
		disposition = "attachment"
	}
	hd.Set("Content-Disposition", disposition+"; filename*=UTF-8''"+url.PathEscape(path.Base(f.Path)))
	http.ServeContent(w, r, "", time.Time{}, fh)
}

func (h *ArtifactHandler) preview(w http.ResponseWriter, r *http.Request, a *store.Artifact) {
	g, ok := h.sharing.RedeemPreview(a, r.URL.Query().Get("t"))
	if !ok {
		h.miss(w, r)
		return
	}
	h.setCookie(w, cookiePreview, g, true)
	redirect(w, r, "/", http.StatusSeeOther)
}

func (h *ArtifactHandler) open(w http.ResponseWriter, r *http.Request, a *store.Artifact) {
	// Open creates a new visit, so existing grants cannot revive an unavailable
	// link. Apply service policy before redirects, origin checks or form errors.
	if h.sharing.Decide(a, sharing.Grants{}, time.Now()) == sharing.ShowGone {
		h.miss(w, r)
		return
	}
	if r.Method != http.MethodPost {
		redirect(w, r, "/", http.StatusSeeOther)
		return
	}
	if site := r.Header.Get("Sec-Fetch-Site"); site != "" && site != "same-origin" {
		http.Error(w, "cross-site request rejected", http.StatusForbidden)
		return
	}
	r.Body = http.MaxBytesReader(w, r.Body, 4096)
	if err := r.ParseForm(); err != nil {
		http.Error(w, "bad request", http.StatusBadRequest)
		return
	}
	next := safeNext(r.PostForm.Get("next"))
	g, err := h.sharing.Open(r.Context(), a, h.visitor(r), r.PostForm.Get("password"))
	if err != nil {
		switch e := apperr.As(err); e.Kind {
		case apperr.KindGone:
			h.miss(w, r)
		case apperr.KindUnauthorized:
			h.pages.gate(w, h.selfOrigin(a), http.StatusUnauthorized, a, e.Msg, next)
		case apperr.KindRateLimited:
			if e.RetryAfter > 0 {
				w.Header().Set("Retry-After", strconv.Itoa(int(math.Ceil(e.RetryAfter.Seconds()))))
			}
			h.pages.gate(w, h.selfOrigin(a), http.StatusTooManyRequests, a, e.Msg, next)
		default:
			h.log.Error("open artifact", "error", err)
			h.message(w, r, http.StatusInternalServerError, "Something went wrong", "Please try again.")
		}
		return
	}
	h.setCookie(w, cookieVisit, g, false)
	redirect(w, r, next, http.StatusSeeOther)
}

// favicon serves an artifact's own icon to a visitor who has proven access to
// it, and the redrop icon otherwise. Proof is a valid visit or preview grant,
// or, for ungated artifacts, the "seen" cookie set by viewing a page; the
// browser fetches the icon after the page, so real visitors still see the
// artifact's icon. These requests spend no miss budget, so without proof
// every slug (unknown, malformed, expired, revoked, exhausted, locked, or
// live) gets the identical default response and no lookup is made: free
// icon requests cannot tell hits from misses. Icon requests never record or
// consume a view.
func (h *ArtifactHandler) favicon(w http.ResponseWriter, r *http.Request, slug string) {
	grants, seen := h.grants(r), h.cookieValue(r, cookieSeen)
	if slug != "" && (grants.Visit != "" || grants.Preview != "" || seen != "") {
		if a, err := h.sharing.Lookup(r.Context(), slug); err == nil {
			d := h.sharing.Decide(a, grants, time.Now())
			proven := d == sharing.ServeOwnerPreview || (d == sharing.Serve && (sharing.Gated(a) || h.sharing.Seen(a, seen)))
			if proven && sharing.KindOf(a).LiveApp() {
				// The app's own icon, when its tunnel is connected, under
				// the same rules as the tunnel's other paths.
				if !sameSiteRefused(r) && h.tunnels.Serve(w, withoutLinkParams(r), h.tunnelVisit(r, a)) {
					return
				}
			} else if proven {
				if t := h.sharing.ResolvePath(r.Context(), a, sharing.CurrentSnapshot(a), r.URL.Path); t.Kind == sharing.TargetFile {
					h.sendFile(w, r, t.File, false)
					return
				}
			}
		}
	}
	brand.Serve(w, r, strings.TrimPrefix(r.URL.Path, "/"), cacheFallbackIcon)
}

// safeNext only allows same-host relative paths outside the reserved space,
// and code browser views, so a gate returns to the view it interrupted.
func safeNext(p string) string {
	if p == "" || !strings.HasPrefix(p, "/") || strings.HasPrefix(p, "//") || strings.HasPrefix(p, "/\\") {
		return "/"
	}
	if strings.HasPrefix(p, reservedRoot) && !browseNext(p) {
		return "/"
	}
	return p
}
