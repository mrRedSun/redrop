import assert from 'node:assert/strict'
import { test } from 'node:test'
import { progressReporter, type UploadProgress } from './progress'

await test('progress: speed over the stage, throttled within a stage, stage changes and completion always pass', () => {
  let t = 0
  const seen: UploadProgress[] = []
  const report = progressReporter((p) => seen.push(p), () => t, 100)
  report('reading', 0, 1000)
  t = 50; report('reading', 100, 1000)
  t = 1000; report('reading', 500, 1000)
  t = 1010; report('reading', 1000, 1000)
  t = 1020; report('uploading', 0, 2000)
  t = 3020; report('uploading', 1000, 2000)
  assert.deepEqual(seen.map((p) => [p.stage, p.done]), [['reading', 0], ['reading', 500], ['reading', 1000], ['uploading', 0], ['uploading', 1000]])
  assert.equal(seen[1].bytesPerSecond, 500)
  assert.equal(seen[4].bytesPerSecond, 500)
})
