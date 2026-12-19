// The review page's share build entry (internal/content/templates/
// review.html): it reads the shell's data attributes, fetches the two
// members from this origin, and mounts the page in #review over the HTTP
// transport. Without JavaScript, or when the shell does not decode, the
// server's fallback stays: the title and links to the two files. There is
// no Agent view, simulated failure, reset or reopen here; those are the
// demo's (demo/main.tsx).
import { moduleWorker } from '@redrop/render-workers/preview/worker-job'
import { abortableSleep, createHttpTransport, earlierRoundTransport } from './http/http-transport.ts'
import { fetchMembers } from './http/members.ts'
import { decodeShell } from './http/shell.ts'
import { mountReview } from './mount.tsx'
import '../styles/review.css'

const container = document.getElementById('review')
const shell = decodeShell(container)
if (container && shell) {
  const fetcher = window.fetch.bind(window)
  for (const fallback of document.querySelectorAll('[data-review-fallback]')) fallback.remove()
  container.hidden = false
  void mountReview({
    container,
    loadFiles: () => fetchMembers(shell, fetcher, new AbortController().signal),
    workers: { highlight: moduleWorker(shell.highlightWorker), markdown: moduleWorker(shell.markdownWorker) },
    connect: () => ({
      transport: shell.writable
        ? createHttpTransport({
            version: shell.version, statePath: shell.statePath, eventsPath: shell.eventsPath,
            fetch: fetcher, sleep: abortableSleep, random: Math.random,
          })
        : earlierRoundTransport(shell.version),
      demo: null,
    }),
    earlier: shell.writable ? null : { version: shell.version, current: shell.current },
  })
}
