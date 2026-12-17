package httpapi

import (
	"testing"

	"github.com/mrRedSun/redrop/internal/domain"
	"github.com/mrRedSun/redrop/pkg/api"
)

// The store persists internal/domain values and handlers return them as the
// wire values of pkg/api without mapping, so every pair must stay identical.
func TestDomainValuesMatchWireValues(t *testing.T) {
	for _, p := range []struct{ domain, wire string }{
		{domain.KindHTML, api.KindHTML},
		{domain.KindFile, api.KindFile},
		{domain.KindBundle, api.KindBundle},
		{domain.KindReview, api.KindReview},
		{domain.KindTunnel, api.KindTunnel},
		{domain.StatusActive, api.StatusActive},
		{domain.StatusExpired, api.StatusExpired},
		{domain.StatusExhausted, api.StatusExhausted},
		{domain.StatusRevoked, api.StatusRevoked},
		{domain.ReviewOpen, api.ReviewOpen},
		{domain.ReviewFinished, api.ReviewFinished},
		{domain.ReviewSuperseded, api.ReviewSuperseded},
	} {
		if p.domain != p.wire {
			t.Errorf("domain value %q != wire value %q", p.domain, p.wire)
		}
	}
}
