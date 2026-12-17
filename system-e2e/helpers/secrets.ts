import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { env } from './env'

/**
 * Values the system must never write to its log or its data directory:
 * passwords, API tokens, one-time link tokens, end-to-end keys and plaintext.
 * Specs register what they use; the last spec scans for every one of them.
 * The list lives in /state so it survives the server restart.
 */
const file = () => `${env.stateDir}/secrets.json`

interface Tracked {
  label: string
  value: string
}

export function trackSecret(label: string, value: string): string {
  if (value.length < 12) throw new Error(`${label}: too short to scan for without false positives`)
  const list = loadSecrets()
  if (!list.some((s) => s.value === value)) {
    list.push({ label, value })
    writeFileSync(file(), `${JSON.stringify(list, null, 2)}\n`, { mode: 0o600 })
  }
  return value
}

export function loadSecrets(): Tracked[] {
  return existsSync(file()) ? (JSON.parse(readFileSync(file(), 'utf8')) as Tracked[]) : []
}

/** Every regular file under dir, depth first. Unreadable entries are an error: a scan must see everything. */
export function* walk(dir: string): Generator<string> {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name)
    const st = statSync(path)
    if (st.isDirectory()) yield* walk(path)
    else if (st.isFile()) yield path
  }
}

/** The files under dir (and the extra files) whose bytes contain any needle; returns "path: label". */
export function scanFor(needles: Array<{ label: string; value: string }>, roots: string[]): string[] {
  const hits: string[] = []
  const buffers = needles.map((n) => ({ ...n, bytes: Buffer.from(n.value) }))
  const files = roots.flatMap((r) => (statSync(r).isDirectory() ? [...walk(r)] : [r]))
  for (const path of files) {
    const data = readFileSync(path)
    for (const n of buffers) if (data.includes(n.bytes)) hits.push(`${path}: ${n.label}`)
  }
  return hits
}
