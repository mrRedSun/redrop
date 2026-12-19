import assert from 'node:assert/strict'
import { test } from 'node:test'
import { resolveShortcut, type ShortcutContext, type ShortcutKey } from './shortcuts.ts'
import {
  bufferedSegments, fitHeight, formatTime, initialSampler, knownDuration, MAX_FRAME_SAMPLES, metadataText,
  playedPercent, resetRun, sampleFrame, samplerDone, type FrameSampler,
} from './state.ts'

await test('times format as m:ss, then h:mm:ss', () => {
  const cases: Array<[number, string]> = [[0, '0:00'], [9.9, '0:09'], [61, '1:01'], [3599, '59:59'], [3600, '1:00:00'], [36061, '10:01:01'], [-1, '0:00'], [NaN, '0:00'], [Infinity, '0:00']]
  for (const [n, want] of cases) assert.equal(formatTime(n), want, String(n))
})

await test('durations, progress and buffered islands', () => {
  assert.equal(knownDuration(NaN), 0)
  assert.equal(knownDuration(Infinity), 0)
  assert.equal(knownDuration(12.5), 12.5)
  assert.equal(playedPercent(5, 0), 0)
  assert.equal(playedPercent(5, 10), 50)
  assert.equal(playedPercent(11, 10), 100)
  assert.deepEqual(bufferedSegments([[0, 2], [5, 10]], 10), [{ left: 0, width: 20 }, { left: 50, width: 50 }])
  assert.deepEqual(bufferedSegments([[0, 2]], 0), [], 'no geometry without a duration')
  assert.equal(fitHeight(800, 100, 0, 50), 648)
  assert.equal(fitHeight(200, 150, 0, 50), 160, 'never below the minimum')
})

await test('metadata text lists dimensions, duration and only a measured rate', () => {
  assert.equal(metadataText({ video: true, width: 1920, height: 1080, duration: 75, fps: null }), ' · 1920 × 1080 · 1:15')
  assert.equal(metadataText({ video: true, width: 1920, height: 1080, duration: 75, fps: 29.97 }), ' · 1920 × 1080 · 1:15 · 30 fps')
  assert.equal(metadataText({ video: false, width: 0, height: 0, duration: 1, fps: null }), ' · 0:01')
  assert.equal(metadataText({ video: true, width: 0, height: 0, duration: 0, fps: null }), '')
})

const frames = (fps: number, count: number, jitter = 0) =>
  Array.from({ length: count }, (_, i) => ({ presentedFrames: i, mediaTime: i / fps + (i % 2 ? jitter : 0) }))

await test('a constant frame rate is measured from a bounded sample', () => {
  let s: FrameSampler = initialSampler()
  for (const f of frames(24, 7)) s = sampleFrame(s, f)
  assert.ok(s.fps !== null && Math.abs(s.fps - 24) < 0.01)
  assert.equal(samplerDone(s), true)
  assert.equal(sampleFrame(s, { presentedFrames: 99, mediaTime: 1 }), s, 'done samplers ignore frames')
})

await test('irregular frames report no rate, and sampling stops after its bound', () => {
  let s = initialSampler()
  for (const f of frames(30, MAX_FRAME_SAMPLES + 5, 0.004)) s = sampleFrame(s, f)
  assert.equal(s.fps, null)
  assert.equal(s.sampled, MAX_FRAME_SAMPLES)
  assert.equal(samplerDone(s), true)
  // A seek or pause forgets the run, not the count.
  assert.deepEqual(resetRun({ ...s, rates: [30] }), { ...s, last: null, rates: [] })
})

const key = (k: string, extra: Partial<ShortcutKey> = {}): ShortcutKey =>
  ({ key: k, repeat: false, ctrlKey: false, altKey: false, metaKey: false, isComposing: false, defaultPrevented: false, ...extra })
const ctx = (extra: Partial<ShortcutContext> = {}): ShortcutContext =>
  ({ video: true, helpOpen: false, panelOpen: false, inTextField: false, onActivatable: false, ...extra })

await test('shortcut keys map to player actions', () => {
  const cases: Array<[string, unknown]> = [
    [' ', { type: 'play' }], ['K', { type: 'play' }], ['j', { type: 'seekBy', seconds: -10 }], ['l', { type: 'seekBy', seconds: 10 }],
    ['ArrowLeft', { type: 'seekBy', seconds: -5 }], ['ArrowRight', { type: 'seekBy', seconds: 5 }],
    ['ArrowUp', { type: 'volumeBy', amount: 0.05 }], ['ArrowDown', { type: 'volumeBy', amount: -0.05 }],
    ['m', { type: 'mute' }], [',', { type: 'step', direction: -1 }], ['.', { type: 'step', direction: 1 }],
    ['f', { type: 'fullscreen' }], ['t', { type: 'theater' }], ['?', { type: 'toggleHelp' }],
    ['0', { type: 'seekFraction', fraction: 0 }], ['7', { type: 'seekFraction', fraction: 0.7 }],
  ]
  for (const [k, action] of cases) assert.deepEqual(resolveShortcut(key(k), ctx()), { kind: 'action', action }, k)
  for (const k of ['x', 'Enter', 'Tab', 'F5']) assert.deepEqual(resolveShortcut(key(k), ctx()), { kind: 'ignore' }, k)
  for (const k of [',', '.', 'f']) assert.deepEqual(resolveShortcut(key(k), ctx({ video: false })), { kind: 'ignore' }, `audio ${k}`)
})

await test('keys stay with the page where the player must not take them', () => {
  const ignore = { kind: 'ignore' }
  for (const modifier of ['ctrlKey', 'altKey', 'metaKey', 'isComposing', 'defaultPrevented'] as const) {
    assert.deepEqual(resolveShortcut(key('k', { [modifier]: true }), ctx()), ignore, modifier)
  }
  assert.deepEqual(resolveShortcut(key('k'), ctx({ inTextField: true })), ignore)
  assert.deepEqual(resolveShortcut(key('k'), ctx({ panelOpen: true })), ignore)
  assert.deepEqual(resolveShortcut(key(' '), ctx({ onActivatable: true })), ignore, 'Space activates a focused button')
  assert.deepEqual(resolveShortcut(key('Enter'), ctx({ onActivatable: true })), ignore)
  assert.deepEqual(resolveShortcut(key('k'), ctx({ onActivatable: true })), { kind: 'action', action: { type: 'play' } })
  assert.deepEqual(resolveShortcut(key('k', { repeat: true }), ctx()), { kind: 'swallow' })
  assert.deepEqual(resolveShortcut(key('j', { repeat: true }), ctx()), { kind: 'action', action: { type: 'seekBy', seconds: -10 } }, 'seeking repeats')
  assert.deepEqual(resolveShortcut(key('Escape'), ctx({ helpOpen: true })), { kind: 'action', action: { type: 'closeHelp' } })
  assert.deepEqual(resolveShortcut(key('?'), ctx({ helpOpen: true })), { kind: 'action', action: { type: 'closeHelp' } })
  assert.deepEqual(resolveShortcut(key('k'), ctx({ helpOpen: true })), ignore, 'the dialog keeps other keys')
})
