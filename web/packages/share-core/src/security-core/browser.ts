// The encrypted code browser's bootstrap (DESIGN.md "Encrypted code
// browser"). The page lists and shows an end-to-end encrypted version's files
// in the browser: its paths live only in the fragment
// (/__redrop/browse/?redrop-e2e=1#/docs/a.ts), and everything it shows is
// decrypted here from the version's authenticated manifest and objects.
//
// Security invariants:
// * The address is checked exactly as the viewer checks its own
//   (admitAddress) before any key is read or anything is fetched.
// * The key is one stored by an earlier visit of the full link (the intake
//   always opens the viewer). It is never taken from the address, and it
//   must pass the key check. The UI gets an EncryptedSnapshot, never the key.
// * The guard is armed before the key is read, so from then on every
//   same-document navigation the page did not make itself is refused and
//   closes the page (onFailure 'guard'): the UI must then drop everything it
//   decrypted. The page's own address updates go through replace.
// * Nothing is shown until the manifest has passed authentication.
import { admitAddress, type AddressWindow } from './admit.ts'
import { fail, failureOf } from './failure.ts'
import type { Guard } from './guard.ts'
import type { KeyStore } from './key-store.ts'
import { keyCheck } from './keys.ts'
import type { FailureCode } from './messages.ts'
import type { EncryptedPage } from './page.ts'
import { openSnapshot, type EncryptedSnapshot, type ObjectFetch, type SnapshotListing } from './snapshot.ts'

export interface BrowserWindow extends AddressWindow {
  readonly isSecureContext: boolean
  readonly crypto?: { readonly subtle?: unknown }
  fetch: ObjectFetch
}

export interface BrowserOptions {
  win: BrowserWindow
  page: EncryptedPage | null // null: the page's data did not decode
  guard: Guard | null
  replace: (url: string) => void // the address writer (addressWriter)
  keys: KeyStore
  now: () => number
  // onFailure reports why nothing is (or nothing more may be) shown. It may
  // come after a successful start: 'guard' when the guard closes the page.
  onFailure(failure: { code: FailureCode }): void
}

export interface BrowserStart {
  readonly snapshot: EncryptedSnapshot
  readonly listing: SnapshotListing // already authenticated
  readonly rest: string // the fragment without a key: the route
}

// bootEncryptedBrowser opens the page's version, or reports a failure and
// returns null.
export async function bootEncryptedBrowser(o: BrowserOptions): Promise<BrowserStart | null> {
  const { win, page } = o
  const report = (code: FailureCode) => {
    o.onFailure({ code })
    return null
  }
  const address = admitAddress(win, o.guard, o.replace)
  if (!address.ok) return report(address.code)
  address.guard.arm(() => report('guard'))
  if (!page) return report('page')
  if (!win.isSecureContext || !win.crypto || !win.crypto.subtle) return report('insecure')
  try {
    const key = await o.keys.get(page.artifact, o.now())
    if (!key) throw fail('missing')
    if ((await keyCheck(key, page.artifact)) !== page.keyCheck) {
      // A stored key that no longer matches is forgotten, as the viewer does.
      o.keys.remove(page.artifact).catch(() => {})
      throw fail('wrongkey')
    }
    const snapshot = openSnapshot({ fetch: (url, init) => win.fetch(url, init), key, artifact: page.artifact, version: page.version })
    return { snapshot, listing: await snapshot.listing(), rest: address.rest }
  } catch (error) {
    return report(failureOf(error).code)
  }
}
