import { expect } from '@playwright/test'
import { readFileSync } from 'node:fs'
import { env } from './env'
import { loadSecrets, scanFor } from './secrets'

/** Credential shapes that must never reach the server's log, whoever's they are. */
const leakPatterns: Array<{ label: string; pattern: RegExp }> = [
  { label: 'a full API token (rdp_ + secret)', pattern: /rdp_[a-z0-9]{40,}/ },
  { label: 'an end-to-end key fragment (#k=...)', pattern: /#k=[A-Za-z0-9_-]{20,}/ },
  { label: 'a key query or form value', pattern: /[?&](?:k|key|password|token)=[A-Za-z0-9_%-]{8,}/ },
  { label: 'an Authorization header', pattern: /authorization[:=]\s*bearer\s+\S+/i },
  { label: 'a session cookie value', pattern: /__Host-redrop_[a-z]+=[A-Za-z0-9]{20,}/ },
  { label: 'an invite or reset token in a path', pattern: /\/(?:invite|reset)\/[A-Za-z0-9_-]{16,}/ },
]

/**
 * The server's log and data directory hold none of the secrets the specs
 * registered (passwords, API tokens, invite links, end-to-end keys and
 * plaintext), and the log has no credential-shaped strings at all. The setup
 * link is excluded: the server prints it once on purpose, for the operator.
 */
export function expectNoLeaks(): void {
  const secrets = loadSecrets()
  expect(secrets.length, 'the specs registered secrets to scan for').toBeGreaterThan(5)
  expect(scanFor(secrets, [env.dataDir, env.serverLog])).toEqual([])

  const log = readFileSync(env.serverLog, 'utf8')
  expect(log.length, 'a non-empty server log').toBeGreaterThan(1000)
  const found: string[] = []
  for (const line of log.split('\n')) {
    if (line.includes('/setup/')) continue
    for (const { label, pattern } of leakPatterns) if (pattern.test(line)) found.push(`${label}: ${line.slice(0, 200)}`)
  }
  expect(found).toEqual([])
}
