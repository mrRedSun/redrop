// Page titles: the guide's tldr, a stop's headline. Guides write them as
// sentences of any length up to their limits (TLDRChars 200, HeadlineChars
// 160), so the heading steps down the doc-page scale as a title gets
// longer, and code identifiers in it are set in mono and kept whole.

/** The heading step for a title: the doc-page h1, a middle step, or the h2 size. */
export type TitleSize = 'l' | 'm' | 's'

/**
 * Up to 48 characters a title fits on one or two lines at the doc-page h1;
 * up to 96 the middle step keeps it at about three; past that the h2 size
 * keeps a 150-character title to three or four lines at desktop width.
 */
export function titleSize(text: string, largest: TitleSize = 'l'): TitleSize {
  const length = [...text.trim()].length
  const size: TitleSize = length <= 48 ? 'l' : length <= 96 ? 'm' : 's'
  const order: readonly TitleSize[] = ['l', 'm', 's']
  return order[Math.max(order.indexOf(size), order.indexOf(largest))]!
}

export type TitlePart = { readonly kind: 'text' | 'code'; readonly text: string }

// A `backticked` span, or an ALL_CAPS identifier of two or more words
// joined by underscores (AICR_NO_REVIEWERS_FOR), not a plain capital word.
const IDENTIFIER = /`([^`\n]+)`|\b[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+\b/gu

/** A title split into prose and identifiers. Backticks are dropped; nothing else changes. */
export function titleParts(text: string): TitlePart[] {
  const parts: TitlePart[] = []
  let last = 0
  for (const match of text.matchAll(IDENTIFIER)) {
    const at = match.index
    if (at > last) parts.push({ kind: 'text', text: text.slice(last, at) })
    parts.push({ kind: 'code', text: match[1] ?? match[0] })
    last = at + match[0].length
  }
  if (last < text.length) parts.push({ kind: 'text', text: text.slice(last) })
  return parts
}
