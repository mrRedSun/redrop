import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { JSDOM } from 'jsdom'
import { parseMarkdown } from './parser'
import { sanitizeMarkdown, type MarkdownSanitizeContext } from './sanitize'

/** Shared by the Markdown tests only. jsdom stands in for the browser's own window. */
export const testWindow = new JSDOM('', { url: 'https://artifact.usercontent.example/' }).window

export const PAGE_ORIGIN = 'https://artifact.usercontent.example'

export interface Corpus {
  readonly formatVersion: number
  readonly context: { path: string; version: number; namespace: string; files: string[] }
  readonly cases: readonly CorpusCase[]
}
export interface CorpusCase {
  readonly name: string
  readonly stage: 'markdown' | 'html'
  readonly input: string
  readonly textIncludes?: string
  readonly links: readonly string[]
  readonly images: readonly string[]
}

export function loadCorpus(): Corpus {
  return JSON.parse(readFileSync(new URL('./testdata/malicious-inputs.json', import.meta.url), 'utf8')) as Corpus
}

export function corpusContext(corpus: Corpus): MarkdownSanitizeContext {
  const { files, ...rest } = corpus.context
  return { ...rest, files: new Set(files) }
}

export const context: MarkdownSanitizeContext = corpusContext(loadCorpus())

export function sanitizeHtml(html: string, within: MarkdownSanitizeContext = context): DocumentFragment {
  const result = sanitizeMarkdown(html, testWindow, within)
  assert(result.ok, result.ok ? '' : result.reason)
  return result.fragment
}

export function renderMarkdown(markdown: string, within: MarkdownSanitizeContext = context): DocumentFragment {
  const parsed = parseMarkdown(markdown)
  assert(parsed.ok, parsed.ok ? '' : parsed.reason)
  return sanitizeHtml(parsed.html, within)
}

const FORBIDDEN_ELEMENTS = 'script,style,svg,math,base,link,meta,form,input,button,textarea,select,iframe,frame,object,embed,video,audio,source,picture,canvas,template'
const FORBIDDEN_ATTRIBUTES = ['style', 'name', 'srcset', 'sizes', 'is', 'action', 'formaction', 'poster', 'data', 'ping']
const ANY_LANGUAGE_CLASS = /^rd-language-[a-z]+$/

/** Properties every sanitized fragment must have, whatever went in. */
export function assertPolicy(fragment: DocumentFragment, within: MarkdownSanitizeContext = context): void {
  assert.equal(fragment.querySelectorAll(FORBIDDEN_ELEMENTS).length, 0)
  const headingIds = new Set<string>()
  for (const element of fragment.querySelectorAll('*')) {
    assert.equal(element.namespaceURI, 'http://www.w3.org/1999/xhtml')
    for (const attribute of element.attributes) {
      assert(!/^on/i.test(attribute.name), attribute.name)
      assert(!FORBIDDEN_ATTRIBUTES.includes(attribute.name), attribute.name)
    }
    if (element.id) {
      assert.match(element.tagName, /^H[1-6]$/)
      assert(element.id.startsWith(`rd-md-${within.namespace}-`), element.id)
      assert(!headingIds.has(element.id), `duplicate ${element.id}`)
      headingIds.add(element.id)
    }
    if (element.hasAttribute('class')) assert.match(element.getAttribute('class')!, ANY_LANGUAGE_CLASS)
    if (element.tagName === 'A') assertAnchor(element, within)
    if (element.tagName === 'IMG') assertImage(element, within)
  }
}

/** Checks links as a browser would read them, independently of the resolver under test. */
function assertAnchor(anchor: Element, within: MarkdownSanitizeContext): void {
  assert.equal(anchor.getAttribute('rel'), 'noopener noreferrer nofollow')
  const href = anchor.getAttribute('href')!
  const url = new URL(href, PAGE_ORIGIN)
  if (url.origin === PAGE_ORIGIN) {
    assert(href.startsWith('#') || href.startsWith('/__redrop/browse/'), href)
    assert.equal(anchor.hasAttribute('target'), false)
    if (!href.startsWith('#')) assert.equal(url.searchParams.get('redrop-version'), String(within.version))
  } else {
    assert(['https:', 'http:', 'mailto:'].includes(url.protocol), href)
    assert.equal(anchor.getAttribute('target') ?? '_blank', '_blank')
  }
}

function assertImage(image: Element, within: MarkdownSanitizeContext): void {
  const url = new URL(image.getAttribute('src')!, PAGE_ORIGIN)
  assert.equal(url.origin, PAGE_ORIGIN)
  assert(!url.pathname.startsWith('/__redrop/'), url.pathname)
  assert.equal(url.searchParams.get('redrop-version'), String(within.version))
  assert(within.files.has(decodeURIComponent(url.pathname.slice(1))), url.pathname)
}

/**
 * The review's reproduction: one reference definition with a 900-character URL used by 16,000
 * `[a][r]` references. About 97 KB of source previously rendered to about 15 MB of HTML and
 * stalled the main thread; markdown-it's reference budget and `markdownHtmlBudget` keep its
 * HTML bounded by the source's length.
 */
export function repeatedReferenceSource(): string {
  const definition = `[r]: https://example.com/${'p'.repeat(900 - 'https://example.com/'.length)}`
  return `${'[a][r]'.repeat(16_000)}\n\n${definition}\n`
}

/**
 * A valid Markdown source that still amplifies past `markdownHtmlBudget` without tripping
 * markdown-it's reference budget: each 3-byte UTF-8 character is 1 UTF-16 code unit in source
 * (~300 KB UTF-8, under the 512 KiB source cap) and percent-encodes to 9 ASCII characters in
 * the rendered `href`, exceeding the 8x + 64 KiB HTML budget.
 */
export function amplifyingSource(): string {
  return `[a](https://example.com/${'中'.repeat(100_000)})\n`
}
