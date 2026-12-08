package content

import (
	"bytes"
	"context"
	"crypto/sha256"
	"embed"
	"encoding/base64"
	"fmt"
	"html/template"
	"net/http"
	"net/url"
	"strings"
	"time"

	"github.com/mrRedSun/redrop/internal/config"
	"github.com/mrRedSun/redrop/internal/content/ui"
	"github.com/mrRedSun/redrop/internal/dashpaths"
	"github.com/mrRedSun/redrop/internal/sharing"
	"github.com/mrRedSun/redrop/internal/store"
	"github.com/mrRedSun/redrop/pkg/api"
)

//go:embed templates/*.html templates/style.css
var templateFS embed.FS

type pages struct {
	assets *ui.Assets
	cfg    *config.Config
	tmpl   *template.Template
	css    template.CSS
	csp    string
	// gateCSP is csp plus the gate's one inline script, pinned by hash.
	gateCSP string
	// pageDirectives are the default policy's directives after style-src,
	// shared with the file page's policy (see pagePolicy).
	pageDirectives []string
}

// The viewer's static files, served on every content host. viewer.css
// styles every viewer and file page until page CSS moves into the share
// build; viewer.js is the legacy script, loaded only by the end-to-end
// encrypted viewer page (see static/viewer.js).
const (
	viewerJS  = reservedPrefix + "viewer.js"
	viewerCSS = reservedPrefix + "viewer.css"
)

// pagePolicy builds the Content-Security-Policy of a server page without
// scripts: nothing by default, style-src from styles, then directives.
func pagePolicy(styles string, directives ...string) string {
	parts := []string{"default-src 'none'"}
	if styles != "" {
		parts = append(parts, "style-src "+styles)
	}
	return strings.Join(append(parts, directives...), "; ")
}

// legacyViewerPolicy is the policy of the end-to-end encrypted viewer page:
// the viewer's legacy script and stylesheet pinned to their paths on self
// (this origin), after the given reserved scripts.
func legacyViewerPolicy(self string, scripts []string, directives ...string) string {
	src := "script-src"
	for _, s := range scripts {
		src += " " + self + s
	}
	src += " " + self + viewerJS
	return pagePolicy(self+viewerCSS, append([]string{src}, directives...)...)
}

// entryPolicy is the policy of a page that loads a share build entry from
// origin: style-src is styles plus the entry's stylesheets, and script-src
// lists exactly the entry's scripts, lazy chunks included. Without a build
// (offline administration) the page has no script-src and runs no script.
func entryPolicy(origin, styles string, entry ui.Entry, directives ...string) string {
	styles = strings.TrimSpace(styles + exactSources(origin, entry.Styles))
	if len(entry.Scripts) > 0 {
		directives = append([]string{"script-src" + exactSources(origin, entry.Scripts)}, directives...)
	}
	return pagePolicy(styles, directives...)
}

// exactSources lists URL paths as CSP sources on origin, one exact URL each
// and never 'self', a directory or a wildcard. Each item starts with a
// space. Paths come from a validated manifest, which admits no character
// that could end a source or a directive.
func exactSources(origin string, paths []string) string {
	var b strings.Builder
	for _, path := range paths {
		b.WriteString(" " + origin + path)
	}
	return b.String()
}

func newPages(cfg *config.Config, assets *ui.Assets) *pages {
	css, err := templateFS.ReadFile("templates/style.css")
	if err != nil {
		panic(err)
	}
	t := template.Must(template.New("").Funcs(template.FuncMap{
		"bytes":    humanBytes,
		"icon":     func(name string) string { return iconPaths[name] },
		"baseName": baseName,
		"iso":      func(t time.Time) string { return t.UTC().Format(time.RFC3339) },
		"utc":      func(t time.Time) string { return t.UTC().Format("2 Jan 2006, 15:04 UTC") },
	}).ParseFS(templateFS, "templates/*.html"))
	directives := []string{"img-src 'self'", "media-src 'self'", "frame-src 'self'", "form-action 'self'", "base-uri 'none'", "frame-ancestors 'self' " + cfg.PublicOrigin()}
	gate := append([]string{"script-src '" + gateScriptHash() + "'"}, directives...)
	return &pages{
		assets:         assets,
		cfg:            cfg,
		tmpl:           t,
		css:            template.CSS(css),
		csp:            pagePolicy("'unsafe-inline'", directives...),
		gateCSP:        pagePolicy("'unsafe-inline'", gate...),
		pageDirectives: directives,
	}
}

