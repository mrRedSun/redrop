package content

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"

	"github.com/mrRedSun/redrop/internal/apperr"
	"github.com/mrRedSun/redrop/internal/content/ui"
	"github.com/mrRedSun/redrop/internal/sharing"
	"github.com/mrRedSun/redrop/internal/store"
	"github.com/mrRedSun/redrop/pkg/api"
)

// The code browser (docs/design/share-frontend.md, "Code browsing contract"):
// redrop-owned views of a plaintext snapshot's stored files, at
// /__redrop/browse/<path> and the text-only /__redrop/source/<path>. They
// never change what the artifact's own URLs answer. Both run after the same
// access decision as content; every refusal is the uniform miss.
const (
	browseRoutePrefix = "browse/"
	sourceRoutePrefix = "source/"

	paramCursor = "redrop-cursor" // the next page of a directory listing
	paramView   = "redrop-view"   // a Markdown file's "rendered" or "source" view
	paramFormat = "redrop-format" // "tree": the folder column's JSON listing
	formatTree  = "tree"

	viewRendered = "rendered"
	viewSource   = "source"

	// sourceWriteTimeout bounds how long a slow client may hold a source
	// stream and its open blob.
	sourceWriteTimeout = 2 * time.Minute
)

// browsable reports whether a's links can have server-rendered code browser
// views: stored plaintext files. Tunnels have no stored files, and an
// end-to-end encrypted artifact's paths are unknown to the server: its
// links have the encrypted code browser instead (e2eBrowse).
func browsable(a *store.Artifact) bool { return !a.E2E && !sharing.IsTunnel(a) }

// browseLink is the "Browse files" destination for dir of snap: plaintext
// bundles whose files are open to browsing (sharing.BrowseOpen) only, pinned
// to an older version when one is shown.
func (h *Handler) browseLink(ctx context.Context, a *store.Artifact, snap sharing.Snapshot, dir string) string {
	if snap.Kind != api.KindBundle || !h.sharing.BrowseOpen(ctx, a, snap) {
		return ""
	}
	q := browseQuery{}
	if snap.Version != a.CurrentVersion {
		q.version = snap.Version
	}
	return browseHref(dir, q, nil)
}

// fileBrowseLink is the file page's "Browse files" destination: the shown
// file's code browser view, when its snapshot is open to browsing
// (sharing.BrowseOpen), pinned to an older version when one is shown.
func (h *Handler) fileBrowseLink(ctx context.Context, a *store.Artifact, snap sharing.Snapshot, f *store.File) string {
	if snap.Kind != api.KindFile || !h.sharing.BrowseOpen(ctx, a, snap) {
		return ""
	}
	q := browseQuery{}
	if snap.Version != a.CurrentVersion {
		q.version = snap.Version
	}
	return browseHref(f.Path, q, nil)
}

// requestedSnapshot selects the snapshot a browse or source request names:
// the current one, or ?redrop-version=N under SelectVersion's rule. required
// demands the parameter.
func (h *Handler) requestedSnapshot(r *http.Request, a *store.Artifact, required bool) (sharing.Snapshot, error) {
	v, given := r.URL.Query()[paramVersion]
	switch {
	case !given && !required:
		return sharing.CurrentSnapshot(a), nil
	case len(v) != 1:
		return sharing.Snapshot{}, sharing.ErrVersionUnavailable
	}
	n, err := strconv.Atoi(v[0])
	if err != nil || v[0] != strconv.Itoa(n) {
		return sharing.Snapshot{}, sharing.ErrVersionUnavailable
	}
	return h.sharing.SelectVersion(r.Context(), a, n)
}

// previewSnapshot is requestedSnapshot for a snapshot whose files are open
// to browsing (sharing.BrowseOpen). An answer of false has already sent the
// miss.
func (h *Handler) previewSnapshot(w http.ResponseWriter, r *http.Request, a *store.Artifact, required bool) (sharing.Snapshot, bool) {
	snap, err := h.requestedSnapshot(r, a, required)
	if err != nil || !h.sharing.BrowseOpen(r.Context(), a, snap) {
		h.miss(w, r)
		return sharing.Snapshot{}, false
	}
	return snap, true
}

