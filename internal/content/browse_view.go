package content

import (
	"html/template"
	"net/url"
	"path"
	"strconv"
	"strings"

	"github.com/mrRedSun/redrop/internal/sharing"
	"github.com/mrRedSun/redrop/internal/store"
	"github.com/mrRedSun/redrop/pkg/api"
)

// The code browser's typed page model (browse.html). Every URL in it is built
// by sharing.BuildPreviewPath or url.PathEscape and selfRef, never from a
// request string, and every text value is escaped by html/template.

// browseQuery is the version choice a page's links keep: the page's own
// redrop-version when it was given, so default links follow the current
// version and pinned views stay pinned.
type browseQuery struct {
	version int // 0: links follow the current version
}

func (q browseQuery) encode(extra url.Values) string {
	v := url.Values{}
	for name, values := range extra {
		v[name] = values
	}
	if q.version > 0 {
		v.Set(paramVersion, strconv.Itoa(q.version))
	}
	return v.Encode()
}

// browseHref is the code browser URL of a decoded artifact path ("" or
// ending in "/" for a directory), or "" when BuildPreviewPath refuses the
// name: such files are linked raw only.
func browseHref(p string, q browseQuery, extra url.Values) string {
	escaped, err := sharing.BuildPreviewPath(sharing.BrowseRoute, p)
	if err != nil {
		return ""
	}
	return selfRef(withQuery(escaped, q.encode(extra)))
}

// sourceHref is the source endpoint URL of a file, always pinned to the
// snapshot the page rendered.
func sourceHref(p string, version int) string {
	escaped, err := sharing.BuildPreviewPath(sharing.SourceRoute, p)
	if err != nil {
		return ""
	}
	return selfRef(escaped + "?" + paramVersion + "=" + strconv.Itoa(version))
}

// rawHref is the stored file's own URL: under the version path for an older
// version, so it never changes the response of the artifact's URLs.
func rawHref(p string, snap sharing.Snapshot, current int) string {
	segments := strings.Split(p, "/")
	for i, s := range segments {
		segments[i] = url.PathEscape(s)
	}
	base := ""
	if snap.Version != current {
		base = versionBase(snap.Version)
	}
	return selfRef(base + "/" + strings.Join(segments, "/"))
}

// parentDir is the directory holding p ("" at the root), ending in "/".
func parentDir(p string) string {
	p = strings.TrimSuffix(p, "/")
	if i := strings.LastIndexByte(p, '/'); i >= 0 {
		return p[:i+1]
	}
	return ""
}

// baseName is p's last segment, without a directory's trailing slash.
func baseName(p string) string {
	return path.Base("/" + strings.TrimSuffix(p, "/"))
}

type crumb struct {
	Name string
	Href string // "" for the current page
}

// crumbs are the root (the artifact's title) and each directory down to p.
func crumbs(title, p string, q browseQuery) []crumb {
	out := []crumb{{Name: title, Href: browseHref("", q, nil)}}
	dir := ""
	parts := strings.Split(strings.TrimSuffix(p, "/"), "/")
	if p == "" {
		parts = nil
	}
	for i, part := range parts {
		last := i == len(parts)-1
		if last && !strings.HasSuffix(p, "/") {
			out = append(out, crumb{Name: part})
			break
		}
		dir += part + "/"
		out = append(out, crumb{Name: part, Href: browseHref(dir, q, nil)})
	}
	out[len(out)-1].Href = ""
	return out
}

// fileType is a file's text label and decorative icon. The label is what
// tells the type; the icon only repeats it.
type fileType struct {
	Label string
	Icon  string
}

var typesByExtension = map[string]fileType{
	".go": {"Go", "code"}, ".js": {"JavaScript", "code"}, ".mjs": {"JavaScript", "code"}, ".cjs": {"JavaScript", "code"},
	".jsx": {"JavaScript", "code"}, ".ts": {"TypeScript", "code"}, ".mts": {"TypeScript", "code"}, ".cts": {"TypeScript", "code"},
	".tsx": {"TypeScript", "code"}, ".html": {"HTML", "code"}, ".htm": {"HTML", "code"}, ".xml": {"XML", "code"},
	".css": {"CSS", "code"}, ".json": {"JSON", "code"}, ".sh": {"Shell script", "code"}, ".bash": {"Shell script", "code"},
	".zsh": {"Shell script", "code"}, ".py": {"Python", "code"}, ".yml": {"YAML", "code"}, ".yaml": {"YAML", "code"},
	".md": {"Markdown", "document"}, ".markdown": {"Markdown", "document"}, ".diff": {"Diff", "code"}, ".patch": {"Diff", "code"},
	".txt": {"Text", "document"}, ".log": {"Text", "document"}, ".svg": {"SVG image", "image"},
}

func typeOf(name, contentType string) fileType {
	if t, ok := typesByExtension[strings.ToLower(path.Ext(name))]; ok {
		return t
	}
	switch mime := strings.Split(contentType, ";")[0]; {
	case strings.HasPrefix(mime, "image/"):
		return fileType{"Image", "image"}
	case strings.HasPrefix(mime, "text/"):
		return fileType{"Text", "document"}
	}
	return fileType{"File", "file"}
}

var folderType = fileType{"Folder", "folder"}

