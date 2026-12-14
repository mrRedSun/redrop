// Bounds on a review guide's untrusted inputs and on what a reviewer writes.
// They keep a hostile or runaway guide from exhausting the page; phase 2
// enforces the same numbers on the server.
export const REVIEW_LIMITS = Object.freeze({
  /** guide.json, in UTF-8 bytes. */
  guideBytes: 1024 * 1024,
  /** change.diff, in UTF-8 bytes. */
  diffBytes: 8 * 1024 * 1024,
  diffFiles: 2000,
  stops: 50,
  excerptsPerStop: 20,
  filesPerStop: 200,
  notesPerStop: 50,
  questionsPerStop: 20,
  /** Lines one excerpt may span. */
  excerptLines: 400,
  titleChars: 200,
  labelChars: 200,
  pathChars: 4096,
  noteChars: 4000,
  markdownChars: 20000,
  /** A comment, an answer or the finishing summary. */
  responseChars: 10000,
  /** Lines one line comment may span. */
  commentLines: 400,
})
