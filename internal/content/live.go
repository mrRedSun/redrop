package content

import (
	"encoding/json"
	"errors"
	"net/http"
	"strconv"
	"time"

	"github.com/mrRedSun/redrop/internal/apperr"
	"github.com/mrRedSun/redrop/internal/humanize"
	"github.com/mrRedSun/redrop/internal/sharing"
	"github.com/mrRedSun/redrop/internal/store"
	"github.com/mrRedSun/redrop/internal/webcontract"
)

// The live reload stream (DESIGN.md "Live reload", at webcontract.LivePath):
// server-sent events on the artifact's own host, open only while the owner's
// watch holds a lease. Every refusal is the identical miss, so with live mode
// off the path can't be told apart from an unknown reserved path.
const (
	// liveWriteTimeout bounds a write once socket buffers fill. Idle streams
	// remain open even if the viewer isn't reading; admission caps bound them.
	liveWriteTimeout = 10 * time.Second
	// liveBusyRetry is the Retry-After of a refused stream.
	liveBusyRetry = 60
)

// liveEvent is a "version" event: the current version's facts that the info
// panel already shows a viewer.
type liveEvent struct {
	Version   int       `json:"version"`
	Published time.Time `json:"published"`
	Size      string    `json:"size"`
	Files     int       `json:"files"`
}

// live answers GET /__redrop/live for a. The access check is the content's
// (sharing.Access.Decide), with the visitor's grants as sent on this
// request; it is repeated, against a fresh read of the artifact, on every
// keep-alive and every change, so a revoked link, a changed password, an
// expired visit grant or a lapsed lease ends the stream. Nothing here
// records or consumes a view.
func (h *ArtifactHandler) live(w http.ResponseWriter, r *http.Request, a *store.Artifact) {
	slug := a.Slug
	allowed := func(a *store.Artifact) bool {
		d := h.decide(r, a)
		return (d == sharing.Serve || d == sharing.ServeOwnerPreview) && h.reload.Enabled(a)
	}
	site := r.Header.Get("Sec-Fetch-Site")
	if r.Method != http.MethodGet || (site != "" && site != "same-origin") || !allowed(a) {
		h.miss(w, r)
		return
	}
	st, err := h.reload.OpenLiveStream(a, h.clients.Network(r))
	if err != nil {
		if !errors.Is(err, sharing.ErrLiveBusy) {
			h.log.Error("open live stream", "error", err)
		}
		w.Header().Set("Retry-After", strconv.Itoa(liveBusyRetry))
		http.Error(w, "too many live streams", http.StatusServiceUnavailable)
		return
	}
	defer st.Close()

	hd := w.Header()
	hd.Set("Content-Type", "text/event-stream; charset=utf-8")
	hd.Set("X-Accel-Buffering", "no") // a buffering proxy would hold events back
	// Keep the write deadline through net/http's terminating chunk. Closing
	// HTTP/1.1 connections prevents a later request inheriting it. HTTP/2
	// deadlines apply only to this stream.
	hd.Set("Connection", "close")
	rc := http.NewResponseController(w)
	send := func(msg string) bool {
		if err := rc.SetWriteDeadline(time.Now().Add(liveWriteTimeout)); err != nil && !errors.Is(err, http.ErrNotSupported) {
			return false
		}
		if _, err := w.Write([]byte(msg)); err != nil {
			return false
		}
		return rc.Flush() == nil
	}
	sent := 0
	version := func(a *store.Artifact) string {
		if a.CurrentVersion == sent {
			return ""
		}
		sent = a.CurrentVersion
		b, _ := json.Marshal(liveEvent{Version: a.CurrentVersion, Published: a.Published.UTC(), Size: humanize.Bytes(a.Size), Files: a.Files})
		return "event: version\ndata: " + string(b) + "\n\n"
	}
	// The first event carries the current version, so a page that missed
	// a change between its load and this request catches up.
	if !send("retry: " + strconv.FormatInt(webcontract.LiveRetry.Milliseconds(), 10) + "\n" + version(a)) {
		return
	}
	// recheck reads the artifact again; it reports the message to send and
	// whether the stream goes on. Only a missing artifact or a refused access
	// ends it: a failed read (the database, not the link) keeps the stream
	// until the next recheck instead of dropping every viewer. The log names
	// neither the slug nor the host.
	recheck := func() (string, bool) {
		const end = "event: end\ndata: {}\n\n"
		a, err := h.access.Lookup(r.Context(), slug)
		switch {
		case apperr.Is(err, apperr.KindNotFound):
			return end, false
		case err != nil:
			h.log.Error("live recheck", "error", err)
			return "", true
		case !allowed(a):
			return end, false
		}
		return version(a), true
	}
	tick := time.NewTicker(h.cfg.Live.KeepAlive)
	defer tick.Stop()
	for {
		var msg string
		var more bool
		select {
		case <-r.Context().Done():
			return
		case <-st.Quit():
			// Only an explicit shutdown requests a reconnect. A dropped stream
			// must not make every tab behind one NAT spend the miss budget.
			send("event: end\ndata: {\"reconnect\":true}\n\n")
			return
		case <-st.Changed():
			msg, more = recheck()
		case <-tick.C:
			msg, more = recheck()
			if more && msg == "" {
				msg = ": keep-alive\n\n"
			}
		}
		if msg != "" && !send(msg) {
			return
		}
		if !more {
			return
		}
	}
}
