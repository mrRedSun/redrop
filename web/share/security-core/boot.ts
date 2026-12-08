// The encrypted viewer's first module. entries/encrypted.ts imports it before
// any of its own modules, so ES module evaluation order installs the guard
// synchronously, before the entry's other code runs. Shared chunks the entry
// imports (the panel's) evaluate earlier, but they only define functions and
// redrop's own code. What matters is that the frame has no src yet, so no
// artifact code can run before the guard exists. Never import this module
// lazily, and never put an asynchronous step before installGuard.
import { installGuard, type Guard, type GuardWindow } from './guard.ts'

export const guard: Guard | null = installGuard(window as unknown as GuardWindow)
