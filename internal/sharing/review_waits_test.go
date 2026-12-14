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
	h := newReviewWaits(2, 2, 2)
	a, ok1 := h.subscribe("x", "u")
	b, ok2 := h.subscribe("y", "v")
	if !ok1 || !ok2 {
		t.Fatal("subscribe")
	}
	if _, ok := h.subscribe("x", "w"); ok {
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
	if _, ok := h.subscribe("z", "u"); ok {
		t.Fatal("a wait after shutdown")
	}
}

// One user holding their cap, or one artifact holding its cap, leaves room
// for everyone else; a released slot is free again.
func TestReviewWaitsPerPrincipalAndArtifact(t *testing.T) {
	h := newReviewWaits(10, 2, 3)
	var mine []*reviewWaiter
	for _, artifact := range []string{"a1", "a2"} {
		w, ok := h.subscribe(artifact, "greedy")
		if !ok {
			t.Fatal("subscribe")
		}
		mine = append(mine, w)
	}
	if _, ok := h.subscribe("a3", "greedy"); ok {
		t.Fatal("a user went past their cap")
	}
	if _, ok := h.subscribe("b1", "other"); !ok {
		t.Fatal("one user's waits blocked another user")
	}
	h.unsubscribe(mine[0])
	if _, ok := h.subscribe("a3", "greedy"); !ok {
		t.Fatal("a released slot stayed taken")
	}
	// Per artifact: three users on one artifact fill it; a fourth waits elsewhere.
	for _, user := range []string{"p", "q", "r"} {
		if _, ok := h.subscribe("shared", user); !ok {
			t.Fatalf("%s: subscribe", user)
		}
	}
	if _, ok := h.subscribe("shared", "s"); ok {
		t.Fatal("an artifact went past its cap")
	}
	if _, ok := h.subscribe("own", "s"); !ok {
		t.Fatal("a full artifact blocked another artifact")
	}
	if h.waiting() != 7 || h.principals["greedy"] != 2 {
		t.Fatalf("waiting %d, greedy %d", h.waiting(), h.principals["greedy"])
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

// A request that goes away while its guide loads fails alone: the load is
// not tied to it, and the callers still waiting get the guide (security
// review: one cancellation used to fail every waiter on the same guide).
func TestReviewGuideCacheLoadOutlivesItsFirstCaller(t *testing.T) {
	c := newReviewGuideCache(1 << 30)
	checked, err := review.Check(mustRead(t, "tiny-guide.json"), mustRead(t, "tiny.diff"))
	if err != nil {
		t.Fatal(err)
	}
	// Both parse slots are taken, so the load waits.
	c.parses <- struct{}{}
	c.parses <- struct{}{}
	read := func(string, string) (*review.Checked, error) { return checked, nil }
	first, cancel := context.WithCancel(context.Background())
	firstErr := make(chan error, 1)
	go func() {
		_, err := c.load(first, "g", "d", read)
		firstErr <- err
	}()
	second := make(chan *review.Checked, 1)
	go func() {
		got, err := c.load(context.Background(), "g", "d", read)
		if err != nil {
			t.Error(err)
		}
		second <- got
	}()
	time.Sleep(50 * time.Millisecond)
	cancel()
	if err := <-firstErr; err == nil {
		t.Fatal("the cancelled caller got an answer")
	}
	<-c.parses
	<-c.parses
	select {
	case got := <-second:
		if got != checked {
			t.Fatal("the waiting caller got another value")
		}
	case <-time.After(5 * time.Second):
		t.Fatal("the waiting caller got nothing")
	}
	// A load that never gets a parse slot gives up on its own deadline.
	busy := newReviewGuideCache(1 << 30)
	busy.parseWait = 20 * time.Millisecond
	busy.parses <- struct{}{}
	busy.parses <- struct{}{}
	if _, err := busy.load(context.Background(), "g", "d", read); err == nil {
		t.Fatal("a load past its parse wait succeeded")
	}
	if len(busy.loading) != 0 {
		t.Fatal("the failed load stayed registered")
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
