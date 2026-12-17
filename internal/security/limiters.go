package security

import (
	"sync"
	"time"
)

// Limiters creates the Limiters of one component and stops all their
// sweepers with one Close, so an owner never has to list its limiters twice.
type Limiters struct {
	now func() time.Time

	mu  sync.Mutex
	all []*Limiter
}

// NewLimiters returns an empty set whose limiters use the clock now.
func NewLimiters(now func() time.Time) *Limiters { return &Limiters{now: now} }

// New creates a Limiter (see NewLimiter) owned by the set.
func (g *Limiters) New(limit int, window time.Duration, maxKeys int, full WhenFull) *Limiter {
	l := NewLimiter(limit, window, maxKeys, full, g.now)
	g.mu.Lock()
	g.all = append(g.all, l)
	g.mu.Unlock()
	return l
}

// Close stops every limiter's sweeper. It is safe to call more than once;
// the limiters keep limiting afterwards (see Limiter.Close).
func (g *Limiters) Close() {
	g.mu.Lock()
	all := g.all
	g.mu.Unlock()
	for _, l := range all {
		l.Close()
	}
}
