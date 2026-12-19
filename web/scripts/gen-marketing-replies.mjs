// Generates internal/content/marketing/fixtures/replies.gen.json: what
// redrop's preview workers answer for the landing page's fictional review
// guide. It runs the workers' own code here in Node (the highlight adapter
// and the Markdown parser), so the page shows exactly what a published guide
// would and never ships either parser (scripts/share-graph.ts). The page
// still sanitizes every Markdown reply and verifies every span list.
//
//   node scripts/gen-marketing-replies.mjs           write the file
//   node scripts/gen-marketing-replies.mjs --check   fail on drift
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createJiti } from 'jiti'
import { emit, isMain, web } from './generated-files.mjs'

const FIXTURES = '../internal/content/marketing/fixtures/'
export const OUTPUT = `${FIXTURES}replies.gen.json`

const jiti = createJiti(import.meta.url, { alias: { '@': fileURLToPath(new URL('../apps/dashboard/src', import.meta.url)) } })

/** Every Markdown source the tour renders for this guide (ui/: MarkdownBlock callers). */
function markdownSources(guide) {
  const [purpose, ...details] = guide.overview.trim().split(/\r?\n\s*\r?\n/u)
  const sources = [guide.overview, purpose, details.join('\n\n')]
  for (const stop of guide.stops) {
    sources.push(stop.summary)
    for (const note of stop.notes) sources.push(note.body)
    for (const question of stop.questions) sources.push(question.context)
  }
  return [...new Set(sources.filter(source => typeof source === 'string' && source !== ''))].sort()
}

export async function generate() {
  const { loadReview } = await jiti.import('../packages/review/src/guide/decode.ts')
  const { sideSource } = await jiti.import('../packages/review/src/render/highlight.ts')
  const { languageForFilename } = await jiti.import('../packages/render-workers/src/code/languages.ts')
  const { highlightSource, prepareHighlightLanguage } = await jiti.import('../packages/render-workers/src/code/highlight-adapter.ts')
  const { parseMarkdown } = await jiti.import('../packages/render-workers/src/markdown/parser.ts')

  const read = name => readFile(path.resolve(web, FIXTURES + name))
  const guideBytes = new Uint8Array(await read('guide.json'))
  const diffBytes = new Uint8Array(await read('change.diff'))
  const loaded = loadReview(guideBytes, diffBytes)
  if (!loaded.ok) throw new Error(`The fixture guide does not load: ${JSON.stringify(loaded.problems)}`)
  const { review } = loaded

  const markdown = markdownSources(review.guide).map(source => {
    const parsed = parseMarkdown(source)
    if (!parsed.ok) throw new Error(`Markdown ${JSON.stringify(source)}: ${parsed.reason}`)
    return { source, html: parsed.html }
  })

  const highlight = []
  for (const file of review.diff.files) {
    const language = languageForFilename(file.path)
    if (file.binary || language === 'plaintext') continue
    await prepareHighlightLanguage(language)
    for (const side of ['old', 'new']) {
      const { source, numbers } = sideSource(file, side)
      if (numbers.length === 0) continue
      const reply = highlightSource({ type: 'highlight', id: 1, language, source })
      if (reply.type !== 'result') throw new Error(`Highlight ${file.path} (${side}): ${reply.reason}`)
      highlight.push({ language, source, spans: reply.spans })
    }
  }
  const lines = list => list.map(entry => JSON.stringify(entry)).join(',\n')
  return `{"markdown":[\n${lines(markdown)}\n],"highlight":[\n${lines(highlight)}\n]}\n`
}

if (isMain(import.meta.url)) {
  const check = process.argv.includes('--check')
  await emit({ [OUTPUT]: await generate() }, check, 'npm run gen:marketing')
}
