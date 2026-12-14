// A strict JSON reader for guide.json, the same rules as internal/review's:
// no duplicate member names, no lone surrogate escapes, no nesting deeper
// than a bound and nothing after the value. JSON.parse would keep the last
// of two equal names and let a lone surrogate through.
import { cleanText } from './text.ts'

export type StrictJsonCode = 'json' | 'encoding' | 'duplicate_key'

export class StrictJsonError extends Error {
  readonly code: StrictJsonCode
  readonly offset: number
  constructor(code: StrictJsonCode, offset: number, message: string) {
    super(`character ${offset}: ${message}`)
    this.code = code
    this.offset = offset
  }
}

const WHITESPACE = new Set([' ', '\t', '\n', '\r'])
const NUMBER = /-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/y
const ESCAPES: Readonly<Record<string, string>> = { '"': '"', '\\': '\\', '/': '/', b: '\b', f: '\f', n: '\n', r: '\r', t: '\t' }

/** Parse exactly one JSON value from text. */
export function parseStrictJson(text: string, maxDepth: number): unknown {
  let pos = 0
  const fail = (message: string, code: StrictJsonCode = 'json', at = pos): never => {
    throw new StrictJsonError(code, at, message)
  }
  const space = () => {
    while (pos < text.length && WHITESPACE.has(text[pos]!)) pos++
  }
  const hex4 = (): number => {
    const digits = text.slice(pos, pos + 4)
    if (!/^[0-9a-fA-F]{4}$/.test(digits)) fail('invalid \\u escape')
    pos += 4
    return Number.parseInt(digits, 16)
  }
  const string = (): string => {
    pos++ // "
    let out = ''
    for (;;) {
      if (pos >= text.length) fail('unterminated string')
      const c = text[pos]!
      if (c === '"') {
        pos++
        return out
      }
      if (c < ' ') fail('control character in a string')
      if (c !== '\\') {
        const code = c.charCodeAt(0)
        if (code >= 0xd800 && code <= 0xdfff) {
          const next = text.charCodeAt(pos + 1)
          if (code > 0xdbff || !(next >= 0xdc00 && next <= 0xdfff)) fail('a lone surrogate is not a character', 'encoding')
          out += text.slice(pos, pos + 2)
          pos += 2
          continue
        }
        out += c
        pos++
        continue
      }
      const escape = text[pos + 1]
      pos += 2
      if (escape !== undefined && escape in ESCAPES) {
        out += ESCAPES[escape]
        continue
      }
      if (escape !== 'u') fail('invalid escape')
      const unit = hex4()
      if (unit >= 0xd800 && unit <= 0xdbff) {
        if (text[pos] !== '\\' || text[pos + 1] !== 'u') fail('a lone surrogate escape is not a character', 'encoding')
        pos += 2
        const low = hex4()
        if (low < 0xdc00 || low > 0xdfff) fail('a lone surrogate escape is not a character', 'encoding')
        out += String.fromCharCode(unit, low)
      } else if (unit >= 0xdc00 && unit <= 0xdfff) {
        fail('a lone surrogate escape is not a character', 'encoding')
      } else {
        out += String.fromCharCode(unit)
      }
    }
  }
  const value = (depth: number): unknown => {
    if (pos >= text.length) fail('unexpected end of JSON')
    const c = text[pos]!
    if (c === '{' || c === '[') {
      if (depth >= maxDepth) fail(`nested more than ${maxDepth} levels deep`)
      return c === '{' ? object(depth + 1) : array(depth + 1)
    }
    if (c === '"') return string()
    for (const [word, result] of [['true', true], ['false', false], ['null', null]] as const) {
      if (text.startsWith(word, pos)) {
        pos += word.length
        return result
      }
    }
    NUMBER.lastIndex = pos
    const number = NUMBER.exec(text)
    if (!number) throw new StrictJsonError('json', pos, 'unexpected character')
    pos += number[0].length
    return Number(number[0])
  }
  const object = (depth: number): Record<string, unknown> => {
    pos++
    const out: Record<string, unknown> = Object.create(null)
    space()
    if (text[pos] === '}') {
      pos++
      return { ...out }
    }
    for (;;) {
      space()
      if (text[pos] !== '"') fail('expected a member name')
      const at = pos
      const key = string()
      if (Object.hasOwn(out, key)) fail(`member "${Array.from(cleanText(key, false)).slice(0, 64).join('')}" appears twice`, 'duplicate_key', at)
      space()
      if (text[pos] !== ':') fail("expected ':'")
      pos++
      space()
      out[key] = value(depth)
      space()
      if (text[pos] === ',') pos++
      else if (text[pos] === '}') {
        pos++
        return { ...out }
      } else fail("expected ',' or '}'")
    }
  }
  const array = (depth: number): unknown[] => {
    pos++
    const out: unknown[] = []
    space()
    if (text[pos] === ']') {
      pos++
      return out
    }
    for (;;) {
      space()
      out.push(value(depth))
      space()
      if (text[pos] === ',') pos++
      else if (text[pos] === ']') {
        pos++
        return out
      } else fail("expected ',' or ']'")
    }
  }
  space()
  const result = value(0)
  space()
  if (pos !== text.length) fail('unexpected data after the JSON value')
  return result
}
