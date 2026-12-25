package content

import (
	"net/http"
	"net/url"
	"strconv"

	"github.com/mrRedSun/redrop/internal/content/ui"
	"github.com/mrRedSun/redrop/internal/sharing"
	"github.com/mrRedSun/redrop/internal/store"
	"github.com/mrRedSun/redrop/internal/webcontract"
)

// The viewer page (DESIGN.md "Viewer frame") is redrop's own page on the
// artifact's origin. It frames the artifact from the same origin and owns the
// info button outside the frame. It runs no inline script: a plaintext
// viewer's behaviour is the share build's frame entry; an end-to-end
// encrypted viewer's is its encrypted entry (see e2e.go). Both entries carry
// the viewer stylesheet.

// viewer renders the viewer page for snap: the info button and panel, and a
// full-viewport frame of the same path and query on this origin (under
// /__redrop/v/<N>/ for an older version). Directory redirects and missing
// paths answer as they would without the viewer; only real pages get it.
func (h *ArtifactHandler) viewer(w http.ResponseWriter, r *http.Request, a *store.Artifact, snap sharing.Snapshot, d sharing.Decision) {
	// A tunnel has no stored paths: the app answers every one, in the frame.
	if !sharing.KindOf(a).LiveApp() {
		switch t := h.files.ResolvePath(r.Context(), a, snap, r.URL.Path); t.Kind {
		case sharing.TargetRedirect:
			redirect(w, r, withQuery(t.Location, r.URL.RawQuery), http.StatusMovedPermanently)
			return
		case sharing.TargetNotFound:
			h.notFound(w, r)
			return
		}
	}
	h.countView(w, r, a, d)
	frameSrc := withoutParams(r.URL, webcontract.ParamVersion, webcontract.ParamInfo)
	data := viewerData{FrameSrc: frameSrc, Panel: true}
	info := h.access.ViewerInfo(r.Context(), a, snap)
	data.Notice = noticeFor(info, withoutParams(r.URL, webcontract.ParamVersion))
	if data.Notice.Shown != 0 {
		data.FrameSrc = selfRef(versionBase(snap.Version) + frameSrc)
	}
	data.Info = panelFor(info, r.URL)
	data.Info.Feedback = h.comments.FeedbackOpen(a)
	data.Info.Browse = h.browseLink(r.Context(), a, snap, "")
	// Live reload is for the current version only; a page rendered while no
	// lease is held never opens the stream.
	data.Info.Live = data.Notice.Shown == 0 && h.reload.Enabled(a)
	self := h.selfOrigin(a)
	data.Info.Report = h.reportLink(a, r)
	// connect-src names exactly the endpoints this page uses.
	var connect []string
	if data.Info.Feedback {
		connect = append(connect, self+webcontract.FeedbackPath)
	}
	if data.Info.Live {
		connect = append(connect, self+webcontract.LivePath)
	}
	entry := h.pages.entry(ui.FrameEntry)
	page := pageData{layout{Title: a.Title, IconBase: serverIcons, BodyClass: "rd-viewer"}.loads(entry), data}
	h.pages.render(w, http.StatusOK, "viewer.html", page, framePolicy(self, entry, h.navigable(), connect))
}

// navigable is where a viewer's frame may navigate: the web at large, over
// HTTPS, or HTTP too on a content domain served over HTTP.
func (h *ArtifactHandler) navigable() string {
	if h.cfg.ContentURL.Scheme == "http" {
		return "http: https:"
	}
	return "https:"
}

type viewerData struct {
	Info     panelData
	Panel    bool // the info button and panel are shown
	FrameSrc string
	Notice   versionNotice
	E2E      *e2eViewerData // end-to-end encrypted: the frame is set by the script
}

// panelData is the info panel as templates render it, shared by the viewer
// page and the file page.
type panelData struct {
	sharing.ViewerInfo
	Revisions []revisionRow
	Feedback  bool   // the panel holds the feedback form
	E2E       bool   // the content is end-to-end encrypted
	Download  bool   // the panel offers the end-to-end encrypted file for download
	Report    string // the report form for this page, on the app origin
	Live      bool   // the viewer page opens the live reload stream
	Browse    string // the code browser view of the version's files, "" for none
	Icon      string // redrop's icon, for the footer
	// BodyChars and NameChars are the feedback form's field limits, the same
	// the server enforces.
	BodyChars, NameChars int
}

type revisionRow struct {
	sharing.Revision
	Href    string // "" when it can't be opened
	Viewing bool
}

// panelFor builds the panel for page u: revision links keep u's path and
// other parameters and only set or drop the version parameter.
func panelFor(info sharing.ViewerInfo, u *url.URL) panelData {
	p := panelData{
		ViewerInfo: info, Icon: serverIcons + "favicon.svg",
		BodyChars: webcontract.CommentBodyChars, NameChars: webcontract.CommentNameChars,
	}
	for _, rev := range info.Revisions {
		row := revisionRow{Revision: rev, Viewing: rev.Number == info.Version}
		switch {
		case rev.Current:
			row.Href = withoutParams(u, webcontract.ParamVersion, webcontract.ParamInfo)
		case info.CanOpen:
			q := u.Query()
			q.Del(webcontract.ParamInfo)
			q.Set(webcontract.ParamVersion, strconv.Itoa(rev.Number))
			row.Href = selfRef(u.EscapedPath() + "?" + q.Encode())
		}
		p.Revisions = append(p.Revisions, row)
	}
	return p
}
