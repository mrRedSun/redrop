// Fetching the demo's guide files, which sit next to the page as they will
// in a published guide artifact.
import { DIFF_FILE, GUIDE_FILE } from '../contract/guide.ts'
import type { GuideProblem } from '../guide/decode.ts'

export type GuideFiles =
  | { readonly ok: true; readonly guide: string; readonly diff: string }
  | { readonly ok: false; readonly problems: readonly GuideProblem[] }

async function fetchText(name: typeof GUIDE_FILE | typeof DIFF_FILE, base: URL): Promise<string | GuideProblem> {
  try {
    const response = await fetch(new URL(name, base), { credentials: 'same-origin', cache: 'no-cache' })
    if (!response.ok) return { file: name, at: '', message: `Could not load it (HTTP ${response.status})` }
    return await response.text()
  } catch {
    return { file: name, at: '', message: 'Could not load it (network error)' }
  }
}

export async function loadGuideFiles(base: URL): Promise<GuideFiles> {
  const [guide, diff] = await Promise.all([fetchText(GUIDE_FILE, base), fetchText(DIFF_FILE, base)])
  const problems = [guide, diff].filter((item): item is GuideProblem => typeof item !== 'string')
  if (typeof guide !== 'string' || typeof diff !== 'string') return { ok: false, problems }
  return { ok: true, guide, diff }
}
