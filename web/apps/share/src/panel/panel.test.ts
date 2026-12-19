import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Timers } from '@redrop/render-workers/lifecycle'
import { decodePanel } from '../page-data.ts'
import { testPage } from '@redrop/render-workers/test-dom'
import { mountPanel, type PanelToggle } from './popover.ts'
import { COUNTDOWN_MS, expiryText, mountTimes, relativeTime } from './times.ts'

const NOW = Date.parse('2026-12-01T12:00:00Z')
const format = new Intl.RelativeTimeFormat('en', { numeric: 'auto' })

function fakeTimers() {
  const intervals = new Map<number, () => void>()
  let next = 1
  const timers: Timers = {
    setInterval: fn => { intervals.set(next, fn); return next++ },
    clearInterval: id => { intervals.delete(id) },
    setTimeout: () => { throw new Error('times use no timeouts') },
    clearTimeout: () => {},
  }
  return { timers, intervals, fire() { for (const fn of intervals.values()) fn() } }
}

await test('relative times pick the unit by distance, and fall back without Intl', () => {
  const at = (seconds: number) => new Date(NOW + seconds * 1000)
  assert.equal(relativeTime(at(30), NOW, format), 'in 30 seconds')
  assert.equal(relativeTime(at(-120), NOW, format), '2 minutes ago')
  assert.equal(relativeTime(at(3 * 3600), NOW, format), 'in 3 hours')
  assert.equal(relativeTime(at(-86400), NOW, format), 'yesterday')
  assert.equal(relativeTime(at(10), NOW, null), at(10).toLocaleString())
  assert.equal(expiryText(at(7200), NOW, format), 'Expires in 2 hours')
  assert.equal(expiryText(at(-60), NOW, format), 'Expired 1 minute ago')
})

await test('times render once, tick only while the panel is open, and stop on dispose', () => {
  const page = testPage(`<span data-rel="2026-12-01T11:00:00Z">server</span><span data-expires="2026-12-01T12:00:30Z">server</span>
<small data-abs="2026-12-01T11:00:00Z"></small><span data-rel="not a time">kept</span>`)
  try {
    const listeners = new Set<(open: boolean) => void>()
    const panel: PanelToggle = { isOpen: () => false, onToggle(fn) { listeners.add(fn); return () => listeners.delete(fn) } }
    const { timers, intervals, fire } = fakeTimers()
    let now = NOW
    const dispose = mountTimes({ root: page.doc, panel, timers, now: () => now, format })
    const [rel, expires, abs, bad] = [...page.doc.querySelectorAll('span,small')].map(e => e as HTMLElement)
    assert.equal(rel!.textContent, '1 hour ago')
    assert.equal(expires!.textContent, 'Expires in 30 seconds')
    assert.notEqual(abs!.textContent, '')
    assert.equal(bad!.textContent, 'kept', 'an undecodable time keeps the server text')
    assert.equal(intervals.size, 0, 'a closed panel runs no timer')
    for (const fn of listeners) fn(true)
    assert.equal(intervals.size, 1)
    now += 60_000
    fire()
    assert.equal(expires!.textContent, 'Expired 30 seconds ago')
    for (const fn of listeners) fn(false)
    assert.equal(intervals.size, 0)
    for (const fn of listeners) fn(true)
    dispose()
    assert.equal(intervals.size, 0)
    assert.equal(listeners.size, 0)
    assert.equal(COUNTDOWN_MS, 1000)
  } finally { page.restore() }
})

await test('without the Popover API the panel is a toggled region with the same notifications', () => {
  const page = testPage('<button popovertarget="rd-info">i</button><details class="rd-info-toggle"><summary>i</summary></details><div id="rd-info" popover><a href="#">link</a></div><p id="outside">x</p>')
  try {
    const data = decodePanel(page.doc)!
    assert.equal(typeof data.panel.showPopover, 'undefined', 'jsdom has no Popover API')
    const { toggle, dispose } = mountPanel(data, page.doc)
    const seen: boolean[] = []
    toggle.onToggle(open => seen.push(open))
    assert.equal(data.panel.hidden, true)
    assert.equal(data.button.getAttribute('aria-expanded'), 'false')
    data.button.click()
    assert.equal(toggle.isOpen(), true)
    assert.equal(data.panel.hidden, false)
    page.doc.dispatchEvent(new page.win.KeyboardEvent('keydown', { key: 'Escape' }))
    assert.equal(toggle.isOpen(), false)
    assert.equal(page.doc.activeElement, data.button, 'Escape returns focus to the button')
    data.button.click()
    page.doc.getElementById('outside')!.dispatchEvent(new page.win.MouseEvent('pointerdown', { bubbles: true }))
    assert.equal(toggle.isOpen(), false, 'a click outside closes it')
    assert.equal(data.toggle.open, false, 'the details toggle follows the button')
    // The details toggle (what the page shows without the Popover API)
    // reports through its native toggle event.
    data.toggle.open = true
    data.toggle.dispatchEvent(new page.win.Event('toggle'))
    assert.equal(toggle.isOpen(), true)
    assert.equal(data.panel.hidden, false)
    assert.equal(data.button.getAttribute('aria-expanded'), 'true')
    data.toggle.querySelector('summary')!.dispatchEvent(new page.win.MouseEvent('pointerdown', { bubbles: true }))
    assert.equal(toggle.isOpen(), true, 'the summary is not outside the panel')
    page.doc.dispatchEvent(new page.win.KeyboardEvent('keydown', { key: 'Escape' }))
    assert.equal(data.toggle.open, false, 'Escape closes the details too')
    assert.deepEqual(seen, [true, false, true, false, true, false])
    dispose()
    assert.equal(data.panel.hidden, false, 'dispose restores the server-rendered panel')
    assert.equal(data.button.hasAttribute('aria-expanded'), false)
    data.button.click()
    assert.deepEqual(seen, [true, false, true, false, true, false])
  } finally { page.restore() }
})

await test('with the Popover API, native toggle events are reported', () => {
  const page = testPage('<button popovertarget="rd-info">i</button><details class="rd-info-toggle"><summary>i</summary></details><div id="rd-info" popover></div>')
  try {
    const data = decodePanel(page.doc)!
    data.panel.showPopover = () => {}
    const { toggle, dispose } = mountPanel(data, page.doc)
    const seen: boolean[] = []
    toggle.onToggle(open => seen.push(open))
    const event = (newState: string) => Object.assign(new page.win.Event('toggle'), { newState })
    data.panel.dispatchEvent(event('open'))
    data.panel.dispatchEvent(event('closed'))
    assert.equal(data.panel.hidden, false, 'the native popover is left to the browser')
    dispose()
    data.panel.dispatchEvent(event('open'))
    assert.deepEqual(seen, [true, false])
  } finally { page.restore() }
})
