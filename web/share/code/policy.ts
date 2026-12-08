/** Fixed preview budgets from docs/design/share-frontend.md. These are not upload limits. */
export const PREVIEW_LIMITS = Object.freeze({
  ssrBytes: 128 * 1024,
  ssrLines: 2_000,
  enhancedBytes: 8 * 1024 * 1024,
  enhancedLines: 20_000,
  appendLines: 2_000,
  selectedLines: 2_000,
  highlightBytes: 256 * 1024,
  highlightLineBytes: 16 * 1024,
  highlightSpans: 100_000,
  highlightDeadlineMs: 200,
  markdownBytes: 512 * 1024,
  markdownNodes: 50_000,
  markdownDeadlineMs: 500,
})

export function utf8Bytes(text: string): number {
  return new TextEncoder().encode(text).byteLength
}
