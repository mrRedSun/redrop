package sharing

import (
	"testing"
	"time"

	"github.com/mrRedSun/redrop/internal/review"
	"github.com/mrRedSun/redrop/internal/store"
)

func foldAt(artifact string, created time.Time, lastSeq, payload int) *reviewFold {
	st := review.NewState()
	st.LastSeq = lastSeq
	return &reviewFold{key: roundKey{artifact, 1}, created: created, state: st, events: []store.ReviewEvent{{Seq: lastSeq, Payload: make([]byte, payload)}}}
}

// The cache only answers with a fold of the round the row names, never one
// newer than the row, never replaces a fold with an older one, and stays
// within its budget.
func TestReviewFoldsServeOnlyTheRowsRound(t *testing.T) {
	c := newReviewFolds(1 << 20)
	created := time.Unix(1700000000, 0)
	row := func(lastSeq int, at time.Time) *store.ReviewRound {
		return &store.ReviewRound{ArtifactID: "a", Version: 1, LastSeq: lastSeq, CreatedAt: at}
	}
	if c.get(row(0, created)) != nil {
		t.Fatal("an empty cache answered")
	}
	c.put(foldAt("a", created, 5, 10))
	if f := c.get(row(5, created)); f == nil || f.state.LastSeq != 5 {
		t.Fatal("the same round and sequence missed")
	}
	if f := c.get(row(7, created)); f == nil || f.state.LastSeq != 5 {
		t.Fatal("an older fold is not offered for extension")
	}
	if c.get(row(4, created)) != nil {
		t.Fatal("a fold newer than the row was served")
	}
	if c.get(row(5, created.Add(time.Second))) != nil {
		t.Fatal("another round of the same version was served")
	}
	c.put(foldAt("a", created, 3, 10))
	if f := c.get(row(5, created)); f == nil || f.state.LastSeq != 5 {
		t.Fatal("an older fold replaced a newer one")
	}
	// Over budget: the least recently used round goes; a fold larger than the
	// whole budget is not kept.
	small := newReviewFolds(20 << 10)
	small.put(foldAt("a", created, 1, 8<<10))
	small.put(foldAt("b", created, 1, 8<<10))
	if small.bytes > small.maxBytes || len(small.entries) != 1 || small.entries[roundKey{"b", 1}] == nil {
		t.Fatalf("entries %d, bytes %d", len(small.entries), small.bytes)
	}
	small.put(foldAt("c", created, 1, 1<<20))
	if small.entries[roundKey{"c", 1}] != nil {
		t.Fatal("an oversized fold was kept")
	}
}
