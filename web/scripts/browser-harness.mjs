// Shared setup for every browser harness: local-only contexts, CSP
// violation capture, key masking and the two ways a harness reports.
//
// - Gates (browser, viewer, pages and browse checks run by the Go tests)
//   assert and stop at the first failure: runGates.
// - Check lists (the end-to-end encryption runs) report every check and
//   exit with the run's status: reporter, with a run deadline.
//
// Every context is fresh, so every page load is a cold load with an
// ephemeral profile. Launch options live in browser-launch.ts. Every
// harness runs under plain Node, which strips the types of the .ts modules
// it imports.
import assert from 'node:assert/strict'

// sameOrigin allows only base's origin.
export const sameOrigin = base => url => new URL(url).origin === new URL(base).origin

// sameHosts allows the hosts (with ports) of the given URLs.
export function sameHosts(...urls) {
  const hosts = new Set(urls.map(u => new URL(u).host))
  return url => hosts.has(new URL(url).host)
}

// fixtureHosts allows the fixture server of the Go browser gates: its
// loopback control host (also the app origin), the content apex localhost
// and its *.localhost artifact hosts, all on the control URL's port.
export function fixtureHosts(control) {
  const port = new URL(control).port
  return url => {
    const u = new URL(url)
    return u.port === port && (u.hostname === '127.0.0.1' || u.hostname === 'localhost' || u.hostname.endsWith('.localhost'))
  }
}

// localContext opens a context that can reach only what allow accepts, so a
// harness can never contact an external service or leak fixture content.
// recordViolations records CSP violation events from the first script on.
export async function localContext(browser, allow, { recordViolations = false, ...options } = {}) {
  const context = await browser.newContext({ reducedMotion: 'reduce', ...options })
  await context.route('**/*', route => (allow(route.request().url()) ? route.continue() : route.abort('blockedbyclient')))
  if (recordViolations) await context.addInitScript(recordViolationEvents)
  context.setDefaultTimeout(10000)
  context.setDefaultNavigationTimeout(15000)
  return context
}

// watchCSP collects CSP violations a page reports to its console, including
// on pages without JavaScript. Capped: a failing page must fail small.
// Reports from the browser's own code are not the page's: Firefox fetches
// /favicon.ico for a page that links no icon, and logs the block from its
// FaviconLoader module (resource:) when the page's policy forbids images.
export function watchCSP(page, limit = 20) {
  const violations = []
  page.on('console', message => {
    const text = message.text()
    if (/^(resource|chrome):/.test(message.location().url)) return
    if (violations.length < limit && /content.security.policy/i.test(text)) violations.push(text)
  })
  return violations
}

// Records securitypolicyviolation events from page scripts' point of view.
// Run with addInitScript, before any page script.
export function recordViolationEvents() {
  window.cspViolations = []
  document.addEventListener('securitypolicyviolation', event => {
    if (window.cspViolations.length < 20) window.cspViolations.push(`${event.effectiveDirective} ${event.blockedURI}`)
  })
}

// noViolations asserts a page recorded no CSP violation, as an event or on
// its console (watchCSP).
export async function noViolations(page, violations, label) {
  assert.deepEqual(await page.evaluate(() => window.cspViolations ?? []), [], `${label} violation events`)
  assert.deepEqual(violations, [], `${label} console violations`)
}

// directive returns one CSP directive's sources, or undefined if absent.
export function directive(csp, name) {
  for (const part of csp.split(';')) {
    const [directiveName, ...sources] = part.trim().split(/\s+/)
    if (directiveName === name) return sources
  }
  return undefined
}

// runGates runs each gate in order on one browser and prints summary. The
// first failure is printed and fails the process; the browser always closes.
export async function runGates(browser, gates, summary) {
  try {
    for (const gate of gates) await gate(browser)
    console.log(summary)
  } catch (error) {
    console.error(error)
    process.exitCode = 1
  } finally {
    await browser.close()
  }
}

// keyHider masks keys in output, and damaged ones: any run of key
// characters that starts like a key.
export function keyHider(keys) {
  return s => keys().filter(Boolean).reduce(
    (text, key) => text.replaceAll(key, '<KEY>').replace(new RegExp(key.slice(0, 12) + '[A-Za-z0-9_-]*', 'g'), '<KEY>'),
    String(s),
  )
}

// reporter prints one ok/FAIL line per check, details masked by hide and
// cut to a bounded length, and keeps the run's status.
export function reporter(hide = String) {
  let failed = 0
  return {
    check(name, ok, detail = '') {
      if (!ok) failed++
      console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? ': ' + hide(detail).slice(0, 300) : ''}`)
    },
    // finish exits with the run's status.
    finish() {
      process.exit(failed ? 1 : 0)
    },
  }
}

// deadline fails the run once it takes longer than ms, after cleanup.
// Returns the cancel for a run that finished in time.
export function deadline(report, ms, cleanup = () => {}) {
  const timer = setTimeout(() => {
    report.check('the browser run finishes in time', false, `over ${ms / 60000} minutes`)
    cleanup()
    process.exit(1)
  }, ms)
  return () => clearTimeout(timer)
}
