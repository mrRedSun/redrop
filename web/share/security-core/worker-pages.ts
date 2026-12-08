// redrop's own small pages that the decrypting worker answers the frame
// with: never artifact bytes. Each has a policy that runs no script.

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

// problemPage explains a failure inside the frame.
export function problemPage(status: number, message: string): Response {
  const body = PAGE_HEAD +
    '<title>redrop</title><style>body{font:16px/1.5 system-ui,sans-serif;max-width:32rem;margin:15vh auto;padding:0 1rem;color:#333}' +
    '@media(prefers-color-scheme:dark){body{background:#111;color:#ddd}}</style><p>' + escapeHTML(message) + '</p>'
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
  const body = PAGE_HEAD +
    '<title>' + name + '</title><style>html,body{margin:0;height:100%}body{display:grid;place-items:center;background:#f4f4f5}' +
    '@media(prefers-color-scheme:dark){body{background:#18181b}}img{max-width:100%;max-height:100vh}</style>' +
    '<img src="' + escapeHTML(url.pathname) + '" alt="' + name + '">'
  return new Response(body, {
    status: 200,
    headers: htmlHeaders("default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; frame-ancestors 'self'"),
  })
}
