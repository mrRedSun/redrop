// The panel's feedback form (DESIGN.md "Viewer feedback"). The form lives in
// redrop's panel, outside the artifact. The artifact is only read: its
// selection (for a quote) when the panel opens, and its location (for the
// page and version) when the form is sent.
import { addressFor, addressOf, frameVersion, type PageLocation } from '../frame/address.ts'
import { Scope, type Dispose, type Timers } from '@redrop/render-workers/lifecycle'
import type { FeedbackPageData } from '../page-data.ts'
import type { PanelToggle } from '../panel/popover.ts'
import { postFeedback, type FeedbackPost, type FeedbackResult, type TextQuote } from '../transport/feedback.ts'
import { quoteOf, type Selectable, type Skippable } from './quote.ts'

// The artifact frame, read-only. Reads throw for another origin.
export interface QuotedFrame {
  readonly contentWindow: (Selectable & { readonly location: PageLocation }) | null
}

export interface FeedbackOptions {
  data: FeedbackPageData
  panel: PanelToggle | null
  panelElement: Skippable | null // selections inside the panel are never quotes
  frame: QuotedFrame | null // the viewer's artifact frame; null on the file page
  win: Selectable // this page's window, quoted when there is no frame
  location: PageLocation // this page's address
  // page maps a redrop-owned view (the code browser) back to the artifact
  // page it shows; without it the address bar is the page.
  page?: () => string
  fetch: typeof fetch
  timers: Timers
}

function feedbackMessage(result: FeedbackResult): string {
  switch (result.kind) {
    case 'sent':
      return 'Thanks, your feedback was sent.'
    case 'refused':
      return result.message ?? 'Feedback could not be sent.'
    case 'unavailable':
      return 'Feedback is not available on this page right now.'
    case 'timeout':
      return 'The server took too long to answer. Try again.'
    case 'offline':
    case 'cancelled':
      return 'Could not reach the server. Check your connection and try again.'
  }
}

// pageOnScreen is the page and version a comment is about: the frame's page
// as the address bar shows it, else (no frame, or another origin) the
// address bar and this page's version.
function pageOnScreen(options: FeedbackOptions, versions: { version: number; current: number }): Pick<FeedbackPost, 'page' | 'version'> {
  const { frame, location } = options
  if (frame) {
    try {
      const loc = frame.contentWindow!.location
      const page = addressFor(loc, location.origin)
      if (page !== null) return { page, version: frameVersion(loc.pathname) ?? versions.current }
    } catch {
      // Another origin: fall back to the address bar.
    }
  }
  return { page: options.page?.() ?? addressOf(location), version: versions.version }
}

export interface MountedFeedback {
  // setVersion files later comments against a version that became current
  // while the page was open (live reload).
  setVersion(version: number): void
  dispose: Dispose
}

export function mountFeedback(options: FeedbackOptions): MountedFeedback {
  const { data, panel, panelElement, frame, win } = options
  const scope = new Scope()
  let version = data.version // the version on this page
  let current = data.current // the artifact's current version
  const aborter = new AbortController()
  scope.add(() => aborter.abort())
  let quote: TextQuote | null = null

  const say = (message: string) => { data.status.textContent = message }
  const setQuote = (next: TextQuote | null) => {
    quote = next
    data.quoteText.textContent = next ? next.exact : ''
    data.quoteBox.hidden = !next
  }

  const capture = () => {
    let next: TextQuote | null = null
    try {
      next = frame ? quoteOf(frame.contentWindow!, null) : quoteOf(win, panelElement)
    } catch {
      // Another origin, or a selection outside the document's body.
    }
    setQuote(next)
  }

  const where = () => pageOnScreen(options, { version, current })

  const submit = async () => {
    if (!data.body.value.trim()) {
      say('Write a comment first.')
      return
    }
    const post: FeedbackPost = { body: data.body.value, name: data.name.value, ...where(), quote }
    data.send.disabled = true
    say('Sending…')
    const result = await postFeedback(post, { fetch: options.fetch, timers: options.timers, signal: aborter.signal })
    if (result.kind === 'cancelled') return
    if (result.kind === 'sent') {
      data.body.value = ''
      setQuote(null)
    }
    say(feedbackMessage(result))
    data.send.disabled = false
  }

  if (panel) scope.add(panel.onToggle(open => { if (open) capture() }))
  scope.listen(data.unquote, 'click', () => setQuote(null))
  scope.listen(data.form, 'submit', (event: Event) => {
    event.preventDefault()
    void submit()
  })
  data.form.hidden = false
  scope.add(() => { data.form.hidden = true })
  return {
    setVersion: next => {
      version = next
      current = next
    },
    dispose: scope.dispose,
  }
}
