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
