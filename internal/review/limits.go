// Package review is the review guide contract, version 1 (DESIGN.md "Review
// guides"): parsing and validating a guide (guide.json) against the change it
// describes (change.diff), resolving its anchors, deriving code quotes, and
// the reviewer's event stream with its rules and fold. It is pure: no
// storage, no HTTP, no clock. The server and the CLI both use it, so a guide
// that `redrop review check` accepts is one the server accepts.
package review

// Names of the review guide format and of its two members.
const (
	Format       = "redrop.review-guide"
	FormatVer    = 1
	GuideMember  = "guide.json"
	DiffMember   = "change.diff"
	EventVersion = 1
)