// iconPaths are the shared registry's file-type icons (web/shared/ui/icons.ts),
// drawn as decorative inline SVG next to a text label.
var iconPaths = map[string]string{
	"folder":   "M3 6a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z",
	"file":     "M14 3H6a1 1 0 0 0-1 1v16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V8ZM14 3v5h5",
	"code":     "M14 3H6a1 1 0 0 0-1 1v16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V8ZM14 3v5h5M10 12l-2 2 2 2M14 12l2 2-2 2",
	"document": "M14 3H6a1 1 0 0 0-1 1v16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V8ZM14 3v5h5M9 13h6M9 17h6",
	"image":    "M4 4h16v16H4ZM4 16l5-5 4 4 2-2 5 5M15 9h.01",
}

// browseRow is one directory entry in the listing or the folder column.
type browseRow struct {
	Name   string
	Href   string // code browser view; "" when the name cannot be browsed
	Raw    string // the stored file, files only
	Tree   string // the folder column's JSON listing, directories only
	Type   fileType
	Size   int64
	IsDir  bool
	Active bool
}

// rowsFor builds the rows of dir's page. active is the file shown beside the
// folder column, if any.
func rowsFor(entries []sharing.DirEntry, dir string, snap sharing.Snapshot, current int, q browseQuery, active string) []browseRow {
	rows := make([]browseRow, 0, len(entries))
	for _, e := range entries {
		p := dir + e.Name
		row := browseRow{Name: e.Name, Size: e.Size, IsDir: e.IsDir, Active: p == active}
		if e.IsDir {
			row.Href = browseHref(p+"/", q, nil)
			if row.Href != "" {
				row.Tree = browseHref(p+"/", q, url.Values{paramFormat: {formatTree}})
			}
			row.Type = folderType
		} else {
			row.Href = browseHref(p, q, nil)
			row.Raw = rawHref(p, snap, current)
			row.Type = typeOf(e.Name, "")
		}
		rows = append(rows, row)
	}
	return rows
}

// codeLine is one numbered source line; HTML is the escaped text with its
// line ending, carriage returns as character references so the DOM keeps
// the original bytes (the HTML parser would turn a raw CR into LF).
type codeLine struct {
	N    int
	HTML template.HTML
}

// sourceLines splits a preview into display lines the way the frontend's
// lines.ts does: CRLF, lone CR and LF each end a line, and a final newline
// does not start an empty line. Line endings stay in their line's text.
func sourceLines(text string) []codeLine {
	var out []codeLine
	for start := 0; start < len(text); {
		end := strings.IndexAny(text[start:], "\r\n")
		if end < 0 {
			end = len(text)
		} else {
			end += start + 1
			if text[end-1] == '\r' && end < len(text) && text[end] == '\n' {
				end++
			}
		}
		out = append(out, codeLine{N: len(out) + 1, HTML: escapeSource(text[start:end])})
		start = end
	}
	return out
}

// escapeSource escapes text for an element body, CR included.
func escapeSource(text string) template.HTML {
	return template.HTML(strings.ReplaceAll(template.HTMLEscapeString(text), "\r", "&#13;"))
}

// browsePage is browse.html's model.
type browsePage struct {
	Title      string
	Crumbs     []crumb
	OldVersion int    // the older version shown, 0 for the current one
	Latest     string // this view without the version
	Version    int    // the snapshot shown, for page data
	Page       string // the matching artifact path, for feedback
	Pin        bool   // version-pinned links may be offered
	Highlight  string // the highlighter worker, "" without a build
	Markdown   string // the Markdown worker, "" without a build
	Tree       treeView
	Dir        *dirView
	File       *textView
	Info       *panelData
}

type treeView struct {
	Heading string
	Parent  string // the parent directory's view, "" at the root
	Rows    []browseRow
	Next    string
}

type dirView struct {
	Path   string // "/" + decoded directory
	Rows   []browseRow
	Next   string
	Readme *textView
}

// textView is a bounded text preview: a file's source or a README.
type textView struct {
	Name     string
	Href     string // the file's own browse view
	Raw      string
	Download string
	Source   string // the source endpoint, pinned to this snapshot
	ETag     string
	Size     int64
	Type     fileType
	sharing.PreviewSummary
	Lines    []codeLine    // file views
	Text     template.HTML // README views: the escaped preview
	Markdown *markdownView
	text     string // the decoded preview, never rendered unescaped
}

// Complete reports a preview holding the whole file.
func (t *textView) Complete() bool {
	return t.State == sharing.PreviewEmpty || (t.State == sharing.PreviewText && !t.Truncated)
}

// markdownView is the rendered/source switch of a Markdown file, as real
// links with a query choice. The page always holds the escaped source; JS
// replaces it with the sanitized rendering when Rendered is chosen.
type markdownView struct {
	Rendered     bool
	RenderedHref string
	SourceHref   string
	Images       string // JSON array of the snapshot's image files
}

// browseLink is the "Browse files" destination for dir of snap: eligible
// plaintext bundles only, pinned to an older version when one is shown.
func browseLink(a *store.Artifact, snap sharing.Snapshot, dir string) string {
	if snap.Kind != api.KindBundle || snap.E2E || !browsable(a) {
		return ""
	}
	q := browseQuery{}
	if snap.Version != a.CurrentVersion {
		q.version = snap.Version
	}
	return browseHref(dir, q, nil)
}
