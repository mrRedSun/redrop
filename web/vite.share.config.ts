import path from 'node:path'
import { readFileSync, rmSync } from 'node:fs'
import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'
import type { Plugin, Rollup } from 'vite'
import { ENTRIES, WORKERS } from '@redrop/design/contract'
import { assertMarketingSources, assertShareGraph, marketingSources } from './scripts/share-graph.ts'
import { fontsOf } from './scripts/share-rules.ts'
import type { AssetRecord, AssetType, Manifest } from './scripts/share-rules.ts'

// The share build: a separate module graph and output from the dashboard,
// with no public files. Go embeds the output and validates manifest.json at
// startup (internal/content/ui). Two entries are React pages: the review
// guide's page and the content apex's landing page, whose lazy islands
// render the review tour and a few presentational dashboard components.
// Only their own chunks may reach React, the shared @redrop/ui primitives
// and Tailwind's reset, each within its own allowlist, and a chunk they
// share passes both (scripts/share-graph.ts).
const root = import.meta.dirname
const outDir = path.resolve(root, '../internal/content/ui/dist')

// Explicit entries, named as packages/design/specs/share-contract.json lists
// them. Go selects one by name for each page kind.
const entries: Record<(typeof ENTRIES)[number], string> = {
  page: path.resolve(root, 'packages/share-core/src/entries/page.ts'), // the content apex; its stylesheet styles every card page
  gate: path.resolve(root, 'packages/share-core/src/entries/gate.ts'), // the gate: fragment-preserving Open
  frame: path.resolve(root, 'packages/share-core/src/entries/frame.ts'), // the plaintext viewer page
  file: path.resolve(root, 'packages/share-core/src/entries/file.ts'), // the file page
  // The end-to-end encrypted viewer page. Its worker, intake and helper are
  // classic scripts at stable URLs, built by scripts/build-security.ts.
  encrypted: path.resolve(root, 'packages/share-core/src/entries/encrypted.ts'),
  browse: path.resolve(root, 'packages/share-core/src/entries/browse.ts'), // the code browser
  // The end-to-end encrypted code browser: the browse modules over a version
  // decrypted in the page, behind the same guard chunk as the viewer.
  'encrypted-browse': path.resolve(root, 'packages/share-core/src/entries/encrypted-browse.ts'),
  // A review guide's page: the React tour over the two review endpoints.
  review: path.resolve(root, 'packages/review/src/entry.tsx'),
  // The content apex's product landing page (REDROP_MARKETING_PAGE): a small
  // eager entry and one lazy chunk of live components on fixtures.
  marketing: path.resolve(root, 'apps/marketing/src/entry.ts'),
}

// Dedicated module workers, built as separate inputs so their imports are
// ordinary manifest chunks. Go names each in the page that starts it and
// serves it with a policy listing exactly its own imports.
const workers: Record<(typeof WORKERS)[number], string> = {
  highlight: path.resolve(root, 'packages/share-core/src/code/highlight-worker.ts'),
  markdown: path.resolve(root, 'packages/share-core/src/markdown/markdown-worker.ts'),
}
// The entries whose pages may start each worker: their worker-src.
// The page passes each worker's URL from Go (data attributes), never
// new URL(..., import.meta.url), so Vite emits no worker asset of its own.
const workerUsers: Record<string, (keyof typeof workers)[]> = {
  browse: ['highlight', 'markdown'], 'encrypted-browse': ['highlight', 'markdown'], review: ['highlight', 'markdown'],
}
const workerInput = (name: string) => `${name}-worker`

function chunkRecord(chunk: Rollup.OutputChunk, type: AssetType): AssetRecord {
  return {
    type,
    imports: chunk.imports,
    dynamicImports: chunk.dynamicImports,
    css: [...(chunk.viteMetadata?.importedCss ?? [])],
    workers: [],
    fonts: [],
  }
}

const styleRecord = (fonts: string[]): AssetRecord => ({ type: 'style', imports: [], dynamicImports: [], css: [], workers: [], fonts })
const fontRecord = (): AssetRecord => ({ type: 'font', imports: [], dynamicImports: [], css: [], workers: [], fonts: [] })

