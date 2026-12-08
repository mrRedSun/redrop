// showVersion makes the panel describe a version that became current while
// the page was open (live reload). It writes only redrop's panel, as text.
import type { LiveVersion } from '../transport/live.ts'
import { absoluteTime } from './times.ts'

export function showVersion(doc: Document, v: LiveVersion): void {
  showVersionLine(doc, v)
  const size = doc.getElementById('rd-size')
  if (size) size.textContent = `${v.size} in ${v.files} file${v.files === 1 ? '' : 's'}`
  // Comments are filed against the version on screen.
  const form = doc.getElementById('rd-fb')
  if (form) {
    form.setAttribute('data-version', String(v.version))
    form.setAttribute('data-current', String(v.version))
  }
  markCurrentRevision(doc, v)
}

function showVersionLine(doc: Document, v: LiveVersion): void {
  const line = doc.getElementById('rd-shown')
  if (!line) return
  const relative = doc.createElement('span')
  relative.setAttribute('data-rel', v.published)
  const absolute = doc.createElement('small')
  absolute.setAttribute('data-abs', v.published)
  absolute.textContent = absoluteTime(new Date(v.published))
  line.textContent = `Version ${v.version}, published `
  line.append(relative, absolute)
}

// markCurrentRevision moves the "current" tag and aria-current to v's row,
// adding the row when the version is new.
function markCurrentRevision(doc: Document, v: LiveVersion): void {
  const list = doc.querySelector('.rd-revs')
  if (!list) return
  let current: Element | null = null
  for (const row of list.querySelectorAll(':scope > li')) {
    row.removeAttribute('aria-current')
    for (const tag of row.querySelectorAll('.rd-tag')) tag.remove()
    if (row.getAttribute('data-rev') === String(v.version)) current = row
  }
  if (!current) {
    current = doc.createElement('li')
    current.setAttribute('data-rev', String(v.version))
    const when = doc.createElement('span')
    when.setAttribute('data-rel', v.published)
    current.append(`Version ${v.version}`, ' · ', when)
    list.prepend(current)
  }
  const tag = doc.createElement('span')
  tag.className = 'rd-tag'
  tag.textContent = 'current'
  // After the row's label, before its time: "Version 3 current · …".
  const label = current.firstChild
  current.insertBefore(tag, label ? label.nextSibling : null)
  current.insertBefore(doc.createTextNode(' '), tag)
  current.setAttribute('aria-current', 'page')
}
