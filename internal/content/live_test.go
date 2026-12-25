package content

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/mrRedSun/redrop/internal/sharing"
	"github.com/mrRedSun/redrop/internal/webcontract"
)

// deadlineStream records the deadline net/http will inherit when it writes
// the final chunk after the handler returns. Shutdown starts after the first
// flush, so the test needs neither a socket nor a timer.
type deadlineStream struct {
	*httptest.ResponseRecorder
	deadline time.Time
	onFlush  func()
}

func (w *deadlineStream) SetWriteDeadline(at time.Time) error {
	w.deadline = at
	return nil
}

func (w *deadlineStream) Flush() {
	w.ResponseRecorder.Flush()
	if w.onFlush != nil {
		f := w.onFlush
		w.onFlush = nil
		f()
	}
}

func TestLiveEndKeepsFinalWriteBounded(t *testing.T) {
	for _, reason := range []string{"shutdown", "release", "lapsed lease"} {
		t.Run(reason, func(t *testing.T) {
			h, _, artifacts, sh := reservedRouteFixture(t)
			a := artifacts["active"]
			actor := sharing.Actor{UserID: a.UserID}
			ctx := context.Background()
			const session = "watch-session-0001"
			if _, err := sh.Live().HoldLive(ctx, actor, a.ID, session); err != nil {
				t.Fatal(err)
			}
			w := &deadlineStream{ResponseRecorder: httptest.NewRecorder()}
			w.onFlush = func() {
				switch reason {
				case "shutdown":
					sh.Live().EndLiveStreams()
				case "release":
					if err := sh.Live().ReleaseLive(ctx, actor, a.ID, session); err != nil {
						t.Fatal(err)
					}
				case "lapsed lease":
					// Backdate the in-memory lease without waiting. A title poke
					// drives the same access/lease recheck as a keep-alive.
					// Exact expiry boundaries are tested with sharing's fake clock.
					h.cfg.Live.Lease = -time.Minute
					if _, err := sh.Live().HoldLive(ctx, actor, a.ID, session); err != nil {
						t.Fatal(err)
					}
					title := "Still accessible, no longer live"
					if _, err := sh.Artifacts().Update(ctx, actor, a.ID, sharing.Patch{Title: &title}); err != nil {
						t.Fatal(err)
					}
				}
			}
			r := httptest.NewRequest(http.MethodGet, "https://"+a.Slug+".usercontent.example"+webcontract.LivePath, nil)
			h.live(w, r, a)
			end := "event: end\ndata: {}\n\n"
			if reason == "shutdown" {
				end = "event: end\ndata: {\"reconnect\":true}\n\n"
			}
			if !strings.HasSuffix(w.Body.String(), end) {
				t.Errorf("wrong final event: %q", w.Body.String())
			}
			if w.Header().Get("Connection") != "close" {
				t.Error("HTTP/1.1 stream must close rather than reuse its deadline")
			}
			if w.deadline.IsZero() {
				t.Error("handler cleared the deadline before net/http's final chunk")
			}
		})
	}
}

// flushSteps runs one step after each flush, in order.
type flushSteps struct {
	*httptest.ResponseRecorder
	steps []func(body string)
}

func (w *flushSteps) SetWriteDeadline(time.Time) error { return nil }

func (w *flushSteps) Flush() {
	w.ResponseRecorder.Flush()
	if len(w.steps) > 0 {
		step := w.steps[0]
		w.steps = w.steps[1:]
		step(w.Body.String())
	}
}

// A recheck that fails for a reason other than a missing artifact (here the
// database) keeps the stream: viewers are not dropped for the server's
// transient failure, and the next recheck decides. A deleted artifact still
// ends it.
func TestLiveRecheckSurvivesTransientLookupError(t *testing.T) {
	h, db, artifacts, sh := reservedRouteFixture(t)
	h.cfg.Live.KeepAlive = 5 * time.Millisecond
	a := artifacts["active"]
	actor := sharing.Actor{UserID: a.UserID}
	ctx := context.Background()
	if _, err := sh.Live().HoldLive(ctx, actor, a.ID, "watch-session-0001"); err != nil {
		t.Fatal(err)
	}
	const keepAlive, end = ": keep-alive\n\n", "event: end\ndata: {}\n\n"
	// The steps run on the handler's goroutine, so they report with Error.
	w := &flushSteps{ResponseRecorder: httptest.NewRecorder()}
	w.steps = []func(string){
		func(string) { // the first event is out: the database goes away
			if _, err := db.DB.Exec(`ALTER TABLE artifacts RENAME TO artifacts_unavailable`); err != nil {
				t.Error(err)
			}
		},
		func(body string) { // a recheck failed: the stream goes on
			if !strings.HasSuffix(body, keepAlive) {
				t.Errorf("after a failed recheck: %q", body)
			}
			if _, err := db.DB.Exec(`ALTER TABLE artifacts_unavailable RENAME TO artifacts`); err != nil {
				t.Error(err)
			}
			if err := sh.Artifacts().Delete(ctx, actor, a.ID); err != nil {
				t.Error(err)
			}
		},
	}
	r := httptest.NewRequest(http.MethodGet, "https://"+a.Slug+".usercontent.example"+webcontract.LivePath, nil)
	done := make(chan struct{})
	go func() {
		defer close(done)
		h.live(w, r, a)
	}()
	select {
	case <-done:
	case <-time.After(10 * time.Second):
		t.Fatal("the stream did not end after the artifact was deleted")
	}
	body := w.Body.String()
	if !strings.HasSuffix(body, end) || strings.Count(body, "event: end") != 1 {
		t.Errorf("final events: %q", body)
	}
}
