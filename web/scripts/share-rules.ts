// The share build manifest's schema and the pure rules over it and its file
// text, shared by the build (vite.share.config.ts), the build checks, the
// browser gates and their unit tests. Nothing here reads the build. Go
// validates the same schema at startup (internal/content/ui/manifest.go).

export type AssetType = 'script' | 'style' | 'worker' | 'font'

export interface AssetRecord {
  type: AssetType
  imports: string[]
  dynamicImports: string[]
  css: string[]
  workers: string[]
  /** A stylesheet's woff2 files: what its url()s name. */
  fonts: string[]
}

export interface Manifest {
  version: 3
  /** Entry names (design/share-contract.json "entries") to entry chunks. */
  entries: Record<string, string>
  /** Worker names (share-contract.json "workers") to worker chunks. */
  workers: Record<string, string>
  assets: Record<string, AssetRecord>
}

// Text no share stylesheet may contain: a remote or protocol-relative
// reference (in url(), image-set() or anywhere else), an import, or a map.
export const FORBIDDEN_STYLE = /https?:|\/\/|@import|sourceMappingURL/i

// fontsOf is the manifest files a built stylesheet's url()s name. The build
// emits fonts beside the stylesheet, so each url() is a bare woff2 filename;
// any other reference (another directory, a scheme, a query) throws.
export function fontsOf(file: string, css: string): string[] {
  const dir = file.slice(0, file.lastIndexOf('/') + 1)
  const fonts = new Set<string>()
  for (const [, ref] of css.matchAll(/url\(\s*["']?([^"')]*)["']?\s*\)/gi)) {
    const name = ref!.replace(/^\.\//, '')
    if (!/^[A-Za-z0-9_-]+\.woff2$/.test(name)) throw new Error(`${file}: url(${ref}) is not a font beside it`)
    fonts.add(dir + name)
  }
  return [...fonts].sort()
}

// Module syntax a classic script cannot run: an import or export statement,
// a dynamic import or import.meta.
export const CLASSIC_FORBIDDEN = /(^|[;}\s])(import|export)\b|\bimport\s*\(|import\.meta/

// walk is the set of manifest files reachable from start: static imports,
// stylesheets and their fonts when styles is set, and dynamic imports when
// lazy is.
function walk(manifest: Manifest, start: string, lazy: boolean, styles: boolean): Set<string> {
  const seen = new Set<string>()
  const visit = (file: string) => {
    if (seen.has(file)) return
    seen.add(file)
    const r = manifest.assets[file]!
    for (const dep of [...r.imports, ...(styles ? [...r.css, ...r.fonts] : []), ...(lazy ? r.dynamicImports : [])]) visit(dep)
  }
  visit(start)
  return seen
}

// closure is the set of manifest files an entry chunk loads: its static
// imports and stylesheets, and with lazy its dynamic imports too. Go derives
// each page's tags and CSP from the same walk.
export const closure = (manifest: Manifest, entry: string, lazy: boolean): Set<string> => walk(manifest, entry, lazy, true)

// workerClosure is the set of chunks a dedicated worker loads under its own
// response policy: its static imports, and with lazy its dynamic imports.
export const workerClosure = (manifest: Manifest, worker: string, lazy: boolean): Set<string> => walk(manifest, worker, lazy, false)

// lazyFiles is what an entry loads only through its dynamic imports.
export function lazyFiles(manifest: Manifest, entry: string): string[] {
  const eager = closure(manifest, entry, false)
  return [...closure(manifest, entry, true)].filter(file => !eager.has(file)).sort()
}

export const stylesOf = (manifest: Manifest, files: Iterable<string>): string[] =>
  [...files].filter(f => manifest.assets[f]?.type === 'style').sort()

// filesOf is the sorted files of one type in an entry's closure (lazy
// chunks included when lazy is set).
export const filesOf = (manifest: Manifest, entry: string, type: AssetType, lazy: boolean): string[] =>
  [...closure(manifest, entry, lazy)].filter(f => manifest.assets[f]!.type === type).sort()

// lazyStyles lists the stylesheets an entry reaches only through a dynamic
// import. Vite's preload helper would inject each one at run time as a
// <link>, copying the nonce of any meta[property=csp-nonce]; Go renders
// every stylesheet tag itself, so the build must have none.
export function lazyStyles(manifest: Manifest, entry: string): string[] {
  const eager = new Set(stylesOf(manifest, closure(manifest, entry, false)))
  return stylesOf(manifest, closure(manifest, entry, true)).filter(file => !eager.has(file))
}
