import { mkdirSync } from 'node:fs'

function required(name: string): string {
  const v = process.env[name]
  if (!v) throw new Error(`${name} is not set; run the suite through system-e2e/run.sh --profile proxy`)
  return v
}

/** Where the suite finds the system under test; all of it comes from compose.proxy.yaml. */
export const env = {
  appUrl: required('E2E_APP_URL').replace(/\/$/, ''),
  /** The content apex, e.g. usercontent.test. */
  contentHost: required('E2E_CONTENT_HOST'),
  mailpitUrl: required('E2E_MAILPIT_URL').replace(/\/$/, ''),
  oidcUrl: required('E2E_OIDC_URL').replace(/\/$/, ''),
  releasesUrl: required('E2E_RELEASES_URL').replace(/\/$/, ''),
  cli: required('REDROP_CLI'),
  dataDir: required('E2E_DATA_DIR'),
  serverLog: required('E2E_SERVER_LOG'),
  stateDir: required('E2E_STATE_DIR'),
  home: required('HOME'),
  /** The server's one-time setup token (first run only). */
  setupToken: process.env.SETUP_TOKEN ?? '',
}

export const appOrigin = new URL(env.appUrl).origin
export const apexUrl = `https://${env.contentHost}`

/** The link origin of an artifact, <slug>.usercontent.test. */
export function artifactOrigin(slug: string): string {
  return `https://${slug}.${env.contentHost}`
}

/** Per-run scratch space under the runner's tmpfs. */
export const scratchRoot = `${env.home}/e2e`
mkdirSync(scratchRoot, { recursive: true })
