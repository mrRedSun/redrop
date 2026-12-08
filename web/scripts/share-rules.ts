// Pure rules over a share build manifest and its file text, shared by the
// build check and its unit tests. Nothing here reads the build.

export interface AssetRecord {
  type: 'script' | 'style' | 'worker'
  imports: string[]
  dynamicImports: string[]
  css: string[]
  workers: string[]
}

export interface Manifest {
  assets: Record<string, AssetRecord>
}

// Text no share stylesheet may contain: a remote or protocol-relative
// reference (in url(), image-set() or anywhere else), an import, or a map.
export const FORBIDDEN_STYLE = /https?:|\/\/|@import|sourceMappingURL/i

// Module syntax a classic script cannot run: an import or export statement,
// a dynamic import or import.meta.
export const CLASSIC_FORBIDDEN = /(^|[;}\s])(import|export)\b|\bimport\s*\(|import\.meta/

// closure is the set of manifest files an entry chunk loads: its static
// imports and stylesheets, and with lazy its dynamic imports too. Go derives
// each page's tags and CSP from the same walk.
export function closure(manifest: Manifest, entry: string, lazy: boolean): Set<string> {
  const seen = new Set<string>()
  const visit = (file: string) => {
    if (seen.has(file)) return
    seen.add(file)
    const r = manifest.assets[file]!
    for (const dep of [...r.imports, ...r.css, ...(lazy ? r.dynamicImports : [])]) visit(dep)
  }
  visit(entry)
  return seen
}

// workerClosure is the set of chunks a dedicated worker loads under its own
// response policy: its static imports, and with lazy its dynamic imports.
export function workerClosure(manifest: Manifest, worker: string, lazy: boolean): Set<string> {
  const seen = new Set<string>()
  const visit = (file: string) => {
    if (seen.has(file)) return
    seen.add(file)
    const r = manifest.assets[file]!
    for (const dep of [...r.imports, ...(lazy ? r.dynamicImports : [])]) visit(dep)
  }
  visit(worker)
  return seen
}

export const stylesOf = (manifest: Manifest, files: Iterable<string>): string[] =>
  [...files].filter(f => manifest.assets[f]?.type === 'style').sort()

// lazyStyles lists the stylesheets an entry reaches only through a dynamic
// import. Vite's preload helper would inject each one at run time as a
// <link>, copying the nonce of any meta[property=csp-nonce]; Go renders
// every stylesheet tag itself, so the build must have none.
export function lazyStyles(manifest: Manifest, entry: string): string[] {
  const eager = new Set(stylesOf(manifest, closure(manifest, entry, false)))
  return stylesOf(manifest, closure(manifest, entry, true)).filter(file => !eager.has(file))
}
