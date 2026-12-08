import path from 'node:path'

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
    if (!relative.startsWith('share/') && !relative.startsWith('shared/')) {
      throw new Error(`Forbidden share dependency: ${relative}`)
    }
  }
}
