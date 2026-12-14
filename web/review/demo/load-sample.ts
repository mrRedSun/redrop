// Fetching the demo's guide files, which sit next to the page as they will
// in a published guide artifact.
import { DIFF_FILE, GUIDE_FILE } from '../contract/guide.ts'
import type { GuideProblem } from '../guide/decode.ts'

export type GuideFiles =
  | { readonly ok: true; readonly guide: Uint8Array; readonly diff: Uint8Array }
  | { readonly ok: false; readonly problems: readonly GuideProblem[] }

async function fetchBytes(name: typeof GUIDE_FILE | typeof DIFF_FILE, base: URL): Promise<Uint8Array | GuideProblem> {
  try {
    const response = await fetch(new URL(name, base), { credentials: 'same-origin', cache: 'no-cache' })
    if (!response.ok) return { file: name, at: '', message: `Could not load it (HTTP ${response.status})` }
    return new Uint8Array(await response.arrayBuffer())
  } catch {
    return { file: name, at: '', message: 'Could not load it (network error)' }
  }
}

export async function loadGuideFiles(base: URL): Promise<GuideFiles> {
  const [guide, diff] = await Promise.all([fetchBytes(GUIDE_FILE, base), fetchBytes(DIFF_FILE, base)])
  const problems = [guide, diff].filter((item): item is GuideProblem => !(item instanceof Uint8Array))
  if (!(guide instanceof Uint8Array) || !(diff instanceof Uint8Array)) return { ok: false, problems }
  return { ok: true, guide, diff }
}
