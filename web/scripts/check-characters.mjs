// Fails on invisible format characters (Unicode Cf: bidi controls,
// zero-width characters, the BOM) and line or paragraph separators (Zl, Zp)
// in the share frontend's sources. They can make code read differently from
// how it runs ("Trojan Source"); tests and code that need one write it as a
// \u escape. Run from any directory.
import { readdir, readFile } from 'node:fs/promises'
import path from 'node:path'
import { isMain, web } from './generated-files.mjs'

export const CHECKED_DIRECTORIES = [
  'packages/security-core',
  'packages/render-workers',
  'packages/design',
  'packages/ui',
  'packages/artifact-views',
  'packages/review',
  'apps/share',
  'apps/marketing',
  'scripts',
]
const SOURCE = /\.(ts|mjs|js|css|json|html|md)$/
const FORBIDDEN = /[\p{Cf}\p{Zl}\p{Zp}]/gu

async function* sources(directory) {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const name = path.join(directory, entry.name)
    if (entry.isDirectory()) yield* sources(name)
    else if (entry.isFile() && SOURCE.test(entry.name)) yield name
  }
}

/** Every forbidden character in text, as "line:column U+XXXX". */
export function forbiddenCharacters(text) {
  const found = []
  for (const match of text.matchAll(FORBIDDEN)) {
    const before = text.slice(0, match.index)
    const line = before.split('\n').length
    const column = match.index - before.lastIndexOf('\n')
    found.push(`${line}:${column} U+${match[0].codePointAt(0).toString(16).toUpperCase().padStart(4, '0')}`)
  }
  return found
}

export async function checkCharacters() {
  const problems = []
  for (const directory of CHECKED_DIRECTORIES) {
    for await (const file of sources(path.join(web, directory))) {
      for (const at of forbiddenCharacters(await readFile(file, 'utf8'))) problems.push(`${path.relative(web, file)}:${at}`)
    }
  }
  if (problems.length) {
    throw new Error(`Invisible format characters (write them as \\u escapes):\n${problems.join('\n')}`)
  }
}

if (isMain(import.meta.url)) await checkCharacters()
