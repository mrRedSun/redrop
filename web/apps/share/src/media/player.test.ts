// The media player in jsdom: mounting order, shortcuts, modes, failure
// messages and disposal. jsdom does not play media, so each element's
// playback state is a small controllable stand-in.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Timers } from '@redrop/render-workers/lifecycle'
import { decodeMedia } from '../page-data.ts'
import { testPage, type TestPage } from '@redrop/render-workers/test-dom'
import { mountMedia } from './index.ts'
import { MESSAGES } from './player.ts'
import { MODE_STORAGE_KEY } from './state.ts'

const html = (kind: string, tag: string) => `<main class="rd-card rd-card-wide" data-file-viewer>
<div class="row"><h1>clip</h1><div class="rd-metadata">1 KB · type<span id="rd-media-info"></span></div><a href="/raw">Open raw</a></div>
<div class="preview rd-visual" data-media="${kind}"><${tag} src="/clip" ${tag === 'img' ? 'alt="clip"' : 'controls'}></${tag}></div>
<label>Note <textarea id="note"></textarea></label>
<div class="rd-card-foot">Shared with redrop</div></main>`

function fakeTimers(): Timers & { pending: () => number } {
  const timeouts = new Map<number, () => void>()
  let next = 1
  return {
    setTimeout: fn => { timeouts.set(next, fn); return next++ },
    clearTimeout: id => { timeouts.delete(id) },
    setInterval: () => { throw new Error('the player uses no intervals') },
    clearInterval: () => {},
    pending: () => timeouts.size,
  }
}

// playable gives a media element deterministic playback state.
function playable(media: HTMLMediaElement, opts: { duration?: number; playFails?: boolean } = {}) {
  let paused = true, time = 0, volume = 1, muted = false
  const fire = (type: string) => media.dispatchEvent(new Event(type))
  Object.defineProperties(media, {
    paused: { get: () => paused },
    duration: { get: () => opts.duration ?? 120 },
    currentTime: { get: () => time, set: (t: number) => { time = t; fire('timeupdate') } },
    volume: { get: () => volume, set: (v: number) => { volume = v; fire('volumechange') } },
    muted: { get: () => muted, set: (m: boolean) => { muted = m; fire('volumechange') } },
    play: { value: () => {
      if (opts.playFails) return Promise.reject(new DOMException('blocked', 'NotAllowedError'))
      paused = false
      fire('play')
      return Promise.resolve()
    } },
    pause: { value: () => { paused = true; fire('pause') } },
  })
}

function mount(kind: 'video' | 'audio' | 'image', options: { playFails?: boolean } = {}) {
  const page = testPage(html(kind, kind === 'image' ? 'img' : kind))
  const media = page.doc.querySelector('[data-media] > *') as HTMLMediaElement
  if (kind !== 'image') playable(media, options)
  const timers = fakeTimers()
  const data = decodeMedia(page.doc)!
  const dispose = mountMedia(data, { win: page.win, timers, panel: null })
  const press = (key: string, target: Element = page.doc.body, init: KeyboardEventInit = {}) => {
    const event = new page.win.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init })
    target.dispatchEvent(event)
    return event.defaultPrevented
  }
  const button = (label: string) => page.doc.querySelector(`button[aria-label="${label}"]`) as HTMLButtonElement | null
  return { page, media, data, dispose, press, button, timers, card: data.card, status: () => page.doc.querySelector('.rd-media-status') }
}

const flush = () => new Promise(resolve => setImmediate(resolve))

async function withPage(p: { page: TestPage }, fn: () => void | Promise<void>) {
  try { await fn() } finally { p.page.restore() }
}

