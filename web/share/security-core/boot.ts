// The encrypted viewer's first module. entries/encrypted.ts imports it
// first, and the build puts it and the guard in a chunk of their own that is
// the entry's first dependency (vite.share.config.ts, checked by
// check-security.mjs), so ES module evaluation installs the guard
// synchronously, before any other chunk, the panel's included, evaluates.
// The frame has no src yet, so no artifact code can run before the guard
// exists. Never import this module lazily, and never put an asynchronous
// step before installGuard.
import { installGuard, type Guard, type GuardWindow } from './guard.ts'

export const guard: Guard | null = installGuard(window as unknown as GuardWindow)
