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
// the icons, the shadcn/ui primitives' helpers and the digest check's hash.
// No chunk another entry or a worker loads may hold any of them. The guide
// and event contract decode with review/contract/decoder.ts, not Effect.
export const REVIEW_PACKAGES = new Set([
  'react', 'react-dom', 'scheduler',
  'lucide-react',
  'radix-ui', '@radix-ui/react-slot', '@radix-ui/react-compose-refs', '@radix-ui/utils',
  'class-variance-authority', 'clsx', 'cn',
  '@noble/hashes',
])

// Source the review entry may bundle besides render-workers and design: the
// review package itself (never its demo) and the shared @redrop/ui primitives.
const REVIEW_SOURCE = [
  /^packages\/review\/(?:src|styles)\//,
  /^packages\/ui\/src\/components\/ui\/[a-z-]+\.tsx$/,
  /^packages\/ui\/src\/components\/(?:brand-mark|theme-toggle-button)\.tsx$/,
  /^packages\/ui\/src\/lib\/utils\.ts$/,
  /^packages\/ui\/src\/styles\/(?:tailwind-base|recipes|fonts)\.css$/,
]

// The marketing entry (the content apex's landing page) is the other React
// page. Its lazy islands render the real review tour and the presentational
// artifact views from fixtures, so they may also bundle the review page's
// packages, the Radix tabs primitive and its helpers, and exactly these
// workspace files: never apps/dashboard, the router, the atoms or the HTTP API.
export const MARKETING_PACKAGES = new Set([
  ...REVIEW_PACKAGES,
  '@radix-ui/react-tabs', '@radix-ui/react-roving-focus', '@radix-ui/react-collection', '@radix-ui/react-context',
  '@radix-ui/react-direction', '@radix-ui/react-id', '@radix-ui/react-presence', '@radix-ui/react-primitive',
  '@radix-ui/react-use-controllable-state', '@radix-ui/react-use-callback-ref', '@radix-ui/react-use-layout-effect',
  '@radix-ui/react-use-effect-event', '@radix-ui/react-use-is-hydrated', '@radix-ui/primitive',
])
const MARKETING_SOURCE = [
  /^apps\/marketing\/src\//,
  /^packages\/review\/(?:src|styles)\//,
  // The demo's in-memory stand-in for the review endpoints: the embedded tour's transport.
  /^packages\/review\/demo\/demo-transport\.ts$/,
  /^packages\/ui\/src\/components\/ui\/[a-z-]+\.tsx$/,
  /^packages\/ui\/src\/components\/(?:brand-mark|data-table|empty-state|status-badge|theme-toggle-button)\.tsx$/,
  /^packages\/ui\/src\/lib\/utils\.ts$/,
  /^packages\/ui\/src\/styles\/(?:tailwind-base|recipes|fonts)\.css$/,
  /^packages\/artifact-views\/src\//,
]

// The preview parsers stay in the workers: no chunk the marketing page
// loads may hold them, even one it shares with a worker or a code browser.
// It renders the guide from replies generated ahead of time
// (scripts/gen-marketing-replies.mjs) and sanitizes them in the page.
const PREVIEW_PARSERS = new Set(['highlight.js', 'markdown-it', 'linkify-it', 'mdurl', 'uc.micro', 'entities', 'punycode.js'])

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
  (module.startsWith('node_modules/')
    ? SHARE_PACKAGES.has(packageOf(module) ?? '')
    : module.startsWith('apps/share/src/') ||
      module.startsWith('packages/security-core/src/') ||
      module.startsWith('packages/render-workers/src/') ||
      module.startsWith('packages/design/src/') ||
      module === 'packages/ui/src/styles/recipes.css')

const renderWorkersRule: Rule = module =>
  module === PRELOAD_HELPER || module === ROLLDOWN_RUNTIME ||
  (module.startsWith('node_modules/')
    ? SHARE_PACKAGES.has(packageOf(module) ?? '')
    : module.startsWith('packages/render-workers/src/') ||
      module.startsWith('packages/design/src/') ||
      module === 'packages/ui/src/styles/recipes.css')

const reviewRule: Rule = module =>
  renderWorkersRule(module) ||
  (module.startsWith('node_modules/') ? REVIEW_PACKAGES.has(packageOf(module) ?? '') : REVIEW_SOURCE.some(pattern => pattern.test(module)))

const marketingRule: Rule = module =>
  !PREVIEW_PARSERS.has(packageOf(module) ?? '') &&
  (shareRule(module) ||
    (module.startsWith('node_modules/') ? MARKETING_PACKAGES.has(packageOf(module) ?? '') : MARKETING_SOURCE.some(pattern => pattern.test(module))))

