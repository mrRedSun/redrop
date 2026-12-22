import assert from 'node:assert/strict'
import { test } from 'node:test'
import * as atoms from './atoms'
import { reportFilterFromSearch } from './schemas'

await test('artifact and report atoms are keyed by structurally equal objects, never by joined strings', () => {
  assert.equal(atoms.artifacts({ status: 'all', q: 'a|b' }), atoms.artifacts({ status: 'all', q: 'a|b' }))
  assert.notEqual(atoms.artifacts({ status: 'all', q: 'a|b' }), atoms.artifacts({ status: 'all|a', q: 'b' }), 'a | in the query is just a character')
  const filter = reportFilterFromSearch(new URLSearchParams('status=resolved&page=2'))
  assert.equal(atoms.reports(filter), atoms.reports(reportFilterFromSearch(new URLSearchParams('page=2&status=resolved'))), 'each render decodes a new, equal filter')
  assert.notEqual(atoms.reports(filter), atoms.reports({ ...filter, page: 3 }))
})
