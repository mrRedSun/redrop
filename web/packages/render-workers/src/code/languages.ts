interface LanguageDefinition {
  /** Also the highlight.js grammar name, and an accepted fence alias. */
  readonly id: string
  /** Lowercase, without the dot. */
  readonly extensions: readonly string[]
  /** Lowercase whole file names that have no useful extension. */
  readonly filenames: readonly string[]
  /** Extra fence labels besides `id`. */
  readonly aliases: readonly string[]
}

/**
 * The single allowlist. A language exists only if it is listed here and has a grammar import in
 * highlight-adapter.ts; there is no content sniffing or heuristic detection.
 */
export const LANGUAGES = [
  { id: 'plaintext', extensions: ['txt', 'text', 'log'], filenames: [], aliases: ['text', 'txt', 'plain', 'none'] },
  { id: 'go', extensions: ['go'], filenames: [], aliases: ['golang'] },
  { id: 'javascript', extensions: ['js', 'mjs', 'cjs', 'jsx'], filenames: [], aliases: ['js', 'jsx'] },
  { id: 'typescript', extensions: ['ts', 'mts', 'cts', 'tsx'], filenames: [], aliases: ['ts', 'tsx'] },
  { id: 'xml', extensions: ['html', 'htm', 'xhtml', 'xml', 'svg'], filenames: [], aliases: ['html', 'xhtml'] },
  { id: 'css', extensions: ['css'], filenames: [], aliases: [] },
  { id: 'json', extensions: ['json'], filenames: [], aliases: [] },
  {
    id: 'bash',
    extensions: ['sh', 'bash', 'zsh'],
    filenames: ['.bashrc', '.bash_profile', '.bash_logout', '.profile', '.zshrc', '.zprofile', '.zshenv'],
    aliases: ['sh', 'shell', 'zsh'],
  },
  { id: 'python', extensions: ['py', 'pyw'], filenames: [], aliases: ['py'] },
  { id: 'yaml', extensions: ['yml', 'yaml'], filenames: [], aliases: ['yml'] },
  { id: 'markdown', extensions: ['md', 'markdown'], filenames: [], aliases: ['md'] },
  { id: 'diff', extensions: ['diff', 'patch'], filenames: [], aliases: ['patch'] },
] as const satisfies readonly LanguageDefinition[]

export type LanguageId = typeof LANGUAGES[number]['id']
export const LANGUAGE_IDS: readonly LanguageId[] = LANGUAGES.map(language => language.id)

/** Maps keep attacker-chosen keys such as `__proto__` and `constructor` inert. */
function lookup(keysOf: (language: LanguageDefinition) => readonly string[]): ReadonlyMap<string, LanguageId> {
  const index = new Map<string, LanguageId>()
  for (const language of LANGUAGES) {
    for (const key of keysOf(language)) index.set(key, language.id)
  }
  return index
}
const byExtension = lookup(language => language.extensions)
const byFilename = lookup(language => language.filenames)
const byFenceLabel = lookup(language => [language.id, ...language.aliases])

export function isLanguageId(value: unknown): value is LanguageId {
  return LANGUAGE_IDS.some(id => id === value)
}

/** Language for a file path, from its name only. Unknown files are plain text. */
export function languageForFilename(path: string): LanguageId {
  const filename = path.slice(path.lastIndexOf('/') + 1).toLowerCase()
  const named = byFilename.get(filename)
  if (named) return named
  const extension = filename.slice(filename.lastIndexOf('.') + 1)
  return filename.includes('.') ? byExtension.get(extension) ?? 'plaintext' : 'plaintext'
}

/** The whole fence label must be a known alias, never a URL or a grammar name. Unknown is plain text. */
export function languageForFence(label: string): LanguageId {
  return byFenceLabel.get(label.toLowerCase()) ?? 'plaintext'
}
