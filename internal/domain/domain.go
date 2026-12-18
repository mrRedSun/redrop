// Package domain names the persisted values of redrop's core concepts:
// artifact kinds, artifact statuses and review round states. The store
// writes and compares them; pkg/api exposes the same strings on the wire,
// and a contract test in internal/httpapi keeps the two identical. The
// store depends on this package instead of on the wire types.
package domain

// Version kinds, as stored in versions.kind.
const (
	KindHTML   = "html"
	KindFile   = "file"
	KindBundle = "bundle"
	// KindReview is a review guide: exactly guide.json and change.diff. An
	// artifact's versions are all reviews or none.
	KindReview = "review"
	// KindTunnel is a live app reached through a connected CLI; it has no
	// stored files.
	KindTunnel = "tunnel"
)

// Artifact classes, as stored in artifacts.kind. A class decides which rules
// apply to an artifact; every one of its versions has it.
const (
	ClassPlain  = "plain"
	ClassE2E    = "e2e"
	ClassReview = "review"
	// ClassTunnel artifacts created at schema 13 or later have no versions.
	ClassTunnel = "tunnel"
)

// Artifact lifecycle statuses, computed from an artifact's row.
const (
	StatusActive    = "active"
	StatusExpired   = "expired"
	StatusExhausted = "exhausted"
	StatusRevoked   = "revoked"
)

// Review round states, as stored in review_rounds.state.
const (
	ReviewOpen       = "open"
	ReviewFinished   = "finished"
	ReviewSuperseded = "superseded"
)
