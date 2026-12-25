package httpapi

import (
	"testing"

	"github.com/mrRedSun/redrop/internal/domain"
	"github.com/mrRedSun/redrop/pkg/api"
)

// The DTO mapping converts internal/domain values to the wire strings of
// pkg/api without translating them, so every pair must stay identical.
func TestDomainValuesMatchWireValues(t *testing.T) {
	for _, p := range []struct{ domain, wire string }{
		{string(domain.KindHTML), api.KindHTML},
		{string(domain.KindFile), api.KindFile},
		{string(domain.KindBundle), api.KindBundle},
		{string(domain.KindReview), api.KindReview},
		{string(domain.KindTunnel), api.KindTunnel},
		{string(domain.StatusActive), api.StatusActive},
		{string(domain.StatusExpired), api.StatusExpired},
		{string(domain.StatusExhausted), api.StatusExhausted},
		{string(domain.StatusRevoked), api.StatusRevoked},
		{string(domain.ReviewOpen), api.ReviewOpen},
		{string(domain.ReviewFinished), api.ReviewFinished},
		{string(domain.ReviewSuperseded), api.ReviewSuperseded},
	} {
		if p.domain != p.wire {
			t.Errorf("domain value %q != wire value %q", p.domain, p.wire)
		}
	}
}
