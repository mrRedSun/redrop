// Paths as git writes them in diff headers. A path with a control character,
// a double quote, a backslash or (with core.quotePath) a non-ASCII byte is
// written as a C-style quoted string whose escapes are bytes; the bytes are
// UTF-8. The same rules as internal/review/gitpath.go.

const SIMPLE_ESCAPES: ReadonlyMap<string, number> = new Map([
  ['a', 0x07], ['b', 0x08], ['t', 0x09], ['n', 0x0a], ['v', 0x0b], ['f', 0x0c], ['r', 0x0d],
  ['"', 0x22], ['\\', 0x5c],
])

const utf8 = new TextDecoder('utf-8', { fatal: true })
const encoder = new TextEncoder()

export interface QuotedToken {
  readonly value: string
  /** Index in the input just after the closing quote. */
  readonly end: number
}

/** Read one quoted path starting at `start` (which must be a `"`), or null when it is malformed. */
export function readQuoted(input: string, start: number): QuotedToken | null {
  if (input[start] !== '"') return null
  const bytes: number[] = []
  let index = start + 1
  while (index < input.length) {
    const character = input[index]!
    if (character === '"') {
      try {
        return { value: utf8.decode(new Uint8Array(bytes)), end: index + 1 }
      } catch {
        return null
      }
    }
    if (character !== '\\') {
      const code = input.codePointAt(index)!
      const width = code > 0xffff ? 2 : 1
      bytes.push(...encoder.encode(input.slice(index, index + width)))
      index += width
      continue
    }
    const next = input[index + 1]
    if (next === undefined) return null
    const simple = SIMPLE_ESCAPES.get(next)
    if (simple !== undefined) {
      bytes.push(simple)
      index += 2
      continue
    }
    const octal = /^[0-3][0-7]{2}/.exec(input.slice(index + 1, index + 4))
    if (!octal) return null
    bytes.push(Number.parseInt(octal[0], 8))
    index += 4
  }
  return null
}

/**
 * A whole header path: quoted, or plain. Git writes no timestamps, so a tab is never part of one,
 * and no empty paths, so neither form may be empty.
 */
export function parseHeaderPath(raw: string): string | null {
  if (raw.startsWith('"')) {
    const token = readQuoted(raw, 0)
    return token && token.end === raw.length && token.value !== '' ? token.value : null
  }
  return raw === '' || raw.includes('\t') ? null : raw
}

/** The path without git's `a/` or `b/` prefix, or null when it lacks it. */
export function stripPrefix(path: string, prefix: 'a/' | 'b/'): string | null {
  return path.startsWith(prefix) ? path.slice(prefix.length) : null
}

/**
 * The two paths of a `diff --git <old> <new>` line, without their prefixes. Unquoted paths may
 * hold spaces, which makes the line ambiguous; git writes the same path twice unless the file was
 * renamed or copied (and then also writes `rename from`/`rename to`), so the symmetric split is
 * tried first, then a single " b/" separator. A side empty without its prefix is no path.
 */
export function splitGitHeaderPaths(rest: string): readonly [string, string] | null {
  const strip = (a: string, b: string): readonly [string, string] | null => {
    const old = stripPrefix(a, 'a/')
    const next = stripPrefix(b, 'b/')
    return old === null || next === null || old === '' || next === '' ? null : [old, next]
  }
  if (rest.startsWith('"')) {
    const first = readQuoted(rest, 0)
    if (!first || rest[first.end] !== ' ') return null
    const second = parseHeaderPath(rest.slice(first.end + 1))
    return second === null ? null : strip(first.value, second)
  }
  const quotedSecond = rest.indexOf(' "')
  if (quotedSecond > 0) {
    const second = readQuoted(rest, quotedSecond + 1)
    if (second && second.end === rest.length) return strip(rest.slice(0, quotedSecond), second.value)
  }
  if (rest.length % 2 === 1) {
    const half = (rest.length - 1) / 2
    if (rest[half] === ' ') {
      const pair = strip(rest.slice(0, half), rest.slice(half + 1))
      if (pair && pair[0] === pair[1]) return pair
    }
  }
  const separator = rest.indexOf(' b/')
  if (separator > 0 && rest.indexOf(' b/', separator + 1) < 0) return strip(rest.slice(0, separator), rest.slice(separator + 1))
  return null
}
