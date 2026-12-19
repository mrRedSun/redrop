// Regenerates internal/mail/templates/*.html from web/emails/*.tsx with
// the react-email CLI (pinned in package.json). The exported files are
// committed: Go builds and tests never need Node. layout.tsx is a shared
// component imported by the others, not an email, so it is not exported.
import { execFileSync } from 'node:child_process'
import { readdir, readFile, writeFile, rm, mkdir } from 'node:fs/promises'
import path from 'node:path'

const web = path.dirname(new URL('.', import.meta.url).toString().replace('file://', ''))
const emails = path.resolve(web, 'apps/emails/src')
const out = path.resolve(web, '.email-gen')
const target = path.resolve(web, '../internal/mail/templates')

// Template names the Go package embeds (internal/mail/templates.go).
const wanted = new Set(['invite', 'alert', 'test'])

const entries = (await readdir(emails)).filter(
  (f) => f.endsWith('.tsx') && f !== 'layout.tsx',
)

console.log('Exporting emails:', entries.join(', '))
execFileSync('npx', ['email', 'export', '--dir', 'apps/emails/src', '--outDir', '.email-gen', '--pretty'], {
  cwd: web,
  stdio: 'inherit',
})

await mkdir(target, { recursive: true })
for (const f of entries) {
  const stem = f.replace(/\.tsx$/, '').toLowerCase()
  if (!wanted.has(stem)) continue
  let html = await readFile(path.join(out, `${stem}.html`), 'utf8')
  if (!html.endsWith('\n')) html += '\n'
  await writeFile(path.join(target, `${stem}.html`), html)
  console.log(`wrote internal/mail/templates/${stem}.html`)
}

// Remove a stale template whose source email disappeared.
for (const f of await readdir(target)) {
  const stem = f.replace(/\.html$/, '')
  if (wanted.has(stem) && !entries.some((e) => e.replace(/\.tsx$/, '').toLowerCase() === stem)) {
    await rm(path.join(target, f))
    console.log(`removed stale internal/mail/templates/${f}`)
  }
}
await rm(out, { recursive: true, force: true })
console.log('Done. Run `git diff -- internal/mail/templates` to review.')
