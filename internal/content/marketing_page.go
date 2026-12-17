package content

import (
	"encoding/json"
	"fmt"
	"math"
	"net/http"
	"strconv"
	"time"

	"github.com/mrRedSun/redrop/internal/content/marketing"
	"github.com/mrRedSun/redrop/internal/content/ui"
	"github.com/mrRedSun/redrop/internal/humanize"
	"github.com/mrRedSun/redrop/internal/sharing"
	"github.com/mrRedSun/redrop/internal/webcontract"
)

// marketingData is the landing page's view model (templates/marketing.html).
// Its live components render fixtures: Panel is the real info panel for the
// first fixture artifact, and the fallbacks are what the page shows before
// its islands mount, or without JavaScript.
type marketingData struct {
	Canonical   string // the apex's own URL, for search engines and link previews
	ContentHost string
	Report      string
	OGImage     marketingImage
	Now         string // RFC 3339; relative times on the page count from here
	Expires     string // the hero artifact's expiry, relative to Now
	Panel       panelData
	Review      marketingReview
	Rows        []marketingRow
	Versions    []marketing.Version
	Comments    []marketing.Comment
	// The data islands, written as JSON into <script type="application/json">
	// elements: html/template encodes them, so no fixture text can end the
	// element or run as script.
	ReviewIsland    marketingReviewIsland
	DashboardIsland json.RawMessage
}

type marketingImage struct {
	URL           string
	Width, Height int
}

// marketingReview is the review tour's fallback: the guide's title, summary
// and stops.
type marketingReview struct {
	Title, TLDR string
	Stops       []marketingStop
}

type marketingStop struct{ Title, Headline string }

// marketingReviewIsland is what the embedded tour loads: the guide and diff
// byte for byte, and the preview workers' replies for them.
type marketingReviewIsland struct {
	Guide   string          `json:"guide"`
	Diff    string          `json:"diff"`
	Replies json.RawMessage `json:"replies"`
}

// marketingRow is one artifact in the list's fallback table, as the
// dashboard's table labels it.
type marketingRow struct {
	Title, Status, Kind, Views, Expires, Size string
	Password, E2E                             bool
}

// marketing renders redrop's product landing page on the content apex,
// when REDROP_MARKETING_PAGE is on. It alone among content pages may be
// indexed: it drops the content host's X-Robots-Tag, and its document has
// no robots meta. Artifact hosts and every other apex page keep both.
func (p *pages) marketing(w http.ResponseWriter) {
	entry := p.entry(ui.MarketingEntry)
	origin := p.contentOrigin()
	f := marketing.Load()
	report := p.reportLink("")
	og := marketing.OG()
	data := marketingData{
		Canonical: origin + "/", ContentHost: p.cfg.ContentURL.Host, Report: report,
		OGImage:         marketingImage{URL: origin + og.Path, Width: og.Width, Height: og.Height},
		Now:             f.Dashboard.Now.UTC().Format(time.RFC3339),
		Expires:         relativeTo(f.Dashboard.Artifacts[0].ExpiresAt, f.Dashboard.Now),
		Panel:           marketingPanel(f.Dashboard, report),
		Review:          marketingGuide(f.Guide),
		Rows:            marketingRows(f.Dashboard),
		Versions:        f.Dashboard.Versions,
		Comments:        f.Dashboard.Comments,
		ReviewIsland:    marketingReviewIsland{Guide: f.Guide, Diff: f.Diff, Replies: f.Replies},
		DashboardIsland: f.DashboardJSON,
	}
	page := pageData{layout{Title: "redrop: private links for what your agent makes", IconBase: "/"}.loads(entry), data}
	w.Header().Del("X-Robots-Tag")
	p.render(w, http.StatusOK, "marketing.html", page, marketingPolicy(origin, entry))
}

// marketingPanel is the info panel a viewer of the first fixture artifact
// sees: its current version, expiry, views left, password, versions and
// the feedback form. Older versions link to fragments the page's script
// turns into the version notice; the icon is the apex's own.
func marketingPanel(d marketing.Dashboard, report string) panelData {
	a, current := d.Artifacts[0], d.Versions[0]
	expires := a.ExpiresAt
	info := sharing.ViewerInfo{
		Title: a.Title, Version: current.Number, Published: current.CreatedAt, ExpiresAt: &expires,
		MaxViews: a.MaxViews, ViewsLeft: a.MaxViews - a.Views, Password: a.HasPassword,
		Size: current.Size, Files: current.Files, Current: current.Number, Latest: current.Number, CanOpen: true,
	}
	panel := panelData{
		ViewerInfo: info, Feedback: true, Report: report, Icon: "/favicon.svg",
		BodyChars: webcontract.CommentBodyChars, NameChars: webcontract.CommentNameChars,
	}
	for _, v := range d.Versions {
		note := ""
		if v.NotePublic {
			note = v.Note
		}
		panel.Revisions = append(panel.Revisions, revisionRow{
			Revision: sharing.Revision{Number: v.Number, Published: v.CreatedAt, Note: note, Current: v.Current},
			Href:     "#mk-v" + strconv.Itoa(v.Number),
			Viewing:  v.Number == current.Number,
		})
	}
	return panel
}

