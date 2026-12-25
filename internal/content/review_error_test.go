package content

import (
	"bytes"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/mrRedSun/redrop/internal/apperr"
)

// A busy guide load, or one whose caller left, answers 503 with the
// service's Retry-After and logs nothing; a real fault still logs a 500.
func TestReviewErrorUnavailable(t *testing.T) {
	var logs bytes.Buffer
	h := &ArtifactHandler{log: slog.New(slog.NewTextHandler(&logs, nil))}
	for _, tc := range []struct {
		err        error
		status     int
		retryAfter string
		logged     bool
	}{
		{apperr.Unavailable("busy").WithRetryAfter(1500 * time.Millisecond), http.StatusServiceUnavailable, "2", false},
		{apperr.Unavailable("ended").WithCode("request_ended"), http.StatusServiceUnavailable, "", false},
		{apperr.Internal(nil), http.StatusInternalServerError, "", true},
	} {
		logs.Reset()
		w := httptest.NewRecorder()
		h.reviewError(w, tc.err)
		if w.Code != tc.status || w.Header().Get("Retry-After") != tc.retryAfter || (logs.Len() > 0) != tc.logged {
			t.Errorf("%v: %d Retry-After %q, log %q", tc.err, w.Code, w.Header().Get("Retry-After"), logs.String())
		}
		if tc.status == http.StatusServiceUnavailable && !strings.Contains(w.Body.String(), `"error":"busy"`) {
			t.Errorf("%v: body %s", tc.err, w.Body.String())
		}
	}
}
