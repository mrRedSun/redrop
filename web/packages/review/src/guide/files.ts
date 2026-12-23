// A review's two members as bytes, before the loader decodes them, or why
// they could not be fetched. The demo reads them next to its page; the
// production page fetches them from the review's own origin.
import type { GuideProblem } from './decode.ts'

export type GuideFiles =
  | { readonly ok: true; readonly guide: Uint8Array; readonly diff: Uint8Array }
  | { readonly ok: false; readonly problems: readonly GuideProblem[] }
