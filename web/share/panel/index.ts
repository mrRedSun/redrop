// The info panel's enhancements shared by the viewer and file pages: open
// state, times, and the feedback form.
import { mountFeedback, type QuotedFrame } from '../feedback/form.ts'
import { browserTimers, Scope, type Dispose } from '../lifecycle.ts'
import { decodeFeedback, decodePanel } from '../page-data.ts'
import { mountPanel, type PanelToggle } from './popover.ts'
import { mountTimes, relativeFormat } from './times.ts'

export interface PanelFeatures {
  toggle: PanelToggle | null
  dispose: Dispose
}

// mountPanelFeatures enhances the panel of doc. frame is the viewer's
// artifact frame, whose selection feedback quotes; null on the file page,
// which quotes its own selection outside the panel. page maps a code browser
// view back to the artifact page that feedback is about.
export function mountPanelFeatures(doc: Document, frame: QuotedFrame | null, page?: () => string): PanelFeatures {
  const scope = new Scope()
  const data = decodePanel(doc)
  const panel = data ? mountPanel(data, doc) : null
  if (panel) scope.add(panel.dispose)
  const toggle = panel?.toggle ?? null
  scope.add(mountTimes({ root: doc, panel: toggle, timers: browserTimers, now: Date.now, format: relativeFormat() }))
  const feedback = decodeFeedback(doc)
  if (feedback) {
    scope.add(mountFeedback({
      data: feedback,
      panel: toggle,
      panelElement: data?.panel ?? null,
      frame,
      win: window,
      location: window.location,
      page,
      fetch: window.fetch.bind(window),
      timers: browserTimers,
    }))
  }
  return { toggle, dispose: scope.dispose }
}
