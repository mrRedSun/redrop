// The built share output, read by the build check and the browser gates.
// Go validates the same manifest at startup; these scripts only measure it.
import { readFile } from 'node:fs/promises'

export const dist = new URL('../../internal/content/ui/dist/', import.meta.url)
export const manifest = JSON.parse(await readFile(new URL('manifest.json', dist), 'utf8'))

// Gzip bytes a plain page may load per artifact origin, lazy chunks included.
export const BUDGET = { script: 35 * 1024, style: 20 * 1024 }

export const ASSET_PREFIX = '/__redrop/assets/'
export const assetURL = file => ASSET_PREFIX + file.slice('assets/'.length)
