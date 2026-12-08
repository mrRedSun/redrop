// The encrypted viewer's page data (DESIGN.md "Viewing": the artifact ID,
// the shown and current version numbers and the key check, as data
// attributes of the frame). Go escapes them, but they are still untrusted
// input here: each is decoded to its exact form, and a page whose data does
// not decode opens nothing and touches no stored key.

export interface EncryptedPage {
  artifact: string // 16 lower-case letters or digits: part of the authenticated data
  version: number // the version shown
  current: number // the artifact's current version
  keyCheck: string // 22 base64url characters (16 bytes)
  frameSrc: string // this path in the version space: /__redrop/v/<version>/…
}

// The frame element's attributes, as getAttribute returns them.
export interface FrameAttributes {
  getAttribute(name: string): string | null
}

// Go mints IDs of [a-z2-7]; the test vectors use other digits too. The ID
// only binds objects through the authenticated data, so a wrong one can
// only fail authentication: the bound keeps it a short, inert string.
const ARTIFACT_ID = /^[a-z0-9]{16}$/
const KEY_CHECK = /^[A-Za-z0-9_-]{22}$/
const VERSION = /^[1-9][0-9]{0,9}$/
const MAX_VERSION = 0xffffffff // the authenticated data holds a uint32

function decodeVersion(raw: string | null): number | null {
  if (raw === null || !VERSION.test(raw)) return null
  const n = Number(raw)
  return n <= MAX_VERSION ? n : null
}

// decodeEncryptedPage returns the page data, or null when the frame is not
// an encrypted viewer's (no data-e2e) or any value is malformed.
export function decodeEncryptedPage(frame: FrameAttributes): EncryptedPage | null {
  if (frame.getAttribute('data-e2e') === null) return null
  const artifact = frame.getAttribute('data-artifact')
  const keyCheck = frame.getAttribute('data-key-check')
  const version = decodeVersion(frame.getAttribute('data-version'))
  const current = decodeVersion(frame.getAttribute('data-current'))
  const frameSrc = frame.getAttribute('data-src')
  if (artifact === null || !ARTIFACT_ID.test(artifact) || keyCheck === null || !KEY_CHECK.test(keyCheck)) return null
  if (version === null || current === null || frameSrc === null) return null
  // The frame's start page must be in the shown version's space; it is never
  // another origin, a network path or another version.
  if (!frameSrc.startsWith('/__redrop/v/' + version + '/')) return null
  return { artifact, version, current, keyCheck, frameSrc }
}
