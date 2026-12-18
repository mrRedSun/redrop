import { mkdirSync } from 'node:fs'

function required(name: string): string {
  const v = process.env[name]
  if (!v) throw new Error(`${name} is not set; run the suite through system-e2e/run.sh --profile proxy or upgrade`)
  return v
}

/**
 * Where the suite finds the system under test; all of it comes from the
 * profile's compose file (compose.proxy.yaml or compose.upgrade.yaml). The
 * mail, identity provider and releases services exist in the proxy profile
 * only, so they are read when a spec first uses them.
 */
export const env = {
  appUrl: required('E2E_APP_URL').replace(/\/$/, ''),
  /** The content apex with its port, if any, e.g. usercontent.test or usercontent.localhost:8080. */
  contentHost: required('E2E_CONTENT_HOST'),
  /** https behind Caddy; http on loopback, where *.localhost is a secure context anyway. */
  contentScheme: process.env.E2E_CONTENT_SCHEME ?? 'https',
  get mailpitUrl(): string {
    return required('E2E_MAILPIT_URL').replace(/\/$/, '')
  },
  get oidcUrl(): string {
    return required('E2E_OIDC_URL').replace(/\/$/, '')
  },
  get releasesUrl(): string {
    return required('E2E_RELEASES_URL').replace(/\/$/, '')
  },
  cli: required('REDROP_CLI'),
  dataDir: required('E2E_DATA_DIR'),
  serverLog: required('E2E_SERVER_LOG'),
  stateDir: required('E2E_STATE_DIR'),
  home: required('HOME'),
  /** The server's one-time setup token (first run only). */
  setupToken: process.env.SETUP_TOKEN ?? '',
}

export const appOrigin = new URL(env.appUrl).origin
export const apexUrl = `${env.contentScheme}://${env.contentHost}`

/** The link origin of an artifact, <slug>.usercontent.test. */
export function artifactOrigin(slug: string): string {
  return `${env.contentScheme}://${slug}.${env.contentHost}`
}

/** Whether url is on an artifact's own origin, <slug>.<content host>. */
export function isArtifactUrl(url: URL): boolean {
  return url.host.endsWith(`.${env.contentHost}`)
}

/** Per-run scratch space under the runner's tmpfs. */
export const scratchRoot = `${env.home}/e2e`
mkdirSync(scratchRoot, { recursive: true })
