package content

import (
	"context"
	"encoding/json"
	"errors"
	"maps"
	"net/http"
	"net/url"
	"strings"
	"time"

	"github.com/mrRedSun/redrop/internal/apperr"
	"github.com/mrRedSun/redrop/internal/content/ui"
	"github.com/mrRedSun/redrop/internal/sharing"
	"github.com/mrRedSun/redrop/internal/store"
	"github.com/mrRedSun/redrop/internal/webcontract"
	"github.com/mrRedSun/redrop/pkg/api"
)

// The code browser (docs/design/share-frontend.md, "Code browsing contract"):
// redrop-owned views of a plaintext snapshot's stored files, at
// webcontract.BrowsePath and the text-only webcontract.SourcePath. They never
// change what the artifact's own URLs answer. Both run after the same access
// decision as content; every refusal is the uniform miss.
const (
	paramCursor = "redrop-cursor" // the next page of a directory listing
	paramView   = "redrop-view"   // a Markdown file's "rendered" or "source" view

	viewRendered = "rendered"
	viewSource   = "source"

	// sourceWriteTimeout bounds how long a slow client may hold a source
	// stream and its open blob.
	sourceWriteTimeout = 2 * time.Minute

	// typedPolicy is the policy of the typed responses, JSON and source text:
	// they are fetched by the page's script, never shown or run as documents.
	typedPolicy = "default-src 'none'; sandbox"
)

// browsable reports whether a's links can have server-rendered code browser
// views: stored plaintext files. Tunnels have no stored files, and an
// end-to-end encrypted artifact's paths are unknown to the server: its
// links have the encrypted code browser instead (e2eBrowse).
func browsable(a *store.Artifact) bool { return sharing.KindOf(a).PlaintextFiles() }

// browseLink is the "Browse files" destination for p of snap: the directory
// p ("" for the root) of a bundle, or the file p of a single-file artifact,
// when snap is open to browsing (sharing.BrowseOpen), pinned to an older
// version when one is shown. It is "" for any other kind of artifact.
func (h *ArtifactHandler) browseLink(ctx context.Context, a *store.Artifact, snap sharing.Snapshot, p string) string {
	if (snap.Kind != api.KindBundle && snap.Kind != api.KindFile) || !h.sharing.BrowseOpen(ctx, a, snap) {
		return ""
	}
	q := browseQuery{}
	if snap.Version != a.CurrentVersion {
		q.version = snap.Version
	}
	return browseHref(p, q, nil)
}

// requestedSnapshot selects the snapshot a browse or source request names:
// the current one, or ?redrop-version=N under SelectVersion's rule. required
// demands the parameter.
func (h *ArtifactHandler) requestedSnapshot(r *http.Request, a *store.Artifact, required bool) (sharing.Snapshot, error) {
	v, given := r.URL.Query()[webcontract.ParamVersion]
	switch {
	case !given && !required:
		return sharing.CurrentSnapshot(a), nil
	case len(v) != 1:
		return sharing.Snapshot{}, sharing.ErrVersionUnavailable
	default:
		return h.selectVersion(r.Context(), a, v[0])
	}
}

// previewSnapshot is requestedSnapshot for a snapshot whose files are open
// to browsing (sharing.BrowseOpen). An answer of false has already sent the
// miss.
func (h *ArtifactHandler) previewSnapshot(w http.ResponseWriter, r *http.Request, a *store.Artifact, required bool) (sharing.Snapshot, bool) {
	snap, err := h.requestedSnapshot(r, a, required)
	if err != nil || !h.sharing.BrowseOpen(r.Context(), a, snap) {
		h.miss(w, r)
		return sharing.Snapshot{}, false
	}
	return snap, true
}

