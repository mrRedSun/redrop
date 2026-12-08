// The built share output, read by the build check and the browser gates.
// Go validates the same manifest at startup; these scripts only measure it.
import { readFile } from 'node:fs/promises'
import { closure as rulesClosure } from './share-rules.mjs'

export const dist = new URL('../../internal/content/ui/dist/', import.meta.url)
export const manifest = JSON.parse(await readFile(new URL('manifest.json', dist), 'utf8'))

// Gzip bytes one page kind may load per artifact origin: its startup script
// and style closure, and what its lazy chunks add (the media player on media
// pages). Design targets from docs/design/share-frontend.md.
export const BUDGET = { script: 35 * 1024, style: 20 * 1024, media: 20 * 1024 }

export const ASSET_PREFIX = '/__redrop/assets/'
export const assetURL = file => ASSET_PREFIX + file.slice('assets/'.length)

// closure is the set of manifest files an entry chunk loads (see
// share-rules.mjs), on this build.
export const closure = (entry, lazy) => rulesClosure(manifest, entry, lazy)
