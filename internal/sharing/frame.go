package sharing

import (
	"context"
	"errors"
	"time"

	"github.com/mrRedSun/redrop/internal/domain"
	"github.com/mrRedSun/redrop/internal/store"
)

// The viewer frame (DESIGN.md "Viewer frame"). A top-level page load of an
// HTML artifact or bundle with the info button on gets redrop's viewer page,
// which frames the artifact from the same origin. Every other request gets
// the stored bytes.

// Mode is how a version of an artifact is presented on its link.
type Mode int

const (
	ModeDirect   Mode = iota + 1 // stored bytes, as without the info button
	ModeFramed                   // top-level page loads get the viewer page
	ModeFilePage                 // redrop's own file page, with the info panel when it is on
	// ModeEncrypted: end-to-end encrypted content. Top-level page loads get
	// the decrypting viewer page, whatever the kind and the info button;
	// everything else is ciphertext (DESIGN.md "End-to-end encrypted links").
	ModeEncrypted
	// ModeReview: a review guide. Its link is redrop's review page and two
	// typed downloads, never the members as a site (DESIGN.md "Review guides").
	ModeReview
)

// modeFor is the only place that decides which kinds get the frame.
func modeFor(kind domain.Kind, infoOn, encrypted bool) Mode {
	switch {
	case kind == domain.KindReview:
		return ModeReview
	case encrypted && kind != domain.KindTunnel:
		return ModeEncrypted
	case kind == domain.KindFile:
		return ModeFilePage
	case infoOn:
		return ModeFramed
	}
	return ModeDirect
}

// Mode returns how snap, a version of a, is presented.
func (s *Access) Mode(a *store.Artifact, snap Snapshot) Mode { return s.mode(a, snap) }

func (s *core) mode(a *store.Artifact, snap Snapshot) Mode {
	return modeFor(snap.Kind, s.infoButton(a), snap.E2E)
}

// directWindow is how long a visitor's ?redrop-info=0 choice lasts.
const directWindow = 30 * time.Minute

// DirectChoice records that the visitor asked for the direct view of a
// (?redrop-info=0), so the pages it loads stay direct too.
func (s *Access) DirectChoice(a *store.Artifact) *Grant {
	return &Grant{Value: s.sign.direct.Sign(grantPayload(a, "direct"), time.Now().Add(directWindow)), TTL: directWindow}
}

// Direct reports whether value is a current direct-view choice for a.
func (s *Access) Direct(a *store.Artifact, value string) bool {
	p, ok := s.sign.direct.Verify(value)
	return ok && p == grantPayload(a, "direct")
}

// InfoShown reports whether a's pages carry the info button.
func (s *Access) InfoShown(a *store.Artifact) bool { return s.infoButton(a) }

// ErrVersionUnavailable means a requested older version may not be opened:
// the owner hasn't enabled it, the info button is off, or the version is not
// retained.
var ErrVersionUnavailable = errors.New("version unavailable")

// SelectVersion returns the version a viewer asked for (?redrop-version=N):
// the current one, or an older one the owner lets viewers open.
func (s *Access) SelectVersion(ctx context.Context, a *store.Artifact, v int) (Snapshot, error) {
	if v == a.CurrentVersion {
		return CurrentSnapshot(a), nil
	}
	return s.OldVersion(ctx, a, v)
}

// OldVersion returns retained version v of a for the old-version path space,
// only when the owner lets viewers open older versions. The current version
// is served there too, so a frame keeps working across a rollback.
func (s *Access) OldVersion(ctx context.Context, a *store.Artifact, v int) (Snapshot, error) {
	if !s.oldVersionsOpen(a) || v <= 0 {
		return Snapshot{}, ErrVersionUnavailable
	}
	snap, ok := s.snapshotAt(ctx, a, v)
	if !ok {
		return Snapshot{}, ErrVersionUnavailable
	}
	return snap, nil
}

func (s *core) oldVersionsOpen(a *store.Artifact) bool { return a.OldVersions && s.infoButton(a) }
