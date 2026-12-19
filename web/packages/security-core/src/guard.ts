// The navigation guard (DESIGN.md "The navigation guard"; review 33
// re-checks B-2a, B-2a', M5 and m-6). Once the frame exists, the artifact's
// scripts share the viewer's window: they can rewrite its address, replace
// any function or getter on it, and listen for its navigations. The guard
// keeps every URL the viewer's address changes to away from them.
//
// Security invariants:
// * installGuard runs synchronously, before any frame has a src, so nothing
//   of the artifact has run yet. Callers must not reach it through a lazy
//   import or any asynchronous step.
// * It captures every function and getter it will ever use at install time.
//   The artifact can later replace them on the window, not the captured
//   ones; no other global is read after install except the unforgeable
//   window.location.
// * Its navigate listener is this window's first, and a capturing one. The
//   DOM standard runs capturing listeners at the target before the others,
//   so even an artifact's capturing listener added later runs after it, in
//   any engine (Chromium runs them in the order added).
// * Once armed, every same-document navigation the viewer didn't start is
//   cancelled (the URL never changes), hidden from later listeners, and ends
//   the artifact: every frame is removed, so none of its code runs again.
// * The viewer's own address updates are known by the exact URL they go to,
//   not by a flag, and are hidden from later listeners too, so no write the
//   artifact makes while one is running can ride along.
// * Without the Navigation API there is no guard (null): the viewer then
//   opens nothing (fail closed).

// The window, as far as the guard reads it. In a browser this is window.
export interface GuardWindow {
  readonly navigation?: unknown
  readonly NavigateEvent?: { readonly prototype: object }
  readonly NavigationDestination?: { readonly prototype: object }
  readonly Reflect: typeof Reflect
  readonly URL: typeof URL
  readonly Event: { readonly prototype: object }
  readonly EventTarget: { readonly prototype: object }
  readonly History: { readonly prototype: object }
  readonly Document: { readonly prototype: object }
  readonly Element: { readonly prototype: object }
  readonly NodeList: { readonly prototype: object }
  readonly history: object
  readonly document: object
  readonly location: { readonly href: string }
}

export interface Guard {
  // replace changes this page's address through the guard. Use it for every
  // address update of the viewer; it never holds a key.
  replace(url: string): void
  // arm starts refusing navigations; then runs once, on the first refusal.
  arm(then: () => void): void
}

type Method = (this: unknown, ...args: unknown[]) => unknown

// The frames an artifact can run in. Removing them all ends its code here.
const FRAMES = 'iframe, frame, object, embed'

// getter returns a prototype's own accessor, or throws if it has none.
function getter(proto: object, name: string): Method {
  const d = Object.getOwnPropertyDescriptor(proto, name)
  if (!d || typeof d.get !== 'function') throw new Error(name)
  return d.get as Method
}

function method(proto: object, name: string): Method {
  const fn = (proto as Record<string, unknown>)[name]
  if (typeof fn !== 'function') throw new Error(name)
  return fn as Method
}

// Captured is everything the guard uses after install.
interface Captured {
  nav: object
  apply: typeof Reflect.apply
  add: Method
  destination: Method
  sameDocument: Method
  urlOf: Method
  cancelable: Method
  stopNow: Method
  cancel: Method
  replaceState: Method
  stateOf: Method
  hrefOf: Method
  findAll: Method
  count: Method
  removeNode: Method
  MakeURL: typeof URL
  history: object
  document: object
}

// capture reads every function and getter the guard will use, or returns
// null when the browser lacks any of them (no Navigation API).
function capture(win: GuardWindow): Captured | null {
  try {
    const nav = win.navigation
    const apply = win.Reflect.apply
    const MakeURL = win.URL
    if (typeof nav !== 'object' || nav === null || !win.NavigateEvent || !win.NavigationDestination) return null
    if (typeof apply !== 'function' || typeof MakeURL !== 'function') return null
    return {
      nav,
      apply,
      add: method(win.EventTarget.prototype, 'addEventListener'),
      destination: getter(win.NavigateEvent.prototype, 'destination'),
      sameDocument: getter(win.NavigationDestination.prototype, 'sameDocument'),
      urlOf: getter(win.NavigationDestination.prototype, 'url'),
      cancelable: getter(win.Event.prototype, 'cancelable'),
      stopNow: method(win.Event.prototype, 'stopImmediatePropagation'),
      cancel: method(win.Event.prototype, 'preventDefault'),
      replaceState: method(win.History.prototype, 'replaceState'),
      stateOf: getter(win.History.prototype, 'state'),
      hrefOf: getter(MakeURL.prototype, 'href'),
      findAll: method(win.Document.prototype, 'querySelectorAll'),
      // Never frames.length: the artifact can redefine it on the prototype.
      count: getter(win.NodeList.prototype, 'length'),
      removeNode: method(win.Element.prototype, 'remove'),
      MakeURL,
      history: win.history,
      document: win.document,
    }
  } catch {
    return null
  }
}

// installGuard registers the guard on win and returns it, or null when the
// browser lacks the Navigation API. Call it first, synchronously.
export function installGuard(win: GuardWindow): Guard | null {
  const c = capture(win)
  if (!c) return null
  const { apply } = c
  let expected: string | null = null // the URL of the viewer's own update in progress
  let armed = false
  let tripped: (() => void) | null = null

  const onNavigate = (event: unknown) => {
    const dest = apply(c.destination, event, [])
    const same = apply(c.sameDocument, dest, []) === true
    if (expected !== null && same && apply(c.urlOf, dest, []) === expected) {
      // The viewer's own update: no later listener sees it.
      apply(c.stopNow, event, [])
      return
    }
    if (!armed || !same) return
    // A same-document navigation the viewer didn't start: hidden, cancelled,
    // and every frame removed.
    apply(c.stopNow, event, [])
    if (apply(c.cancelable, event, [])) apply(c.cancel, event, [])
    const frames = apply(c.findAll, c.document, [FRAMES]) as ArrayLike<object>
    const n = apply(c.count, frames, []) as number
    for (let i = 0; i < n; i++) apply(c.removeNode, frames[i], [])
    if (tripped) {
      const then = tripped
      tripped = null
      then()
    }
  }
  // capture=true: see the invariants above.
  apply(c.add, c.nav, ['navigate', onNavigate, true])

  return {
    replace(url) {
      expected = apply(c.hrefOf, new c.MakeURL(url, win.location.href), []) as string
      try {
        apply(c.replaceState, c.history, [apply(c.stateOf, c.history, []), '', url])
      } finally {
        expected = null
      }
    },
    arm(then) {
      armed = true
      tripped = then
    },
  }
}
