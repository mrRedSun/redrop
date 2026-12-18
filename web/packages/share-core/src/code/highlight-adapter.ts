import hljs from 'highlight.js/lib/core'
import type { LanguageFn } from 'highlight.js'
import type { LanguageId } from './languages'
import {
  decodeHighlightRequest,
  verifyTokenSpans,
  type CodecResult,
  type HighlightRequest,
  type HighlightResponse,
  type SyntaxRole,
  type TokenSpan,
} from './highlight-protocol'
import { PREVIEW_LIMITS } from '@redrop/design/preview-policy'

type GrammarLanguage = Exclude<LanguageId, 'plaintext'>

/**
 * Literal imports only: the bundler splits each grammar into its own chunk, and no grammar name
 * ever comes from a file, a fence or a URL. Importing this module belongs in the dedicated worker.
 */
const GRAMMARS: Readonly<Record<GrammarLanguage, () => Promise<{ default: LanguageFn }>>> = {
  go: () => import('highlight.js/lib/languages/go'),
  javascript: () => import('highlight.js/lib/languages/javascript'),
  typescript: () => import('highlight.js/lib/languages/typescript'),
  xml: () => import('highlight.js/lib/languages/xml'),
  css: () => import('highlight.js/lib/languages/css'),
  json: () => import('highlight.js/lib/languages/json'),
  bash: () => import('highlight.js/lib/languages/bash'),
  python: () => import('highlight.js/lib/languages/python'),
  yaml: () => import('highlight.js/lib/languages/yaml'),
  markdown: () => import('highlight.js/lib/languages/markdown'),
  diff: () => import('highlight.js/lib/languages/diff'),
}

/** highlight.js classes that carry a design-token role. Every other class inherits its parent's. */
const ROLE_BY_CLASS: ReadonlyMap<string, SyntaxRole> = new Map([
  ['hljs-keyword', 'keyword'], ['hljs-built_in', 'keyword'], ['hljs-type', 'keyword'], ['hljs-literal', 'keyword'],
  ['hljs-name', 'keyword'], ['hljs-attr', 'keyword'], ['hljs-attribute', 'keyword'],
  ['hljs-string', 'string'], ['hljs-regexp', 'string'],
  ['hljs-number', 'number'],
  ['hljs-comment', 'comment'], ['hljs-quote', 'comment'],
  ['hljs-addition', 'addition'], ['hljs-deletion', 'deletion'],
])

const ENTITIES: ReadonlyMap<string, string> = new Map([
  ['&amp;', '&'], ['&lt;', '<'], ['&gt;', '>'], ['&quot;', '"'], ['&#x27;', "'"],
])

/** Nesting deeper than any grammar produces; a safeguard against a runaway or hostile lexer. */
const MAX_SPAN_DEPTH = 128

const highlighter = hljs.newInstance()
const loadedGrammars = new Map<GrammarLanguage, Promise<void>>()

function loadGrammar(language: GrammarLanguage): Promise<void> {
  const known = loadedGrammars.get(language)
  if (known) return known
  const loading = GRAMMARS[language]().then(({ default: grammar }) => {
    highlighter.registerLanguage(language, grammar)
  })
  loadedGrammars.set(language, loading)
  // A failed import (for example a blocked chunk) may be retried by a later action.
  loading.catch(() => loadedGrammars.delete(language))
  return loading
}

/** Decode the five entities highlight.js emits. Anything else, including a bare `&`, is invalid. */
function decodeEntities(escaped: string): string | null {
  let valid = true
  const text = escaped.replace(/&[^;\s]*;|&/g, entity => {
    const character = ENTITIES.get(entity)
    if (character === undefined) valid = false
    return character ?? ''
  })
  return valid ? text : null
}

function roleForClasses(classNames: string, inherited: SyntaxRole): SyntaxRole {
  for (const name of classNames.split(' ')) {
    const role = ROLE_BY_CLASS.get(name)
    if (role) return role
  }
  return inherited
}

/**
 * Turn highlight.js's output into spans without a DOM or `innerHTML`. Only `<span class="…">`,
 * `</span>` and text are accepted, with the five entities highlight.js escapes. This is not an
 * HTML parser or sanitizer: anything else fails, and the result must still equal `source` exactly.
 */
export function spansFromHighlightHtml(html: string, source: string): CodecResult<readonly TokenSpan[]> {
  const token = new RegExp('<span class="([a-zA-Z0-9_ -]{1,256})">|(</span>)|([^<]+)', 'y')
  const roles: SyntaxRole[] = ['plain']
  const spans: TokenSpan[] = []
  let openedSpans = 0
  while (token.lastIndex < html.length) {
    const match = token.exec(html)
    if (!match) return { ok: false, reason: 'invalid-output' }
    const [, classNames, close, escaped] = match
    if (classNames !== undefined) {
      if (++openedSpans > PREVIEW_LIMITS.highlightSpans) return { ok: false, reason: 'too-many-spans' }
      if (roles.length > MAX_SPAN_DEPTH) return { ok: false, reason: 'invalid-output' }
      roles.push(roleForClasses(classNames, roles[roles.length - 1]!))
    } else if (close !== undefined) {
      if (roles.length === 1) return { ok: false, reason: 'invalid-output' }
      roles.pop()
    } else {
      const text = decodeEntities(escaped!)
      if (text === null) return { ok: false, reason: 'invalid-output' }
      const role = roles[roles.length - 1]!
      const previous = spans[spans.length - 1]
      if (previous?.role === role) spans[spans.length - 1] = { role, text: previous.text + text }
      else spans.push({ role, text })
      if (spans.length > PREVIEW_LIMITS.highlightSpans) return { ok: false, reason: 'too-many-spans' }
    }
  }
  if (roles.length !== 1) return { ok: false, reason: 'invalid-output' }
  return verifyTokenSpans(spans, source)
}

/**
 * Load a language's grammar. The caller starts the execution deadline (PREVIEW_LIMITS
 * .highlightDeadlineMs) only after this resolves, and terminates the worker on timeout.
 */
export async function prepareHighlightLanguage(language: LanguageId): Promise<void> {
  if (language !== 'plaintext') await loadGrammar(language)
}

/** Synchronous lexing: run it only inside the dedicated, terminable worker. */
export function highlightSource(request: HighlightRequest): HighlightResponse {
  const checked = decodeHighlightRequest(request)
  if (!checked.ok) return { type: 'error', id: request.id, reason: checked.reason }
  const { id, language, source } = checked.value
  if (language === 'plaintext') {
    return { type: 'result', id, spans: source ? [{ role: 'plain', text: source }] : [] }
  }
  if (!highlighter.getLanguage(language)) return { type: 'error', id, reason: 'unsupported-language' }
  try {
    const highlighted = highlighter.highlight(source, { language, ignoreIllegals: true })
    const spans = spansFromHighlightHtml(highlighted.value, source)
    return spans.ok ? { type: 'result', id, spans: spans.value } : { type: 'error', id, reason: spans.reason }
  } catch {
    return { type: 'error', id, reason: 'lexer-failed' }
  }
}
