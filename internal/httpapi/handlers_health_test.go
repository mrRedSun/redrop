package httpapi

import (
	"bytes"
	"context"
	"errors"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

type stubReadiness struct {
	failed string
	err    error
}

func (s stubReadiness) Ready(context.Context) (string, error) { return s.failed, s.err }

func TestReadyz(t *testing.T) {
	const secretPath = "/srv/redrop-data/.readyz-123"
	for _, tc := range []struct {
		name   string
		ready  stubReadiness
		status int
		body   string
	}{
		{"ready", stubReadiness{}, http.StatusOK, `{"status":"ready"}`},
		{"database down", stubReadiness{"database", errors.New("sql: database is closed")}, http.StatusServiceUnavailable, `{"status":"unavailable","check":"database"}`},
		{"data dir not writable", stubReadiness{"data_dir", errors.New("open " + secretPath + ": read-only file system")}, http.StatusServiceUnavailable, `{"status":"unavailable","check":"data_dir"}`},
	} {
		t.Run(tc.name, func(t *testing.T) {
			var logs bytes.Buffer
			a := &API{ready: tc.ready, log: slog.New(slog.NewTextHandler(&logs, nil))}
			rec := httptest.NewRecorder()
			a.readyz(rec, httptest.NewRequest(http.MethodGet, "/readyz", nil))
			if rec.Code != tc.status {
				t.Errorf("status = %d, want %d", rec.Code, tc.status)
			}
			if got := strings.TrimSpace(rec.Body.String()); got != tc.body {
				t.Errorf("body = %s, want %s", got, tc.body)
			}
			if ct := rec.Header().Get("Content-Type"); ct != "application/json" {
				t.Errorf("content-type = %q", ct)
			}
			if cc := rec.Header().Get("Cache-Control"); cc != "no-store" {
				t.Errorf("cache-control = %q", cc)
			}
			// The error stays in the log, never in the response.
			if tc.ready.err != nil {
				if strings.Contains(rec.Body.String(), tc.ready.err.Error()) {
					t.Errorf("body leaks the error: %s", rec.Body.String())
				}
				if !strings.Contains(logs.String(), tc.ready.failed) {
					t.Errorf("log does not name the failed check: %s", logs.String())
				}
			}
		})
	}
}
