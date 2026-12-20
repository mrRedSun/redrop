// Test support for artifact unit tests: wire fixtures.

export const commentWire = (over: Record<string, unknown> = {}) => ({
  id: 'c1', version: 1, page: '/report.html#totals', body: '<img src=x onerror=alert(1)>\nline two', name: '',
  quote: null, created_at: '2026-11-13T12:00:00Z', resolved_at: null, ...over,
})
