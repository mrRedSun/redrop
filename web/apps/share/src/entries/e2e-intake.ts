// Entry for the app origin's key intake page (templates/intake.html), built
// as one self-contained classic script and served at /e2e/intake.js. It runs
// at once, before anything asynchronous, so the key leaves the address bar
// first.
import { startIntake, type IntakeWindow } from '@redrop/security-core/intake'

startIntake(window as unknown as IntakeWindow, {
  page: document.getElementById('rd-intake'),
  message: document.getElementById('rd-intake-msg'),
  button: document.getElementById('rd-intake-open') as HTMLButtonElement | null,
  note: document.getElementById('rd-intake-note'),
  actions: document.getElementById('rd-intake-actions'),
})
