// The info panel's enhancements shared by the viewer, file and code browser
// pages: open state, times, the feedback form, and following a version that
// became current while the page was open.
import { mountFeedback, type QuotedFrame } from '../feedback/form.ts'
import { browserTimers, Scope, type Dispose, type Timers } from '@redrop/render-workers/lifecycle'
import { decodeFeedback, decodePanel } from '../page-data.ts'
import type { LiveVersion } from '../transport/live.ts'
import { mountPanel, type PanelToggle } from './popover.ts'
import { mountTimes, relativeFormat } from './times.ts'
import { showVersion } from './version.ts'

export interface PanelFeatures {
  toggle: PanelToggle | null
  // showVersion makes the panel and the feedback form follow a new current version.
  showVersion(version: LiveVersion): void
  dispose: Dispose
}

// What the panel reads from the page around it, so tests can pass fakes.
export interface PanelEnv {
  win: Window
  fetch: typeof fetch
  timers: Timers
  now: () => number
  // page maps a code browser view back to the artifact page that feedback is
  // about; without it the address bar is the page.
  page?: () => string
}

export function browserPanelEnv(page?: () => string): PanelEnv {
  return { win: window, fetch: window.fetch.bind(window), timers: browserTimers, now: Date.now, page }
}

// mountPanelFeatures enhances the panel of doc. frame is the viewer's
// artifact frame, whose selection feedback quotes; null on pages that quote
// their own selection outside the panel.
export function mountPanelFeatures(doc: Document, frame: QuotedFrame | null, env: PanelEnv): PanelFeatures {
  const scope = new Scope()
  const data = decodePanel(doc)
  const panel = data ? mountPanel(data, doc) : null
  if (panel) scope.add(panel.dispose)
  const toggle = panel?.toggle ?? null
  const format = relativeFormat()
  scope.add(mountTimes({ root: doc, panel: toggle, timers: env.timers, now: env.now, format }))
  const form = decodeFeedback(doc)
  const feedback = form
    ? mountFeedback({
        data: form,
        panel: toggle,
        panelElement: data?.panel ?? null,
        frame,
        win: env.win,
        location: env.win.location,
        page: env.page,
        fetch: env.fetch,
        timers: env.timers,
      })
    : null
  if (feedback) scope.add(feedback.dispose)
  return {
    toggle,
    showVersion: version => {
      showVersion(doc, version, env.now(), format)
      feedback?.setVersion(version.version)
    },
    dispose: scope.dispose,
  }
}
