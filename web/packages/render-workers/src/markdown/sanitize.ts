import createDOMPurify, { type WindowLike } from 'dompurify'
import { PREVIEW_LIMITS } from '@redrop/design/preview-policy'
import { fitsUtf8 } from '../codec.ts'
import { createHeadingIds, isHeadingNamespace, type HeadingIds } from './headings'
import { codeLanguageFromClass, markdownSanitizerConfig } from './policy.ts'
import { MAX_MARKDOWN_HTML } from './protocol'
import { isValidLocation, resolveMarkdownUrl, type MarkdownLocation } from './urls'

/** `NodeFilter.SHOW_ALL`, spelled out so this module needs no global `NodeFilter`. */
const SHOW_ALL = 0xffffffff
/** Every rendered link carries these, local or external. */
const LINK_REL = 'noopener noreferrer nofollow'

export interface MarkdownSanitizeContext extends MarkdownLocation {
  /** Namespaces generated heading IDs, e.g. one value per displayed document. */
  readonly namespace: string
}

export type MarkdownSanitizeResult =
  | { readonly ok: true; readonly fragment: DocumentFragment; readonly nodeCount: number }
  | { readonly ok: false; readonly reason: 'invalid-context' | 'output-too-large' | 'too-many-nodes' | 'sanitize-failed' }

/**
 * Whether an attribute the structural policy lets through may stay on this element. DOMPurify
 * already vets URL schemes; this ties each attribute to its element and bounds its value.
 */
function attributeAllowed(tag: string, name: string, value: string): boolean {
  switch (name) {
    case 'href': return tag === 'a'
    case 'src':
    case 'alt': return tag === 'img'
    case 'class': return tag === 'code' && codeLanguageFromClass(value) !== null
    case 'start': return tag === 'ol' && /^[1-9][0-9]{0,8}$/.test(value)
    case 'colspan':
    case 'rowspan': return (tag === 'th' || tag === 'td') && /^[1-9][0-9]{0,2}$/.test(value)
    default: return true
  }
}

function countNodes(fragment: DocumentFragment): number {
  const walker = fragment.ownerDocument.createTreeWalker(fragment, SHOW_ALL)
  let count = 0
  while (walker.nextNode()) count++
  return count
}

/** Discard every ID the worker produced and regenerate them in this document's namespace. */
function namespaceHeadings(fragment: DocumentFragment, headings: HeadingIds): void {
  for (const heading of fragment.querySelectorAll('h1,h2,h3,h4,h5,h6')) {
    heading.id = headings.next(heading.textContent ?? '')
  }
}

/** Anchors are rebuilt from the resolver's answer; an unresolved one keeps its text, not its link. */
function confineLinks(fragment: DocumentFragment, context: MarkdownSanitizeContext, headings: HeadingIds): void {
  const document = fragment.ownerDocument
  for (const anchor of fragment.querySelectorAll('a')) {
    const authored = anchor.getAttribute('href') ?? ''
    anchor.removeAttribute('href')
    const resolved = resolveMarkdownUrl(authored, 'link', context, headings)
    if (!resolved.ok) {
      const text = document.createElement('span')
      text.append(...anchor.childNodes)
      anchor.replaceWith(text)
      continue
    }
    anchor.setAttribute('href', resolved.url)
    anchor.setAttribute('rel', LINK_REL)
    if (resolved.kind === 'external') anchor.setAttribute('target', '_blank')
  }
}

/** An image that does not resolve to a file of this snapshot is replaced by its alt text. */
function confineImages(fragment: DocumentFragment, context: MarkdownSanitizeContext): void {
  const document = fragment.ownerDocument
  for (const image of fragment.querySelectorAll('img')) {
    const authored = image.getAttribute('src') ?? ''
    image.removeAttribute('src')
    const resolved = resolveMarkdownUrl(authored, 'image', context)
    if (resolved.ok) image.setAttribute('src', resolved.url)
    else image.replaceWith(document.createTextNode(image.getAttribute('alt') ?? ''))
  }
}

/**
 * The insertion boundary for worker-produced, attacker-controlled HTML. Returns a detached,
 * sanitized fragment and does nothing else: no network request, no page insertion. On any failure
 * the caller keeps the escaped source visible and never falls back to the unsanitized HTML.
 *
 * The fragment belongs to DOMPurify's inert document: adopt it into the page document on insertion.
 * `window` is the page's own window (or a test DOM), so DOMPurify parses with the browser's parser.
 */
export function sanitizeMarkdown(html: string, window: WindowLike, context: MarkdownSanitizeContext): MarkdownSanitizeResult {
  // Worker output is bounded before any DOM parsing, by the budget of the largest source.
  if (!fitsUtf8(html, MAX_MARKDOWN_HTML)) return { ok: false, reason: 'output-too-large' }
  if (!isValidLocation(context) || !isHeadingNamespace(context.namespace)) return { ok: false, reason: 'invalid-context' }
  try {
    const purifier = createDOMPurify(window)
    if (!purifier.isSupported) return { ok: false, reason: 'sanitize-failed' }
    purifier.addHook('uponSanitizeAttribute', (node, attribute) => {
      const tag = node.nodeName.toLowerCase()
      if (!attributeAllowed(tag, attribute.attrName, attribute.attrValue)) attribute.keepAttr = false
    })
    const fragment = purifier.sanitize(html, markdownSanitizerConfig())
    if (!fragment) return { ok: false, reason: 'sanitize-failed' }
    const nodeCount = countNodes(fragment)
    if (nodeCount > PREVIEW_LIMITS.markdownNodes) return { ok: false, reason: 'too-many-nodes' }
    const headings = createHeadingIds(context.namespace)
    namespaceHeadings(fragment, headings)
    confineLinks(fragment, context, headings)
    confineImages(fragment, context)
    return { ok: true, fragment, nodeCount }
  } catch {
    return { ok: false, reason: 'sanitize-failed' }
  }
}