// marketingGuide reads the fallback's title and stops from the guide. The
// fixture is checked by the tests and the reply generator; a guide that no
// longer decodes leaves an empty fallback rather than failing the page.
func marketingGuide(guide string) marketingReview {
	var g struct {
		Title string `json:"title"`
		TLDR  string `json:"tldr"`
		Stops []struct {
			Title    string `json:"title"`
			Headline string `json:"headline"`
		} `json:"stops"`
	}
	if json.Unmarshal([]byte(guide), &g) != nil {
		return marketingReview{}
	}
	r := marketingReview{Title: g.Title, TLDR: g.TLDR}
	for _, s := range g.Stops {
		r.Stops = append(r.Stops, marketingStop{Title: s.Title, Headline: s.Headline})
	}
	return r
}

func marketingRows(d marketing.Dashboard) []marketingRow {
	rows := make([]marketingRow, 0, len(d.Artifacts))
	for _, a := range d.Artifacts {
		row := marketingRow{
			Title: a.Title, Status: a.Status, Kind: a.Kind, Views: strconv.Itoa(a.Views),
			Expires: relativeTo(a.ExpiresAt, d.Now), Size: humanize.Bytes(a.Size),
			Password: a.HasPassword, E2E: a.E2E,
		}
		if a.Kind == "tunnel" {
			row.Kind, row.Size = "tunnel, offline", "-"
			if a.Online {
				row.Kind = "tunnel, online"
			}
		}
		if a.MaxViews > 0 {
			row.Views = fmt.Sprintf("%d / %d", a.Views, a.MaxViews)
		}
		rows = append(rows, row)
	}
	return rows
}

// relativeTo is t relative to now in the largest whole unit, as the
// dashboard words it: "in 6 days", "4 days ago".
func relativeTo(t, now time.Time) string {
	diff := t.Sub(now)
	units := []struct {
		name string
		d    time.Duration
	}{{"year", 365 * 24 * time.Hour}, {"month", 30 * 24 * time.Hour}, {"week", 7 * 24 * time.Hour}, {"day", 24 * time.Hour}, {"hour", time.Hour}, {"minute", time.Minute}}
	for _, u := range units {
		if math.Abs(float64(diff)) < float64(u.d) {
			continue
		}
		n := int(math.Round(float64(diff) / float64(u.d)))
		name := u.name
		if n != 1 && n != -1 {
			name += "s"
		}
		if n < 0 {
			return fmt.Sprintf("%d %s ago", -n, name)
		}
		return fmt.Sprintf("in %d %s", n, name)
	}
	return "now"
}

// serveMarketingImage answers the link preview image on the apex, with the
// page on: its exact hashed path only, GET and HEAD, no query and no
// redirect. Anything else is the uniform not found page. The URL names the
// bytes, so any cache may keep them, and link previews load it from other
// origins.
func (h *Handler) serveMarketingImage(w http.ResponseWriter, r *http.Request) {
	img, ok := marketing.Lookup(r.URL.Path)
	if !ok || !readMethod(r) || r.URL.RawQuery != "" || r.URL.RawPath != "" {
		h.notFound(w, r)
		return
	}
	hd := w.Header()
	hd.Set("Content-Type", marketing.ContentType)
	hd.Set("Cache-Control", "public, max-age=31536000, immutable")
	hd.Set("ETag", img.ETag)
	hd.Set("X-Content-Type-Options", "nosniff")
	hd.Set("Cross-Origin-Resource-Policy", "cross-origin")
	if r.Header.Get("If-None-Match") == img.ETag {
		w.WriteHeader(http.StatusNotModified)
		return
	}
	hd.Set("Content-Length", strconv.Itoa(len(img.Body)))
	if r.Method != http.MethodHead {
		_, _ = w.Write(img.Body)
	}
}
