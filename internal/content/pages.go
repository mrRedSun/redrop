package content

import (
	"bytes"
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
	"github.com/mrRedSun/redrop/internal/webcontract"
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
		"icon":     func(name string) []webcontract.IconPath { return webcontract.Icons[name] },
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
	serverIcons   = webcontract.ReservedPrefix // redrop's own pages: always the redrop icon (reserved, so never an artifact file)
	artifactIcons = ""                         // pages showing artifact content: /favicon.ico decides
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

// review renders a review artifact's page on its origin self: the review
// entry, the preview workers' URLs it starts, and its own policy. Only the
// current round's page may reach the review endpoints.
func (p *pages) review(w http.ResponseWriter, self string, d reviewPageData) {
	e := p.entry(ui.ReviewEntry)
	if p.assets != nil {
		d.HighlightWorker, d.MarkdownWorker = p.assets.Worker(ui.HighlightWorker), p.assets.Worker(ui.MarkdownWorker)
	}
	page := pageData{layout{Title: d.Title, IconBase: serverIcons}.loads(e), d}
	p.render(w, http.StatusOK, "review.html", page, reviewPolicy(self, e, d.Current))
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
		Action: webcontract.OpenPath,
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

// noticeFor is the bar for the version info describes: none for the current
// version, else a link back to back, this page at its current version.
func noticeFor(info sharing.ViewerInfo, back string) versionNotice {
	if info.Version == info.Current {
		return versionNotice{}
	}
	return versionNotice{Shown: info.Version, Latest: info.Latest, Back: back}
}

// fileViewer renders the file page for d, redrop's own page for a file
// artifact (see Handler.fileData) with the info panel rendered natively. self
// is this origin, where the file entry is listed. The entry's lazy media
// chunk is in the policy on every file page; it is only requested on media
// previews.
func (p *pages) fileViewer(w http.ResponseWriter, self string, d fileData) {
	feedback := d.Info != nil && d.Info.Feedback
	entry := p.entry(ui.FileEntry)
	page := pageData{layout{Title: d.Name, IconBase: artifactIcons}.loads(entry), d}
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
	More   bool   // the directory has more entries than Items
	Browse string // the code browser view of this folder, "" for none
}

// crumb is one step of a breadcrumb trail.
type crumb struct {
	Name string
	Href string // "" for the current page
}

// crumbTrail is root and then each folder of p, root first, linking each
// step through link, which is given the folder's path ("" for the root,
// otherwise ending in "/"). p may end in a file name. The last step is the
// current page and has no link.
func crumbTrail(root, p string, link func(dir string) string) []crumb {
	trail := []crumb{{Name: root, Href: link("")}}
	dir := ""
	if p != "" {
		for _, name := range strings.Split(strings.TrimSuffix(p, "/"), "/") {
			dir += name + "/"
			trail = append(trail, crumb{Name: name, Href: link(dir)})
		}
	}
	trail[len(trail)-1].Href = ""
	return trail
}

// breadcrumbs are the folders from the root down to dir ("a/b/"), each
// linked relatively, so the links keep an older version's path space. The
// root alone needs none.
func breadcrumbs(dir string) []crumb {
	if dir == "" {
		return nil
	}
	depth := strings.Count(dir, "/")
	return crumbTrail("Files", dir, func(folder string) string {
		return strings.Repeat("../", depth-strings.Count(folder, "/"))
	})
}

// browseCrumbs are the code browser's: the root (the artifact's title) and
// each folder down to p, linked to their views.
func browseCrumbs(title, p string, q browseQuery) []crumb {
	return crumbTrail(title, p, func(dir string) string { return browseHref(dir, q, nil) })
}

// listing renders a directory of an artifact on origin self; browse is its
// code browser view, "" when it has none. Its rows stay raw file links.
// more says entries stop short of the directory's children; the page says
// so rather than ending as if it were complete.
func (p *pages) listing(w http.ResponseWriter, self, dir string, entries []sharing.DirEntry, more bool, browse string) {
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
	page := pageData{layout{Title: "Files", IconBase: artifactIcons}.loads(styles), listingData{Dir: dir, Crumbs: breadcrumbs(dir), Items: items, More: more, Browse: browse}}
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

// marketingData is the marketing page's view model. ContentHost is the
// content domain, which the footer says hosts unindexed shared links.
type marketingData struct {
	Canonical   string // the apex's own URL, for search engines and link previews
	ContentHost string
	Report      string
}

// marketing renders redrop's product landing page on the content apex,
// when REDROP_MARKETING_PAGE is on. It alone among content pages may be
// indexed: it drops the content host's X-Robots-Tag, and its document has
// no robots meta. Artifact hosts and every other apex page keep both.
func (p *pages) marketing(w http.ResponseWriter) {
	entry := p.entry(ui.MarketingEntry)
	origin := p.contentOrigin()
	data := marketingData{Canonical: origin + "/", ContentHost: p.cfg.ContentURL.Host, Report: p.reportLink("")}
	page := pageData{layout{Title: "redrop: self-hosted sharing for what your agent built", IconBase: "/"}.loads(entry), data}
	w.Header().Del("X-Robots-Tag")
	p.render(w, http.StatusOK, "marketing.html", page, marketingPolicy(origin, entry))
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
