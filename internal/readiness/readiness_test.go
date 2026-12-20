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
	c := New(50*time.Millisecond, Check{"slow", func(context.Context) error {
		started.Add(1)
		<-release // ignores its context, as a stuck filesystem call would
		return nil
	}})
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
	// The hung round finishes and passes; a probe after it starts a fresh one.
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
