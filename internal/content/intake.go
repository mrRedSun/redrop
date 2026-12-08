package content

import (
	"bytes"
	"fmt"
	"net/http"
	"strings"
	"time"

	"github.com/mrRedSun/redrop/internal/config"
	"github.com/mrRedSun/redrop/internal/content/ui"
	"github.com/mrRedSun/redrop/internal/ids"
)

// Key intake on the app origin (DESIGN.md "End-to-end encrypted links",
// "Where the key goes in the browser"). An end-to-end encrypted link is
// https://<app>/e/<slug>#k=<key>: the key arrives on the app origin, where
// no artifact runs and no window an artifact holds can read a URL. The
// intake page imports it as a non-extractable CryptoKey and, after the
// visitor's click, hands that to a helper page it opens on the artifact's
// origin (/__redrop/e2e-intake), which stores it where the viewer finds it.
// The raw key never reaches the artifact's origin. Both scripts are
// web/share/security-core, built as classic scripts (ui.IntakeScript and
// ui.HelperScript) and served at these stable paths.

const (
	intakeScriptPath = "/e2e/intake.js"              // app origin: the intake
	intakeStylePath  = "/e2e/intake.css"             // app origin: the share build's card stylesheet
	helperPath       = reservedPrefix + "e2e-intake" // content origin: the helper page
	helperScriptPath = helperPath + ".js"            // content origin: the helper's script
)

// Intake serves the app origin's intake page, script and stylesheet.
type Intake struct {
	cfg    *config.Config
	pages  *pages
	csp    string
	script *ui.Script   // nil without a share build
	style  *stableAsset // the card stylesheet; nil without a share build
}

// NewIntake builds the intake transport for the app origin. assets is the
// validated share build; the intake's script comes from it, and the page is
// styled by the build's card stylesheet, which the app origin serves under
// its own exact path: an artifact origin's assets are not served
// cross-origin. assets is nil only for offline administration, which serves
// no pages: the script and stylesheet are then not found.
func NewIntake(cfg *config.Config, assets *ui.Assets) (*Intake, error) {
	i := &Intake{cfg: cfg, pages: newPages(cfg, assets)}
	if card := i.pages.cardStyles(); len(card.CSS) > 0 {
		body, etag, ok := assets.Stylesheet(card.CSS[0])
		if len(card.CSS) != 1 || !ok {
			return nil, fmt.Errorf("share assets: the page entry must have exactly one stylesheet, has %d", len(card.CSS))
		}
		i.style = &stableAsset{body: body, contentType: "text/css; charset=utf-8", etag: etag}
	}
	if assets != nil {
		script := assets.Security(ui.IntakeScript)
		i.script = &script
	}
	origin := cfg.PublicOrigin()
	var styles []string
	if i.style != nil {
		styles = []string{origin + intakeStylePath}
	}
	i.csp = intakePolicy(origin+intakeScriptPath, styles)
	return i, nil
}

// intakeData is what the intake script needs: where the artifact is.
type intakeData struct{ Content string }

// Page answers GET /e/{slug}. It looks nothing up, so it says nothing about
// the slug, counts no view and opens no gate: the artifact's own origin
// does all of that after the hand-off. It is never cached, never framed,
// sends no referrer, and keeps a handle only on the popup it opens itself
// (same-origin-allow-popups cuts any window that opened this one).
func (i *Intake) Page(w http.ResponseWriter, r *http.Request) {
	slug := r.PathValue("slug")
	if !ids.ValidSlug(slug) {
		http.NotFound(w, r)
		return
	}
	hd := w.Header()
	hd.Set("Cache-Control", "no-store")
	hd.Set("Referrer-Policy", "no-referrer")
	hd.Set("Cross-Origin-Opener-Policy", "same-origin-allow-popups")
	l := layout{Title: "redrop"}
	if i.style != nil {
		l.Styles = []string{intakeStylePath}
	}
	i.pages.render(w, http.StatusOK, "intake.html", pageData{l, intakeData{Content: i.cfg.ArtifactURL(slug)}}, i.csp)
}

// Script answers GET /e2e/intake.js.
func (i *Intake) Script(w http.ResponseWriter, r *http.Request) {
	if i.script == nil {
		http.NotFound(w, r)
		return
	}
	serveScript(w, r, *i.script)
}

// Style answers GET /e2e/intake.css: the card stylesheet's exact bytes.
func (i *Intake) Style(w http.ResponseWriter, r *http.Request) {
	if i.style == nil {
		http.NotFound(w, r)
		return
	}
	w.Header().Set("X-Content-Type-Options", "nosniff")
	serveStable(w, r, *i.style)
}

// stableAsset is a file served at a stable URL, outside the fingerprinted
// share assets.
type stableAsset struct {
	body        []byte
	contentType string
	etag        string
}

// serveScript writes a security script, revalidated on every use: its URL is
// stable, so a cached copy must never outlive a release.
func serveScript(w http.ResponseWriter, r *http.Request, s ui.Script) {
	serveStable(w, r, stableAsset{body: s.Body, contentType: "text/javascript; charset=utf-8", etag: s.ETag})
}

// serveStable writes a, revalidated on every use for the same reason.
func serveStable(w http.ResponseWriter, r *http.Request, a stableAsset) {
	hd := w.Header()
	hd.Set("Content-Type", a.contentType)
	hd.Set("Cache-Control", "public, no-cache")
	hd.Set("ETag", a.etag)
	http.ServeContent(w, r, "", time.Time{}, bytes.NewReader(a.body))
}

// serveHelperScript serves the helper's script on any content host, before
// any lookup: it holds no artifact data, and
// the helper page that loads it is served only for live end-to-end encrypted
// artifacts. A handler without a share build serves no pages and no script.
func (h *Handler) serveHelperScript(w http.ResponseWriter, r *http.Request) bool {
	if r.URL.Path != helperScriptPath || h.pages.assets == nil || (r.Method != http.MethodGet && r.Method != http.MethodHead) {
		return false
	}
	serveScript(w, r, h.pages.assets.Security(ui.HelperScript))
	return true
}

// helperData is what the helper script needs: the one origin it takes a key
// from.
type helperData struct{ App string }

// e2eIntakeHelper answers /__redrop/e2e-intake on an artifact's host, for
// a live end-to-end encrypted artifact only (ServeHTTP gives every other
// slug the identical miss). The app-origin intake remains syntax-only.
// This page holds no artifact data: it only takes a CryptoKey from the app
// origin and stores it for this origin's viewer.
func (h *Handler) e2eIntakeHelper(w http.ResponseWriter, r *http.Request, slug string) {
	self := strings.TrimSuffix(h.cfg.ArtifactURL(slug), "/")
	styles := h.pages.cardStyles()
	csp := intakePolicy(self+helperScriptPath, exact(self, styles.Styles))
	w.Header().Set("Cache-Control", "no-store")
	page := pageData{layout{Title: "redrop"}.loads(styles), helperData{App: h.cfg.PublicOrigin()}}
	h.pages.render(w, http.StatusOK, "e2e-intake.html", page, csp)
}
