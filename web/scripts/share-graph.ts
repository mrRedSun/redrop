import path from 'node:path'

// The pinned preview packages (package-lock.json) the share build may bundle,
// with markdown-it's own dependencies. Only the code browser's workers and
// its lazy Markdown chunk import them; check-share.mjs keeps them off every
// other page.
export const SHARE_PACKAGES = new Set([
  'highlight.js',
  'markdown-it', 'linkify-it', 'mdurl', 'uc.micro', 'entities', 'punycode.js',
  'dompurify',
])

// packageOf is the package a node_modules path belongs to, or null.
function packageOf(relative: string): string | null {
  const parts = relative.split('/')
  const at = parts.lastIndexOf('node_modules')
  if (at < 0) return null
  const name = parts[at + 1] ?? ''
  return name.startsWith('@') ? `${name}/${parts[at + 2] ?? ''}` : name
}

// Inspect resolved modules, not just import spelling. This also catches transitive
// imports, aliases, re-exports, dynamic imports and packages outside node_modules.
export function assertShareModules(ids: readonly string[], root: string): void {
  for (const id of ids) {
    // Vite resolves this virtual helper even with modulePreload disabled. That
    // setting makes it a plain dynamic-import wrapper, without DOM injection.
    if (id === '\0vite/preload-helper.js') continue
    if (id.startsWith('\0')) throw new Error(`Unexpected virtual share module: ${id}`)
    const file = id.split('?')[0]!
    const relative = path.relative(root, file).split(path.sep).join('/')
    if (relative.startsWith('node_modules/') && SHARE_PACKAGES.has(packageOf(relative) ?? '')) continue
    if (!relative.startsWith('share/') && !relative.startsWith('shared/')) {
      throw new Error(`Forbidden share dependency: ${relative}`)
    }
  }
}
