// redrop's own small pages that the decrypting worker answers the frame
// with: never artifact bytes. Each has a policy that runs no script; its
// inline stylesheet takes the design tokens from page-tokens.gen.ts.
import { PAGE_TOKENS as T } from './page-tokens.gen.ts'

const PAGE_HEAD = '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">'

const ESCAPES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }

export function escapeHTML(s: string): string {
  return s.replace(/[&<>"']/g, c => ESCAPES[c]!)
}

function htmlHeaders(policy: string): HeadersInit {
  return {
    'Content-Type': 'text/html; charset=utf-8',
    'Content-Security-Policy': policy,
    'Cache-Control': 'no-store',
    'Referrer-Policy': 'no-referrer',
    'X-Content-Type-Options': 'nosniff',
  }
}

const PROBLEM_STYLE = `
body {
  max-width: 32rem;
  margin: 15vh auto;
  padding: 0 ${T.space4}px;
  font: ${T.textPage}px/${T.lineBody} ${T.fontSans};
  color: ${T.light.foreground};
  background: ${T.light.background};
}
@media (prefers-color-scheme: dark) {
  body {
    color: ${T.dark.foreground};
    background: ${T.dark.background};
  }
}
`

const IMAGE_STYLE = `
html,
body {
  height: 100%;
  margin: 0;
}
body {
  display: grid;
  place-items: center;
  background: ${T.light.canvas};
}
@media (prefers-color-scheme: dark) {
  body {
    background: ${T.dark.canvas};
  }
}
img {
  max-width: 100%;
  max-height: 100vh;
}
`

// problemPage explains a failure inside the frame.
export function problemPage(status: number, message: string): Response {
  const body = PAGE_HEAD + '<title>redrop</title><style>' + PROBLEM_STYLE + '</style><p>' + escapeHTML(message) + '</p>'
  return new Response(body, {
    status,
    headers: htmlHeaders("default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'self'"),
  })
}

// imagePage shows a file artifact that is an image as the plain file page
// does: in an <img>, where an SVG's scripts don't run (review 33 m-A). The
// <img> request (destination "image") gets the file itself.
export function imagePage(path: string, url: URL): Response {
  const name = escapeHTML(path.slice(path.lastIndexOf('/') + 1))
  const body = PAGE_HEAD + '<title>' + name + '</title><style>' + IMAGE_STYLE + '</style>' +
    '<img src="' + escapeHTML(url.pathname) + '" alt="' + name + '">'
  return new Response(body, {
    status: 200,
    headers: htmlHeaders("default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; frame-ancestors 'self'"),
  })
}
