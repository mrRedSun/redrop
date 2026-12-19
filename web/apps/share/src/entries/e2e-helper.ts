// Entry for the intake helper on an artifact's origin
// (templates/e2e-intake.html), built as one self-contained classic script and
// served at /__redrop/e2e-intake.js.
import { startHelper, type HelperWindow } from '@redrop/security-core/helper'
import { createKeyStore } from '@redrop/security-core/key-store'

startHelper(
  window as unknown as HelperWindow,
  { page: document.getElementById('rd-e2e-intake'), message: document.getElementById('rd-e2e-intake-msg') },
  createKeyStore(() => window.indexedDB),
  Date.now,
)
