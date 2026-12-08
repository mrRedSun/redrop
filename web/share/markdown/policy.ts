import type { Config } from 'dompurify'
import { isLanguageId, type LanguageId } from '../code/languages'

const CODE_CLASS_PREFIX = 'rd-language-'

/** The only class the renderer emits: a fenced block's allowlisted language. */
export function codeLanguageClass(language: LanguageId): string {
  return CODE_CLASS_PREFIX + language
}

/** The language named by a `codeLanguageClass` value, or null for any other class value. */
export function codeLanguageFromClass(value: string): LanguageId | null {
  const language = value.startsWith(CODE_CLASS_PREFIX) ? value.slice(CODE_CLASS_PREFIX.length) : ''
  return isLanguageId(language) ? language : null
}

/** Structural policy only. URL confinement and regenerated heading IDs also require sanitizeMarkdown. */
export const MARKDOWN_SANITIZER_POLICY = Object.freeze({
  ALLOWED_TAGS: Object.freeze([
    'p', 'br', 'hr', 'em', 'strong', 's', 'del', 'blockquote', 'ul', 'ol', 'li',
    'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'pre', 'code', 'span',
    'table', 'thead', 'tbody', 'tr', 'th', 'td', 'a', 'img',
  ]),
  ALLOWED_ATTR: Object.freeze(['href', 'src', 'alt', 'title', 'class', 'start', 'colspan', 'rowspan']),
  FORBID_TAGS: Object.freeze([
    'script', 'style', 'form', 'input', 'button', 'textarea', 'select', 'option',
    'iframe', 'frame', 'frameset', 'object', 'embed', 'applet', 'svg', 'math',
    'base', 'link', 'meta', 'video', 'audio', 'source', 'picture', 'canvas', 'template',
  ]),
  FORBID_ATTR: Object.freeze(['id', 'name', 'style', 'srcset', 'sizes', 'action', 'formaction', 'target', 'is']),
  ALLOW_DATA_ATTR: false,
  ALLOW_ARIA_ATTR: false,
  ALLOW_UNKNOWN_PROTOCOLS: false,
  SANITIZE_DOM: true,
  SANITIZE_NAMED_PROPS: true,
  ALLOWED_NAMESPACES: Object.freeze(['http://www.w3.org/1999/xhtml']),
  RETURN_DOM_FRAGMENT: true,
  RETURN_TRUSTED_TYPE: false,
})

/** DOMPurify expects mutable arrays. Never expose the frozen policy's internals to its hooks. */
export function markdownSanitizerConfig(): Config & { RETURN_DOM_FRAGMENT: true } {
  const policy = MARKDOWN_SANITIZER_POLICY
  return {
    ...policy,
    ALLOWED_TAGS: [...policy.ALLOWED_TAGS],
    ALLOWED_ATTR: [...policy.ALLOWED_ATTR],
    FORBID_TAGS: [...policy.FORBID_TAGS],
    FORBID_ATTR: [...policy.FORBID_ATTR],
    ALLOWED_NAMESPACES: [...policy.ALLOWED_NAMESPACES],
  }
}
