package app

import (
	"log/slog"
	"net/http"
	"time"

	"github.com/mrRedSun/redrop/internal/hostclass"
)

// logContentFailures logs the content transport's server errors (status 500
// and up). Content hosts carry secrets: an artifact host names its slug, and
// paths, queries and fragments can hold anything the artifact's author put
// there. So the record holds only the status, the method, the duration and
// the host's class (apex, artifact or invalid); never the host, the path or
// the query. Other responses are not logged at all.
func logContentFailures(hosts hostclass.Classifier, log *slog.Logger, next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		start := time.Now()
		rec := &contentStatus{ResponseWriter: w}
		next.ServeHTTP(rec, r)
		if rec.status < http.StatusInternalServerError {
			return
		}
		class := hosts.Classify(r.Host).Kind.String()
		log.Error("content http", "status", rec.status, "method", safeMethod(r.Method), "duration_ms", time.Since(start).Milliseconds(), "host_class", class)
	})
}

// safeMethod is r's method when it is a standard one, and "other" otherwise:
// a client chooses the method, so an arbitrary one could carry text.
func safeMethod(m string) string {
	switch m {
	case http.MethodGet, http.MethodHead, http.MethodPost, http.MethodPut, http.MethodPatch,
		http.MethodDelete, http.MethodOptions, http.MethodConnect, http.MethodTrace:
		return m
	}
	return "other"
}

// contentStatus records the status a handler sent. Flush, Hijack and
// deadlines reach the underlying writer through Unwrap (net/http's
// ResponseController), which live reload and tunnels use.
type contentStatus struct {
	http.ResponseWriter
	status int
}

func (w *contentStatus) WriteHeader(code int) {
	if w.status == 0 && code >= http.StatusOK {
		w.status = code // not an informational (1xx) response
	}
	w.ResponseWriter.WriteHeader(code)
}

func (w *contentStatus) Write(b []byte) (int, error) {
	if w.status == 0 {
		w.status = http.StatusOK
	}
	return w.ResponseWriter.Write(b)
}

func (w *contentStatus) Unwrap() http.ResponseWriter { return w.ResponseWriter }