// browse answers /__redrop/browse/<path>: a directory listing or a file view,
// or the folder column's JSON listing of a directory.
func (h *Handler) browse(w http.ResponseWriter, r *http.Request, a *store.Artifact) {
	if a.E2E && !sharing.IsTunnel(a) {
		h.e2eBrowse(w, r, a)
		return
	}
	route, p, err := sharing.ParsePreviewPath(r.URL.EscapedPath())
	if err != nil || route != sharing.BrowseRoute || !browsable(a) {
		h.miss(w, r)
		return
	}
	d, ok := h.admit(w, r, a)
	if !ok {
		return
	}
	snap, ok := h.previewSnapshot(w, r, a, false)
	if !ok {
		return
	}
	q := browseQuery{}
	if r.URL.Query().Has(paramVersion) {
		q.version = snap.Version
	}
	dir := p == "" || strings.HasSuffix(p, "/")
	tree := r.URL.Query().Get(paramFormat) == formatTree
	switch {
	case tree && dir:
		h.browseTree(w, r, a, snap, p, q)
	case tree:
		h.miss(w, r)
	case dir:
		h.browseDir(w, r, a, d, snap, p, q)
	default:
		h.browseFile(w, r, a, d, snap, p, q)
	}
}

// listPage lists one page of dir, reporting a missing directory (an empty
// first page of a non-root directory) or a bad cursor as not found.
func (h *Handler) listPage(ctx context.Context, snap sharing.Snapshot, dir, cursor string) (sharing.DirectoryPage, error) {
	page, err := h.sharing.ListDirPage(ctx, snap, dir, cursor)
	switch {
	case errors.Is(err, sharing.ErrDirectoryCursor), errors.Is(err, sharing.ErrPreviewPath):
		return page, apperr.NotFound("not found")
	case err != nil:
		return page, err
	case dir != "" && cursor == "" && len(page.Entries) == 0:
		return page, apperr.NotFound("not found")
	}
	return page, nil
}

// previewFailed answers a storage failure, or the miss for not found.
func (h *Handler) previewFailed(w http.ResponseWriter, r *http.Request, err error) {
	if errors.Is(err, sharing.ErrPreviewPath) || apperr.KindOf(err) == apperr.KindNotFound {
		h.miss(w, r)
		return
	}
	h.log.Error("code browser", "error", err)
	h.message(w, r, http.StatusInternalServerError, "Content unavailable", "The stored content could not be read.")
}

func nextHref(dir string, page sharing.DirectoryPage, q browseQuery, extra url.Values) string {
	if page.NextCursor == "" {
		return ""
	}
	v := url.Values{paramCursor: {page.NextCursor}}
	for name, values := range extra {
		v[name] = values
	}
	return browseHref(dir, q, v)
}

func (h *Handler) browseDir(w http.ResponseWriter, r *http.Request, a *store.Artifact, d sharing.Decision, snap sharing.Snapshot, dir string, q browseQuery) {
	ctx := r.Context()
	cursor := r.URL.Query().Get(paramCursor)
	page, err := h.listPage(ctx, snap, dir, cursor)
	if err != nil {
		h.previewFailed(w, r, err)
		return
	}
	view := &dirView{Path: "/" + dir, Rows: rowsFor(page.Entries, dir, snap, a.CurrentVersion, q, ""), Next: nextHref(dir, page, q, nil)}
	if cursor == "" {
		readme, err := h.sharing.ReadmeFile(ctx, snap, dir)
		if err != nil {
			h.previewFailed(w, r, err)
			return
		}
		if readme != nil {
			if view.Readme, err = h.textView(ctx, a, snap, readme, q, r.URL.Query().Get(paramView)); err != nil {
				h.previewFailed(w, r, err)
				return
			}
			view.Readme.Text = escapeSource(view.Readme.text)
		}
	}
	h.countView(w, r, a, d)
	model := h.browseModel(r, a, snap, dir, q)
	model.Tree = treeView{Heading: "/" + dir, Rows: view.Rows, Next: view.Next}
	if dir != "" {
		model.Tree.Parent = browseHref(parentDir(dir), q, nil)
	}
	model.Dir = view
	h.renderBrowse(w, a, model)
}

