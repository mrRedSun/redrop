package sharing

import (
	"container/list"
	"context"
	"sync"
	"time"

	"github.com/mrRedSun/redrop/internal/apperr"
	"github.com/mrRedSun/redrop/internal/review"
)

// reviewGuideCache keeps checked guides of active review versions, so an
// append or an owner read does not parse an 8 MiB diff each time. Entries are
// keyed by both members' blob hashes, so a guide is never paired with
// another version's diff. Concurrent loads of one key share one parse, at
// most two parses run at once, and the cache holds a bounded number of
// bytes; eviction costs only time. Access is checked before every use, never
// by the cache.
type reviewGuideCache struct {
	maxBytes  int64
	parses    chan struct{}
	parseWait time.Duration

	mu      sync.Mutex
	bytes   int64
	order   *list.List // of *guideEntry, most recently used first
	entries map[string]*list.Element
	loading map[string]*guideLoad
}

type guideEntry struct {
	key     string
	checked *review.Checked
	size    int64
}

type guideLoad struct {
	done    chan struct{}
	checked *review.Checked
	err     error
}

// reviewCacheBytes bounds the cache: a few large reviews, many small ones.
const reviewCacheBytes = 64 << 20

func newReviewGuideCache(maxBytes int64) *reviewGuideCache {
	return &reviewGuideCache{maxBytes: maxBytes, parses: make(chan struct{}, 2), parseWait: reviewParseWait, order: list.New(), entries: map[string]*list.Element{}, loading: map[string]*guideLoad{}}
}

// load returns the checked guide of a review version's two blobs, reading
// and checking them with read on a miss. The read runs on its own, not
// under the context of the request that started it: a caller that goes away
// stops waiting, and the others still get the guide.
func (c *reviewGuideCache) load(ctx context.Context, guideBlob, diffBlob string, read func(guideBlob, diffBlob string) (*review.Checked, error)) (*review.Checked, error) {
	key := guideBlob + "/" + diffBlob
	c.mu.Lock()
	if el, ok := c.entries[key]; ok {
		c.order.MoveToFront(el)
		c.mu.Unlock()
		return el.Value.(*guideEntry).checked, nil
	}
	l, ok := c.loading[key]
	if !ok {
		l = &guideLoad{done: make(chan struct{})}
		c.loading[key] = l
		go c.fill(key, l, guideBlob, diffBlob, read)
	}
	c.mu.Unlock()
	select {
	case <-l.done:
		return l.checked, l.err
	case <-ctx.Done():
		return nil, errRequestEnded
	}
}

// reviewParseWait bounds how long a load waits for one of the parse slots.
const reviewParseWait = 30 * time.Second

// fill runs one load and hands its result to every caller waiting on it.
func (c *reviewGuideCache) fill(key string, l *guideLoad, guideBlob, diffBlob string, read func(guideBlob, diffBlob string) (*review.Checked, error)) {
	wait := time.NewTimer(c.parseWait)
	select {
	case c.parses <- struct{}{}:
		wait.Stop()
		l.checked, l.err = read(guideBlob, diffBlob)
		<-c.parses
	case <-wait.C:
		l.err = apperr.Unavailable("review guides are busy; retry shortly").WithRetryAfter(time.Second)
	}
	c.mu.Lock()
	delete(c.loading, key)
	if l.err == nil {
		c.add(key, l.checked)
	}
	c.mu.Unlock()
	close(l.done)
}

// add stores an entry, evicting the least recently used ones over budget.
func (c *reviewGuideCache) add(key string, checked *review.Checked) {
	size := checkedSize(checked)
	if size > c.maxBytes {
		return
	}
	c.entries[key] = c.order.PushFront(&guideEntry{key: key, checked: checked, size: size})
	c.bytes += size
	for c.bytes > c.maxBytes {
		last := c.order.Back()
		e := last.Value.(*guideEntry)
		c.order.Remove(last)
		delete(c.entries, e.key)
		c.bytes -= e.size
	}
}

// checkedSize estimates what a checked guide holds in memory: its diff's
// line text and index, plus the guide.
func checkedSize(c *review.Checked) int64 {
	var n int64 = 4 << 10
	for _, f := range c.Diff.Files {
		for _, h := range f.Hunks {
			for _, l := range h.Lines {
				n += int64(len(l.Text)) + 96 // the line, its struct and two index entries
			}
		}
	}
	for _, s := range c.Guide.Stops {
		n += int64(len(s.Title) + len(s.Headline) + len(s.Summary) + 512)
	}
	return n + int64(len(c.Guide.Overview))
}
