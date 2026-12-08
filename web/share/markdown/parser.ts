import MarkdownIt, { type Token } from 'markdown-it'
import { languageForFence } from '../code/languages'
import { PREVIEW_LIMITS, utf8Bytes } from '../code/policy'
import { codeLanguageClass } from './policy'
import { markdownHtmlBudget } from './protocol'

export type MarkdownParseResult =
  | { readonly ok: true; readonly html: string }
  | { readonly ok: false; readonly reason: 'source-too-large' | 'too-many-nodes' | 'output-too-large' | 'parse-failed' }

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
 * run at the insertion boundary: parsing alone is not sanitization. Tokens are counted before
 * rendering; the rendered length is bounded by the source's length (`markdownHtmlBudget`),
 * since a token count says nothing about how long its attributes are.
 */
export function parseMarkdown(source: string): MarkdownParseResult {
  if (source.length > PREVIEW_LIMITS.markdownBytes || utf8Bytes(source) > PREVIEW_LIMITS.markdownBytes) {
    return { ok: false, reason: 'source-too-large' }
  }
  try {
    const environment = {}
    const tokens = parser.parse(source, environment)
    if (countTokens(tokens) > PREVIEW_LIMITS.markdownNodes) return { ok: false, reason: 'too-many-nodes' }
    const html = parser.renderer.render(tokens, parser.options, environment)
    if (html.length > markdownHtmlBudget(source.length)) return { ok: false, reason: 'output-too-large' }
    return { ok: true, html }
  } catch {
    return { ok: false, reason: 'parse-failed' }
  }
}