func (h *Handler) browseFile(w http.ResponseWriter, r *http.Request, a *store.Artifact, d sharing.Decision, snap sharing.Snapshot, p string, q browseQuery) {
	ctx := r.Context()
	f, err := h.sharing.PreviewFile(ctx, snap, p)
	if apperr.KindOf(err) == apperr.KindNotFound {
		// A directory named without its slash goes to its listing, like the
		// artifact's own directories.
		if page, listErr := h.sharing.ListDirPage(ctx, snap, p+"/", ""); listErr == nil && len(page.Entries) > 0 {
			if to := browseHref(p+"/", q, withoutValues(r.URL.Query(), paramVersion)); to != "" {
				http.Redirect(w, r, to, http.StatusMovedPermanently)
				return
			}
		}
	}
	if err != nil {
		h.previewFailed(w, r, err)
		return
	}
	dir := parentDir(p)
	page, err := h.listPage(ctx, snap, dir, "")
	if err != nil {
		h.previewFailed(w, r, err)
		return
	}
	view, err := h.textView(ctx, a, snap, f, q, r.URL.Query().Get(paramView))
	if err != nil {
		h.previewFailed(w, r, err)
		return
	}
	view.Lines = sourceLines(view.text)
	h.countView(w, r, a, d)
	model := h.browseModel(r, a, snap, p, q)
	model.Tree = treeView{Heading: "/" + dir, Rows: rowsFor(page.Entries, dir, snap, a.CurrentVersion, q, p), Next: nextHref(dir, page, q, nil)}
	if dir != "" {
		model.Tree.Parent = browseHref(parentDir(dir), q, nil)
	}
	model.File = view
	h.renderBrowse(w, a, model)
}

// withoutValues copies v without the named parameters.
func withoutValues(v url.Values, names ...string) url.Values {
	out := url.Values{}
	for name, values := range v {
		out[name] = values
	}
	for _, name := range names {
		out.Del(name)
	}
	return out
}

// textView reads f's SSR preview into the view's unexported text, which a
// file view escapes into numbered lines and a README into Text.
func (h *Handler) textView(ctx context.Context, a *store.Artifact, snap sharing.Snapshot, f *store.File, q browseQuery, choice string) (*textView, error) {
	preview, err := h.sharing.PreviewText(ctx, f)
	if err != nil {
		return nil, err
	}
	raw := rawHref(f.Path, snap, a.CurrentVersion)
	view := &textView{
		Name: f.Path, Href: browseHref(f.Path, q, nil), Raw: raw, Download: raw + "?download",
		Source: sourceHref(f.Path, snap.Version), ETag: `"` + f.Blob + `"`, Size: f.Size,
		Type: typeOf(f.Path, f.ContentType), PreviewSummary: preview.PreviewSummary,
	}
	view.text = preview.Text // empty unless the state is text

	if sharing.IsMarkdownPath(f.Path) && preview.State == sharing.PreviewText {
		md := &markdownView{
			Rendered:     choice != viewSource,
			RenderedHref: browseHref(f.Path, q, url.Values{paramView: {viewRendered}}),
			SourceHref:   browseHref(f.Path, q, url.Values{paramView: {viewSource}}),
		}
		if md.Rendered {
			images, err := h.sharing.MarkdownImages(ctx, snap)
			if err != nil {
				return nil, err
			}
			b, _ := json.Marshal(append([]string{}, images...))
			md.Images = string(b)
		}
		view.Markdown = md
	}
	return view, nil
}

