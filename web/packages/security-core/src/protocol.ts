// security-core's protocol constants: the URL space, query parameters and
// message types it shares with the server, with its own worker and helper,
// and with viewers and workers of other releases (upgrades and rollbacks).
// Changing a value strands what visitors' browsers already run.
//
// security-core imports nothing outside its directory, so these are its own
// copies of names the rest of redrop takes from design/share-contract.json;
// scripts/security-boundary.test.ts checks that they agree.

// The server's reserved URL space on an artifact's host.
export const RESERVED_SEGMENT = '__redrop'
export const RESERVED_PREFIX = '/__redrop/'

// Version N's files: /__redrop/v/N/<page>. The worker's registration scope.
export const VERSIONS_PATH = '/__redrop/v/'
// A path in the version space: its version digits and its page ("/" and the rest).
export const VERSION_PATH = /^\/__redrop\/v\/([1-9][0-9]*)(\/.*)$/

// The decrypting worker's stable registration URL (DESIGN.md "Viewing").
export const WORKER_URL = '/__redrop/e2e-sw.js'

// The helper page, relative to the artifact origin's root.
export const HELPER_PATH = '__redrop/e2e-intake'

// Query parameters redrop owns on artifact URLs.
export const E2E_PARAM = 'redrop-e2e' // 1: the live encrypted viewer's address
export const VERSION_PARAM = 'redrop-version' // N: an older version
export const INFO_PARAM = 'redrop-info' // the direct, frameless view choice

// Messages between the viewer and the worker: {type, key, artifact} and {type}.
export const KEY_MESSAGE = 'redrop-e2e-key' // viewer → worker
export const NEED_KEY_MESSAGE = 'redrop-e2e-need-key' // worker → viewer

// Messages between the app origin's intake page and its helper window.
export const INTAKE_MESSAGES = {
  ready: 'redrop-e2e-ready', // helper → intake: send the key
  key: 'redrop-e2e-key', // intake → helper: {type, key}
  stored: 'redrop-e2e-stored', // helper → intake: the key is stored
  storage: 'redrop-e2e-storage', // helper → intake: storage refused it
  refused: 'redrop-e2e-refused', // helper → intake: the message was refused
} as const

// How long the intake and its helper wait for each other.
export const HANDOFF_MS = 30000

// The base64url alphabet of a key's text in a link.
export const KEY_CHARS = /^[A-Za-z0-9_-]+$/

// A version number as Go renders it: a positive decimal integer, no sign,
// exponent or leading zero.
const VERSION = /^[1-9][0-9]{0,15}$/

// decodeVersion returns a rendered version number up to max, or null.
export function decodeVersion(raw: string | null, max: number = Number.MAX_SAFE_INTEGER): number | null {
  if (raw === null || !VERSION.test(raw)) return null
  const n = Number(raw)
  return n <= max ? n : null
}

// versionURL is a version's object or page URL.
export function versionURL(version: number, rest: string): string {
  return VERSIONS_PATH + version + '/' + rest
}
