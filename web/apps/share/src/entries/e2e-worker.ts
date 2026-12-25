// Entry for the decrypting service worker, built as one self-contained
// classic script (scripts/build-security.ts) and served at the stable
// /__redrop/e2e-sw.js. Workers already registered in visitors' browsers
// update to it in place, so its URL, scope and messages never change.
import { installWorker, type WorkerScope } from '@redrop/security-core/worker'

installWorker(self as unknown as WorkerScope)
