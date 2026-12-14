// Bounds on a review guide's untrusted inputs and on what a reviewer writes.
// They keep a hostile or runaway guide from exhausting the page; phase 2
// enforces the same numbers on the server.
export const REVIEW_LIMITS = Object.freeze({
  /** guide.json, in UTF-8 bytes. */
  guideBytes: 1024 * 1024,
  /** change.diff, in UTF-8 bytes. */
  diffBytes: 8 * 1024 * 1024,
  diffFiles: 2000,
  stops: 12,
  excerptsPerStop: 4,
  filesPerStop: 200,
  notesPerStop: 50,
  questionsPerStop: 3,
  /** Lines one excerpt may span. */
  excerptLines: 400,
  titleChars: 200,
  labelChars: 200,
  pathChars: 4096,
  tldrChars: 200,
  overviewChars: 3000,
  headlineChars: 160,
  summaryChars: 1500,
  attentionChars: 400,
  questionChars: 300,
  contextChars: 800,
  optionsPerQuestion: 4,
  optionLabelChars: 80,
  consequenceChars: 300,
  captionChars: 200,
  noteTitleChars: 120,
  noteBodyChars: 1000,
  fileNoteChars: 300,
  /** A comment, an answer or the finishing summary. */
  responseChars: 10000,
  /** Lines one line comment may span. */
  commentLines: 400,
})
