package content

import (
	"net/http"
	"strconv"

	"github.com/mrRedSun/redrop/internal/content/ui"
	"github.com/mrRedSun/redrop/internal/store"
	"github.com/mrRedSun/redrop/internal/webcontract"
)

// The encrypted code browser (DESIGN.md "Encrypted code browser"). The
// server never sees an end-to-end encrypted artifact's names, so it serves
// one page, /__redrop/browse/?redrop-e2e=1, and the page decrypts the
// version's manifest and files itself. Paths live only in the fragment
// (#/docs/a.ts#L10); a reload sends the server nothing but the marker and
// the version. Whether the files may be browsed depends on the manifest's
// start page, which only the page can read, so the page applies the rule
// with the owner's setting given here (data-browse-files). The encrypted
// viewer's panel links here, hidden until its script applies the same rule.

// e2eBrowsePath is the encrypted code browser's one URL path.
const e2eBrowsePath = webcontract.BrowsePath

// e2eBrowseData is the page data: the viewer's decryption data and the
// browse page's worker URLs and flags.
type e2eBrowseData struct {
	E2E         e2eViewerData
	VersionBase string // "/__redrop/v/<N>/": the shown version's space
	Notice      versionNotice
	Pin         bool   // version-pinned links may be offered
	Highlight   string // the highlighter worker, "" without a build
	Markdown    string // the Markdown worker, "" without a build
}

// e2eBrowseHref is the encrypted code browser's address for version n of a.
func e2eBrowseHref(a *store.Artifact, n int) string {
	href := e2eBrowsePath + "?" + webcontract.ParamE2E + "=1"
	if n != a.CurrentVersion {
		href += "&" + webcontract.ParamVersion + "=" + strconv.Itoa(n)
	}
	return href
}

// e2eBrowse answers /__redrop/browse/<rest> of an end-to-end encrypted link.
// Only a top-level load of the bare route gets the page: any path, the tree
// JSON and every other request is the uniform miss, so no name is ever
// asked of the server. A key that arrived in the query gets the damaged
// link page, before the gates, as on every page of the link.
func (h *ArtifactHandler) e2eBrowse(w http.ResponseWriter, r *http.Request, a *store.Artifact) {
	if h.damagedE2ELink(w, r, a) {
		return
	}
	q := r.URL.Query()
	if r.URL.EscapedPath() != e2eBrowsePath || q.Has(webcontract.ParamFormat) || q.Has(paramCursor) || !wantsViewer(r) || h.pages.assets == nil {
		h.miss(w, r)
		return
	}
	d, ok := h.admit(w, r, a)
	if !ok {
		return
	}
	snap, err := h.requestedSnapshot(r, a, false)
	if err != nil {
		h.miss(w, r)
		return
	}
	h.countView(w, r, a, d)
	data := e2eBrowseData{
		E2E:         e2eViewerData{Artifact: a.ID, Version: snap.Version, Current: a.CurrentVersion, KeyCheck: a.E2EKeyCheck, BrowseFiles: a.BrowseFiles},
		VersionBase: versionBase(snap.Version) + "/",
		Pin:         h.sharing.OldVersionsOpen(a),
		Highlight:   h.pages.assets.Worker(ui.HighlightWorker),
		Markdown:    h.pages.assets.Worker(ui.MarkdownWorker),
	}
	if snap.Version != a.CurrentVersion {
		info := h.sharing.ViewerInfo(r.Context(), a, snap)
		data.Notice = versionNotice{Shown: snap.Version, Latest: info.Latest, Back: e2eBrowseHref(a, a.CurrentVersion)}
	}
	title := a.Title
	if title == "" {
		title = "Files"
	}
	entry := h.pages.entry(ui.EncryptedBrowseEntry)
	page := pageData{layout{Title: title, IconBase: artifactIcons}.loads(entry), data}
	h.pages.render(w, http.StatusOK, "e2e-browse.html", page, encryptedBrowsePolicy(h.selfOrigin(a), entry))
}
