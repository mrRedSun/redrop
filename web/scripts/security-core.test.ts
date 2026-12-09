// Entry for the unit runner (scripts/run.mjs): the security-core suites.
// They replace the legacy VM tests of internal/content/static/e2e*.js and the
// encrypted part of viewer.js, with the same scenarios against the modules.
import '../share/security-core/crypto.test'
import '../share/security-core/worker.test'
import '../share/security-core/viewer.test'
import '../share/security-core/intake.test'
import '../share/security-core/browser.test'
import './security-boundary.test'
