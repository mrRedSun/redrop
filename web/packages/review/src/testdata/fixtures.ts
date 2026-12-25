// Test support: the shared review fixtures in internal/review/testdata, read
// from disk. The Go package runs the same files. Only tests import this.
import { readFileSync } from 'node:fs'

const shared = new URL('../../../../../internal/review/testdata/', import.meta.url)
export const readShared = (name: string): string => readFileSync(new URL(name, shared), 'utf8')

export const tinyGuideText = readShared('tiny-guide.json')
export const tinyDiffText = readShared('tiny.diff')

/** The tiny guide as a mutable JSON value, for tests that break one field. */
export function tinyGuideValue(): Record<string, unknown> & { stops: Record<string, unknown>[] } {
  return JSON.parse(tinyGuideText)
}
