import path from 'node:path'

// The pinned preview packages (package-lock.json) the share build may bundle,
// with markdown-it's own dependencies. Only the code browser's workers and
// its lazy Markdown chunk import them; check-share.mjs keeps them off every
// other page.
export const SHARE_PACKAGES = new Set([
  'highlight.js',
  'markdown-it', 'linkify-it', 'mdurl', 'uc.micro', 'entities', 'punycode.js',
  'dompurify',
])

// The review entry is a React page. Its own chunks may also bundle React,
// Effect (Schema, the guide and event contract), the icons, the shadcn/ui
// primitives' helpers and the digest check's hash. No chunk another entry or
// a worker loads may hold any of them.
export const REVIEW_ENTRY = 'review'
export const REVIEW_PACKAGES = new Set([
  'react', 'react-dom', 'scheduler',
  'effect',
  'lucide-react',
  'radix-ui', '@radix-ui/react-slot', '@radix-ui/react-compose-refs', '@radix-ui/utils',
  'class-variance-authority', 'clsx', 'cn',
  '@noble/hashes',
])

// Source the review entry may bundle besides share/ and shared/: the page
// itself (never its demo) and the dashboard's shared shadcn/ui primitives.
const REVIEW_SOURCE = [/^review\/(?!demo\/)/, /^src\/components\/ui\/[a-z-]+\.tsx$/, /^src\/lib\/utils\.ts$/]

// Vite wraps every dynamic import in this virtual helper, even with
// modulePreload disabled. That setting drops JS preloads, but the helper
// still appends a <link rel=stylesheet> for each stylesheet of a lazy
// chunk, copying the nonce of any meta[property=csp-nonce]. check-share
// therefore rejects a lazy chunk that carries CSS, so every call passes no
// dependencies and the helper injects nothing; pages emit no nonce.
const PRELOAD_HELPER = '\0vite/preload-helper.js'
// Rolldown's runtime: CommonJS interop for the packages that ship as
// CommonJS (highlight.js and markdown-it in the workers, React in review).
// It is the bundler's own code and is in no module list but a chunk's.
const ROLLDOWN_RUNTIME = '\0rolldown/runtime.js'

// packageOf is the package a node_modules path belongs to, or null.
function packageOf(relative: string): string | null {
  const parts = relative.split('/')
  const at = parts.lastIndexOf('node_modules')
  if (at < 0) return null
  const name = parts[at + 1] ?? ''
  return name.startsWith('@') ? `${name}/${parts[at + 2] ?? ''}` : name
}

// A rule takes a module's path relative to web/, or a virtual module's id.
type Rule = (module: string) => boolean

const shareRule: Rule = module =>
  module === PRELOAD_HELPER || module === ROLLDOWN_RUNTIME ||
  (module.startsWith('node_modules/') ? SHARE_PACKAGES.has(packageOf(module) ?? '') : module.startsWith('share/') || module.startsWith('shared/'))

const reviewRule: Rule = module =>
  shareRule(module) ||
  (module.startsWith('node_modules/') ? REVIEW_PACKAGES.has(packageOf(module) ?? '') : REVIEW_SOURCE.some(pattern => pattern.test(module)))

function assertModules(ids: Iterable<string>, root: string, allowed: Rule, where: string): void {
  const forbidden = new Set<string>()
  for (const id of ids) {
    const module = id.startsWith('\0') ? id : path.relative(root, id.split('?')[0]!).split(path.sep).join('/')
    if (!allowed(module)) forbidden.add(module.startsWith('\0') ? `virtual ${module.slice(1)}` : module)
  }
  if (forbidden.size) throw new Error(`Forbidden share dependency${where}: ${[...forbidden].join(', ')}`)
}

// assertShareModules checks resolved modules, not just import spelling,
// against the allowlist every entry but review keeps. This also catches
// transitive imports, aliases, re-exports, dynamic imports and packages
// outside node_modules.
export function assertShareModules(ids: readonly string[], root: string): void {
  assertModules(ids, root, shareRule, '')
}

// The parts of an emitted chunk the graph rule reads.
export interface GraphChunk {
  readonly fileName: string
  readonly name: string
  readonly isEntry: boolean
  readonly imports: readonly string[]
  readonly dynamicImports: readonly string[]
  readonly moduleIds: readonly string[]
}

// assertShareGraph checks each emitted chunk by the entries that load it.
// A chunk that any entry other than review loads, statically or lazily, or
// that any worker loads (workers are entries of their own), keeps the share
// allowlist; a chunk only the review entry loads may also hold the review
// page's packages and source.
export function assertShareGraph(chunks: readonly GraphChunk[], root: string): void {
  const byFile = new Map(chunks.map(chunk => [chunk.fileName, chunk]))
  const shared = new Set<string>()
  const visit = (file: string) => {
    if (shared.has(file)) return
    shared.add(file)
    const chunk = byFile.get(file)
    if (!chunk) throw new Error(`Unknown share chunk: ${file}`)
    for (const dep of [...chunk.imports, ...chunk.dynamicImports]) visit(dep)
  }
  for (const chunk of chunks) if (chunk.isEntry && chunk.name !== REVIEW_ENTRY) visit(chunk.fileName)
  for (const chunk of chunks) {
    const reviewOnly = !shared.has(chunk.fileName)
    assertModules(chunk.moduleIds, root, reviewOnly ? reviewRule : shareRule, ` in ${chunk.fileName}`)
  }
}