await test('audio: the control bar mounts, then the native controls go; dispose restores them', async () => {
  const p = mount('audio')
  await withPage(p, () => {
    assert.equal(p.media.controls, false)
    assert.ok(p.data.preview.querySelector('.rd-controls[role=group]'))
    for (const label of ['Play', 'Mute', 'Loop', 'Keyboard shortcuts']) assert.ok(p.button(label), label)
    assert.equal(p.button('Previous frame'), null, 'frame stepping is video-only')
    assert.ok(p.page.doc.querySelector('select[aria-label="Playback speed"]'))
    assert.equal(p.data.preview.nextElementSibling, p.status())
    assert.equal(p.data.info.textContent, ' · 2:00')
    assert.equal(p.card.getAttribute('data-media-mode'), 'fit')

    p.dispose()
    assert.equal(p.media.controls, true)
    for (const selector of ['.rd-controls', '.rd-media-tools', '.rd-media-status', 'dialog']) assert.equal(p.page.doc.querySelector(selector), null, selector)
    assert.equal(p.page.doc.body.classList.contains('rd-file-media'), false)
    assert.equal(p.data.preview.classList.contains('rd-player'), false)
    assert.equal(p.press('k'), false, 'no shortcut after dispose')
    assert.equal(p.media.paused, true)
  })
})

await test('keyboard shortcuts drive playback, and keys in text fields stay there', async () => {
  const p = mount('audio')
  await withPage(p, () => {
    assert.equal(p.press('k'), true)
    assert.equal(p.media.paused, false)
    assert.equal(p.button('Pause')?.title, 'Pause (Space / K)')
    assert.equal(p.press('k', p.page.doc.body, { repeat: true }), true, 'a held toggle key is swallowed')
    assert.equal(p.media.paused, false)
    p.press('ArrowRight')
    assert.equal(p.media.currentTime, 5)
    p.press('5')
    assert.equal(p.media.currentTime, 60)
    p.press('j')
    assert.equal(p.media.currentTime, 50)
    p.press('ArrowDown')
    assert.equal(p.media.volume, 0.95)
    p.press('m')
    assert.equal(p.media.muted, true)
    assert.ok(p.button('Unmute'))
    assert.equal(p.press('k', p.page.doc.getElementById('note')!), false)
    assert.equal(p.media.paused, false)
    assert.equal(p.press('k', p.page.doc.body, { ctrlKey: true }), false)
    p.press(' ')
    assert.equal(p.media.paused, true)
    assert.equal(p.press('f'), false, 'no fullscreen for audio')
    p.press('t')
    assert.equal(p.card.getAttribute('data-media-mode'), 'theater')
    assert.equal(p.page.win.localStorage.getItem(MODE_STORAGE_KEY), 'theater')
    p.press('?')
    const dialog = p.page.doc.querySelector('dialog')!
    assert.equal(dialog.open, true)
    assert.equal(p.page.doc.activeElement?.textContent, 'Close')
    assert.equal(p.press('k'), false, 'the dialog keeps other keys')
    p.press('Escape')
    assert.equal(dialog.open, false)
  })
})

await test('video: the stage wraps the video, frames step at the 30 fps fallback, and controls hide while playing', async () => {
  const p = mount('video')
  await withPage(p, () => {
    const stage = p.media.parentElement!
    assert.equal(stage.className, 'rd-stage')
    assert.ok(p.button('Previous frame') && p.button('Next frame'))
    p.media.currentTime = 1
    p.press('.')
    assert.ok(Math.abs(p.media.currentTime - (1 + 1 / 30)) < 1e-9)
    p.media.click()
    assert.equal(p.media.paused, false, 'clicking the video plays it')
    assert.equal(p.timers.pending(), 1, 'the hide timer runs while playing')
    p.dispose()
    assert.equal(p.timers.pending(), 0)
    assert.equal(p.media.parentElement, p.data.preview, 'dispose unwraps the stage')
    assert.equal(p.page.doc.querySelector('.rd-stage'), null)
  })
})

await test('failure messages: blocked playback and media errors', async () => {
  const p = mount('audio', { playFails: true })
  await withPage(p, async () => {
    p.press('k')
    await flush()
    assert.equal(p.status()?.textContent, MESSAGES.play)
    p.media.dispatchEvent(new p.page.win.Event('error'))
    assert.equal(p.status()?.textContent, MESSAGES.media)
  })
})

