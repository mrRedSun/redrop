// Who may browse an end-to-end encrypted version's files (DESIGN.md
// "Encrypted code browser"): the plaintext rule ("Code browser", "Who may
// browse"), applied in the browser because only the decrypted manifest says
// whether a bundle has a start page. A single file, or a bundle whose root
// is a listing (no start page), is open; a site needs its owner's "Allow
// browsing files". The viewer's panel link and the browse page both decide
// here.
//
// This is a presentation rule, not a secrecy boundary: whoever holds the key
// can decrypt the manifest, which names every file. It keeps redrop's own
// pages from offering a site's unlinked files that its owner did not choose
// to list.
import type { ManifestKind } from '@redrop/security-core/manifest'

export interface BrowseFacts {
  readonly kind: ManifestKind
  readonly hasEntry: boolean
  /** The owner's "Allow browsing files", as the server gave it. */
  readonly browseFiles: boolean
}

export function encryptedBrowseOpen(facts: BrowseFacts): boolean {
  return facts.kind !== 'bundle' || !facts.hasEntry || facts.browseFiles
}