// browse answers the browse route: a directory listing or a file view, or
// the folder column's JSON listing of a directory.
func (h *ArtifactHandler) browse(w http.ResponseWriter, r *http.Request, a *store.Artifact) {
	if sharing.KindOf(a).Encrypted() {
		h.e2eBrowse(w, r, a)
		return
	}
	route, p, err := parsePreviewPath(r.URL.EscapedPath())
	if err != nil || route != browseRoute || !browsable(a) {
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
	if r.URL.Query().Has(webcontract.ParamVersion) {
		q.version = snap.Version
	}
	dir := p == "" || strings.HasSuffix(p, "/")
	tree := r.URL.Query().Get(webcontract.ParamFormat) == webcontract.FormatTree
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
func (h *ArtifactHandler) listPage(ctx context.Context, snap sharing.Snapshot, dir, cursor string) (sharing.DirectoryPage, error) {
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
func (h *ArtifactHandler) previewFailed(w http.ResponseWriter, r *http.Request, err error) {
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
	maps.Copy(v, extra)
	return browseHref(dir, q, v)
}

// newTreeView is the folder column for dir's page: its rows, the way up and
// the next page. base is where the snapshot's raw files are served, and
// active the file shown beside the column, if any.
func newTreeView(dir string, page sharing.DirectoryPage, base string, q browseQuery, active string) treeView {
	t := treeView{Heading: "/" + dir, Rows: rowsFor(page.Entries, dir, base, q, active), Next: nextHref(dir, page, q, nil)}
	if dir != "" {
		t.Parent = browseHref(parentDir(dir), q, nil)
	}
	return t
}

func (h *ArtifactHandler) browseDir(w http.ResponseWriter, r *http.Request, a *store.Artifact, d sharing.Decision, snap sharing.Snapshot, dir string, q browseQuery) {
	ctx := r.Context()
	cursor := r.URL.Query().Get(paramCursor)
	page, err := h.listPage(ctx, snap, dir, cursor)
	if err != nil {
		h.previewFailed(w, r, err)
		return
	}
	tree := newTreeView(dir, page, snapshotBase(snap, a.CurrentVersion), q, "")
	view := &dirView{Path: "/" + dir, Rows: tree.Rows, Next: tree.Next}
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
			view.Readme.Text = escapeSource(view.Readme.Decoded)
		}
	}
	h.countView(w, r, a, d)
	model := h.browseModel(r, a, snap, dir, q)
	model.Tree, model.Dir = tree, view
	h.renderBrowse(w, a, model)
}

func (h *ArtifactHandler) browseFile(w http.ResponseWriter, r *http.Request, a *store.Artifact, d sharing.Decision, snap sharing.Snapshot, p string, q browseQuery) {
	ctx := r.Context()
	f, err := h.sharing.PreviewFile(ctx, snap, p)
	if apperr.KindOf(err) == apperr.KindNotFound {
		// A directory named without its slash goes to its listing, like the
		// artifact's own directories.
		if page, listErr := h.sharing.ListDirPage(ctx, snap, p+"/", ""); listErr == nil && len(page.Entries) > 0 {
			if to := browseHref(p+"/", q, withoutValues(r.URL.Query(), webcontract.ParamVersion)); to != "" {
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
	view.Lines = sourceLines(view.Decoded)
	h.countView(w, r, a, d)
	model := h.browseModel(r, a, snap, p, q)
	model.Tree, model.File = newTreeView(dir, page, snapshotBase(snap, a.CurrentVersion), q, p), view
	h.renderBrowse(w, a, model)
}

// textView reads f's SSR preview into a view: a file view escapes its text
// into numbered lines, a README into Text.
func (h *ArtifactHandler) textView(ctx context.Context, a *store.Artifact, snap sharing.Snapshot, f *store.File, q browseQuery, choice string) (*textView, error) {
	result, err := h.sharing.PreviewText(ctx, f)
	if err != nil {
		return nil, err
	}
	view := &textView{
		Name: f.Path, Href: browseHref(f.Path, q, nil),
		Source: sourceHref(f.Path, snap.Version), ETag: blobETag(f), Size: f.Size, Type: typeOf(f.Path),
		textPreview: newTextPreview(result, rawHref(f.Path, snapshotBase(snap, a.CurrentVersion))),
	}
	if sharing.IsMarkdownPath(f.Path) && result.State == sharing.PreviewText {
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
func (h *ArtifactHandler) browseModel(r *http.Request, a *store.Artifact, snap sharing.Snapshot, p string, q browseQuery) *browsePage {
	model := &browsePage{
		Title: a.Title, Crumbs: browseCrumbs(a.Title, p, q), Version: snap.Version,
		Page: rawHref(p, ""), // the matching artifact path at its current version, for feedback
		Pin:  h.sharing.OldVersionsOpen(a),
	}
	if model.Title == "" {
		model.Title = "Files"
		model.Crumbs[0].Name = "Files"
	}
	showPanel := h.sharing.InfoShown(a) && !h.sharing.Direct(a, h.cookieValue(r, cookieDirect))
	if showPanel || snap.Version != a.CurrentVersion {
		info := h.sharing.ViewerInfo(r.Context(), a, snap)
		model.Notice = noticeFor(info, withoutParams(r.URL, webcontract.ParamVersion))
		if showPanel {
			panel := panelFor(info, r.URL)
			panel.Feedback = h.sharing.FeedbackOpen(a)
			panel.Report = h.reportLink(a, r)
			model.Info = &panel
		}
	}
	if h.pages.assets != nil {
		model.Highlight = h.pages.assets.Worker(ui.HighlightWorker)
		model.Markdown = h.pages.assets.Worker(ui.MarkdownWorker)
	}
	return model
}

// renderBrowse writes the page under the code browser profile (browsePolicy).
func (h *ArtifactHandler) renderBrowse(w http.ResponseWriter, a *store.Artifact, model *browsePage) {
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

// treeEntry is one entry of the folder column's JSON listing, from the same
// row the server-rendered column and listing use. Its icon is one of
// webcontract.FileTypeIcons.
type treeEntry struct {
	Name   string `json:"name"`
	Dir    bool   `json:"dir"`
	Size   int64  `json:"size"`
	Icon   string `json:"icon"`
	Label  string `json:"label"`
	Browse string `json:"browse"`
	Raw    string `json:"raw,omitempty"`
	Tree   string `json:"tree,omitempty"`
}

func (row browseRow) treeEntry() treeEntry {
	return treeEntry{Name: row.Name, Dir: row.IsDir, Size: row.Size, Icon: row.Type.Icon, Label: row.Type.Label, Browse: row.Href, Raw: row.Raw, Tree: row.Tree}
}

// setTypedHeaders marks a response the page's script fetches, not a document:
// the given type, no capabilities, and readable by this origin only.
func setTypedHeaders(hd http.Header, contentType string) {
	hd.Set("Content-Type", contentType)
	hd.Set("Content-Security-Policy", typedPolicy)
	hd.Set("Cross-Origin-Resource-Policy", "same-origin")
}

// browseTree answers the folder column's request for one directory page as
// JSON. It never counts a view or records a gate impression.
func (h *ArtifactHandler) browseTree(w http.ResponseWriter, r *http.Request, a *store.Artifact, snap sharing.Snapshot, dir string, q browseQuery) {
	page, err := h.listPage(r.Context(), snap, dir, r.URL.Query().Get(paramCursor))
	if err != nil {
		h.previewFailed(w, r, err)
		return
	}
	out := struct {
		Entries []treeEntry `json:"entries"`
		Next    string      `json:"next"`
	}{Entries: []treeEntry{}, Next: nextHref(dir, page, q, url.Values{webcontract.ParamFormat: {webcontract.FormatTree}})}
	for _, row := range rowsFor(page.Entries, dir, snapshotBase(snap, a.CurrentVersion), q, "") {
		out.Entries = append(out.Entries, row.treeEntry())
	}
	setTypedHeaders(w.Header(), "application/json; charset=utf-8")
	json.NewEncoder(w).Encode(out)
}

// source answers the source route, ?redrop-version=N: the file's text prefix
// within the enhanced preview cap, never executed and never counted. Every
// request repeats the access and version decision; the ETag is only a
// snapshot precondition, not a grant.
func (h *ArtifactHandler) source(w http.ResponseWriter, r *http.Request, a *store.Artifact) {
	route, p, err := parsePreviewPath(r.URL.EscapedPath())
	if err != nil || route != sourceRoute || !browsable(a) {
		h.miss(w, r)
		return
	}
	// A typed fetch, not a page: no gate page and no gate impression.
	if _, ok := h.admitAs(w, r, a, false); !ok {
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
	etag := blobETag(f)
	hd := w.Header()
	setTypedHeaders(hd, "text/plain; charset=utf-8")
	if match := r.Header.Get("If-Match"); match != "" && !etagListHas(match, etag) {
		http.Error(w, "the file changed", http.StatusPreconditionFailed)
		return
	}
	hd.Set("ETag", etag)
	if etagListHas(r.Header.Get("If-None-Match"), etag) {
		w.WriteHeader(http.StatusNotModified)
		return
	}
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
func (h *ArtifactHandler) streamSource(w http.ResponseWriter, r *http.Request, f *store.File) {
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
	route, _, err := parsePreviewPath(escaped)
	return err == nil && route == browseRoute
}
