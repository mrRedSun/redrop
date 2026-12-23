// Fetching a review's two members from its own origin, as the page's shell
// names them: version-pinned, If-Match on the ETags the page was rendered
// with (so the page never mixes rounds), same-origin credentials, no
// redirects and a byte cap each. The loader then decodes them as UTF-8 with
// errors fatal and checks the diff's digest (guide/decode.ts).
import { DIFF_FILE, GUIDE_FILE } from '../contract/guide.ts'
import { REVIEW_LIMITS } from '@redrop/design/review-limits'
import type { GuideFiles } from '../guide/files.ts'
import type { GuideProblem } from '../guide/decode.ts'
import type { ReviewShell } from './shell.ts'

export type Fetch = (input: string, init: RequestInit) => Promise<Response>

type Member = typeof GUIDE_FILE | typeof DIFF_FILE

/** Reads a body up to limit bytes, failing (not truncating) above it. */
export async function readCapped(response: Response, limit: number): Promise<Uint8Array | null> {
  if (Number(response.headers.get('Content-Length')) > limit) {
    await response.body?.cancel()
    return null
  }
  if (!response.body) return new Uint8Array(0)
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.byteLength
    if (size > limit) {
      await reader.cancel()
      return null
    }
    chunks.push(value)
  }
  const out = new Uint8Array(size)
  let at = 0
  for (const chunk of chunks) {
    out.set(chunk, at)
    at += chunk.byteLength
  }
  return out
}

function problem(file: Member, message: string): GuideProblem {
  return { file, at: '', message }
}

async function fetchMember(fetcher: Fetch, file: Member, url: string, etag: string, limit: number, signal: AbortSignal): Promise<Uint8Array | GuideProblem> {
  let response: Response
  try {
    response = await fetcher(url, {
      method: 'GET', credentials: 'same-origin', redirect: 'error', cache: 'no-store', signal,
      headers: { 'If-Match': etag },
    })
  } catch {
    return problem(file, 'Could not load it (network error). Reload the page to try again.')
  }
  if (response.status === 412) {
    await response.body?.cancel()
    return problem(file, 'It changed after this page was opened. Reload the page.')
  }
  if (response.status !== 200) {
    await response.body?.cancel()
    return problem(file, `Could not load it (HTTP ${response.status}). Reload the page to try again.`)
  }
  try {
    return (await readCapped(response, limit)) ?? problem(file, `It is larger than ${limit} bytes.`)
  } catch {
    return problem(file, 'Could not load it (network error). Reload the page to try again.')
  }
}

/** Loads both members the shell names. */
export async function fetchMembers(shell: ReviewShell, fetcher: Fetch, signal: AbortSignal): Promise<GuideFiles> {
  const [guide, diff] = await Promise.all([
    fetchMember(fetcher, GUIDE_FILE, shell.guideURL, shell.guideETag, REVIEW_LIMITS.guideBytes, signal),
    fetchMember(fetcher, DIFF_FILE, shell.diffURL, shell.diffETag, REVIEW_LIMITS.diffBytes, signal),
  ])
  if (guide instanceof Uint8Array && diff instanceof Uint8Array) return { ok: true, guide, diff }
  return { ok: false, problems: [guide, diff].filter((item): item is GuideProblem => !(item instanceof Uint8Array)) }
}
