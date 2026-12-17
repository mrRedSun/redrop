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
	"github.com/mrRedSun/redrop/internal/sharing"
	"github.com/mrRedSun/redrop/internal/webcontract"
)

// Key intake on the app origin (DESIGN.md "End-to-end encrypted links",
// "Where the key goes in the browser"). An end-to-end encrypted link is
// https://<app>/e/<slug>#k=<key>: the key arrives on the app origin, where
// no artifact runs and no window an artifact holds can read a URL. The
// intake page imports it as a non-extractable CryptoKey and, after the
// visitor's click, hands that to a helper page it opens on the artifact's
// origin (/__redrop/e2e-intake), which stores it where the viewer finds it.
// The raw key never reaches the artifact's origin. Both scripts are
// web/share/security-core, built as classic scripts
// (webcontract.SecurityIntakeScript and SecurityHelperScript) and served at
// the contract's stable paths.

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
	switch card := i.pages.cardStyles(); len(card.CSS) {
	case 0: // offline administration: no build, so no stylesheet
	case 1:
		body, etag, ok := assets.Stylesheet(card.CSS[0])
		if !ok {
			return nil, fmt.Errorf("share assets: the page entry's stylesheet %s is not a stylesheet asset", card.CSS[0])
		}
		i.style = &stableAsset{body: body, contentType: ui.MIMEStylesheet, etag: etag, cache: cachePublicStable}
	default:
		return nil, fmt.Errorf("share assets: the page entry must have one stylesheet, has %d", len(card.CSS))
	}
	if assets != nil {
		script := assets.Security(webcontract.SecurityIntakeScript)
		i.script = &script
	}
	origin := cfg.PublicOrigin()
	var styles []string
	if i.style != nil {
		styles = []string{origin + webcontract.E2EIntakeStylePath}
	}
	i.csp = intakePolicy(origin+webcontract.E2EIntakeScriptPath, styles)
	return i, nil
}

// intakeData is what the intake page and script need: where the artifact is,
// and the script's own URL.
type intakeData struct{ Content, Script string }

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
		l.Styles = []string{webcontract.E2EIntakeStylePath}
	}
	data := intakeData{Content: i.cfg.ArtifactURL(slug), Script: webcontract.E2EIntakeScriptPath}
	i.pages.render(w, http.StatusOK, "intake.html", pageData{l, data}, i.csp)
}

// Script answers GET webcontract.E2EIntakeScriptPath.
func (i *Intake) Script(w http.ResponseWriter, r *http.Request) {
	if i.script == nil {
		http.NotFound(w, r)
		return
	}
	serveStable(w, r, scriptAsset(*i.script, cachePublicStable))
}

// Style answers GET webcontract.E2EIntakeStylePath: the card stylesheet's
// exact bytes.
func (i *Intake) Style(w http.ResponseWriter, r *http.Request) {
	if i.style == nil {
		http.NotFound(w, r)
		return
	}
	w.Header().Set("X-Content-Type-Options", "nosniff")
	serveStable(w, r, *i.style)
}

// Cache policies of files served at stable URLs, outside the fingerprinted
// share assets. Their bytes can change with a release, so every use
// revalidates. The shared one is for files any origin may cache; the worker's
// stays private, like the rest of an artifact host.
const (
	cachePublicStable  = "public, no-cache"
	cachePrivateStable = "private, no-cache"
)

// stableAsset is a file served at a stable URL.
type stableAsset struct {
	body        []byte
	contentType string
	etag        string
	cache       string // Cache-Control
}

// scriptAsset is a security script as a stable asset.
func scriptAsset(s ui.Script, cache string) stableAsset {
	return stableAsset{body: s.Body, contentType: ui.MIMEJavaScript, etag: s.ETag, cache: cache}
}

// serveStable writes a with its validator, revalidated on every use: its URL
// is stable, so a cached copy must never outlive a release.
func serveStable(w http.ResponseWriter, r *http.Request, a stableAsset) {
	hd := w.Header()
	hd.Set("Content-Type", a.contentType)
	hd.Set("Cache-Control", a.cache)
	hd.Set("ETag", a.etag)
	http.ServeContent(w, r, "", time.Time{}, bytes.NewReader(a.body))
}

// serveHelperScript serves the helper's script on any content host, before
// any lookup: it holds no artifact data, and the helper page that loads it is
// served only for live end-to-end encrypted artifacts. A handler without a
// share build serves no pages and no script.
func (h *ArtifactHandler) serveHelperScript(w http.ResponseWriter, r *http.Request) {
	serveStable(w, r, scriptAsset(h.pages.assets.Security(webcontract.SecurityHelperScript), cachePublicStable))
}

// isHelperScript reports a read of the helper's script with a share build
// loaded.
func (h *ArtifactHandler) isHelperScript(r *http.Request) bool {
	return r.URL.Path == webcontract.E2EHelperScriptPath && h.pages.assets != nil && readMethod(r)
}

// helperData is what the helper page and script need: the one origin it takes
// a key from, and the script's own URL.
type helperData struct{ App, Script string }

// serveE2EHelper answers the key helper's page on slug's host. The app-origin
// intake stays syntax-only. Here, on the content origin, only a live
// end-to-end encrypted artifact gets the helper; every other slug (unknown,
// gone, plaintext, a tunnel) gets the identical miss, spending miss budget
// like any visit, so the helper is no free oracle and no key is ever stored
// on a tunnel's origin.
func (h *ArtifactHandler) serveE2EHelper(w http.ResponseWriter, r *http.Request, slug string) {
	a, d, ok := h.lookup(w, r, slug)
	if !ok {
		return
	}
	if d == sharing.ShowGone || !sharing.KindOf(a).Encrypted() {
		h.miss(w, r)
		return
	}
	h.e2eIntakeHelper(w, r, slug)
}

// e2eIntakeHelper renders the helper page on slug's host. This page holds no
// artifact data: it only takes a CryptoKey from the app origin and stores it
// for this origin's viewer.
func (h *ArtifactHandler) e2eIntakeHelper(w http.ResponseWriter, r *http.Request, slug string) {
	self := strings.TrimSuffix(h.cfg.ArtifactURL(slug), "/")
	styles := h.pages.cardStyles()
	csp := intakePolicy(self+webcontract.E2EHelperScriptPath, exact(self, styles.Styles))
	w.Header().Set("Cache-Control", "no-store")
	page := pageData{layout{Title: "redrop"}.loads(styles), helperData{App: h.cfg.PublicOrigin(), Script: webcontract.E2EHelperScriptPath}}
	h.pages.render(w, http.StatusOK, "e2e-intake.html", page, csp)
}