await test('media that failed before the player loaded shows the failure message', async () => {
  const page = testPage(html('video', 'video'))
  try {
    const media = page.doc.querySelector('video')!
    playable(media)
    Object.defineProperty(media, 'error', { get: () => ({ code: 4 }) })
    mountMedia(decodeMedia(page.doc)!, { win: page.win, timers: fakeTimers(), panel: null })
    assert.equal(page.doc.querySelector('.rd-media-status')?.textContent, MESSAGES.media)
  } finally { page.restore() }
})

await test('a video already playing when the player loaded starts the hide timer and frame sampling', async () => {
  const page = testPage(html('video', 'video'))
  try {
    const media = page.doc.querySelector('video')! as HTMLVideoElement & { requestVideoFrameCallback(fn: () => void): number }
    playable(media)
    void media.play()
    let frameRequests = 0
    Object.defineProperty(media, 'requestVideoFrameCallback', { value: () => ++frameRequests })
    const timers = fakeTimers()
    const dispose = mountMedia(decodeMedia(page.doc)!, { win: page.win, timers, panel: null })
    assert.equal(timers.pending(), 1, 'the controls hide again while it plays')
    assert.equal(frameRequests, 1, 'frame sampling started')
    dispose()
    assert.equal(timers.pending(), 0)
  } finally { page.restore() }
})

await test('a failed mount leaves the native controls and no partial player', async () => {
  const page = testPage(html('video', 'video'))
  try {
    const media = page.doc.querySelector('video')!
    playable(media)
    // Fail at the very last attachment step.
    page.win.Element.prototype.after = () => { throw new Error('attach failed') }
    assert.throws(() => mountMedia(decodeMedia(page.doc)!, { win: page.win, timers: fakeTimers(), panel: null }), /attach failed/)
    assert.equal(media.controls, true)
    for (const selector of ['.rd-controls', '.rd-media-tools', '.rd-stage', 'dialog']) assert.equal(page.doc.querySelector(selector), null, selector)
  } finally { page.restore() }
})

await test('without <dialog> support the native controls stay and only sizes are offered', async () => {
  const page = testPage(html('audio', 'audio'))
  try {
    const proto = page.win.HTMLDialogElement.prototype as unknown as Record<string, unknown>
    delete proto.showModal
    const media = page.doc.querySelector('audio')!
    playable(media)
    mountMedia(decodeMedia(page.doc)!, { win: page.win, timers: fakeTimers(), panel: null })
    assert.equal(media.controls, true)
    assert.equal(page.doc.querySelector('.rd-controls'), null)
    assert.ok(page.doc.querySelector('.rd-size-options'))
  } finally { page.restore() }
})

await test('image: click and keyboard zoom between fitted and actual size, with blocked storage', async () => {
  const page = testPage(html('image', 'img'))
  try {
    Object.defineProperty(page.win, 'localStorage', { get() { throw new DOMException('blocked', 'SecurityError') } })
    const data = decodeMedia(page.doc)!
    const image = page.doc.querySelector('img')!
    const dispose = mountMedia(data, { win: page.win, timers: fakeTimers(), panel: null })
    assert.equal(image.getAttribute('role'), 'button')
    assert.equal(image.getAttribute('aria-label'), 'Zoom to actual size')
    image.click()
    assert.equal(data.card.getAttribute('data-media-mode'), 'actual')
    assert.equal(image.getAttribute('aria-pressed'), 'true')
    image.dispatchEvent(new page.win.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    assert.equal(data.card.getAttribute('data-media-mode'), 'fit')
    const theater = page.doc.querySelector('button[aria-label="Theater"]') as HTMLButtonElement
    theater.click()
    image.click()
    image.click()
    assert.equal(data.card.getAttribute('data-media-mode'), 'theater', 'zooming out returns to the last fitted mode')
    dispose()
    assert.equal(image.hasAttribute('role'), false)
    assert.equal(page.doc.querySelector('.rd-media-tools'), null)
  } finally { page.restore() }
})
