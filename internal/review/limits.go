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

// Limits on a guide's untrusted inputs and on what reviewers write. The
// JSON Schema (guide.schema.json) and web/review/contract/limits.ts carry the
// same numbers; tests in both languages compare them. Character limits count
// Unicode scalar values (Go runes of valid UTF-8; JavaScript code points),
// never UTF-16 units.
const (
	GuideBytes = 1 << 20 // guide.json, UTF-8 bytes
	DiffBytes  = 8 << 20 // change.diff, UTF-8 bytes

	DiffFiles     = 2000    // changed files, at least one
	DiffLines     = 100_000 // physical lines of change.diff
	DiffLineBytes = 64 << 10
	DiffHunks     = 10_000

	// Tours are short: readers keep a few stops and questions in mind.
	Stops            = 12
	ExcerptsPerStop  = 4
	FilesPerStop     = 200
	NotesPerStop     = 50
	QuestionsPerStop = 3
	// ExcerptLines and CommentLines bound one excerpt or line comment.
	ExcerptLines = 400
	CommentLines = 400
	// ExcerptRowsPerStop bounds the diff rows a stop's excerpts expand to,
	// rows of the other side included.
	ExcerptRowsPerStop = 4000
	MaxLine            = 100_000_000

	TitleChars     = 200  // the guide's and each stop's title
	LabelChars     = 200  // repository, author and ref labels
	TLDRChars      = 200  // the guide's one-line plain-text gist, shown first
	OverviewChars  = 3000 // Markdown
	HeadlineChars  = 160  // a stop's one-line plain-text point
	SummaryChars   = 1500 // a stop's Markdown
	AttentionChars = 400  // attention.note
	QuestionChars  = 300  // questions[].text: one self-contained sentence
	ContextChars   = 800  // questions[].context, Markdown: what a newcomer needs to answer
	// Options a question offers (0 to 4), each a short label and what
	// choosing it means.
	OptionsPerQuestion     = 4
	OptionLabelChars       = 80
	OptionConsequenceChars = 300
	CaptionChars           = 200  // excerpts[].caption
	NoteTitleChars         = 120  // notes[].title
	NoteBodyChars          = 1000 // notes[].body, Markdown
	FileNoteChars          = 300  // files[].note
	PathChars              = 4096
	ResponseChars          = 10_000
	NameChars              = 80

	// JSONDepth bounds nesting in guide.json and in event requests.
	JSONDepth = 16
	// MaxProblems is how many problems a check lists; the rest are counted.
	MaxProblems = 50
	// QuoteBytes bounds a line comment's derived code quote (UTF-8 bytes,
	// cut on a character boundary).
	QuoteBytes = 4096
)

// Bounds on one review round (one version's responses).
const (
	RoundEvents = 2000    // committed events
	RoundBytes  = 4 << 20 // committed event payload bytes
	// FinishReserveBytes and the last of RoundEvents are kept for
	// review.finished, so a full round can still be finished.
	FinishReserveBytes = 64 << 10
	LiveComments       = 500 // comments not deleted

	StateRequestBytes = 1 << 10  // POST /__redrop/review/state
	EventRequestBytes = 64 << 10 // POST /__redrop/review/events
)
