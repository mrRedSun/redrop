// Entry for the unit runner (scripts/run.mjs): the security-core suites.
// They replace the legacy VM tests of internal/content/static/e2e*.js and the
// encrypted part of viewer.js, with the same scenarios against the modules.
import '../packages/security-core/src/crypto.test'
import '../packages/security-core/src/worker.test'
import '../packages/security-core/src/viewer.test'
import '../packages/security-core/src/intake.test'
import '../packages/security-core/src/browser.test'
import './security-boundary.test'
