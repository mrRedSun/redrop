import assert from 'node:assert/strict'
import { test } from 'node:test'
import { fromProblem } from './errors'

await test('problem status maps to the expected tagged error', () => {
  const tags = { 400: 'Invalid', 401: 'Unauthorized', 403: 'Forbidden', 404: 'NotFound', 409: 'Conflict', 410: 'Gone', 413: 'TooLarge', 429: 'RateLimited', 500: 'ServerError' }
  for (const [status, tag] of Object.entries(tags)) assert.equal(fromProblem(Number(status), 'code', 'detail')._tag, tag)
})
