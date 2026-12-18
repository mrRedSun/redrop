// Entry for the intake helper on an artifact's origin
// (templates/e2e-intake.html), built as one self-contained classic script and
// served at /__redrop/e2e-intake.js.
import { startHelper, type HelperWindow } from '../security-core/helper.ts'
import { createKeyStore } from '../security-core/key-store.ts'

startHelper(
  window as unknown as HelperWindow,
  { page: document.getElementById('rd-e2e-intake'), message: document.getElementById('rd-e2e-intake-msg') },
  createKeyStore(() => window.indexedDB),
  Date.now,
)
