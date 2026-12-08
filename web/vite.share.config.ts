import path from 'node:path'
import { rmSync } from 'node:fs'
import { defineConfig } from 'vite'
import type { Plugin, Rollup } from 'vite'
import { assertShareModules } from './scripts/share-graph.ts'

// The share build: a separate module graph and output from the dashboard,
// with no dashboard plugins, aliases, public files or CSS reset. Go embeds
// the output and validates manifest.json at startup (internal/content/ui).
const root = import.meta.dirname
const outDir = path.resolve(root, '../internal/content/ui/dist')

// Explicit entries. Go selects one by name for each page kind.
const entries = {
  page: path.resolve(root, 'share/entries/page.ts'), // the content apex; its stylesheet styles every card page
  gate: path.resolve(root, 'share/entries/gate.ts'), // the gate: fragment-preserving Open
  frame: path.resolve(root, 'share/entries/frame.ts'), // the plaintext viewer page
  file: path.resolve(root, 'share/entries/file.ts'), // the file page
  // The end-to-end encrypted viewer page. Its worker, intake and helper are
  // classic scripts at stable URLs, built by scripts/build-security.ts.
  encrypted: path.resolve(root, 'share/entries/encrypted.ts'),
}

type AssetRecord = { type: 'script' | 'style'; imports: string[]; dynamicImports: string[]; css: string[]; workers: string[] }

function chunkRecord(chunk: Rollup.OutputChunk): AssetRecord {
  return {
    type: 'script',
    imports: chunk.imports,
    dynamicImports: chunk.dynamicImports,
    css: [...(chunk.viteMetadata?.importedCss ?? [])],
    workers: [],
  }
}

const styleRecord = (): AssetRecord => ({ type: 'style', imports: [], dynamicImports: [], css: [], workers: [] })

// shareManifest writes manifest.json: entry names to entry chunks, and each
// emitted file to its type and direct dependencies. It also rejects any
// resolved module outside web/share and web/shared.
function shareManifest(): Plugin {
  return {
    name: 'share-manifest',
    buildStart() {
      // Remove only generated files; dist/.gitkeep is tracked.
      rmSync(path.join(outDir, 'assets'), { recursive: true, force: true })
      rmSync(path.join(outDir, 'manifest.json'), { force: true })
    },
    // After Vite's own bundle hooks, which drop chunks holding only CSS
    // (such as the card stylesheet shared by the page and gate entries) and
    // move that CSS onto their importers.
    generateBundle: { order: 'post', handler(_options, bundle) {
      assertShareModules([...this.getModuleIds()], root)
      const manifestEntries: Record<string, string> = {}
      const assets: Record<string, AssetRecord> = {}
      for (const [file, item] of Object.entries(bundle)) {
        if (item.type === 'chunk') {
          if (item.isEntry) manifestEntries[item.name] = file
          assets[file] = chunkRecord(item)
        } else if (file.endsWith('.css')) {
          assets[file] = styleRecord()
        } else {
          this.error(`Unexpected share asset: ${file}`)
        }
      }
      const source = JSON.stringify({ version: 1, entries: manifestEntries, assets }, null, 2) + '\n'
      this.emitFile({ type: 'asset', fileName: 'manifest.json', source })
    } },
  }
}

export default defineConfig({
  base: './', // relative chunk imports
  publicDir: false,
  plugins: [shareManifest()],
  build: {
    outDir,
    emptyOutDir: false, // keep the tracked embed placeholder
    cssCodeSplit: true,
    // Go emits the tags, so no JS preloads. This does not stop Vite's preload
    // helper injecting a lazy chunk's CSS; check-share forbids lazy CSS.
    modulePreload: false,
    rollupOptions: {
      input: entries,
      output: {
        entryFileNames: 'assets/[name]-[hash].js',
        chunkFileNames: 'assets/[name]-[hash].js',
        assetFileNames: 'assets/[name]-[hash][extname]',
        // The encrypted viewer's guard is a chunk of its own, the entry's
        // first import, so it evaluates before any other chunk, the panel's
        // included (check-security.mjs).
        manualChunks: id => (/[\\/]share[\\/]security-core[\\/](boot|guard)\.ts$/.test(id) ? 'guard' : undefined),
      },
    },
  },
})
