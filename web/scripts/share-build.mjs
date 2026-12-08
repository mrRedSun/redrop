// The built share output, read by the build check and the browser gates.
// Go validates the same manifest at startup; these scripts only measure it.
import { readFile } from 'node:fs/promises'
import { closure as rulesClosure, workerClosure as rulesWorkerClosure } from './share-rules.ts'

export const dist = new URL('../../internal/content/ui/dist/', import.meta.url)
export const manifest = JSON.parse(await readFile(new URL('manifest.json', dist), 'utf8'))

// Gzip bytes one page kind may load per artifact origin: its startup script
// and style closure, and what its lazy chunks add (the media player on media
// pages). Design targets from docs/design/share-frontend.md.
// Code browser targets: the highlight worker with its core at most 100 KiB
// plus 30 KiB per grammar; the Markdown parser and sanitizer at most 120 KiB.
export const BUDGET = {
  script: 35 * 1024, style: 20 * 1024, media: 20 * 1024,
  highlight: 100 * 1024, grammar: 30 * 1024, markdown: 120 * 1024,
}

export const ASSET_PREFIX = '/__redrop/assets/'
export const assetURL = file => ASSET_PREFIX + file.slice('assets/'.length)

// closure is the set of manifest files an entry chunk loads, and
// workerClosure the set a dedicated worker loads (see share-rules.ts), on
// this build.
export const closure = (entry, lazy) => rulesClosure(manifest, entry, lazy)
export const workerClosure = (worker, lazy) => rulesWorkerClosure(manifest, worker, lazy)
