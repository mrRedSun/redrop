package ui

import (
	"net/http"
	"regexp"
	"strconv"
	"strings"
)

// assetPolicy is the CSP of an asset response. It only matters if a file is
// ever opened as a document or run as a worker. A dedicated worker runs under
// its response's policy, so a worker's adds exactly its own imports as
// script-src; every other asset's lists none.
func assetPolicy(scripts []string) string {
	directives := []string{"default-src 'none'"}
	if len(scripts) > 0 {
		directives = append(directives, "script-src "+strings.Join(scripts, " "))
	}
	return strings.Join(append(directives, "base-uri 'none'", "frame-ancestors 'none'"), "; ")
}

// originPattern admits a serialized http(s) origin: scheme, lowercase host and
// optional port, nothing that could end a CSP source or directive.
var originPattern = regexp.MustCompile(`^https?://[a-z0-9.-]+(:[0-9]{1,5})?$`)

// policy is the CSP of f served on origin. A worker may import exactly the
// manifest chunks it reaches, on its own origin, and connect nowhere. Without
// a valid origin it may import nothing and fails closed.
func (f asset) policy(origin string) string {
	if !f.worker || !originPattern.MatchString(origin) {
		return assetPolicy(nil)
	}
	sources := make([]string, len(f.imports))
	for i, path := range f.imports {
		sources[i] = origin + path
	}
	return assetPolicy(sources)
}

// Serve writes the asset whose URL path is exactly r.URL.Path and reports
// whether there was one. It does no path cleaning, filesystem access,
// redirect or fallback: a request with any percent escape or a query is not
// an exact match. The caller owns methods, misses and the service-worker ban,
// and passes the request's own origin, which a worker's policy names.
func (a *Assets) Serve(w http.ResponseWriter, r *http.Request, origin string) bool {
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
	h.Set("Content-Security-Policy", f.policy(origin))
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