// gateScriptHash is the CSP source of gate.html's inline script, which
// keeps the link's fragment through the gate (DESIGN.md "End-to-end
// encrypted links", "What still works").
func gateScriptHash() string {
	b, err := templateFS.ReadFile("templates/gate.html")
	if err != nil {
		panic(err)
	}
	_, script, ok := strings.Cut(string(b), "<script>")
	script, _, ok2 := strings.Cut(script, "</script>")
	if !ok || !ok2 {
		panic("gate.html has no inline script")
	}
	sum := sha256.Sum256([]byte(script))
	return "sha256-" + base64.StdEncoding.EncodeToString(sum[:])
}

type pageData struct {
	Title    string
	CSS      template.CSS
	IconBase string // "" leaves the icon to the browser's /favicon.ico request
	Data     any
	Assets   ui.Entry // empty on legacy pages, gates and messages
}

// Icon links for server-rendered pages.
const (
	serverIcons   = reservedPrefix // redrop's own pages: always the redrop icon (reserved, so never an artifact file)
	artifactIcons = ""             // pages showing artifact content: /favicon.ico decides
)

// render writes a server page with the default policy.
func (p *pages) render(w http.ResponseWriter, status int, name, title, icons string, data any) {
	p.renderWithCSP(w, status, name, title, icons, data, p.csp)
}

// renderWithCSP writes a server page with its own policy.
func (p *pages) renderWithCSP(w http.ResponseWriter, status int, name, title, icons string, data any, csp string) {
	p.renderAssets(w, status, name, title, icons, data, csp, ui.Entry{})
}

// entry returns a share build entry's tags and policy sources, or no entry
// when the handler has no build (offline administration, which serves no
// pages): the page then loads no script, as before the share build.
func (p *pages) entry(name string) ui.Entry {
	if p.assets == nil {
		return ui.Entry{}
	}
	return p.assets.Entry(name)
}

// renderAssets writes a server page that loads a share build entry. csp must
// allow the entry; see entryPolicy.
func (p *pages) renderAssets(w http.ResponseWriter, status int, name, title, icons string, data any, csp string, assets ui.Entry) {
	var buf bytes.Buffer
	if err := p.tmpl.ExecuteTemplate(&buf, name, pageData{Title: title, CSS: p.css, IconBase: icons, Data: data, Assets: assets}); err != nil {
		http.Error(w, "internal error", http.StatusInternalServerError)
		return
	}
	h := w.Header()
	h.Set("Content-Type", "text/html; charset=utf-8")
	h.Set("Content-Security-Policy", csp)
	w.WriteHeader(status)
	w.Write(buf.Bytes())
}

func (p *pages) message(w http.ResponseWriter, status int, heading, body string) {
	p.render(w, status, "message.html", "redrop", serverIcons, map[string]string{"Heading": heading, "Body": body})
}

func (p *pages) notFound(w http.ResponseWriter) {
	p.message(w, http.StatusNotFound, "Not found", "This link doesn't exist, or it has expired.")
}

// gate never reveals the artifact title or kind (link previews see it too).
func (p *pages) gate(w http.ResponseWriter, status int, a *store.Artifact, errMsg, next string) {
	remaining := 0
	if a.MaxViews > 0 {
		remaining = a.MaxViews - a.Views
	}
	p.renderWithCSP(w, status, "gate.html", "Shared link", serverIcons, map[string]any{
		"Password": a.PasswordHash != "", "Remaining": remaining, "Error": errMsg, "Next": next,
		"Action": "/" + api.ReservedPrefix + "/open",
		"Report": p.reportLink(strings.TrimSuffix(p.cfg.ArtifactURL(a.Slug), "/") + selfRef(next)),
	}, p.gateCSP)
}

// reportLink is the app origin's report form for page, a URL on an
// artifact host (DESIGN.md "Abuse handling"). The page travels in the
// fragment, which the browser never sends to a server; "" links the form
// without a page.
func (p *pages) reportLink(page string) string {
	link := p.cfg.PublicOrigin() + dashpaths.Report
	if page != "" {
		link += "#url=" + url.QueryEscape(page)
	}
	return link
}

type fileData struct {
	Name, Type, Raw, Download string
	Size                      int64
	Image, Video, Audio, PDF  bool
	Text                      string
	Truncated                 bool
	Info                      *panelData // nil without the info button
	OldVersion                int        // the older version shown, 0 for the current one
	Latest                    string
}

