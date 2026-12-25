package sharing

import (
	"time"

	"github.com/mrRedSun/redrop/internal/apperr"
	"github.com/mrRedSun/redrop/internal/security"
)

// unlockGate rate-limits password attempts on gated links: per client
// network, per network and artifact, and a budget of wrong passwords per
// artifact from any network. Its limiters belong to the service's set.
type unlockGate struct {
	perNetwork  *security.Limiter // per client network across artifacts
	perArtifact *security.Limiter // per client network + artifact
	budget      *security.Limiter // wrong passwords per artifact, from any network
	// checkPassword is security.CheckPassword; tests replace it.
	checkPassword func(hash, password string) bool
}

func newUnlockGate(lim *security.Limiters) unlockGate {
	return unlockGate{
		perNetwork:    lim.New(60, time.Hour, maxLimiterKeys, security.EvictOldest),
		perArtifact:   lim.New(5, 5*time.Minute, maxLimiterKeys, security.EvictOldest),
		budget:        lim.New(lockThreshold, time.Hour, maxLimiterKeys, security.RefuseNew),
		checkPassword: security.CheckPassword,
	}
}

// errLocked is the answer while an artifact's wrong-password budget is spent.
func errLocked(wait time.Duration) error {
	return apperr.RateLimited("Too many wrong passwords. This link is temporarily locked; try again later.").WithRetryAfter(wait)
}

// admit charges one attempt from network on artifactID. The artifact's
// hourly budget is charged before the slow check, so concurrent guesses
// cannot all read the count from before any of them failed; refund gives
// the charge back after a right password.
func (g *unlockGate) admit(network, artifactID string) error {
	tooMany := func(l *security.Limiter, key string) error {
		return apperr.RateLimited("Too many attempts. Wait a few minutes and try again.").WithRetryAfter(l.Wait(key))
	}
	if !g.perNetwork.Allow(network) {
		return tooMany(g.perNetwork, network)
	}
	if key := network + "|" + artifactID; !g.perArtifact.Allow(key) {
		return tooMany(g.perArtifact, key)
	}
	if !g.budget.Allow(artifactID) {
		return errLocked(g.budget.Wait(artifactID))
	}
	return nil
}

func (g *unlockGate) refund(artifactID string) { g.budget.Refund(artifactID) }
