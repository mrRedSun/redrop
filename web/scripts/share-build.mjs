// The built share output, read by the build check and the browser gates.
// Go validates the same manifest at startup; these scripts only measure it.
import { readFile } from 'node:fs/promises'
import { PATHS } from '../share/contract.gen.ts'
import { closure as rulesClosure, filesOf as rulesFilesOf, lazyFiles as rulesLazyFiles, workerClosure as rulesWorkerClosure } from './share-rules.ts'

export const dist = new URL('../../internal/content/ui/dist/', import.meta.url)
export const manifest = JSON.parse(await readFile(new URL('manifest.json', dist), 'utf8'))

// Gzip bytes one page kind may load per artifact origin: its startup script
// and style closure, and what its lazy chunks add (the media player on media
// pages). Design targets from docs/design/share-frontend.md.
// Code browser targets: the highlight worker with its core at most 100 KiB
// plus 30 KiB per grammar; the Markdown parser and sanitizer at most 120 KiB.
// The review page is a React app: React and the tour start at most 156 KiB
// (about 138 KiB today; its contract decoders carry no Effect); what it loads on use (full-file diffs, the finish
// recap) at most 20 KiB, and its three fonts (the doc-page template's Plex
// Sans, roman and italic, and Plex Mono) at most 72 KiB (raw woff2).
// The marketing page starts with at most 12 KiB of script (theme, copy
// buttons, the hero's info panel); its lazy islands (React, the review tour
// and the dashboard components) at most 162 KiB (about 144 KiB today); its one stylesheet, with
// the tour's and the dashboard components' utilities, at most 28 KiB.
export const BUDGET = {
  script: 35 * 1024, style: 20 * 1024, media: 20 * 1024, reviewScript: 156 * 1024, reviewLazy: 20 * 1024, reviewFonts: 72 * 1024,
  marketingScript: 12 * 1024, marketingLazy: 162 * 1024, marketingStyle: 28 * 1024,
  highlight: 100 * 1024, grammar: 30 * 1024, markdown: 120 * 1024,
}

export const ASSET_PREFIX = PATHS.assets
export const assetURL = file => ASSET_PREFIX + file.slice('assets/'.length)

// The share-rules.ts walks on this build: closure is the set of manifest
// files an entry chunk loads, workerClosure the set a dedicated worker
// loads, lazyFiles what an entry loads only lazily, and filesOf the files of
// one type in an entry's closure.
export const closure = (entry, lazy) => rulesClosure(manifest, entry, lazy)
export const workerClosure = (worker, lazy) => rulesWorkerClosure(manifest, worker, lazy)
export const lazyFiles = entry => rulesLazyFiles(manifest, entry)
export const filesOf = (entry, type, lazy) => rulesFilesOf(manifest, entry, type, lazy)
// workerSources are every worker and its static imports: what a page's
// worker-src lists.
export const workerSources = () => [...new Set(Object.values(manifest.workers).flatMap(w => [...workerClosure(w, false)]))].sort()
