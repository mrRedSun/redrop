// The dashboard's upload reader: a dedicated module worker that reads,
// packs and hashes the picked files (hash-protocol.ts), so the page's main
// thread only moves progress and chunks. Built as a same-origin script, which
// the dashboard CSP (default-src 'self') allows as a worker.
import { localHasher } from './hashing'
import { serveHasher, type HashScope } from './hash-protocol'

serveHasher(self as unknown as HashScope, localHasher())
