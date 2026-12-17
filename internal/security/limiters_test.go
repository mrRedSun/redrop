package security

import (
	"testing"
	"time"
)

func TestLimitersCloseStopsEverySweeper(t *testing.T) {
	g := NewLimiters(time.Now)
	a := g.New(1, time.Hour, 10, EvictOldest)
	b := g.New(2, time.Minute, 10, RefuseNew)
	g.Close()
	for i, l := range []*Limiter{a, b} {
		select {
		case <-l.done:
		default:
			t.Fatalf("limiter %d: sweeper still running after Close", i)
		}
	}
	g.Close() // idempotent
	if !a.Allow("k") || a.Allow("k") {
		t.Error("a closed limiter must still limit")
	}
}
