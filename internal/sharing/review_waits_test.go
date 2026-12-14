package sharing

import (
	"context"
	"errors"
	"os"
	"sync/atomic"
	"testing"
	"time"

	"github.com/mrRedSun/redrop/internal/review"
)

func TestReviewWaitsCoalesceAndBound(t *testing.T) {
	h := newReviewWaits(2)
	a, ok1 := h.subscribe("x")
	b, ok2 := h.subscribe("y")
	if !ok1 || !ok2 {
		t.Fatal("subscribe")
	}
	if _, ok := h.subscribe("x"); ok {
		t.Fatal("the cap admitted a third waiter")
	}
	h.wake("x")
	h.wake("x") // coalesces, never blocks
	select {
	case <-a.wake:
	default:
		t.Fatal("x was not woken")
	}
	select {
	case <-b.wake:
		t.Fatal("y was woken by x")
	default:
	}
	h.unsubscribe(a)
	h.unsubscribe(a)
	if h.waiting() != 1 {
		t.Fatalf("waiting %d", h.waiting())
	}
	h.shutdown()
	select {
	case <-h.quit:
	default:
		t.Fatal("shutdown did not end the waits")
	}
	if _, ok := h.subscribe("z"); ok {
		t.Fatal("a wait after shutdown")
	}
}

func TestReviewGuideCacheSharesLoadsAndEvicts(t *testing.T) {
	c := newReviewGuideCache(1 << 30)
	checked, err := review.Check(mustRead(t, "tiny-guide.json"), mustRead(t, "tiny.diff"))
	if err != nil {
		t.Fatal(err)
	}
	var reads atomic.Int32
	release := make(chan struct{})
	read := func(string, string) (*review.Checked, error) {
		reads.Add(1)
		<-release
		return checked, nil
	}
	done := make(chan *review.Checked, 3)
	for range 3 {
		go func() {
			got, _ := c.load(context.Background(), "g", "d", read)
			done <- got
		}()
	}
	time.Sleep(50 * time.Millisecond)
	close(release)
	for range 3 {
		if <-done != checked {
			t.Fatal("a load returned another value")
		}
	}
	if reads.Load() != 1 {
		t.Fatalf("%d reads for one key", reads.Load())
	}
	// A failed load is not cached; a small budget evicts the oldest.
	if _, err := c.load(context.Background(), "g", "bad", func(string, string) (*review.Checked, error) { return nil, errors.New("boom") }); err == nil {
		t.Fatal("the error was lost")
	}
	small := newReviewGuideCache(checkedSize(checked) + 1)
	small.load(context.Background(), "a", "1", func(string, string) (*review.Checked, error) { return checked, nil })
	small.load(context.Background(), "b", "2", func(string, string) (*review.Checked, error) { return checked, nil })
	if _, ok := small.entries["a/1"]; ok || len(small.entries) != 1 {
		t.Fatalf("entries %v", small.entries)
	}
}

func mustRead(t *testing.T, name string) []byte {
	t.Helper()
	b, err := os.ReadFile("../review/testdata/" + name)
	if err != nil {
		t.Fatal(err)
	}
	return b
}
