package cache

import (
	"crypto/sha256"
	"encoding/hex"
	"net/http"
)

// StaticJSON serves a pre-encoded JSON payload with strong ETag revalidation.
func StaticJSON(payload []byte) http.Handler {
	sum := sha256.Sum256(payload)
	etag := `"` + hex.EncodeToString(sum[:8]) + `"`

	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json; charset=utf-8")
		w.Header().Set("Cache-Control", "no-cache")
		w.Header().Set("ETag", etag)
		if r.Header.Get("If-None-Match") == etag {
			w.WriteHeader(http.StatusNotModified)
			return
		}
		_, _ = w.Write(payload)
	})
}