// shareManifest writes manifest.json: entry names to entry chunks, workers to
// their chunks, and each emitted file to its type and direct dependencies
// (imports, lazy imports, stylesheets, workers and a stylesheet's fonts). It
// also checks every chunk's modules against the entries that load it
// (assertShareGraph), that the landing page's stylesheet scans every
// component it bundles (assertMarketingSources), that a stylesheet's url()
// names a built font, and that no unlisted asset type is emitted.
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
      const chunks = Object.values(bundle).filter(item => item.type === 'chunk')
      assertShareGraph(chunks, root)
      assertMarketingSources(chunks, root, marketingSources(readFileSync(path.join(root, 'apps/marketing/src/marketing.css'), 'utf8'), path.join(root, 'apps/marketing/src')))
      const manifestEntries: Record<string, string> = {}
      const manifestWorkers: Record<string, string> = {}
      const assets: Record<string, AssetRecord> = {}
      const workerNames = new Map(Object.keys(workers).map(name => [workerInput(name), name]))
      for (const [file, item] of Object.entries(bundle)) {
        if (item.type === 'chunk') {
          const worker = item.isEntry ? workerNames.get(item.name) : undefined
          if (worker) manifestWorkers[worker] = file
          else if (item.isEntry) manifestEntries[item.name] = file
          assets[file] = chunkRecord(item, worker ? 'worker' : 'script')
          if (worker && assets[file].css.length) this.error(`Worker ${worker} imports CSS`)
        } else if (file.endsWith('.css')) {
          const fonts = fontsOf(file, String(item.source))
          const missing = fonts.filter(font => bundle[font]?.type !== 'asset')
          if (missing.length) this.error(`${file} names files the build did not emit: ${missing.join(', ')}`)
          assets[file] = styleRecord(fonts)
        } else if (file.endsWith('.woff2')) {
          assets[file] = fontRecord()
        } else {
          this.error(`Unexpected share asset: ${file}`)
        }
      }
      for (const [entry, names] of Object.entries(workerUsers)) {
        assets[manifestEntries[entry]!]!.workers = names.map(name => manifestWorkers[name]!)
      }
      const manifest: Manifest = { version: 3, entries: manifestEntries, workers: manifestWorkers, assets }
      const source = JSON.stringify(manifest, null, 2) + '\n'
      this.emitFile({ type: 'asset', fileName: 'manifest.json', source })
    } },
  }
}

export default defineConfig({
  base: './', // relative chunk imports
  publicDir: false,
  plugins: [react(), tailwindcss(), shareManifest()],
  build: {
    outDir,
    emptyOutDir: false, // keep the tracked embed placeholder
    cssCodeSplit: true,
    // Go emits the tags, so no JS preloads. This does not stop Vite's preload
    // helper injecting a lazy chunk's CSS; check-share forbids lazy CSS.
    modulePreload: false,
    // Fonts, icons and images are never data: URLs; the manifest admits
    // only scripts, stylesheets and woff2 fonts, so any other asset fails
    // the build.
    assetsInlineLimit: 0,
    rollupOptions: {
      input: { ...entries, ...Object.fromEntries(Object.entries(workers).map(([name, file]) => [workerInput(name), file])) },
      output: {
        entryFileNames: 'assets/[name]-[hash].js',
        chunkFileNames: 'assets/[name]-[hash].js',
        assetFileNames: 'assets/[name]-[hash][extname]',
        // The encrypted pages' guard is a chunk of its own, each entry's
        // first import, so it evaluates before any other chunk, the panel's
        // included (check-security.mjs).
        //
        // The React pages' shared libraries get chunks named for what they
        // hold, so the size report reads "react-vendor" and "ui-vendor"
        // instead of the name of whichever component Rollup met first. Only
        // review and marketing reach them (share-graph.ts, check-share.mjs).
        // ui-vendor holds only what review itself may bundle, so the
        // marketing-only Radix tabs primitives stay out of review's closure.
        manualChunks: id => {
          if (/[\\/]packages[\\/]share-core[\\/]src[\\/]security-core[\\/](boot|guard)\.ts$/.test(id)) return 'guard'
          if (/[\\/]node_modules[\\/](?:react|react-dom|scheduler)[\\/]/.test(id)) return 'react-vendor'
          if (/[\\/]node_modules[\\/](?:radix-ui|@radix-ui[\\/](?:react-slot|react-compose-refs|utils)|lucide-react|class-variance-authority|clsx|cn)[\\/]/.test(id)) return 'ui-vendor'
          return undefined
        },
      },
    },
  },
})
