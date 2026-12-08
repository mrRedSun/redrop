// Test support: a jsdom page whose constructors are installed as globals, so
// the share modules' instanceof checks and DOM types work in Node. Only
// tests import this file; no entry reaches it.
import { JSDOM } from 'jsdom'

const GLOBALS = [
  'Node', 'Element', 'HTMLElement', 'HTMLFormElement', 'HTMLTextAreaElement', 'HTMLInputElement',
  'HTMLButtonElement', 'HTMLIFrameElement', 'HTMLImageElement', 'HTMLMediaElement', 'HTMLVideoElement',
  'HTMLAudioElement', 'HTMLDialogElement', 'HTMLDetailsElement', 'Event', 'KeyboardEvent', 'MouseEvent',
] as const

export interface TestPage {
  dom: JSDOM
  doc: Document
  win: Window & typeof globalThis
  restore(): void
}

// testPage parses html and installs its window's constructors globally
// until restore. jsdom lacks <dialog> modality; a minimal showModal/close
// stands in, enough for the player's help dialog.
export function testPage(html: string, url = 'https://amber-otter-quilt-river.usercontent.example/'): TestPage {
  const dom = new JSDOM(html, { url, pretendToBeVisual: true })
  const win = dom.window as unknown as Window & typeof globalThis
  const saved = new Map<string, unknown>()
  for (const name of GLOBALS) {
    saved.set(name, (globalThis as Record<string, unknown>)[name])
    ;(globalThis as Record<string, unknown>)[name] = win[name]
  }
  const dialog = win.HTMLDialogElement.prototype as HTMLDialogElement & Record<string, unknown>
  dialog.showModal = function (this: HTMLDialogElement) { this.setAttribute('open', '') }
  dialog.close = function (this: HTMLDialogElement) { this.removeAttribute('open') }
  return {
    dom,
    doc: win.document,
    win,
    restore() {
      for (const [name, value] of saved) (globalThis as Record<string, unknown>)[name] = value
      win.close()
    },
  }
}
