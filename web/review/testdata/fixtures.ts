// Test support: the tiny guide and diff under testdata/, read from disk.
// Only tests import this file.
import { readFileSync } from 'node:fs'

const read = (name: string) => readFileSync(new URL(`./${name}`, import.meta.url), 'utf8')

export const tinyGuideText = read('tiny-guide.json')
export const tinyDiffText = read('tiny.diff')

/** The tiny guide as a mutable JSON value, for tests that break one field. */
export function tinyGuideValue(): Record<string, unknown> & { stops: Record<string, unknown>[] } {
  return JSON.parse(tinyGuideText)
}
