// Package domain names the values of redrop's core concepts, one type per
// vocabulary, so a status cannot stand in for a kind. The store persists and
// compares them, and the services and the content transport use them;
// internal/store depends on this package instead of on the wire types.
//
// pkg/api, the public contract, spells the same strings as plain strings.
// internal/httpapi converts between the two in its DTO mapping, and a
// contract test there keeps the values identical.
//
// A value converted from a request or read from the database is not checked
// by its type: whoever accepts one validates it.
package domain

// Kind is what a version contains, as stored in versions.kind.
type Kind string

const (
	KindHTML   Kind = "html"
	KindFile   Kind = "file"
	KindBundle Kind = "bundle"
	// KindReview is a review guide: exactly guide.json and change.diff. An
	// artifact's versions are all reviews or none.
	KindReview Kind = "review"
	// KindTunnel is a live app reached through a connected CLI; it has no
	// stored files.
	KindTunnel Kind = "tunnel"
)

// Class decides which rules apply to an artifact, as stored in
// artifacts.kind; every one of its versions has it.
type Class string

const (
	ClassPlain  Class = "plain"
	ClassE2E    Class = "e2e"
	ClassReview Class = "review"
	// ClassTunnel artifacts created at schema 13 or later have no versions.
	ClassTunnel Class = "tunnel"
)

// Status is an artifact's lifecycle status, computed from its row.
type Status string

const (
	StatusActive    Status = "active"
	StatusExpired   Status = "expired"
	StatusExhausted Status = "exhausted"
	StatusRevoked   Status = "revoked"
)

// ReviewState is a review round's state, as stored in review_rounds.state.
type ReviewState string

const (
	ReviewOpen       ReviewState = "open"
	ReviewFinished   ReviewState = "finished"
	ReviewSuperseded ReviewState = "superseded"
)

// ReportSource is where an abuse report came from, as stored in
// reports.source (DESIGN.md "Abuse handling").
type ReportSource string

const (
	ReportVisitor ReportSource = "visitor" // filed through the report form
	ReportSystem  ReportSource = "system"  // an upload check's finding
)

// ReportStatus is an abuse report's state, as stored in reports.status.
type ReportStatus string

const (
	ReportOpen      ReportStatus = "open"
	ReportResolved  ReportStatus = "resolved"
	ReportDismissed ReportStatus = "dismissed"
)

// ReportCategory is what an abuse report is about, as stored in
// reports.category.
type ReportCategory string

const (
	CategoryPhishing ReportCategory = "phishing"
	CategoryMalware  ReportCategory = "malware"
	CategoryIllegal  ReportCategory = "illegal"
	CategorySpam     ReportCategory = "spam"
	CategoryOther    ReportCategory = "other"
)

// EmailStatus is an outgoing email's send state, as stored in
// mail_out.status (DESIGN.md "Email").
type EmailStatus string

const (
	EmailQueued  EmailStatus = "queued"
	EmailSending EmailStatus = "sending"
	EmailSent    EmailStatus = "sent"
	EmailFailed  EmailStatus = "failed"
)