// The React entries and the rule each one's chunks keep. Every other entry,
// and every worker (workers are entries of their own), keeps shareRule.
export const RULES: Readonly<Record<string, Rule>> = { review: reviewRule, marketing: marketingRule }

// Effect is the dashboard's runtime only. Neither React page may bundle it or
// one of its @effect/* packages, even through a chunk shared with the
// dashboard's components.
const isEffect = (module: string): boolean => {
  const name = packageOf(module) ?? ''
  return name === 'effect' || name.startsWith('@effect/')
}

// What no chunk an entry loads may hold, even one it shares: neither React
// page carries Effect, and the marketing page never carries the preview
// parsers.
const DENIED: Readonly<Record<string, Rule>> = {
  review: isEffect,
  marketing: module => isEffect(module) || PREVIEW_PARSERS.has(packageOf(module) ?? ''),
}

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

// loadersOf maps each emitted chunk to the entries that load it, statically
// or lazily.
function loadersOf(chunks: readonly GraphChunk[]): Map<string, Set<string>> {
  const byFile = new Map(chunks.map(chunk => [chunk.fileName, chunk]))
  const loaders = new Map<string, Set<string>>()
  const visit = (file: string, entry: string) => {
    const seen = loaders.get(file) ?? new Set<string>()
    if (seen.has(entry)) return
    seen.add(entry)
    loaders.set(file, seen)
    const chunk = byFile.get(file)
    if (!chunk) throw new Error(`Unknown share chunk: ${file}`)
    for (const dep of [...chunk.imports, ...chunk.dynamicImports]) visit(dep, entry)
  }
  for (const chunk of chunks) if (chunk.isEntry) visit(chunk.fileName, chunk.name)
  return loaders
}

// assertShareGraph checks each emitted chunk by the entries that load it,
// statically or lazily. A chunk that any entry without a rule of its own or
// any worker loads keeps the share allowlist. A chunk only React entries
// load must pass the rule of every one of them: a chunk review shares with
// marketing holds nothing review may not, so the review page never inherits
// marketing or dashboard code.
export function assertShareGraph(chunks: readonly GraphChunk[], root: string): void {
  const loaders = loadersOf(chunks)
  for (const chunk of chunks) {
    const entries = [...(loaders.get(chunk.fileName) ?? [])]
    const rules = entries.map(entry => RULES[entry])
    const allowed: Rule = rules.length && rules.every(rule => rule !== undefined)
      ? module => rules.every(rule => rule!(module))
      : shareRule
    const denied = entries.flatMap(entry => DENIED[entry] ?? [])
    assertModules(chunk.moduleIds, root, module => allowed(module) && !denied.some(deny => deny(module)), ` in ${chunk.fileName}`)
  }
}

// marketingSources reads the paths a stylesheet's `@source` lines add to
// Tailwind's scan (not `@source not`, not `source(none)`), as absolute paths
// resolved from the stylesheet's directory. A path is a file or a directory.
export function marketingSources(css: string, cssDir: string): string[] {
  const sources: string[] = []
  for (const match of css.matchAll(/^@source\s+(?!not\b)"([^"]+)"\s*;/gm)) sources.push(path.resolve(cssDir, match[1]!))
  return sources
}

// assertMarketingSources checks that Tailwind scans every component file the
// marketing page bundles. Tailwind only emits a utility class it finds in a
// scanned file, so a component the islands import but marketing.css does not
// list would render unstyled with nothing failing. Every .tsx module in a
// chunk the marketing entry loads (the page's own, the review tour's and the
// dashboard components') must be a listed file or inside a listed directory.
export function assertMarketingSources(chunks: readonly GraphChunk[], root: string, sources: readonly string[]): void {
  const loaders = loadersOf(chunks)
  const unscanned = new Set<string>()
  for (const chunk of chunks) {
    if (!loaders.get(chunk.fileName)?.has('marketing')) continue
    for (const id of chunk.moduleIds) {
      if (id.startsWith('\0')) continue
      const file = id.split('?')[0]!
      if (!file.endsWith('.tsx') || file.includes(`${path.sep}node_modules${path.sep}`)) continue
      if (!sources.some(source => file === source || file.startsWith(source + path.sep))) {
        unscanned.add(path.relative(root, file).split(path.sep).join('/'))
      }
    }
  }
  if (unscanned.size) {
    throw new Error(`Marketing bundles components its stylesheet does not scan; add each to the @source lines of apps/marketing/src/marketing.css: ${[...unscanned].sort().join(', ')}`)
  }
}
