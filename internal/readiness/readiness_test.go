package readiness

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

func pass(context.Context) error { return nil }

// fakeClock is a Checker clock the test moves by hand.
type fakeClock struct{ ns atomic.Int64 }

func (f *fakeClock) now() time.Time          { return time.Unix(0, f.ns.Load()) }
func (f *fakeClock) advance(d time.Duration) { f.ns.Add(int64(d)) }
func withClock(c *Checker) (*Checker, *fakeClock) {
	f := &fakeClock{}
	f.ns.Store(time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC).UnixNano())
	c.now = f.now
	return c, f
}

// A finished round answers callers for reuse, a passing or a failing one,
// so a sequential flood of probes runs about one round a second.
func TestReadyReusesAFinishedRoundForASecond(t *testing.T) {
	var runs atomic.Int32
	var fail atomic.Bool
	c, clock := withClock(New(time.Second, Check{"db", func(context.Context) error {
		runs.Add(1)
		if fail.Load() {
			return errors.New("down")
		}
		return nil
	}}))
	ready := func() string {
		t.Helper()
		failed, _ := c.Ready(context.Background())
		return failed
	}
	for range 10 {
		if f := ready(); f != "" {
			t.Fatalf("Ready = %q, want ready", f)
		}
	}
	if n := runs.Load(); n != 1 {
		t.Fatalf("10 probes ran %d rounds, want 1", n)
	}
	fail.Store(true)
	clock.advance(reuse - time.Millisecond)
	if f := ready(); f != "" || runs.Load() != 1 {
		t.Fatalf("within the window: Ready = %q after %d rounds, want the reused result", f, runs.Load())
	}
	clock.advance(time.Millisecond)
	if f := ready(); f != "db" || runs.Load() != 2 {
		t.Fatalf("after the window: Ready = %q after %d rounds, want db from a new round", f, runs.Load())
	}
	fail.Store(false)
	if f := ready(); f != "db" || runs.Load() != 2 {
		t.Fatalf("a failed round is reused too: Ready = %q after %d rounds", f, runs.Load())
	}
}

// A round's end is stamped before its waiters are released. Otherwise a
// caller could return, and time pass, before the stamp, and the old result
// would be reused for too long.
func TestRoundEndIsStampedBeforeWaitersReturn(t *testing.T) {
	c := New(time.Second, Check{"db", pass})
	released := make(chan bool, 1)
	// With no finished round to age, the only clock reading is run's stamp,
	// taken with c.mu held.
	c.now = func() time.Time {
		select {
		case <-c.current.done:
			released <- true
		default:
			released <- false
		}
		return time.Now()
	}
	if failed, err := c.Ready(context.Background()); failed != "" || err != nil {
		t.Fatalf("Ready = %q, %v; want ready", failed, err)
	}
	if <-released {
		t.Fatal("waiters were released before the round's end was stamped")
	}
}

func TestReadyWhenEveryCheckPasses(t *testing.T) {
	c := New(time.Second, Check{"a", pass}, Check{"b", pass})
	if failed, err := c.Ready(context.Background()); failed != "" || err != nil {
		t.Fatalf("Ready = %q, %v; want ready", failed, err)
	}
}

func TestReadyNamesTheFirstFailedCheck(t *testing.T) {
	boom := errors.New("boom")
	var ranAfter bool
	c := New(time.Second,
		Check{"a", pass},
		Check{"b", func(context.Context) error { return boom }},
		Check{"c", func(context.Context) error { ranAfter = true; return nil }},
	)
	failed, err := c.Ready(context.Background())
	if failed != "b" || !errors.Is(err, boom) {
		t.Fatalf("Ready = %q, %v; want b, boom", failed, err)
	}
	if ranAfter {
		t.Error("a check after the failed one ran")
	}
}

// A check that hangs is reported by name at the limit, and probes during
// the hang join its round instead of starting more.
func TestReadyBoundsAHangingCheck(t *testing.T) {
	release := make(chan struct{})
	var started atomic.Int32
	c, clock := withClock(New(50*time.Millisecond, Check{"slow", func(context.Context) error {
		started.Add(1)
		<-release // ignores its context, as a stuck filesystem call would
		return nil
	}}))
	var wg sync.WaitGroup
	for range 5 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			if failed, err := c.Ready(context.Background()); failed != "slow" || err == nil {
				t.Errorf("Ready = %q, %v; want slow and an error", failed, err)
			}
		}()
	}
	wg.Wait()
	if n := started.Load(); n != 1 {
		t.Errorf("the hanging check started %d times, want 1", n)
	}
	close(release)
	// The hung round finishes and passes; a probe after its reuse window
	// starts a fresh one.
	deadline := time.Now().Add(2 * time.Second)
	for {
		failed, _ := c.Ready(context.Background())
		if failed == "" {
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("still not ready after the check returned")
		}
	}
	clock.advance(reuse)
	if failed, err := c.Ready(context.Background()); failed != "" || err != nil {
		t.Fatalf("Ready = %q, %v; want ready", failed, err)
	}
	if n := started.Load(); n != 2 {
		t.Errorf("the check started %d times in all, want 2", n)
	}
}

func TestReadyGivesChecksABoundedContext(t *testing.T) {
	c := New(20*time.Millisecond, Check{"db", func(ctx context.Context) error {
		if _, ok := ctx.Deadline(); !ok {
			return errors.New("no deadline")
		}
		<-ctx.Done()
		return ctx.Err()
	}})
	if failed, err := c.Ready(context.Background()); failed != "db" || err == nil {
		t.Fatalf("Ready = %q, %v; want db and an error", failed, err)
	}
}

func TestWritable(t *testing.T) {
	dir := t.TempDir()
	if err := Writable(dir)(context.Background()); err != nil {
		t.Fatalf("writable dir: %v", err)
	}
	if entries, _ := os.ReadDir(dir); len(entries) != 0 {
		t.Errorf("left %d entries behind", len(entries))
	}
	// A missing directory fails even for root, which ignores permissions.
	if err := Writable(filepath.Join(dir, "missing"))(context.Background()); err == nil {
		t.Error("missing dir: no error")
	}
}