// browseModel fills what every code browser page has: title, breadcrumbs,
// version bar, page data and the info panel.
func (h *Handler) browseModel(r *http.Request, a *store.Artifact, snap sharing.Snapshot, p string, q browseQuery) *browsePage {
	model := &browsePage{
		Title: a.Title, Crumbs: crumbs(a.Title, p, q), Version: snap.Version,
		Page: rawHref(p, sharing.Snapshot{Version: a.CurrentVersion}, a.CurrentVersion),
		Pin:  h.sharing.OldVersionsOpen(a),
	}
	if model.Title == "" {
		model.Title = "Files"
		model.Crumbs[0].Name = "Files"
	}
	var info *sharing.ViewerInfo
	showPanel := h.sharing.InfoShown(a) && !h.sharing.Direct(a, h.cookieValue(r, cookieDirect))
	if showPanel || snap.Version != a.CurrentVersion {
		v := h.sharing.ViewerInfo(r.Context(), a, snap)
		info = &v
	}
	if snap.Version != a.CurrentVersion {
		model.Notice = versionNotice{Shown: snap.Version, Latest: info.Latest, Back: withoutParams(r.URL, paramVersion)}
	}
	if h.pages.assets != nil {
		model.Highlight = h.pages.assets.Worker(ui.HighlightWorker)
		model.Markdown = h.pages.assets.Worker(ui.MarkdownWorker)
	}
	if showPanel {
		panel := panelFor(*info, r.URL)
		panel.Feedback = h.sharing.FeedbackOpen(a)
		panel.Report = h.pages.reportLink(h.selfOrigin(a) + selfRef(r.URL.RequestURI()))
		model.Info = &panel
	}
	return model
}

// renderBrowse writes the page under the code browser profile (browsePolicy).
func (h *Handler) renderBrowse(w http.ResponseWriter, a *store.Artifact, model *browsePage) {
	entry := h.pages.entry(ui.BrowseEntry)
	title := "Files"
	if model.File != nil {
		title = baseName(model.File.Name)
	} else if model.Dir != nil && model.Dir.Path != "/" {
		title = model.Dir.Path
	}
	feedback := model.Info != nil && model.Info.Feedback
	page := pageData{layout{Title: title, IconBase: artifactIcons}.loads(entry), model}
	h.pages.render(w, http.StatusOK, "browse.html", page, browsePolicy(h.selfOrigin(a), entry, feedback, h.pages.embedders))
}

// browseTree answers the folder column's request for one directory page as
// JSON. It never counts a view or records a gate impression.
func (h *Handler) browseTree(w http.ResponseWriter, r *http.Request, a *store.Artifact, snap sharing.Snapshot, dir string, q browseQuery) {
	page, err := h.listPage(r.Context(), snap, dir, r.URL.Query().Get(paramCursor))
	if err != nil {
		h.previewFailed(w, r, err)
		return
	}
	type entry struct {
		Name   string `json:"name"`
		Dir    bool   `json:"dir"`
		Size   int64  `json:"size"`
		Browse string `json:"browse"`
		Raw    string `json:"raw,omitempty"`
		Tree   string `json:"tree,omitempty"`
	}
	out := struct {
		Entries []entry `json:"entries"`
		Next    string  `json:"next"`
	}{Entries: []entry{}, Next: nextHref(dir, page, q, url.Values{paramFormat: {formatTree}})}
	for _, row := range rowsFor(page.Entries, dir, snap, a.CurrentVersion, q, "") {
		out.Entries = append(out.Entries, entry{Name: row.Name, Dir: row.IsDir, Size: row.Size, Browse: row.Href, Raw: row.Raw, Tree: row.Tree})
	}
	hd := w.Header()
	hd.Set("Content-Type", "application/json; charset=utf-8")
	hd.Set("Content-Security-Policy", "default-src 'none'; sandbox")
	hd.Set("Cross-Origin-Resource-Policy", "same-origin")
	json.NewEncoder(w).Encode(out)
}

