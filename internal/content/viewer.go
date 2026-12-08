package content

import (
	"crypto/sha256"
	"embed"
	"encoding/hex"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"

	"github.com/mrRedSun/redrop/internal/content/ui"
	"github.com/mrRedSun/redrop/internal/sharing"
	"github.com/mrRedSun/redrop/internal/store"
)

// The viewer page (DESIGN.md "Viewer frame") is redrop's own page on the
// artifact's origin. It frames the artifact from the same origin and owns the
// info button outside the frame. It runs no inline script: a plaintext
// viewer's behaviour is the share build's frame entry; an end-to-end
// encrypted viewer's is the legacy /__redrop/viewer.js with e2e.js (see
// e2e.go). Both use the frame entry's stylesheet.

//go:embed static/viewer.js static/e2e.js
var viewerFS embed.FS

type viewerAsset struct {
	body        []byte
	contentType string
	etag        string
}

func newViewerAsset(b []byte, contentType string) viewerAsset {
	sum := sha256.Sum256(b)
	return viewerAsset{body: b, contentType: contentType, etag: `"` + hex.EncodeToString(sum[:8]) + `"`}
}

var viewerAssets = func() map[string]viewerAsset {
	out := map[string]viewerAsset{}
	for name, ct := range map[string]string{"viewer.js": "text/javascript; charset=utf-8", "e2e.js": "text/javascript; charset=utf-8"} {
		b, err := viewerFS.ReadFile("static/" + name)
		if err != nil {
			panic(err)
		}
		out[reservedPrefix+name] = newViewerAsset(b, ct)
	}
	// The intake helper's script (intake.go), served like these.
	out[helperScriptPath] = helperScript
	return out
}()

// serveViewerAsset serves the encrypted viewer's legacy scripts on any
// content host, before any lookup: they never depend on an artifact.
func serveViewerAsset(w http.ResponseWriter, r *http.Request) bool {
	a, ok := viewerAssets[r.URL.Path]
	if !ok || (r.Method != http.MethodGet && r.Method != http.MethodHead) {
		return false
	}
	hd := w.Header()
	hd.Set("Content-Type", a.contentType)
	hd.Set("Cache-Control", "public, no-cache")
	hd.Set("ETag", a.etag)
	http.ServeContent(w, r, "", time.Time{}, strings.NewReader(string(a.body)))
	return true
}

// viewer renders the viewer page for snap: the info button and panel, and a
// full-viewport frame of the same path and query on this origin (under
// /__redrop/v/<N>/ for an older version). Directory redirects and missing
// paths answer as they would without the viewer; only real pages get it.
func (h *Handler) viewer(w http.ResponseWriter, r *http.Request, a *store.Artifact, snap sharing.Snapshot, d sharing.Decision) {
	// A tunnel has no stored paths: the app answers every one, in the frame.
	if !sharing.IsTunnel(a) {
		switch t := h.sharing.ResolvePath(r.Context(), snap, r.URL.Path); t.Kind {
		case sharing.TargetRedirect:
			redirect(w, r, withQuery(t.Location, r.URL.RawQuery), http.StatusMovedPermanently)
			return
		case sharing.TargetNotFound:
			h.notFound(w, r)
			return
		}
	}
	h.countView(w, r, a, d)
	frameSrc := withoutParams(r.URL, paramVersion, paramInfo)
	data := viewerData{FrameSrc: frameSrc, Panel: true}
	info := h.sharing.ViewerInfo(r.Context(), a, snap)
	if snap.Version != a.CurrentVersion {
		data.Notice = versionNotice{Shown: snap.Version, Latest: info.Latest, Back: withoutParams(r.URL, paramVersion)}
		data.FrameSrc = selfRef(versionBase(snap.Version) + frameSrc)
	}
	data.Info = panelFor(info, r.URL)
	data.Info.Feedback = h.sharing.FeedbackOpen(a)
	// Live reload is for the current version only; a page rendered while no
	// lease is held never opens the stream.
	data.Info.Live = data.Notice.Shown == 0 && h.sharing.Live(a)
	self := h.selfOrigin(a)
	data.Info.Report = h.pages.reportLink(self + selfRef(r.URL.RequestURI()))
	// connect-src names exactly the endpoints this page uses.
	var connect []string
	if data.Info.Feedback {
		connect = append(connect, self+feedbackPath)
	}
	if data.Info.Live {
		connect = append(connect, self+livePath)
	}
	entry := h.pages.entry(ui.FrameEntry)
	page := pageData{layout{Title: a.Title, IconBase: serverIcons, BodyClass: "rd-viewer"}.loads(entry), data}
	h.pages.render(w, http.StatusOK, "viewer.html", page, framePolicy(self, entry, h.navigable(), connect))
}

// navigable is where a viewer's frame may navigate: the web at large, over
// HTTPS, or HTTP too on a content domain served over HTTP.
func (h *Handler) navigable() string {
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
}

type revisionRow struct {
	sharing.Revision
	Href    string // "" when it can't be opened
	Viewing bool
}

// panelFor builds the panel for page u: revision links keep u's path and
// other parameters and only set or drop the version parameter.
func panelFor(info sharing.ViewerInfo, u *url.URL) panelData {
	p := panelData{ViewerInfo: info}
	for _, rev := range info.Revisions {
		row := revisionRow{Revision: rev, Viewing: rev.Number == info.Version}
		switch {
		case rev.Current:
			row.Href = withoutParams(u, paramVersion, paramInfo)
		case info.CanOpen:
			q := u.Query()
			q.Del(paramInfo)
			q.Set(paramVersion, strconv.Itoa(rev.Number))
			row.Href = selfRef(u.EscapedPath() + "?" + q.Encode())
		}
		p.Revisions = append(p.Revisions, row)
	}
	return p
}
