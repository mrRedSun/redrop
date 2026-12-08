import MarkdownIt, { type Token } from 'markdown-it'
import { languageForFence } from '../code/languages'
import { PREVIEW_LIMITS, utf8Bytes } from '../code/policy'
import { codeLanguageClass } from './policy'

export type MarkdownParseResult =
  | { readonly ok: true; readonly html: string }
  | { readonly ok: false; readonly reason: 'source-too-large' | 'too-many-nodes' | 'parse-failed' }

/** Deeper nesting is rendered as text by markdown-it instead of recursing. */
const MAX_NESTING = 32

const parser = new MarkdownIt({
  html: false, // raw HTML in the source is escaped text, never markup
  linkify: false,
  typographer: false,
  breaks: false,
  maxNesting: MAX_NESTING,
})

/** The language is the first word of the info string, mapped through the allowlist. */
parser.renderer.rules.fence = (tokens, index) => {
  const token = tokens[index]!
  const label = token.info.trim().split(/\s+/, 1)[0] ?? ''
  const language = languageForFence(label)
  return `<pre><code class="${codeLanguageClass(language)}">${parser.utils.escapeHtml(token.content)}</code></pre>\n`
}

/** Block tokens plus their inline children; the final DOM is counted again after sanitizing. */
function countTokens(tokens: readonly Token[]): number {
  return tokens.reduce((count, token) => count + 1 + (token.children?.length ?? 0), 0)
}

/**
 * Parse Markdown to HTML inside a worker. The HTML is untrusted until `sanitizeMarkdown` has
 * run at the insertion boundary: parsing alone is not sanitization.
 */
export function parseMarkdown(source: string): MarkdownParseResult {
  if (source.length > PREVIEW_LIMITS.markdownBytes || utf8Bytes(source) > PREVIEW_LIMITS.markdownBytes) {
    return { ok: false, reason: 'source-too-large' }
  }
  try {
    const environment = {}
    const tokens = parser.parse(source, environment)
    if (countTokens(tokens) > PREVIEW_LIMITS.markdownNodes) return { ok: false, reason: 'too-many-nodes' }
    return { ok: true, html: parser.renderer.render(tokens, parser.options, environment) }
  } catch {
    return { ok: false, reason: 'parse-failed' }
  }
}