// source answers /__redrop/source/<path>?redrop-version=N: the file's text
// prefix within the enhanced preview cap, never executed and never counted.
// Every request repeats the access and version decision; the ETag is only a
// snapshot precondition, not a grant.
func (h *Handler) source(w http.ResponseWriter, r *http.Request, a *store.Artifact) {
	route, p, err := sharing.ParsePreviewPath(r.URL.EscapedPath())
	if err != nil || route != sharing.SourceRoute || !browsable(a) {
		h.miss(w, r)
		return
	}
	switch h.sharing.Decide(a, sharing.Grants{Visit: h.cookieValue(r, cookieVisit), Preview: h.cookieValue(r, cookiePreview)}, time.Now()) {
	case sharing.ShowGone:
		h.miss(w, r)
		return
	case sharing.ShowGate:
		// A typed fetch, not a page: no gate page and no gate impression.
		http.Error(w, "access required", http.StatusForbidden)
		return
	}
	snap, ok := h.previewSnapshot(w, r, a, true)
	if !ok {
		return
	}
	f, err := h.sharing.PreviewFile(r.Context(), snap, p)
	if err != nil {
		h.previewFailed(w, r, err)
		return
	}
	etag := `"` + f.Blob + `"`
	hd := w.Header()
	hd.Set("Content-Security-Policy", "default-src 'none'; sandbox")
	hd.Set("Cross-Origin-Resource-Policy", "same-origin")
	if match := r.Header.Get("If-Match"); match != "" && !etagListHas(match, etag) {
		http.Error(w, "the file changed", http.StatusPreconditionFailed)
		return
	}
	hd.Set("ETag", etag)
	if etagListHas(r.Header.Get("If-None-Match"), etag) {
		w.WriteHeader(http.StatusNotModified)
		return
	}
	hd.Set("Content-Type", "text/plain; charset=utf-8")
	if r.Method == http.MethodHead {
		w.WriteHeader(http.StatusOK)
		return
	}
	_ = http.NewResponseController(w).SetWriteDeadline(time.Now().Add(sourceWriteTimeout))
	h.streamSource(w, r, f)
}

// streamSource writes the stream's chunks as they come. A binary or failed
// stream must never look complete: before the first byte it is an error
// status, after it the response is aborted so the client sees a failed body.
func (h *Handler) streamSource(w http.ResponseWriter, r *http.Request, f *store.File) {
	started := false
	summary, err := h.sharing.StreamSourceText(r.Context(), f, func(chunk string) error {
		if !started {
			started = true
			w.WriteHeader(http.StatusOK)
		}
		_, err := w.Write([]byte(chunk))
		return err
	})
	switch {
	case err == nil && summary.State != sharing.PreviewBinary:
		if !started {
			w.WriteHeader(http.StatusOK) // an empty file
		}
	case started:
		panic(http.ErrAbortHandler)
	case err == nil:
		http.Error(w, "not text: binary or invalid UTF-8", http.StatusUnsupportedMediaType)
	case r.Context().Err() == nil:
		h.log.Error("source stream", "error", err)
		http.Error(w, "content unavailable", http.StatusInternalServerError)
	}
}

// etagListHas reports whether an If-Match or If-None-Match value names etag
// exactly, or is "*". Weak validators never match a strong snapshot.
func etagListHas(header, etag string) bool {
	for _, candidate := range strings.Split(header, ",") {
		if c := strings.TrimSpace(candidate); c == etag || c == "*" {
			return true
		}
	}
	return false
}

// browseNext reports whether a gate's next destination is a code browser
// view, which the gate may return to with its line fragment.
func browseNext(p string) bool {
	escaped, _, _ := strings.Cut(p, "?")
	route, _, err := sharing.ParsePreviewPath(escaped)
	return err == nil && route == sharing.BrowseRoute
}
