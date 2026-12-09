/** Callers supply a stable, document-specific namespace, not an artifact-controlled DOM id. */
export function isHeadingNamespace(namespace: string): boolean {
  return /^[a-z][a-z0-9-]{0,63}$/.test(namespace)
}

export function headingPrefix(namespace: string): string {
  if (!isHeadingNamespace(namespace)) throw new TypeError('Invalid Markdown heading namespace')
  return `rd-md-${namespace}-`
}

export function headingSlug(text: string): string {
  return text.normalize('NFC').toLowerCase().trim()
    .replace(/[^\p{L}\p{N}_-]+/gu, '-').replace(/^-+|-+$/g, '') || 'section'
}

export interface HeadingIds {
  next(text: string): string
  resolve(fragment: string): string | null
}

/** Collision tracking includes explicit suffixes, e.g. "a", "a", "a-2". */
export function createHeadingIds(namespace: string): HeadingIds {
  const prefix = headingPrefix(namespace)
  const used = new Set<string>()
  const counters = new Map<string, number>()
  const authored = new Map<string, string>()
  return {
    next(text) {
      const slug = headingSlug(text)
      let suffix = counters.get(slug) ?? 1
      let candidate = slug
      while (used.has(candidate)) candidate = `${slug}-${++suffix}`
      counters.set(slug, suffix)
      used.add(candidate)
      const id = prefix + candidate
      // Authored duplicate links address the first heading, like ordinary Markdown.
      if (!authored.has(slug)) authored.set(slug, id)
      return id
    },
    resolve(fragment) {
      if (fragment.startsWith(prefix) && used.has(fragment.slice(prefix.length))) return fragment
      return authored.get(fragment) ?? null
    },
  }
}
