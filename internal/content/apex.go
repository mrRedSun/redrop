package content

import (
	"net/http"
	"strconv"
	"strings"

	"github.com/mrRedSun/redrop/internal/config"
	"github.com/mrRedSun/redrop/internal/content/marketing"
	"github.com/mrRedSun/redrop/internal/headers"
	"github.com/mrRedSun/redrop/internal/webcontract"
)

// ApexHandler answers the bare content domain: the landing page (the
// marketing page when it is on), robots.txt, security.txt, the marketing
// preview image, and the CLI installers. Content.Handler has already
// answered the preconditions every host shares (routes.go): share assets,
// icons and the key helper's script.
type ApexHandler struct {
	cfg     *config.Config
	pages   *pages
	install http.Handler // installers and CLI downloads
}

// ServeHTTP answers the apex. Anything else in redrop's reserved space, such
// as "/__redrop//assets/x" or a dot segment, is the uniform not found page,
// never the installers' mux, which would redirect it to a cleaned path.
func (h *ApexHandler) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	if h.cfg.MarketingPage && strings.HasPrefix(r.URL.Path, marketing.Prefix) {
		h.serveMarketingImage(w, r)
		return
	}
	if inReservedSpace(r.URL.Path) {
		h.notFound(w)
		return
	}
	switch r.URL.Path {
	case "/":
		if h.cfg.MarketingPage {
			h.pages.marketing(w)
		} else {
			h.pages.apex(w)
		}
	case "/examples":
		if !h.cfg.MarketingPage {
			h.notFound(w)
			return
		}
		if !readMethod(r) {
			methodNotAllowed(w)
			return
		}
		h.pages.examples(w)
	case "/examples/":
		if !h.cfg.MarketingPage {
			h.notFound(w)
			return
		}
		if !readMethod(r) {
			methodNotAllowed(w)
			return
		}
		http.Redirect(w, r, "/examples", http.StatusMovedPermanently)
	case "/robots.txt":
		if h.cfg.MarketingPage {
			marketingRobotsTxt(w, r)
		} else {
			RobotsTxt(w, r)
		}
	case SecurityTxtPath:
		SecurityTxt(h.cfg, strings.TrimSuffix(h.cfg.ContentURL.String(), "/"))(w, r)
	default:
		h.install.ServeHTTP(w, r)
	}
}

// notFound is the neutral not found page, styled for the apex.
func (h *ApexHandler) notFound(w http.ResponseWriter) {
	h.pages.notFound(w, h.pages.contentOrigin())
}

// serveMarketingImage answers the link preview image on the apex, with the
// page on: its exact hashed path only, GET and HEAD, no query and no
// redirect. Anything else is the uniform not found page. The URL names the
// bytes, so any cache may keep them, and link previews load it from other
// origins.
func (h *ApexHandler) serveMarketingImage(w http.ResponseWriter, r *http.Request) {
	img, ok := marketing.Lookup(r.URL.Path)
	if !ok || !readMethod(r) || r.URL.RawQuery != "" || r.URL.RawPath != "" {
		h.notFound(w)
		return
	}
	hd := w.Header()
	hd.Set("Content-Type", marketing.ContentType)
	hd.Set(headers.CacheControl, "public, max-age=31536000, immutable")
	hd.Set("ETag", img.ETag)
	hd.Set(headers.ContentTypeOptions, headers.NoSniff)
	hd.Set(headers.CrossOriginResourcePolicy, "cross-origin")
	if r.Header.Get("If-None-Match") == img.ETag {
		w.WriteHeader(http.StatusNotModified)
		return
	}
	hd.Set("Content-Length", strconv.Itoa(len(img.Body)))
	if r.Method != http.MethodHead {
		_, _ = w.Write(img.Body)
	}
}

// RobotsTxt disallows all crawling.
func RobotsTxt(w http.ResponseWriter, _ *http.Request) {
	w.Header().Set("Content-Type", "text/plain; charset=utf-8")
	w.Write([]byte("User-agent: *\nDisallow: /\n"))
}

// marketingRobotsTxt is the content apex's robots.txt when the marketing
// page is on: crawlers may fetch the landing page ("/" exactly), the
// examples gallery ("/examples" exactly), the share assets that render them,
// their link preview image and their favicons, and nothing else. Artifact
// hosts keep RobotsTxt.
func marketingRobotsTxt(w http.ResponseWriter, _ *http.Request) {
	w.Header().Set("Content-Type", "text/plain; charset=utf-8")
	w.Write([]byte("User-agent: *\nAllow: /$\nAllow: /examples$\nAllow: " + webcontract.AssetsPath +
		"\nAllow: " + marketing.Prefix +
		"\nAllow: /favicon.ico\nAllow: /favicon.svg\nDisallow: /\n"))
}
