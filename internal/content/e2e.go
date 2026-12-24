package content

import (
	"net/http"
	"net/url"
	"strconv"
	"strings"

	"github.com/mrRedSun/redrop/internal/content/ui"
	"github.com/mrRedSun/redrop/internal/domain"
	"github.com/mrRedSun/redrop/internal/sharing"
	"github.com/mrRedSun/redrop/internal/store"
	"github.com/mrRedSun/redrop/internal/webcontract"
)

// End-to-end encrypted artifacts (DESIGN.md "End-to-end encrypted links",
// "Viewing"). The server holds only ciphertext objects. Every top-level page
// load gets the decrypting viewer page; ciphertext lives at
// /__redrop/v/<N>/<object>; redrop's service worker, served here only for
// these artifacts, decrypts the frame's requests in the browser. The browser
// code is web/share/security-core, built into the share build: the viewer
// page's "encrypted" entry, and the worker as a classic script at its stable
// registration URL.

// e2eWorkerScript serves the worker at webcontract.E2EWorkerPath, its
// registration URL, on the host of an end-to-end encrypted artifact, after
// its gates. Registered workers update in place at that URL, so it never
// changes. Every other host gets the 404 every service worker script request
// gets, and so does every host without a share build (offline
// administration, which serves no pages). The browser revalidates the worker
// on every update check, so a new release replaces registered workers.
func (h *ArtifactHandler) e2eWorkerScript(w http.ResponseWriter, r *http.Request, a *store.Artifact) {
	if !sharing.KindOf(a).Encrypted() || h.pages.assets == nil {
		h.notFound(w, r)
		return
	}
	if _, ok := h.admit(w, r, a); !ok {
		return
	}
	serveStable(w, r, scriptAsset(h.pages.assets.Security(webcontract.SecurityWorkerScript), cachePrivateStable))
}

// serveE2E answers a path of an end-to-end encrypted link outside the
// version space: the viewer page for a top-level page load, else a redirect
// into the version space, where the worker answers frames and scripts find
// the objects.
func (h *ArtifactHandler) serveE2E(w http.ResponseWriter, r *http.Request, a *store.Artifact, snap sharing.Snapshot, d sharing.Decision, direct bool) {
	w.Header().Add("Vary", "Sec-Fetch-Dest")
	if !wantsViewer(r) {
		redirect(w, r, versionBase(snap.Version)+withoutParams(r.URL, webcontract.ParamVersion, webcontract.ParamInfo, webcontract.ParamE2E), http.StatusSeeOther)
		return
	}
	h.countView(w, r, a, d)
	h.e2eViewer(w, r, a, snap, direct)
}

// serveE2EVersion answers /__redrop/v/<N>/<rest> of an end-to-end encrypted
// link: a stored object as ciphertext, for the current version, or an older
// one while the owner lets viewers open them. A top-level page load goes to
// the viewer form of the page.
func (h *ArtifactHandler) serveE2EVersion(w http.ResponseWriter, r *http.Request, a *store.Artifact, n int, num, rest, sub string) {
	snap, err := h.access.SelectVersion(r.Context(), a, n)
	if err != nil {
		h.miss(w, r)
		return
	}
	if !strings.HasPrefix(rest, num+"/") {
		redirect(w, r, withQuery(versionBase(n)+"/", r.URL.RawQuery), http.StatusMovedPermanently)
		return
	}
	w.Header().Add("Vary", "Sec-Fetch-Dest")
	if wantsViewer(r) {
		q := r.URL.Query()
		q.Del(webcontract.ParamVersion)
		if n != a.CurrentVersion {
			q.Set(webcontract.ParamVersion, strconv.Itoa(n))
		}
		redirect(w, r, withQuery((&url.URL{Path: "/" + sub}).EscapedPath(), q.Encode()), http.StatusSeeOther)
		return
	}
	f := h.files.E2EObject(r.Context(), snap, sub)
	if f == nil {
		h.notFound(w, r)
		return
	}
	h.sendFile(w, r, f, true)
}

// e2eViewerData is what the viewer script needs to decrypt: the authenticated
// data's artifact ID and version, and the key check. The ID is the one
// exception to "the panel never shows IDs": it grants nothing without the
// owner's token.
type e2eViewerData struct {
	Artifact string
	Version  int // the version shown
	Current  int
	KeyCheck string
	// BrowseFiles is the owner's "Allow browsing files". Only the page can
	// tell whether a version has a start page, so the page applies the rule
	// (web/share/e2e-browse/rule.ts) with it.
	BrowseFiles bool
}

// e2eViewer renders the decrypting viewer page for snap. The frame starts
// empty: the script points it at the version space once the worker has the
// key. With the info button off, or a direct-view choice, it has no panel;
// there is no direct view of ciphertext.
func (h *ArtifactHandler) e2eViewer(w http.ResponseWriter, r *http.Request, a *store.Artifact, snap sharing.Snapshot, direct bool) {
	page := withoutParams(r.URL, webcontract.ParamVersion, webcontract.ParamInfo, webcontract.ParamE2E)
	data := viewerData{
		FrameSrc: selfRef(versionBase(snap.Version) + page),
		Panel:    !direct && h.access.InfoShown(a),
		E2E:      &e2eViewerData{Artifact: a.ID, Version: snap.Version, Current: a.CurrentVersion, KeyCheck: a.E2EKeyCheck, BrowseFiles: a.BrowseFiles},
	}
	info := h.access.ViewerInfo(r.Context(), a, snap)
	data.Notice = noticeFor(info, withoutParams(r.URL, webcontract.ParamVersion))
	data.Info = panelFor(info, r.URL)
	data.Info.E2E, data.Info.Download = true, snap.Kind == domain.KindFile
	data.Info.Browse = e2eBrowseHref(a, snap.Version)
	data.Info.Feedback = data.Panel && h.comments.FeedbackOpen(a)
	self := h.selfOrigin(a)
	// The reporter shares the artifact's address, never its decryption key.
	data.Info.Report = h.pages.reportLink(self + "/")
	connect := []string{self + webcontract.VersionsPath}
	if data.Info.Feedback {
		connect = append(connect, self+webcontract.FeedbackPath)
	}
	// script-src is exactly the encrypted entry's files; worker-src exactly
	// the worker's stable URL.
	entry := h.pages.entry(ui.EncryptedEntry)
	l := layout{Title: a.Title, IconBase: serverIcons, BodyClass: "rd-viewer"}.loads(entry)
	h.pages.render(w, http.StatusOK, "viewer.html", pageData{l, data}, encryptedPolicy(self, entry, h.navigable(), connect))
}
