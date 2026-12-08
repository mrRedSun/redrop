// What the encrypted viewer says when it opens nothing (DESIGN.md "Viewing":
// errors are text on the viewer page, and the frame stays empty). Every
// message is fixed text: none repeats any part of the address, the key, or
// the server's answer.

export type FailureCode =
  | 'missing' // no key: neither a fresh intake key nor a stored one
  | 'wrongkey' // a key that fails the key check
  | 'key' // a damaged key attempt, or key text on this origin
  | 'storage' // IndexedDB refused
  | 'integrity' // the manifest failed authentication or its checks
  | 'ended' // the server answered 403: the visit ended
  | 'gone' // the server answered 404
  | 'worker' // the decrypting service worker did not start
  | 'path' // the link's # became %23
  | 'query' // the link's # became ?
  | 'browser' // no Navigation API, so no guard
  | 'guard' // the guard refused a navigation and closed the page
  | 'insecure' // no secure context, WebCrypto or service workers
  | 'page' // the page's own data did not decode
  | 'other'

const MESSAGES: Record<FailureCode, string> = {
  missing: 'This page is end-to-end encrypted, and the key is missing from the link. Open the complete link you were given, including the part after #.',
  wrongkey: 'This link\'s key doesn\'t open this page. Check that you have the complete link, including the part after #.',
  key: 'This link\'s key is damaged. Open the complete link you were given, including the part after #.',
  storage: 'This browser doesn\'t let the viewer keep the key while it opens the page (some private windows block site storage), so it can\'t be opened here.',
  integrity: 'This page failed its integrity check: its content was changed, or it belongs to another link. Nothing of it is shown.',
  ended: 'Your access to this link has ended. Reload the page to open it again.',
  gone: 'This link doesn\'t exist, or it has expired.',
  worker: 'Your browser could not start the decryption worker. Allow this site to use service workers (some private windows block them) and reload.',
  path: 'This link is damaged: its # was changed to %23, so its key went into the address. Nothing was opened. Ask for the link again and open it exactly as you get it.',
  query: 'This link is damaged: its # was changed to ?, so its key went into the address. Nothing was opened. Ask for the link again and open it exactly as you get it.',
  browser: 'This browser can\'t keep an end-to-end encrypted link\'s key from the page it opens (it lacks the Navigation API), so the page isn\'t opened. Use a current version of Chrome, Edge, Firefox or Safari.',
  guard: 'The page was closed to keep its key safe: a link was opened in this tab, or the page changed the tab\'s address, while it was open. Open the link in a new tab.',
  insecure: 'This page is end-to-end encrypted. Browsers decrypt only on secure (HTTPS) pages that may use service workers, so it can\'t be opened here.',
  page: 'This page could not be opened. Reload to try again.',
  other: 'This page could not be opened. Reload to try again.',
}

export function failureMessage(code: FailureCode): string {
  return MESSAGES[code]
}
