// Package readiness answers whether the server can take requests: each
// named check (the database answers, the data directory takes writes) must
// pass within a time limit. Liveness (/healthz) does not use it.
package readiness

import (
	"context"
	"errors"
	"fmt"
	"os"
	"sync"
	"time"
)

// A Check is one named condition. Run must return promptly once ctx ends
// where it can; the Checker stops waiting for it at the limit either way.
type Check struct {
	Name string // reported to clients, so a fixed word, never a detail
	Run  func(ctx context.Context) error
}

// reuse is how long a finished round's result answers later callers, so
// the checks (a database read, a file written in the data directory) run
// at most about once a second however many probes arrive.
const reuse = time.Second

// Checker runs its checks in order, at most one round at a time: callers
// that arrive during a round share its result, and so do callers within
// reuse of its end. A flood of probes costs about one round a second, and
// a check that hangs holds one goroutine, not one per probe.
type Checker struct {
	checks []Check
	limit  time.Duration
	now    func() time.Time

	mu      sync.Mutex
	current *round    // the round in progress, nil between rounds
	last    *round    // the last finished round
	lastEnd time.Time // when last finished
}

// round is one pass over the checks.
type round struct {
	done   chan struct{} // closed when the round ends
	mu     sync.Mutex
	check  string // the check running, then the one that failed ("" if none)
	err    error
	failed bool
}

// New returns a Checker that gives a round of checks limit to finish.
func New(limit time.Duration, checks ...Check) *Checker {
	return &Checker{checks: checks, limit: limit, now: time.Now}
}

// Ready reports whether every check passed. If not, it returns the name of
// the check that failed or did not finish in time, and the error, which is
// for the server's log only.
func (c *Checker) Ready(ctx context.Context) (failed string, err error) {
	c.mu.Lock()
	r := c.current
	if r == nil && c.last != nil && c.now().Sub(c.lastEnd) < reuse {
		r = c.last // finished, so the wait below returns at once
	}
	if r == nil {
		r = &round{done: make(chan struct{})}
		c.current = r
		go c.run(r)
	}
	c.mu.Unlock()

	wait := time.NewTimer(c.limit)
	defer wait.Stop()
	select {
	case <-r.done:
	case <-wait.C:
	case <-ctx.Done():
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	select {
	case <-r.done:
		if r.failed {
			return r.check, r.err
		}
		return "", nil
	default:
		return r.check, fmt.Errorf("check did not finish within %s", c.limit)
	}
}

func (c *Checker) run(r *round) {
	ctx, cancel := context.WithTimeout(context.Background(), c.limit)
	defer cancel()
	for _, ch := range c.checks {
		r.mu.Lock()
		r.check = ch.Name
		r.mu.Unlock()
		if err := ch.Run(ctx); err != nil {
			r.mu.Lock()
			r.err, r.failed = err, true
			r.mu.Unlock()
			break
		}
	}
	// Record the round's end before closing done, so that no caller returns
	// from a round the Checker still counts as in progress. Ready never
	// holds both locks, so taking r.mu inside c.mu cannot deadlock.
	c.mu.Lock()
	defer c.mu.Unlock()
	c.current, c.last, c.lastEnd = nil, r, c.now()
	r.mu.Lock()
	defer r.mu.Unlock()
	if !r.failed {
		r.check = ""
	}
	close(r.done)
}

// Writable is a check that dir takes writes: it creates a temporary file in
// dir and removes it.
func Writable(dir string) func(context.Context) error {
	return func(context.Context) error {
		f, err := os.CreateTemp(dir, ".readyz-*")
		if err != nil {
			return err
		}
		_, werr := f.Write([]byte("ok"))
		return errors.Join(werr, f.Close(), os.Remove(f.Name()))
	}
}
