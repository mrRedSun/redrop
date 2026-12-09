package content

import (
	"html/template"
	"maps"
	"net/url"
	"path"
	"strconv"
	"strings"

	"github.com/mrRedSun/redrop/internal/sharing"
	"github.com/mrRedSun/redrop/internal/webcontract"
)

// The code browser's typed page model (browse.html). Its links are built from
// stored paths only: view URLs by buildPreviewPath, raw ones by
// sharing.EscapeArtifactPath, both through selfRef; the version bar's and the
// info panel's links keep the request's own escaped path and query, minus
// parameters, so they too stay on this origin. Every text value is escaped by
// html/template.

// browseQuery is the version choice a page's links keep: the page's own
// redrop-version when it was given, so default links follow the current
// version and pinned views stay pinned.
type browseQuery struct {
	version int // 0: links follow the current version
}

func (q browseQuery) encode(extra url.Values) string {
	v := url.Values{}
	maps.Copy(v, extra)
	if q.version > 0 {
		v.Set(webcontract.ParamVersion, strconv.Itoa(q.version))
	}
	return v.Encode()
}

// browseHref is the code browser URL of a decoded artifact path ("" or
// ending in "/" for a directory), or "" when buildPreviewPath refuses the
// name: such files are linked raw only.
func browseHref(p string, q browseQuery, extra url.Values) string {
	escaped, err := buildPreviewPath(browseRoute, p)
	if err != nil {
		return ""
	}
	return selfRef(withQuery(escaped, q.encode(extra)))
}

// sourceHref is the source endpoint URL of a file, always pinned to the
// snapshot the page rendered.
func sourceHref(p string, version int) string {
	escaped, err := buildPreviewPath(sourceRoute, p)
	if err != nil {
		return ""
	}
	return selfRef(withQuery(escaped, url.Values{webcontract.ParamVersion: {strconv.Itoa(version)}}.Encode()))
}

// rawHref is the stored file's own URL below base, where its snapshot's files
// are served (see snapshotBase).
func rawHref(p, base string) string {
	return selfRef(base + "/" + sharing.EscapeArtifactPath(p))
}

// downloadHref is the raw URL that downloads instead of showing.
func downloadHref(raw string) string { return raw + "?download" }

// snapshotBase is where snap's files are served: "" for the current version,
// else under its own version path, so a raw link never changes the response
// of the artifact's URLs.
func snapshotBase(snap sharing.Snapshot, current int) string {
	if snap.Version == current {
		return ""
	}
	return versionBase(snap.Version)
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

// fileType is a file's text label and decorative icon. The label is what
// tells the type; the icon only repeats it. The table below is the only one:
// server-rendered rows, the file head and the folder column's JSON all take
// it from here, and the browser takes it from them.
type fileType struct {
	Label string
	Icon  string // one of webcontract.FileTypeIcons
}

// Prose reports a type whose lines wrap by default: documents and plain text.
func (t fileType) Prose() bool { return t.Icon == "document" }

var typesByExtension = map[string]fileType{
	".go": {"Go", "code"}, ".js": {"JavaScript", "code"}, ".mjs": {"JavaScript", "code"}, ".cjs": {"JavaScript", "code"},
	".jsx": {"JavaScript", "code"}, ".ts": {"TypeScript", "code"}, ".mts": {"TypeScript", "code"}, ".cts": {"TypeScript", "code"},
	".tsx": {"TypeScript", "code"}, ".html": {"HTML", "code"}, ".htm": {"HTML", "code"}, ".xml": {"XML", "code"},
	".css": {"CSS", "code"}, ".json": {"JSON", "code"}, ".sh": {"Shell script", "code"}, ".bash": {"Shell script", "code"},
	".zsh": {"Shell script", "code"}, ".py": {"Python", "code"}, ".yml": {"YAML", "code"}, ".yaml": {"YAML", "code"},
	".md": {"Markdown", "document"}, ".markdown": {"Markdown", "document"}, ".diff": {"Diff", "code"}, ".patch": {"Diff", "code"},
	".txt": {"Text", "document"}, ".text": {"Text", "document"}, ".log": {"Text", "document"}, ".svg": {"SVG image", "image"},
	".png": {"Image", "image"}, ".jpg": {"Image", "image"}, ".jpeg": {"Image", "image"}, ".gif": {"Image", "image"},
	".webp": {"Image", "image"}, ".avif": {"Image", "image"}, ".ico": {"Image", "image"},
}

var (
	folderType = fileType{"Folder", "folder"}
	otherType  = fileType{"File", "file"}
)

// typeOf is the type of the file called name, by its extension.
func typeOf(name string) fileType {
	if t, ok := typesByExtension[strings.ToLower(path.Ext(name))]; ok {
		return t
	}
	return otherType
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
// folder column, if any; base is where the snapshot's raw files are served.
func rowsFor(entries []sharing.DirEntry, dir, base string, q browseQuery, active string) []browseRow {
	rows := make([]browseRow, 0, len(entries))
	for _, e := range entries {
		p := dir + e.Name
		row := browseRow{Name: e.Name, Size: e.Size, IsDir: e.IsDir, Active: p == active}
		if e.IsDir {
			row.Href = browseHref(p+"/", q, nil)
			if row.Href != "" {
				row.Tree = browseHref(p+"/", q, url.Values{webcontract.ParamFormat: {webcontract.FormatTree}})
			}
			row.Type = folderType
		} else {
			row.Href = browseHref(p, q, nil)
			row.Raw = rawHref(p, base)
			row.Type = typeOf(e.Name)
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
	Title     string
	Crumbs    []crumb
	Notice    versionNotice // the bar above an older version's view
	Version   int           // the snapshot shown, for page data
	Page      string        // the matching artifact path, for feedback
	Pin       bool          // version-pinned links may be offered
	Highlight string        // the highlighter worker, "" without a build
	Markdown  string        // the Markdown worker, "" without a build
	Tree      treeView
	Dir       *dirView
	File      *textView
	Info      *panelData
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

// textView is a bounded text preview in the code browser: a file's source or
// a README.
type textView struct {
	Name     string
	Href     string // the file's own browse view
	Source   string // the source endpoint, pinned to this snapshot
	ETag     string
	Size     int64
	Type     fileType
	Lines    []codeLine    // file views
	Text     template.HTML // README views: the escaped preview
	Markdown *markdownView
	textPreview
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
