// Shared Playwright setup for the browser gates: local-only contexts and CSP
// violation capture. Every context is fresh, so every page load is a cold
// load with an ephemeral profile. Launch options live in browser-launch.ts.

// localContext opens a context that can reach only the fixture server, so a
// test can never contact an external service or leak fixture content.
export async function localContext(browser, base, options = {}) {
  const context = await browser.newContext({ reducedMotion: 'reduce', ...options })
  await context.route('**/*', route => {
    const local = new URL(route.request().url()).origin === base
    return local ? route.continue() : route.abort('blockedbyclient')
  })
  context.setDefaultTimeout(10000)
  context.setDefaultNavigationTimeout(15000)
  return context
}

// watchCSP collects CSP violations a page reports to its console, including
// on pages without JavaScript. Capped: a failing page must fail small.
export function watchCSP(page) {
  const violations = []
  page.on('console', message => {
    const text = message.text()
    if (violations.length < 20 && /content.security.policy/i.test(text)) violations.push(text)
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

// fixtureContext opens a context that can reach only the fixture server of
// the Go browser gates: its loopback control host (also the app origin),
// the content apex localhost and its *.localhost artifact hosts, all on the
// control URL's port. It records CSP violation events from the start.
export async function fixtureContext(browser, control, options = {}) {
  const port = new URL(control).port
  const local = url => {
    const u = new URL(url)
    return u.port === port && (u.hostname === '127.0.0.1' || u.hostname === 'localhost' || u.hostname.endsWith('.localhost'))
  }
  const context = await browser.newContext({ reducedMotion: 'reduce', ...options })
  await context.route('**/*', route => (local(route.request().url()) ? route.continue() : route.abort('blockedbyclient')))
  await context.addInitScript(recordViolationEvents)
  context.setDefaultTimeout(10000)
  context.setDefaultNavigationTimeout(15000)
  return context
}

// directive returns one CSP directive's sources, or undefined if absent.
export function directive(csp, name) {
  for (const part of csp.split(';')) {
    const [directiveName, ...sources] = part.trim().split(/\s+/)
    if (directiveName === name) return sources
  }
  return undefined
}
