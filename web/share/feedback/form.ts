// The panel's feedback form (DESIGN.md "Viewer feedback"). The form lives in
// redrop's panel, outside the artifact. The artifact is only read: its
// selection (for a quote) when the panel opens, and its location (for the
// page and version) when the form is sent.
import { addressFor, currentAddress, frameVersion, type FrameLocation } from '../frame/address.ts'
import { Scope, type Dispose, type Timers } from '../lifecycle.ts'
import { decodeVersion, type FeedbackPageData } from '../page-data.ts'
import type { PanelToggle } from '../panel/popover.ts'
import { postFeedback, type FeedbackPost, type FeedbackResult, type TextQuote } from '../transport/feedback.ts'
import { quoteOf, type Selectable, type Skippable } from './quote.ts'

// The artifact frame, read-only. Reads throw for another origin.
export interface QuotedFrame {
  readonly contentWindow: (Selectable & { readonly location: FrameLocation }) | null
}

export interface FeedbackOptions {
  data: FeedbackPageData
  panel: PanelToggle | null
  panelElement: Skippable | null // selections inside the panel are never quotes
  frame: QuotedFrame | null // the viewer's artifact frame; null on the file page
  win: Selectable // this page's window, quoted when there is no frame
  location: FrameLocation // this page's address
  // page maps a redrop-owned view (the code browser) back to the artifact
  // page it shows; without it the address bar is the page.
  page?: () => string
  fetch: typeof fetch
  timers: Timers
}

export function feedbackMessage(result: FeedbackResult): string {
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

export function mountFeedback(options: FeedbackOptions): Dispose {
  const { data, panel, panelElement, frame, win, location } = options
  const scope = new Scope()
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

  // where is the page and version on screen: the frame's page as the
  // address bar shows it, else (no frame, or another origin) the address
  // bar and this page's version. Live reload may have changed the form's
  // versions since the page loaded, so they are read and decoded again.
  const where = (): Pick<FeedbackPost, 'page' | 'version'> => {
    const current = decodeVersion(data.form.getAttribute('data-current')) ?? data.current
    if (frame) {
      try {
        const loc = frame.contentWindow!.location
        const page = addressFor(loc, location.origin)
        if (page !== null) return { page, version: frameVersion(loc.pathname) ?? current }
      } catch {
        // Another origin: fall back to the address bar.
      }
    }
    const version = decodeVersion(data.form.getAttribute('data-version')) ?? data.version
    return { page: options.page?.() ?? currentAddress(location), version }
  }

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
  return scope.dispose
}
