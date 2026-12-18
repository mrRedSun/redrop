/**
 * The CLI's folder-upload skip rule (`skipEntry` in internal/client/bundle.go,
 * DESIGN.md "Directory uploads"), for paths relative to the picked folder.
 * Editor, VCS and dependency entries are dropped silently and counted;
 * conventional secret files and folders are dropped with a warning. The web
 * has no `--include-secrets`: publish those with the CLI. Browsers hand over
 * no symlinks, so only the directory and file rules apply.
 */

export interface SkipDecision {
  readonly skip: boolean
  /** A file entry the rule excluded: counted in the "skipped N files" notice. */
  readonly counted: boolean
  /** Excluded by the secret rule: named in a warning. */
  readonly secret: boolean
}

const keep: SkipDecision = { skip: false, counted: false, secret: false }

const baseName = (path: string): string => path.slice(path.lastIndexOf('/') + 1)
const parentName = (path: string): string => baseName(path.slice(0, Math.max(0, path.lastIndexOf('/'))))

/** Directory names match exactly; file names case-insensitively. */
export function secretEntryName(path: string, isDir: boolean): boolean {
  const base = baseName(path)
  if (isDir) return base === '.ssh' || base === '.aws' || base === '.gnupg'
  const lower = base.toLowerCase()
  switch (lower) {
    case '.env.example': case '.env.sample': case '.env.template':
      return false
    case '.env': case '.netrc': case '.npmrc': case '.pypirc': case '.git-credentials': case '.pgpass':
    case 'id_rsa': case 'id_dsa': case 'id_ecdsa': case 'id_ed25519':
      return true
  }
  return lower.startsWith('.env.') || lower.endsWith('.key') || lower.endsWith('.p12') || lower.endsWith('.pfx') ||
    (parentName(path) === '.docker' && lower === 'config.json') ||
    (parentName(path) === '.kube' && lower === 'config')
}

/** Vim swap names for dot files: `.x.swp` down to `.x.swa`, plus `.swx`. */
function vimSwapName(lower: string): boolean {
  if (!lower.startsWith('.') || lower.length < '.x.swp'.length) return false
  const ext = lower.slice(-4)
  return ext.startsWith('.sw') && ((ext[3] >= 'a' && ext[3] <= 'p') || ext[3] === 'x')
}

/** The editor/VCS/dependency rule on one name. */
function skipEntryName(base: string, isDir: boolean): boolean {
  if (isDir) return ['.git', '.svn', '.hg', 'node_modules', '__pycache__', '.DS_Store'].includes(base)
  const lower = base.toLowerCase()
  return lower === '.ds_store' || lower === 'thumbs.db' ||
    base === '.git' ||
    lower.startsWith('.goutputstream-') ||
    lower.endsWith('___jb_tmp___') || lower.endsWith('___jb_old___') ||
    base.startsWith('.#') ||
    (base.startsWith('#') && base.endsWith('#') && base.length > 2) ||
    lower.endsWith('~') ||
    vimSwapName(lower)
}

/** The decision for one root-relative slash path, by its own type. */
export function skipEntry(path: string, isDir: boolean): SkipDecision {
  if (secretEntryName(path, isDir)) return { skip: true, counted: !isDir, secret: true }
  if (skipEntryName(baseName(path), isDir)) return { skip: true, counted: !isDir, secret: false }
  return keep
}

/**
 * The decision for a file path, checking every parent directory first, as a
 * walk that never enters a skipped directory would. Files inside a skipped
 * directory are not counted, matching the CLI.
 */
export function skipPath(path: string): SkipDecision & { readonly at: string } {
  const parts = path.split('/')
  for (let i = 1; i < parts.length; i++) {
    const dir = parts.slice(0, i).join('/')
    const d = skipEntry(dir, true)
    if (d.skip) return { ...d, counted: false, at: dir }
  }
  return { ...skipEntry(path, false), at: path }
}
