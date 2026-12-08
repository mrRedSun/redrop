package ui

import (
	"net/http"
	"strconv"
)

// assetPolicy is the CSP of an asset response. It only matters if a file is
// ever opened as a document or run as a worker; no build emits a worker yet,
// so a worker would be refused every import and connection.
const assetPolicy = "default-src 'none'; base-uri 'none'; frame-ancestors 'none'"

// Serve writes the asset whose URL path is exactly r.URL.Path and reports
// whether there was one. It does no path cleaning, filesystem access,
// redirect or fallback: a request with any percent escape or a query is not
// an exact match. The caller owns methods, misses and the service-worker ban.
func (a *Assets) Serve(w http.ResponseWriter, r *http.Request) bool {
	if r.URL.RawPath != "" || r.URL.EscapedPath() != r.URL.Path || r.URL.RawQuery != "" {
		return false
	}
	f, ok := a.files[r.URL.Path]
	if !ok {
		return false
	}
	h := w.Header()
	h.Set("Content-Type", f.mime)
	h.Set("X-Content-Type-Options", "nosniff")
	// Filenames carry a content hash, so a response never changes. Each
	// artifact host has its own cache, so caching is private.
	h.Set("Cache-Control", "private, max-age=31536000, immutable")
	h.Set("ETag", f.etag)
	h.Set("Cross-Origin-Resource-Policy", "same-origin")
	h.Set("Content-Security-Policy", assetPolicy)
	if r.Header.Get("If-None-Match") == f.etag {
		w.WriteHeader(http.StatusNotModified)
		return true
	}
	h.Set("Content-Length", strconv.Itoa(len(f.body)))
	if r.Method != http.MethodHead {
		_, _ = w.Write(f.body)
	}
	return true
}
