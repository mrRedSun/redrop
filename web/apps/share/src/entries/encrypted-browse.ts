// Entry for the encrypted code browser (e2e-browse.html; DESIGN.md
// "Encrypted code browser"). As on the encrypted viewer, the first import
// installs the navigation guard synchronously at evaluation (see
// security-core/boot.ts); keep it first, and never load any part of the
// bootstrap lazily. Only the rendered-Markdown chunk is lazy, and it loads
// after the guard is armed. The stylesheet's import emits no module code.
import { guard } from '@redrop/security-core/boot'
import '../styles/pages/encrypted-browse.css'
import { decodeBrowsePage } from '../browse/page-data.ts'
import { moduleWorker } from '@redrop/render-workers/preview/worker-job'
import { mountEncryptedBrowser, type EncryptedBrowser } from '../e2e-browse/app.ts'
import { browserTimers } from '@redrop/render-workers/lifecycle'
import { byId } from '../page-data.ts'
import { PARAMS, withVersion } from '@redrop/render-workers/routes'
import { bootEncryptedBrowser, type BrowserWindow } from '@redrop/security-core/browser'
import { createKeyStore } from '@redrop/security-core/key-store'
import { failureMessage, type FailureCode } from '@redrop/security-core/messages'
import { decodeEncryptedPage } from '@redrop/security-core/page'
import { addressWriter } from '@redrop/security-core/viewer'

// The page's own failure text, shown until this entry runs.
byId(document, 'rd-e2e-boot', HTMLElement)?.remove()
const data = decodeBrowsePage(document)
const main = byId(document, 'rd-e2e-browse', HTMLElement)
// Both decoders must accept the same element: the encrypted data, and the
// browse data (workers and flags).
const encrypted = main && data && data.main === main ? decodeEncryptedPage(main) : null
const note = byId(document, 'rd-e2e-msg', HTMLElement)
if (main && note) {
  const replace = addressWriter(window, guard)
  let browser: EncryptedBrowser | null = null
  // Any failure, the guard's included, drops everything decrypted first.
  const fail = (code: FailureCode) => {
    browser?.close()
    browser = null
    note.textContent = failureMessage(code)
    note.hidden = false
  }
  const storage = () => {
    try {
      return window.localStorage
    } catch {
      return null
    }
  }
  void bootEncryptedBrowser({
    win: window as unknown as BrowserWindow,
    page: encrypted,
    guard,
    replace,
    keys: createKeyStore(() => window.indexedDB),
    now: Date.now,
    onFailure: failure => fail(failure.code),
  }).then(start => {
    if (!start || !data || !encrypted || !note.hidden) return
    browser = mountEncryptedBrowser({
      page: {
        main,
        title: document.title || 'Files',
        browseFiles: main.hasAttribute('data-browse-files'),
        pin: data.pin,
        viewer: encrypted.version !== encrypted.current ? withVersion(`/?${PARAMS.e2e}=1`, encrypted.version) : `/?${PARAMS.e2e}=1`,
        highlighter: data.highlightWorker ? moduleWorker(data.highlightWorker) : null,
        markdown: data.markdownWorker ? moduleWorker(data.markdownWorker) : null,
      },
      start, win: window, replace, timers: browserTimers, clipboard: navigator.clipboard, storage, onFailure: fail,
    })
  })
}
