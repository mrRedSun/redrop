package sharing

import (
	"sync"
)

// reviewWaits wakes owner long polls (GET .../review/events?wait=N) when a
// review artifact may have changed: a committed response, a new version, a
// settings or lifecycle change. Like live reload's hub (live.go) each waiter
// has a one-slot channel, so wakes coalesce and senders never block; unlike
// it there is no lease or stream: a wake only makes the poll read the store
// again. A restart loses wakes, never committed events. A global cap bounds
// the waiters; one more is refused (the API answers 503 with Retry-After).
type reviewWaits struct {
	max  int
	quit chan struct{}

	mu      sync.Mutex
	waiters map[string]map[*reviewWaiter]struct{} // artifact ID -> waiters
	total   int
	closed  bool
}

type reviewWaiter struct {
	artifact string
	wake     chan struct{}
}

func newReviewWaits(max int) *reviewWaits {
	return &reviewWaits{max: max, quit: make(chan struct{}), waiters: map[string]map[*reviewWaiter]struct{}{}}
}

// subscribe registers a waiter on artifact, or reports false when the cap is
// reached or the server is shutting down.
func (h *reviewWaits) subscribe(artifact string) (*reviewWaiter, bool) {
	h.mu.Lock()
	defer h.mu.Unlock()
	if h.closed || h.total >= h.max {
		return nil, false
	}
	w := &reviewWaiter{artifact: artifact, wake: make(chan struct{}, 1)}
	set := h.waiters[artifact]
	if set == nil {
		set = map[*reviewWaiter]struct{}{}
		h.waiters[artifact] = set
	}
	set[w] = struct{}{}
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
