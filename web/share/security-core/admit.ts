// The address checks every encrypted page runs first (DESIGN.md "Key
// attempts", "A link whose # became %23 or ?", "The navigation guard"): the
// viewer and the encrypted code browser refuse the same addresses in the same
// order, before any key is read, anything is fetched or anything is shown.
//
// Security invariants:
// * Each refusal takes the fragment off the address bar first, through the
//   page's address writer, and passes no part of it on.
// * Key text on the content origin is never a link redrop gives out: it is
//   refused like a damaged link and goes nowhere, not even into the key
//   store. A key stored on an earlier visit doesn't open a damaged address.
// * Without the guard (no Navigation API) the page opens nothing.
// * Until the page arms the guard, a fragment the visitor changes reloads
//   the page, so the reloaded page checks it; replaceState fires no
//   hashchange, so the page's own address updates never do.
import { marked } from './address.ts'
import { hasEncodedFragment, queryKeyAttempt, splitFragment } from './fragment.ts'
import type { Guard } from './guard.ts'
import type { FailureCode } from './messages.ts'

// The page's window, as far as the checks read it.
export interface AddressWindow {
  readonly location: { readonly pathname: string; readonly search: string; readonly hash: string; reload(): void }
  addEventListener(type: 'hashchange', fn: () => void): void
}

export type AddressCheck =
  | { readonly ok: true; readonly guard: Guard; readonly rest: string } // rest: the fragment without a key
  | { readonly ok: false; readonly code: FailureCode }

// admitAddress checks the page's address and leaves it at its marked form
// (?redrop-e2e=1) without a key. replace is the page's address writer.
export function admitAddress(win: AddressWindow, guard: Guard | null, replace: (url: string) => void): AddressCheck {
  const loc = win.location
  // Any fragment that could hold a key is a key attempt: a good key, or a
  // damaged one whose text must go nowhere (review 33 re-check B-2b').
  const parts = splitFragment(loc.hash.slice(1))
  const rest = parts.rest
  // The address without the key, at the live page's marked URL.
  const clean = loc.pathname + marked(loc.search) + (rest ? '#' + rest : '')
  const refuse = (url: string, code: FailureCode): AddressCheck => {
    replace(url)
    return { ok: false, code }
  }

  win.addEventListener('hashchange', () => loc.reload())

  // The link's # became %23: its key is in the path. The server answers
  // these itself; this is the page's own refusal.
  if (hasEncodedFragment(loc.pathname)) return refuse('/' + marked(''), 'path')
  // The link's # became ?: its key is in the query, which a frame's address
  // would carry (B-2b″). Refused before any key is used.
  if (queryKeyAttempt(loc.search.slice(1))) return refuse(loc.pathname + marked(''), 'query')
  if (parts.damaged) return refuse(clean, 'key')
  // Without the guard an open page could later see a full link opened in
  // this tab: open nothing (fail closed).
  if (!guard) return refuse(clean, 'browser')
  if (parts.key) return refuse(clean, 'key')
  if (loc.search !== marked(loc.search)) replace(clean)
  return { ok: true, guard, rest }
}
