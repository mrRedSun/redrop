package sharing

import (
	"github.com/mrRedSun/redrop/internal/domain"
	"github.com/mrRedSun/redrop/internal/store"
)

// ArtifactKind is the class of an artifact that decides which rules apply
// to it: the settings it takes, whether it has versions, how its link is
// served, and what the server can show of its files. The store keeps it in
// artifacts.kind (schema 13), set once when the artifact is created; KindOf
// reads it.
//
// Every version of an artifact has the same class: the store refuses a
// review version on a non-review artifact and the other way round, and an
// encrypted version on a plain artifact and the other way round.
type ArtifactKind uint8

const (
	// ArtifactPlain stores html, file or bundle versions the server can read.
	ArtifactPlain ArtifactKind = iota
	// ArtifactE2E stores end-to-end encrypted versions: the server holds
	// ciphertext under object names, and its link opens the intake page.
	ArtifactE2E
	// ArtifactReview stores review guides: its link is the review page and
	// two typed downloads.
	ArtifactReview
	// ArtifactTunnel is a live app served through a connected CLI; it stores
	// no files and has no versions to publish.
	ArtifactTunnel
)

// KindOf classifies a by its stored class.
func KindOf(a *store.Artifact) ArtifactKind {
	switch a.Class {
	case domain.ClassTunnel:
		return ArtifactTunnel
	case domain.ClassReview:
		return ArtifactReview
	case domain.ClassE2E:
		return ArtifactE2E
	}
	return ArtifactPlain
}

func (k ArtifactKind) String() string {
	switch k {
	case ArtifactE2E:
		return string(domain.ClassE2E)
	case ArtifactReview:
		return string(domain.ClassReview)
	case ArtifactTunnel:
		return string(domain.ClassTunnel)
	}
	return string(domain.ClassPlain)
}

// HasVersions reports whether versions can be published, activated, deleted
// or live reloaded. A tunnel is served live and has none.
func (k ArtifactKind) HasVersions() bool { return k != ArtifactTunnel }

// Encrypted reports whether the server holds only ciphertext: the link goes
// through the intake page and the encrypted viewer, and the file browser is
// the encrypted one.
func (k ArtifactKind) Encrypted() bool { return k == ArtifactE2E }

// PlaintextFiles reports whether the server stores files it can read, and so
// can have server-rendered browse and source views (a review's two members
// count, though BrowseOpen keeps them closed).
func (k ArtifactKind) PlaintextFiles() bool { return k == ArtifactPlain || k == ArtifactReview }

// ServesPaths reports whether request paths resolve against stored files.
// A review is a page and two downloads, a tunnel's app answers every path,
// and an encrypted artifact's paths are unknown to the server.
func (k ArtifactKind) ServesPaths() bool { return k == ArtifactPlain }

// ReviewPage reports whether the link is the review page.
func (k ArtifactKind) ReviewPage() bool { return k == ArtifactReview }

// LiveApp reports whether requests are proxied to a connected CLI, which
// also takes methods other than GET and HEAD.
func (k ArtifactKind) LiveApp() bool { return k == ArtifactTunnel }

// TakesFeedback reports whether viewer comments can be turned on. A review
// has its own comments.
func (k ArtifactKind) TakesFeedback() bool { return k != ArtifactReview }

// CheckPatch refuses settings that don't apply to this class.
func (k ArtifactKind) CheckPatch(p Patch) error {
	on := func(b *bool) bool { return b != nil && *b }
	switch k {
	case ArtifactTunnel:
		return tunnelPatch(p)
	case ArtifactE2E:
		if on(p.SPA) {
			return errE2ESPA
		}
	case ArtifactReview:
		return checkReviewSettings(on(p.Feedback), on(p.BrowseFiles), on(p.SPA))
	}
	return nil
}
