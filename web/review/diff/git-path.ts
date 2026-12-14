// Paths as git writes them in diff headers. A path with a control character,
// a double quote, a backslash or (by default) a non-ASCII byte is written as
// a C-style quoted string whose escapes are bytes; the bytes are UTF-8.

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
      bytes.push(...encoder.encode(character))
      index++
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

/** A whole header path: quoted, or plain up to an optional tab (where non-git diffs put a timestamp). */
export function parseHeaderPath(raw: string): string | null {
  if (raw.startsWith('"')) {
    const token = readQuoted(raw, 0)
    return token && (token.end === raw.length || raw[token.end] === '\t') ? token.value : null
  }
  const path = raw.split('\t', 1)[0]!
  return path === '' ? null : path
}

/** Remove git's `a/` or `b/` prefix when it is there. */
export function stripPrefix(path: string, prefix: 'a/' | 'b/'): string {
  return path.startsWith(prefix) ? path.slice(prefix.length) : path
}

/**
 * The two paths of a `diff --git <old> <new>` line, prefixes included. Unquoted paths may hold
 * spaces, which makes the line ambiguous; git writes the same path twice unless the file was
 * renamed (and then also writes `rename from`/`rename to`), so the symmetric split is tried first.
 */
export function splitGitHeaderPaths(rest: string): readonly [string, string] | null {
  if (rest.startsWith('"')) {
    const first = readQuoted(rest, 0)
    if (!first || rest[first.end] !== ' ') return null
    const second = rest.slice(first.end + 1)
    const path = parseHeaderPath(second)
    return path === null ? null : [first.value, path]
  }
  const quotedSecond = rest.indexOf(' "')
  if (quotedSecond > 0) {
    const second = readQuoted(rest, quotedSecond + 1)
    if (second && second.end === rest.length) return [rest.slice(0, quotedSecond), second.value]
  }
  if (rest.length % 2 === 1) {
    const half = (rest.length - 1) / 2
    const first = rest.slice(0, half)
    const second = rest.slice(half + 1)
    if (rest[half] === ' ' && stripPrefix(first, 'a/') === stripPrefix(second, 'b/')) return [first, second]
  }
  const split = rest.indexOf(' b/')
  if (split > 0) return [rest.slice(0, split), rest.slice(split + 1)]
  return null
}
