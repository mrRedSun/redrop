// Rendered Markdown and highlighted files, from the page's shared caches.
// Until a result arrives (or when rendering fails) callers show plain text.
import { useEffect, useState } from 'react'
import type { DiffFile } from '../diff/types.ts'
import type { HighlightedFile } from '../render/highlight.ts'
import type { MarkdownOutcome } from '../render/markdown.ts'
import { useReviewEnvironment } from './review-context.ts'

export function useMarkdown(source: string): MarkdownOutcome | null {
  const { markdown } = useReviewEnvironment()
  const [outcome, setOutcome] = useState<{ source: string; outcome: MarkdownOutcome } | null>(null)
  useEffect(() => {
    let current = true
    void markdown(source).then(result => {
      if (current) setOutcome({ source, outcome: result })
    })
    return () => {
      current = false
    }
  }, [markdown, source])
  return outcome?.source === source ? outcome.outcome : null
}

export function useHighlightedFile(file: DiffFile | null): HighlightedFile | null {
  const { highlight } = useReviewEnvironment()
  const [result, setResult] = useState<{ file: DiffFile; highlighted: HighlightedFile | null } | null>(null)
  useEffect(() => {
    if (!file) return
    let current = true
    void highlight(file).then(highlighted => {
      if (current) setResult({ file, highlighted })
    })
    return () => {
      current = false
    }
  }, [highlight, file])
  return result && result.file === file ? result.highlighted : null
}
