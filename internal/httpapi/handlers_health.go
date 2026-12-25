package httpapi

import (
	"context"
	"encoding/json"
	"net/http"
)

// readiness is the server's readiness check (readiness.Checker): the name
// of the check that failed, or "".
type readiness interface {
	Ready(ctx context.Context) (failed string, err error)
}

// readyStatus is the /readyz body.
type readyStatus struct {
	Status string `json:"status"`          // "ready" or "unavailable"
	Check  string `json:"check,omitempty"` // the check that failed
}

// readyz answers whether the server can take requests, for orchestrators
// and load balancers; /healthz stays the liveness check. The body names a
// failed check only by its fixed name: the error, which may hold paths,
// goes to the log.
func (a *API) readyz(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	body := readyStatus{Status: "ready"}
	if failed, err := a.ready.Ready(r.Context()); failed != "" {
		a.log.Warn("not ready", "check", failed, "err", err)
		body = readyStatus{Status: "unavailable", Check: failed}
		w.WriteHeader(http.StatusServiceUnavailable)
	}
	json.NewEncoder(w).Encode(body)
}
