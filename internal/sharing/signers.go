package sharing

import "github.com/mrRedSun/redrop/internal/security"

// signers holds one signer per purpose, each keyed apart from the server
// secret, so a value signed for one purpose never verifies for another.
type signers struct {
	access      *security.Signer // visit grants after Open/unlock
	preview     *security.Signer // owner preview links and cookies
	seen        *security.Signer // de-duplicates ungated views
	direct      *security.Signer // a visitor's choice of the direct, frameless view
	reservation *security.Signer // artifact IDs reserved for end-to-end shares
}

func newSigners(secret []byte) signers {
	return signers{
		access:      security.NewSigner(secret, "access"),
		preview:     security.NewSigner(secret, "preview"),
		seen:        security.NewSigner(secret, "seen"),
		direct:      security.NewSigner(secret, "direct-view"),
		reservation: security.NewSigner(secret, "artifact-reservation"),
	}
}
