// Entry for the end-to-end encrypted viewer page (viewer.html with data-e2e).
// DESIGN.md "End-to-end encrypted links". The first import installs the
// navigation guard synchronously at evaluation, while the frame still has no
// src (see security-core/boot.ts). Keep it first, and never load any part of
// the bootstrap lazily. The viewer stylesheet's import emits no module code.
import { guard } from '@redrop/security-core/boot'
import '../styles/pages/viewer.css'
import { shownLocation } from '@redrop/security-core/address'
import { createKeyStore } from '@redrop/security-core/key-store'
import { startEncryptedViewer, type EncryptedViewerOptions } from '@redrop/security-core/start'
import type { EncryptedSession } from '@redrop/security-core/viewer'
import type { QuotedFrame } from '../feedback/form.ts'
import { browserTimers } from '@redrop/render-workers/lifecycle'
import { encryptedBrowseOpen } from '../e2e-browse/rule.ts'
import { byId, decodeVersion } from '../page-data.ts'
import { browserPanelEnv, mountPanelFeatures } from '../panel/index.ts'
import { saveFile } from '../save-file.ts'

// showSession is the UI's part: the decrypted title, the panel's "Browse
// files" link when the version's files may be browsed, and its Download
// button for a file artifact. It gets the session, never the key.
function showSession(frame: HTMLIFrameElement, session: EncryptedSession): void {
  const browse = byId(document, 'rd-e2e-browse-files', HTMLElement)
  if (browse) {
    browse.hidden = !encryptedBrowseOpen({ kind: session.kind, hasEntry: session.hasEntry, browseFiles: frame.hasAttribute('data-browse-files') })
  }
  if (session.title) {
    if (!document.title) document.title = session.title
    if (!frame.title) frame.title = session.title
    const heading = byId(document, 'rd-info', HTMLElement)?.querySelector('h2')
    if (heading && !heading.textContent) heading.textContent = session.title
  }
  const button = byId(document, 'rd-e2e-download', HTMLButtonElement)
  const file = session.file
  if (!button || !file) return
  button.addEventListener('click', () => {
    button.disabled = true
    file.download().then(blob => {
      saveFile(document, blob, file.name, (fn, ms) => window.setTimeout(fn, ms))
    }).catch(() => {
      button.textContent = 'Download failed. Reload and try again.'
    }).finally(() => {
      button.disabled = false
    })
  })
  button.hidden = false
}

// The page's own failure text, shown until this entry runs: if the entry or
// a chunk it imports fails to load, the visitor sees why instead of a blank
// page.
byId(document, 'rd-e2e-boot', HTMLElement)?.remove()
const frame = byId(document, 'rd-frame', HTMLIFrameElement)
const note = byId(document, 'rd-e2e-msg', HTMLElement)
if (frame && note) {
  // Feedback reads the frame's page as a plain viewer shows it: the current
  // version's pages at their own path, never the private fragment form.
  const current = decodeVersion(frame.getAttribute('data-current')) ?? 0
  const quoted: QuotedFrame = {
    get contentWindow() {
      const win = frame.contentWindow
      if (!win) return null
      return {
        getSelection: () => win.getSelection(),
        get location() { return shownLocation(win.location, current) },
      }
    },
  }
  mountPanelFeatures(document, quoted, browserPanelEnv())
  void startEncryptedViewer({
    win: window as unknown as EncryptedViewerOptions['win'],
    doc: document,
    frame: frame as unknown as EncryptedViewerOptions['frame'],
    note,
    guard,
    keys: createKeyStore(() => window.indexedDB),
    now: Date.now,
    timers: browserTimers,
    onSession: session => showSession(frame, session),
  })
}
