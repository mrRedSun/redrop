// Builds the end-to-end encryption's classic scripts: the decrypting service
// worker, the app-origin intake and its helper. Each is one self-contained
// IIFE at a stable name, because each is served at a stable URL
// (/__redrop/e2e-sw.js, /e2e/intake.js, /__redrop/e2e-intake.js): a
// registered worker updates in place only at its registration URL, and the
// intake pages load classic scripts pinned by exact path in their CSP.
// The encrypted viewer page itself is the share build's "encrypted" entry.
//
// Output: internal/content/ui/dist/security/<name>.js, embedded and checked
// by internal/content/ui (security.go). Every resolved module must be in
// web/packages/share-core/src/security-core or the entry itself.
import path from 'node:path'
import { rmSync } from 'node:fs'
import { build, type Plugin } from 'vite'
import { SECURITY_SCRIPTS as NAMES } from '@redrop/design/contract'

const root = path.resolve(import.meta.dirname, '..')
const outDir = path.resolve(root, '../internal/content/ui/dist/security')

// Each security script's output file name (packages/design/specs/share-contract.json) and entry.
export const SECURITY_SCRIPTS: Readonly<Record<string, string>> = {
  [NAMES.worker]: 'packages/share-core/src/entries/e2e-worker.ts',
  [NAMES.intake]: 'packages/share-core/src/entries/e2e-intake.ts',
  [NAMES.helper]: 'packages/share-core/src/entries/e2e-helper.ts',
}

// assertSecurityModules rejects any module outside security-core: no UI,
// Markdown, highlighting, media, analytics or dashboard code can enter.
export function assertSecurityModules(ids: readonly string[], entry: string): void {
  for (const id of ids) {
    const relative = path.relative(root, id.split('?')[0]!).split(path.sep).join('/')
    if (relative === entry || relative.startsWith('packages/share-core/src/security-core/')) continue
    throw new Error(`Forbidden security-core dependency of ${entry}: ${id.startsWith('\0') ? 'a virtual module' : relative}`)
  }
}

function securityGraph(entry: string): Plugin {
  return {
    name: 'security-graph',
    generateBundle() {
      assertSecurityModules([...this.getModuleIds()], entry)
    },
  }
}

// buildSecurity writes every script. Importing this module (the boundary
// test does) builds nothing.
export async function buildSecurity(): Promise<void> {
  rmSync(outDir, { recursive: true, force: true })
  for (const [name, entry] of Object.entries(SECURITY_SCRIPTS)) {
    await build({
      configFile: false,
      root,
      logLevel: 'warn',
      publicDir: false,
      plugins: [securityGraph(entry)],
      build: {
        outDir,
        emptyOutDir: false,
        copyPublicDir: false,
        modulePreload: false,
        target: 'es2022',
        rollupOptions: {
          input: path.resolve(root, entry),
          output: { format: 'iife', entryFileNames: name },
        },
      },
    })
  }
}

if (process.argv[1] === import.meta.filename) await buildSecurity()
