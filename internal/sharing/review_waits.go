package sharing

import (
	"sync"
)

// reviewWaits wakes owner long polls (GET .../review/events?wait=N) when a
// review artifact may have changed: a committed response, a new version, a
// settings or lifecycle change. Like live reload's hub (live.go) each waiter
// has a one-slot channel, so wakes coalesce and senders never block; unlike
// it there is no lease or stream: a wake only makes the poll read the store
// again. A restart loses wakes, never committed events. Caps on the server,
// per principal (the user the token or session acts for) and per artifact
// bound the waiters, like live reload's streams; one more is refused (the
// API answers 503 with Retry-After). The smaller caps keep one user, or one
// review, from taking every slot of the server.
type reviewWaits struct {
	max, maxPerPrincipal, maxPerArtifact int
	quit                                 chan struct{}

	mu         sync.Mutex
	waiters    map[string]map[*reviewWaiter]struct{} // artifact ID -> waiters
	principals map[string]int                        // user ID -> waiters
	total      int
	closed     bool
}

type reviewWaiter struct {
	artifact  string
	principal string
	wake      chan struct{}
}

func newReviewWaits(max, maxPerPrincipal, maxPerArtifact int) *reviewWaits {
	return &reviewWaits{
		max: max, maxPerPrincipal: maxPerPrincipal, maxPerArtifact: maxPerArtifact, quit: make(chan struct{}),
		waiters: map[string]map[*reviewWaiter]struct{}{}, principals: map[string]int{},
	}
}

// subscribe registers principal's waiter on artifact, or reports false when
// a cap is reached or the server is shutting down.
func (h *reviewWaits) subscribe(artifact, principal string) (*reviewWaiter, bool) {
	h.mu.Lock()
	defer h.mu.Unlock()
	if h.closed || h.total >= h.max || h.principals[principal] >= h.maxPerPrincipal || len(h.waiters[artifact]) >= h.maxPerArtifact {
		return nil, false
	}
	w := &reviewWaiter{artifact: artifact, principal: principal, wake: make(chan struct{}, 1)}
	set := h.waiters[artifact]
	if set == nil {
		set = map[*reviewWaiter]struct{}{}
		h.waiters[artifact] = set
	}
	set[w] = struct{}{}
	h.principals[principal]++
	h.total++
	return w, true
}

// unsubscribe removes a waiter; it is safe to call more than once.
func (h *reviewWaits) unsubscribe(w *reviewWaiter) {
	h.mu.Lock()
	defer h.mu.Unlock()
	set := h.waiters[w.artifact]
	if _, ok := set[w]; !ok {
		return
	}
	delete(set, w)
	if len(set) == 0 {
		delete(h.waiters, w.artifact)
	}
	if h.principals[w.principal]--; h.principals[w.principal] == 0 {
		delete(h.principals, w.principal)
	}
	h.total--
}

// wake tells artifact's waiters to read again, without blocking.
func (h *reviewWaits) wake(artifact string) {
	h.mu.Lock()
	defer h.mu.Unlock()
	for w := range h.waiters[artifact] {
		select {
		case w.wake <- struct{}{}:
		default:
		}
	}
}

// shutdown ends every wait and refuses new ones.
func (h *reviewWaits) shutdown() {
	h.mu.Lock()
	defer h.mu.Unlock()
	if !h.closed {
		h.closed = true
		close(h.quit)
	}
}

// waiting is the number of registered waiters (tests).
func (h *reviewWaits) waiting() int {
	h.mu.Lock()
	defer h.mu.Unlock()
	return h.total
}