// fileViewer renders redrop's own page for a file artifact, with the info
// panel rendered natively when info is set. base is where the shown
// version's files are served ("" for the current version); self is this
// origin, for the policy that allows the file entry and viewer.css. The
// entry's lazy media chunk is in the policy on every file page; it is only
// requested on media previews.
func (p *pages) fileViewer(ctx context.Context, w http.ResponseWriter, sh *sharing.Service, f *store.File, self, base string, info *sharing.ViewerInfo, feedback bool, report string) {
	ct := f.ContentType
	raw := selfRef(base + "/" + url.PathEscape(f.Path))
	d := fileData{Name: f.Path, Type: strings.Split(ct, ";")[0], Raw: raw, Download: raw + "?download", Size: f.Size, Latest: "/"}
	switch {
	case strings.HasPrefix(ct, "image/"):
		d.Image = true
	case strings.HasPrefix(ct, "video/"):
		d.Video = true
	case strings.HasPrefix(ct, "audio/"):
		d.Audio = true
	case strings.HasPrefix(ct, "application/pdf"):
		d.PDF = true
	case strings.HasPrefix(ct, "text/") || strings.HasPrefix(ct, "application/json") || strings.HasPrefix(ct, "application/xml"):
		// The SSR budget of the share-preview policy. A read error or a
		// binary prefix shows no preview; Open raw and Download remain.
		if preview, err := sh.PreviewText(ctx, f); err == nil && preview.State == sharing.PreviewText {
			d.Text, d.Truncated = preview.Text, preview.Truncated
		}
	}
	directives := p.pageDirectives
	if feedback {
		directives = append(directives[:len(directives):len(directives)], feedbackConnect(self))
	}
	entry := p.entry(ui.FileEntry)
	csp := entryPolicy(self, "'unsafe-inline' "+self+viewerCSS, entry, directives...)
	if info != nil {
		// The file page lives at "/" only; its version links point there.
		panel := panelFor(*info, &url.URL{Path: "/"})
		panel.Feedback = feedback
		panel.Report = report
		d.Info = &panel
		if info.Version != info.Current {
			d.OldVersion = info.Version
		}
	}
	p.renderAssets(w, http.StatusOK, "file.html", f.Path, artifactIcons, d, csp, entry)
}

type listItem struct {
	Name, Href string
	Size       int64
	IsDir      bool
}

// listing renders a directory listing of stored files; browse is its code
// browser view, "" when it has none. Its rows stay raw file links.
func (p *pages) listing(w http.ResponseWriter, dir string, entries []sharing.DirEntry, browse string) {
	items := make([]listItem, 0, len(entries))
	for _, e := range entries {
		it := listItem{Name: e.Name, Href: url.PathEscape(e.Name), Size: e.Size, IsDir: e.IsDir}
		if e.IsDir {
			it.Name += "/"
			it.Href += "/"
		}
		items = append(items, it)
	}
	p.render(w, http.StatusOK, "listing.html", "Files", artifactIcons, map[string]any{"Dir": dir, "Items": items, "Browse": browse})
}

type apexData struct{ Report string }

// apex renders the content-domain landing page. During the build migration
// it alone loads the share build: the page entry's tags, and a policy that
// lists exactly the entry's scripts and stylesheets, lazy chunks included.
func (p *pages) apex(w http.ResponseWriter) {
	data := apexData{Report: p.reportLink("")}
	if p.assets == nil {
		// Only offline administration builds a handler without a build,
		// and it never serves pages. Without the build the page has no
		// script, as before the migration.
		p.render(w, http.StatusOK, "apex.html", "redrop", "/", data)
		return
	}
	entry := p.assets.Entry(ui.PageEntry)
	// The layout's inline <style> needs 'unsafe-inline' until page CSS
	// moves into the build in the strict-CSP phase.
	origin := p.cfg.ContentURL.Scheme + "://" + p.cfg.ContentURL.Host
	csp := entryPolicy(origin, "'unsafe-inline'", entry, p.pageDirectives...)
	p.renderAssets(w, http.StatusOK, "apex.html", "redrop", "/", data, csp, entry)
}

func humanBytes(n int64) string {
	const unit = 1000
	if n < unit {
		return fmt.Sprintf("%d B", n)
	}
	div, exp := int64(unit), 0
	for m := n / unit; m >= unit; m /= unit {
		div *= unit
		exp++
	}
	return fmt.Sprintf("%.1f %cB", float64(n)/float64(div), "kMGTPE"[exp])
}
