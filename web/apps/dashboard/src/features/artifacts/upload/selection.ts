import { secretEntryName, skipPath } from './skip-rules'

/**
 * What the user picked, turned into what `redrop share PATH` would publish
 * (DESIGN.md "Uploads", "Directory uploads"). Pure: the DOM side (pick.ts)
 * only lists files and their relative paths.
 */

/** A picked file and its slash path relative to the pick: a folder's own name comes first ("site/css/a.css"). */
export interface PickedFile {
  readonly path: string
  readonly file: File
}

export interface Picked {
  /** Top-level names the user picked or dropped: one folder name, or the files' names. */
  readonly roots: ReadonlyArray<string>
  readonly files: ReadonlyArray<PickedFile>
  /** Directories left out while listing a dropped folder, so their files were never read. */
  readonly skippedDirs: ReadonlyArray<string>
}

/** A bundle file: its path inside the archive and its bytes. */
export interface BundleFile {
  readonly path: string
  readonly file: Blob
}

interface Common {
  /** The name the server gets: the file's name, or the folder's (its title when there is no page title). */
  readonly filename: string
  /** Bytes the content takes once published (a bundle's unpacked size), for the quota check. */
  readonly size: number
  readonly warnings: ReadonlyArray<string>
}

export type Plan =
  | (Common & { readonly kind: 'html' | 'file'; readonly file: File })
  | (Common & {
      readonly kind: 'bundle'
      readonly files: ReadonlyArray<BundleFile>
      /** File entries the skip rule excluded (not counting files inside skipped folders), as the CLI counts them. */
      readonly skipped: number
      /**
       * True when the root has index.html, which the server serves by itself.
       * Otherwise `pages` lists the HTML files the user may pick as the start page; none means a file listing.
       */
      readonly hasIndex: boolean
      readonly pages: ReadonlyArray<string>
    })

export type PlanResult = { readonly ok: true; readonly plan: Plan } | { readonly ok: false; readonly error: string }

const fail = (error: string): PlanResult => ({ ok: false, error })

/** The CLI's DetectKind for a single file: html for .html/.htm, file otherwise. */
export const kindOf = (name: string): 'html' | 'file' => (/\.html?$/i.test(name) ? 'html' : 'file')

const secretWarning = (path: string) =>
  `${path}: name excluded by the secret rule. Publish it with the CLI's --include-secrets if you mean to.`

/** Name of a picked root folder, when everything picked is inside that one folder. */
function rootFolder(p: Picked): string | undefined {
  if (p.roots.length !== 1) return undefined
  const prefix = p.roots[0] + '/'
  return p.files.length > 0 && p.files.every((f) => f.path.startsWith(prefix)) ? p.roots[0] : undefined
}

export function plan(picked: Picked): PlanResult {
  const folder = rootFolder(picked)
  if (!folder && picked.files.length === 1 && !picked.files[0].path.includes('/')) {
    const { file } = picked.files[0]
    // An explicitly chosen file always publishes as is, with a warning if its name looks secret.
    const warnings = secretEntryName(file.name, false) ? [`${file.name} matches a conventional secret name; it will be published as you chose.`] : []
    return { ok: true, plan: { kind: kindOf(file.name), file, filename: file.name, size: file.size, warnings } }
  }
  if (folder && secretEntryName(folder, true)) {
    return fail(`${folder} is a secret folder. Publish it with the CLI's --include-secrets if you mean to.`)
  }

  const strip = folder ? folder.length + 1 : 0
  const warnings: string[] = picked.skippedDirs.map((d) => d.slice(strip)).filter((d) => secretEntryName(d, true)).map(secretWarning)
  const files: BundleFile[] = []
  const seen = new Set<string>()
  let skipped = 0
  for (const f of picked.files) {
    const path = f.path.slice(strip)
    if (!path || path.split('/').some((part) => part === '' || part === '.' || part === '..')) return fail(`${f.path} is not a valid path inside a folder.`)
    const d = skipPath(path)
    if (d.skip) {
      if (d.counted) skipped++
      if (d.secret && !warnings.includes(secretWarning(d.at))) warnings.push(secretWarning(d.at))
      continue
    }
    if (seen.has(path)) return fail(`${path} was picked twice. Pick one folder, or files with different names.`)
    seen.add(path)
    files.push({ path, file: f.file })
  }
  if (files.length === 0) return fail('There are no files to publish: the folder is empty, or every file in it is skipped.')
  files.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))

  const hasIndex = seen.has('index.html')
  return {
    ok: true,
    plan: {
      kind: 'bundle',
      files,
      filename: folder ?? 'files',
      size: files.reduce((n, f) => n + f.file.size, 0),
      warnings,
      skipped,
      hasIndex,
      pages: hasIndex ? [] : files.map((f) => f.path).filter((p) => /\.html?$/i.test(p)),
    },
  }
}
