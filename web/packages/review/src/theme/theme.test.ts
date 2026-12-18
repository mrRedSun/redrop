import assert from 'node:assert/strict'
import { test } from 'node:test'
import { applyTheme, readPreference, resolveTheme, toggledPreference, writePreference } from './theme.ts'

await test('the system preference applies until the reviewer picks a theme', () => {
  assert.equal(resolveTheme('system', true), 'dark')
  assert.equal(resolveTheme('system', false), 'light')
  assert.equal(resolveTheme('light', true), 'light')
  assert.equal(toggledPreference('dark'), 'light')
  const root = { dataset: {} as DOMStringMap }
  applyTheme(root, 'dark')
  assert.equal(root.dataset.theme, 'dark')
  applyTheme(root, 'system')
  assert.equal('theme' in root.dataset, false)
})

await test('the choice is remembered where storage works, and ignored where it throws', () => {
  const data = new Map<string, string>()
  const storage = { getItem: (key: string) => data.get(key) ?? null, setItem: (key: string, value: string) => void data.set(key, value), removeItem: (key: string) => void data.delete(key) }
  writePreference(storage, 'dark')
  assert.equal(readPreference(storage), 'dark')
  writePreference(storage, 'system')
  assert.equal(readPreference(storage), 'system')
  data.set('redrop.review.theme', 'purple')
  assert.equal(readPreference(storage), 'system')
  const throwing = { getItem: () => { throw new Error('denied') }, setItem: () => { throw new Error('denied') }, removeItem: () => { throw new Error('denied') } }
  assert.equal(readPreference(throwing), 'system')
  assert.doesNotThrow(() => writePreference(throwing, 'light'))
  assert.equal(readPreference(null), 'system')
})
