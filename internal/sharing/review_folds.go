package sharing

import (
	"container/list"
	"sync"
	"time"

	"github.com/mrRedSun/redrop/internal/review"
	"github.com/mrRedSun/redrop/internal/store"
)

// reviewFolds keeps the folds of recently used rounds, so a state read, an
// append or an owner read does not read and decode the whole event log each
// time (up to 4 MiB and 2,000 events). A fold is of the events 1..LastSeq of
// one round; committed events never change and version numbers are never
// reused, so a fold with the round row's last_seq is exactly what reading
// the log would give. A newer row extends a copy of the fold with only the
// events after it. Entries are shared read-only: nothing calls Apply on a
// cached state. The commit transaction still checks the sequence number, so
// the cache can't let an append skip an event. The cache holds a bounded
// number of bytes.
type reviewFolds struct {
	maxBytes int64

	mu      sync.Mutex
	bytes   int64
	order   *list.List // of *reviewFold, most recently used first
	entries map[roundKey]*list.Element
}

type roundKey struct {
	artifact string
	version  int
}

// reviewFold is one round's fold: its rows (for replays) and its state.
type reviewFold struct {
	key     roundKey
	created time.Time // the round row's created_at
	events  []store.ReviewEvent
	state   *review.State
	size    int64
}

// reviewFoldBytes bounds the cache: a few full rounds, many small ones.
const reviewFoldBytes = 32 << 20

func newReviewFolds(maxBytes int64) *reviewFolds {
	return &reviewFolds{maxBytes: maxBytes, order: list.New(), entries: map[roundKey]*list.Element{}}
}

// get returns the cached fold of row's round, which may be older than row
// (LastSeq below row.LastSeq) but never newer, or nil.
func (c *reviewFolds) get(row *store.ReviewRound) *reviewFold {
	c.mu.Lock()
	defer c.mu.Unlock()
	el, ok := c.entries[roundKey{row.ArtifactID, row.Version}]
	if !ok {
		return nil
	}
	f := el.Value.(*reviewFold)
	if !f.created.Equal(row.CreatedAt) || f.state.LastSeq > row.LastSeq {
		return nil
	}
	c.order.MoveToFront(el)
	return f
}

// put stores f unless the cache already holds a newer fold of its round.
func (c *reviewFolds) put(f *reviewFold) {
	f.size = 4 << 10
	for _, e := range f.events {
		f.size += int64(len(e.Payload)+len(e.EventID)+len(e.RequestHash)) + 512 // the row and its share of the state
	}
	if f.size > c.maxBytes {
		return
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	if el, ok := c.entries[f.key]; ok {
		old := el.Value.(*reviewFold)
		if old.created.Equal(f.created) && old.state.LastSeq >= f.state.LastSeq {
			c.order.MoveToFront(el)
			return
		}
		c.remove(el)
	}
	c.entries[f.key] = c.order.PushFront(f)
	c.bytes += f.size
	for c.bytes > c.maxBytes {
		c.remove(c.order.Back())
	}
}

func (c *reviewFolds) remove(el *list.Element) {
	f := el.Value.(*reviewFold)
	c.order.Remove(el)
	delete(c.entries, f.key)
	c.bytes -= f.size
}
