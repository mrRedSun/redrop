// Bounds on a review guide's untrusted inputs and on what a reviewer writes
// (docs/DESIGN.md "Review guides"). internal/review/limits.go and
// internal/review/guide.schema.json carry the same numbers; tests in both
// languages compare them. Character limits count Unicode code points (see
// codePoints in text.ts), never UTF-16 units, so the page and the server
// agree on astral text.
export const REVIEW_LIMITS = Object.freeze({
  /** guide.json, in UTF-8 bytes. */
  guideBytes: 1024 * 1024,
  /** change.diff, in UTF-8 bytes. */
  diffBytes: 8 * 1024 * 1024,
  diffFiles: 2000,
  /** Physical lines of change.diff. */
  diffLines: 100_000,
  /** One line of change.diff, in UTF-8 bytes. */
  diffLineBytes: 64 * 1024,
  diffHunks: 10_000,
  /** Tours are short: readers keep a few stops and questions in mind. */
  stops: 12,
  excerptsPerStop: 4,
  filesPerStop: 200,
  notesPerStop: 50,
  questionsPerStop: 3,
  /** Lines one excerpt may span. */
  excerptLines: 400,
  /** Diff rows a stop's excerpts may expand to, rows of the other side included. */
  excerptRowsPerStop: 4000,
  maxLine: 100_000_000,
  /** The guide's and each stop's title. */
  titleChars: 200,
  /** Repository, author and ref labels. */
  labelChars: 200,
  /** The guide's one-line plain-text gist, shown first. */
  tldrChars: 200,
  /** The guide's overview, Markdown. */
  overviewChars: 3000,
  /** A stop's one-line plain-text point. */
  headlineChars: 160,
  /** A stop's summary, Markdown. */
  summaryChars: 1500,
  attentionChars: 400,
  /** A question: one self-contained sentence. */
  questionChars: 300,
  /** A question's context, Markdown: what a newcomer needs to answer it. */
  contextChars: 800,
  optionsPerQuestion: 4,
  optionLabelChars: 80,
  optionConsequenceChars: 300,
  captionChars: 200,
  noteTitleChars: 120,
  /** A line note's body, Markdown. */
  noteBodyChars: 1000,
  fileNoteChars: 300,
  pathChars: 4096,
  /** A comment, an answer or the finishing summary. */
  responseChars: 10000,
  /** The reviewer's optional, unverified display name. */
  nameChars: 80,
  /** Lines one line comment may span. */
  commentLines: 400,
  /** Nesting of guide.json and of event requests. */
  jsonDepth: 16,
  /** A line comment's code quote, in UTF-8 bytes. */
  quoteBytes: 4096,
  /** Committed events per round; the last is kept for review.finished. */
  roundEvents: 2000,
  /** Live (not deleted) comments per round. */
  liveComments: 500,
})
