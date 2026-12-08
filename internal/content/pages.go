package content

import (
	"bytes"
	"context"
	"embed"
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

//go:embed templates/*.html
var templateFS embed.FS

type pages struct {
	assets *ui.Assets
	cfg    *config.Config
	tmpl   *template.Template
	// embedders may frame pages on artifact hosts: the host itself and the
	// app origin, whose dashboard previews them.
	embedders string
}

func newPages(cfg *config.Config, assets *ui.Assets) *pages {
	t := template.Must(template.New("").Funcs(template.FuncMap{
		"bytes":    humanBytes,
		"icon":     func(name string) string { return iconPaths[name] },
		"baseName": baseName,
		"iso":      func(t time.Time) string { return t.UTC().Format(time.RFC3339) },
		"utc":      func(t time.Time) string { return t.UTC().Format("2 Jan 2006, 15:04 UTC") },
	}).ParseFS(templateFS, "templates/*.html"))
	return &pages{assets: assets, cfg: cfg, tmpl: t, embedders: srcSelf + " " + cfg.PublicOrigin()}
}

// layout is the document around every server page (templates/layout.html).
type layout struct {
	Title     string
	IconBase  string   // "" leaves the icon to the browser's /favicon.ico request
	Styles    []string // stylesheet URLs
	Script    string   // the share entry, a module; "" runs no entry
	BodyClass string
}

// pageData is what a template renders: its layout and its own typed view
// model in Data (messageData, gateData, fileData, ...).
type pageData struct {
	layout
	Data any
}

// loads sets the document's tags for a share build entry: its stylesheet
// and, unless it is a styles-only entry, its module script.
func (l layout) loads(e ui.Entry) layout {
	l.Styles, l.Script = e.CSS, e.Script
	return l
}

// Icon links for server-rendered pages.
const (
	serverIcons   = reservedPrefix // redrop's own pages: always the redrop icon (reserved, so never an artifact file)
	artifactIcons = ""             // pages showing artifact content: /favicon.ico decides
)

// entry returns a share build entry's tags and policy sources, or no entry
// when the handler has no build (offline administration, which serves no
// pages): the page then loads no stylesheet or script.
func (p *pages) entry(name string) ui.Entry {
	if p.assets == nil {
		return ui.Entry{}
	}
	return p.assets.Entry(name)
}

// cardStyles is the card stylesheet, as a styles-only entry, for pages
// that run no script.
func (p *pages) cardStyles() ui.Entry {
	return p.entry(ui.PageEntry).StylesOnly()
}

// render writes a server page with its policy.
func (p *pages) render(w http.ResponseWriter, status int, name string, page pageData, csp string) {
	var buf bytes.Buffer
	if err := p.tmpl.ExecuteTemplate(&buf, name, page); err != nil {
		http.Error(w, "internal error", http.StatusInternalServerError)
		return
	}
	h := w.Header()
	h.Set("Content-Type", "text/html; charset=utf-8")
	h.Set("Content-Security-Policy", csp)
	w.WriteHeader(status)
	w.Write(buf.Bytes())
}

type messageData struct{ Heading, Body string }

// message renders a neutral page whose stylesheet is listed on origin (see
// Handler.pageOrigin).
func (p *pages) message(w http.ResponseWriter, origin string, status int, heading, body string) {
	styles := p.cardStyles()
	page := pageData{layout{Title: "redrop", IconBase: serverIcons}.loads(styles), messageData{heading, body}}
	p.render(w, status, "message.html", page, neutralPolicy(origin, styles, p.embedders))
}

func (p *pages) notFound(w http.ResponseWriter, origin string) {
	p.message(w, origin, http.StatusNotFound, "Not found", "This link doesn't exist, or it has expired.")
}

type gateData struct {
	Password  bool
	Remaining int // opens left on a view-limited link, 0 without a limit
	Error     string
	Next      string // where Open returns to
	Action    string
	Report    string
	Script    string // the gate entry, run as a classic script after the form
}

// gate never reveals the artifact title or kind (link previews see it too).
// self is the artifact's origin.
func (p *pages) gate(w http.ResponseWriter, self string, status int, a *store.Artifact, errMsg, next string) {
	remaining := 0
	if a.MaxViews > 0 {
		remaining = a.MaxViews - a.Views
	}
	data := gateData{
		Password: a.PasswordHash != "", Remaining: remaining, Error: errMsg, Next: next,
		Action: "/" + api.ReservedPrefix + "/open",
		Report: p.reportLink(self + selfRef(next)),
	}
	entry := p.entry(ui.GateEntry)
	data.Script = entry.Script
	page := pageData{layout{Title: "Shared link", IconBase: serverIcons}.loads(entry.StylesOnly()), data}
	p.render(w, status, "gate.html", page, gatePolicy(self, entry, p.embedders))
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

// versionNotice is the bar above an older version's page.
type versionNotice struct {
	Shown  int    // the older version shown; 0 shows no bar
	Latest int    // the newest version
	Back   string // this page at its current version
}

// fileActions are a file's raw and download links, and its code browser
// view when its files are open to browsing.
type fileActions struct{ Raw, Download, Browse string }

type fileData struct {
	Name, Type               string
	Size                     int64
	Actions                  fileActions
	Image, Video, Audio, PDF bool
	Text                     string
	Truncated                bool
	Info                     *panelData // nil without the info button
	Notice                   versionNotice
}

// fileViewer renders redrop's own page for a file artifact, with the info
// panel rendered natively when info is set. base is where the shown
// version's files are served ("" for the current version); self is this
// origin, where the file entry is listed. The entry's lazy media chunk is in
// the policy on every file page; it is only requested on media previews.
// browse is the file's code browser view, "" when its files are closed to
// browsing; only a text file's page links it.
func (p *pages) fileViewer(ctx context.Context, w http.ResponseWriter, sh *sharing.Service, f *store.File, self, base, browse string, info *sharing.ViewerInfo, feedback bool, report string) {
	ct := f.ContentType
	raw := selfRef(base + "/" + url.PathEscape(f.Path))
	d := fileData{Name: f.Path, Type: strings.Split(ct, ";")[0], Actions: fileActions{Raw: raw, Download: raw + "?download"}, Size: f.Size}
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
		// Only a text file has a code view worth offering; media, PDFs and
		// other binary files keep Open raw and Download.
		d.Actions.Browse = browse
		// The SSR budget of the share-preview policy. A read error or a
		// binary prefix shows no preview; Open raw and Download remain.
		if preview, err := sh.PreviewText(ctx, f); err == nil && preview.State == sharing.PreviewText {
			d.Text, d.Truncated = preview.Text, preview.Truncated
		}
	}
	if info != nil {
		// The file page lives at "/" only; its version links point there.
		panel := panelFor(*info, &url.URL{Path: "/"})
		panel.Feedback = feedback
		panel.Report = report
		d.Info = &panel
		if info.Version != info.Current {
			d.Notice = versionNotice{Shown: info.Version, Latest: info.Latest, Back: "/"}
		}
	}
	entry := p.entry(ui.FileEntry)
	page := pageData{layout{Title: f.Path, IconBase: artifactIcons}.loads(entry), d}
	p.render(w, http.StatusOK, "file.html", page, filePolicy(self, entry, feedback, p.embedders))
}

type listItem struct {
	Name, Href string
	Size       int64
	IsDir      bool
}

type listingData struct {
	Dir    string // "" for the root, else "dir/"
	Crumbs []crumb
	Items  []listItem
	Browse string // the code browser view of this folder, "" for none
}

// breadcrumbs are the folders from the root down to dir ("a/b/"), each
// linked relatively, so the links keep an older version's path space. The
// root alone needs none.
func breadcrumbs(dir string) []crumb {
	if dir == "" {
		return nil
	}
	names := strings.Split(strings.TrimSuffix(dir, "/"), "/")
	crumbs := []crumb{{Name: "Files", Href: strings.Repeat("../", len(names))}}
	for i, name := range names {
		c := crumb{Name: name}
		if up := len(names) - 1 - i; up > 0 {
			c.Href = strings.Repeat("../", up)
		}
		crumbs = append(crumbs, c)
	}
	return crumbs
}

// listing renders a directory of an artifact on origin self; browse is its
// code browser view, "" when it has none. Its rows stay raw file links.
func (p *pages) listing(w http.ResponseWriter, self, dir string, entries []sharing.DirEntry, browse string) {
	items := make([]listItem, 0, len(entries))
	for _, e := range entries {
		it := listItem{Name: e.Name, Href: url.PathEscape(e.Name), Size: e.Size, IsDir: e.IsDir}
		if e.IsDir {
			it.Name += "/"
			it.Href += "/"
		}
		items = append(items, it)
	}
	styles := p.cardStyles()
	page := pageData{layout{Title: "Files", IconBase: artifactIcons}.loads(styles), listingData{Dir: dir, Crumbs: breadcrumbs(dir), Items: items, Browse: browse}}
	p.render(w, http.StatusOK, "listing.html", page, neutralPolicy(self, styles, p.embedders))
}

type apexData struct{ Report string }

// apex renders the content-domain landing page: the page entry, for its
// optional theme switch.
func (p *pages) apex(w http.ResponseWriter) {
	entry := p.entry(ui.PageEntry)
	page := pageData{layout{Title: "redrop", IconBase: "/"}.loads(entry), apexData{Report: p.reportLink("")}}
	p.render(w, http.StatusOK, "apex.html", page, neutralPolicy(p.contentOrigin(), entry, p.embedders))
}

// contentOrigin is the content apex's origin.
func (p *pages) contentOrigin() string {
	return p.cfg.ContentURL.Scheme + "://" + p.cfg.ContentURL.Host
}

// artifactHosts is every artifact origin as one CSP host source,
// scheme://*.<content domain>[:port]. Neutral pages list their stylesheet's
// exact path on it, so a miss names no host. Only redrop serves the
// reserved /__redrop/ space, so the source admits the same bytes on every
// host, and assets are same-origin only (Cross-Origin-Resource-Policy).
func (p *pages) artifactHosts() string {
	return p.cfg.ContentURL.Scheme + "://*." + p.cfg.ContentURL.Host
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
