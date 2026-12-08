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
// e2e.go). Both look like /__redrop/viewer.css.

//go:embed static/viewer.js static/viewer.css static/e2e.js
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
	for name, ct := range map[string]string{"viewer.js": "text/javascript; charset=utf-8", "viewer.css": "text/css; charset=utf-8", "e2e.js": "text/javascript; charset=utf-8"} {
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

// serveViewerAsset serves the viewer's static script and stylesheet on any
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
			h.pages.notFound(w)
			return
		}
	}
	h.countView(w, r, a, d)
	frameSrc := withoutParams(r.URL, paramVersion, paramInfo)
	data := viewerData{FrameSrc: frameSrc, Latest: withoutParams(r.URL, paramVersion), Panel: true}
	if snap.Version != a.CurrentVersion {
		data.OldVersion, data.FrameSrc = snap.Version, selfRef(versionBase(snap.Version)+frameSrc)
	}
	data.Info = panelFor(h.sharing.ViewerInfo(r.Context(), a, snap), r.URL)
	data.Info.Feedback = h.sharing.FeedbackOpen(a)
	data.Info.Browse = h.browseLink(r.Context(), a, snap, "")
	// Live reload is for the current version only; a page rendered while no
	// lease is held never opens the stream.
	data.Info.Live = data.OldVersion == 0 && h.sharing.Live(a)
	self := h.selfOrigin(a)
	data.Info.Report = h.pages.reportLink(self + selfRef(r.URL.RequestURI()))
	// frame-src also governs where the frame may navigate, so it allows the
	// web at large; the viewer itself loads only viewer.css and the frame
	// entry's exact files.
	navigable := "https:"
	if h.cfg.ContentURL.Scheme == "http" {
		navigable = "http: https:"
	}
	directives := []string{"img-src 'self'", "frame-src 'self' " + navigable, "form-action 'none'", "base-uri 'none'", "frame-ancestors 'none'"}
	// connect-src names exactly the endpoints this page uses.
	var connect []string
	if data.Info.Feedback {
		connect = append(connect, self+feedbackPath)
	}
	if data.Info.Live {
		connect = append(connect, self+livePath)
	}
	if len(connect) > 0 {
		directives = append(directives, "connect-src "+strings.Join(connect, " "))
	}
	entry := h.pages.entry(ui.FrameEntry)
	csp := entryPolicy(self, self+viewerCSS, entry, directives...)
	h.pages.renderAssets(w, http.StatusOK, "viewer.html", a.Title, serverIcons, data, csp, entry)
}

type viewerData struct {
	Info       panelData
	Panel      bool // the info button and panel are shown
	FrameSrc   string
	OldVersion int            // the older version shown, 0 for the current one
	Latest     string         // this page without the version parameter
	E2E        *e2eViewerData // end-to-end encrypted: the frame is set by the script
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
}

// feedbackConnect lets a page with the feedback form post to the
// endpoint, and nowhere else.
func feedbackConnect(self string) string { return "connect-src " + self + feedbackPath }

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
