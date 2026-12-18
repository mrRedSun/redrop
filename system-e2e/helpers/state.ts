import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { env } from './env'

/**
 * State the specs share across files and across the server restart lives in
 * the runner's /state volume (see compose.proxy.yaml), one JSON file per key.
 */
export function writeState<T>(key: string, value: T): void {
  mkdirSync(env.stateDir, { recursive: true })
  writeFileSync(`${env.stateDir}/${key}.json`, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 })
}

export function readState<T>(key: string): T {
  return JSON.parse(readFileSync(`${env.stateDir}/${key}.json`, 'utf8')) as T
}

/** The admin the setup spec creates. */
export interface AdminState {
  username: string
  password: string
}

/** Cookies and local storage of the admin's signed-in browser session. */
export const adminStoragePath = `${env.stateDir}/admin-storage.json`

/** What the restart check compares after the server comes back (written by proxy-security.spec.ts). */
export interface PersistedState {
  artifactId: string
  artifactUrl: string
  artifactTitle: string
  artifactBody: string
  tokenId: string
  tokenName: string
  tokenSecret: string
  revokedArtifactId: string
  revokedArtifactUrl: string
  disabledUser: string
  disabledPassword: string
  /** The identity linked through the identity provider, and the account it belongs to. */
  ssoUser: string
  ssoPassword: string
}

/** The end-to-end encrypted artifact the features spec leaves behind. */
export interface E2eState {
  artifactId: string
  /** The full link, key included. */
  link: string
  /** The plaintext of its latest version. */
  plaintext: string
  version: number
}

/** An artifact the upgrade seed created, and the text that proves it renders. */
export interface SeededArtifact {
  id: string
  url: string
  marker: string
}

/**
 * What the upgrade profile's seed phase created on the previous release and
 * the verify phase checks on the candidate (upgrade-seed.spec.ts). Secrets
 * included, so it stays in /state; the secret-free summary goes to
 * E2E_UPGRADE_MANIFEST.
 */
export interface UpgradeState {
  fromVersion: string
  user: { username: string; password: string }
  token: { id: string; name: string; secret: string }
  /** Two versions: marker is the current one, firstMarker the first. */
  plain: SeededArtifact & { firstMarker: string }
  passwordGated: SeededArtifact & { password: string }
  /** url is the full link, key included. */
  encrypted: SeededArtifact
  review: { id: string; url: string }
  tunnel: { id: string; url: string }
  revoked: { id: string; url: string }
}
