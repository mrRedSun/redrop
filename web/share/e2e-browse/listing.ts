// Folders of a decrypted manifest (DESIGN.md "Encrypted code browser"). The
// server answers plaintext listings; for an encrypted version the page
// derives them from the authenticated manifest with the same rules: a
// folder's immediate children, folders first, then names in bytewise
// (UTF-8) order, at most PREVIEW_LIMITS.directoryEntries per page, and one
// README chosen as "Code browser" describes.
import type { FileTypeIcon } from '../../shared/ui/icons.ts'
import { PREVIEW_LIMITS } from '../preview/policy.gen.ts'

// Encrypted names never reach Go's file-type table. Keep the encrypted
// browser's decorative classification local, using the generated icon names.
export function iconFor(entry: { readonly name: string; readonly dir: boolean }): FileTypeIcon {
  if (entry.dir) return 'folder'
  if (/\.(md|markdown|txt|log)$/i.test(entry.name)) return 'document'
  if (/\.(png|jpe?g|gif|webp|avif|svg|ico)$/i.test(entry.name)) return 'image'
  return 'file'
}
import type { SnapshotFile } from '../security-core/snapshot.ts'

export interface FolderEntry {
  readonly name: string
  /** The entry's path: a folder's ends in "/". */
  readonly path: string
  readonly dir: boolean
  /** Plaintext bytes; 0 for a folder. */
  readonly size: number
  /** The content type the CLI recorded; "" for a folder. */
  readonly type: string
}

export interface FolderPage {
  readonly entries: readonly FolderEntry[]
  /** The cursor of the next page, or null on the last one. */
  readonly next: number | null
}

const utf8 = new TextEncoder()

function bytewise(a: string, b: string): number {
  const x = utf8.encode(a)
  const y = utf8.encode(b)
  for (let i = 0; i < Math.min(x.length, y.length); i++) {
    if (x[i] !== y[i]) return x[i]! - y[i]!
  }
  return x.length - y.length
}

/** The children of folder dir ("" or ending in "/"), or null when the folder holds no file. */
export function folderEntries(files: readonly SnapshotFile[], dir: string): FolderEntry[] | null {
  const children = new Map<string, FolderEntry>()
  for (const file of files) {
    if (!file.path.startsWith(dir)) continue
    const rest = file.path.slice(dir.length)
    const slash = rest.indexOf('/')
    if (slash < 0) {
      children.set(rest, { name: rest, path: file.path, dir: false, size: file.size, type: file.type })
    } else {
      const name = rest.slice(0, slash)
      if (!children.has(name + '/')) children.set(name + '/', { name, path: dir + name + '/', dir: true, size: 0, type: '' })
    }
  }
  if (children.size === 0 && dir !== '') return null
  return [...children.values()].sort((a, b) => Number(b.dir) - Number(a.dir) || bytewise(a.name, b.name))
}

/** One page of a folder's entries from cursor on, or null for a cursor past the end. */
export function folderPage(entries: readonly FolderEntry[], cursor: number): FolderPage | null {
  if (cursor > 0 && cursor >= entries.length) return null
  const end = cursor + PREVIEW_LIMITS.directoryEntries
  return { entries: entries.slice(cursor, end), next: end < entries.length ? end : null }
}

/**
 * The README shown below folder dir: README.md, else the bytewise-first
 * name equal to "readme.md" ignoring ASCII case, else README.txt.
 */
export function readmeOf(files: readonly SnapshotFile[], dir: string): SnapshotFile | null {
  const here = files.filter(f => f.path.startsWith(dir) && !f.path.slice(dir.length).includes('/'))
  const named = (name: string) => here.find(f => f.path === dir + name)
  const folded = here
    .filter(f => f.path.slice(dir.length).replace(/[A-Z]/g, c => c.toLowerCase()) === 'readme.md')
    .sort((a, b) => bytewise(a.path, b.path))[0]
  return named('README.md') ?? folded ?? named('README.txt') ?? null
}
