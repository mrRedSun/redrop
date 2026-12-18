// Entry for the unit runner (scripts/run.mjs): the security-core suites.
// They replace the legacy VM tests of internal/content/static/e2e*.js and the
// encrypted part of viewer.js, with the same scenarios against the modules.
import '../packages/share-core/src/security-core/crypto.test'
import '../packages/share-core/src/security-core/worker.test'
import '../packages/share-core/src/security-core/viewer.test'
import '../packages/share-core/src/security-core/intake.test'
import '../packages/share-core/src/security-core/browser.test'
import './security-boundary.test'
