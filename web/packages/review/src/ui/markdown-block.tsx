import { useLayoutEffect, useRef } from 'react'
import { cn } from '@redrop/ui/lib/utils'
import { useMarkdown } from '../hooks/use-rendered.ts'

/**
 * Guide Markdown, sanitized by redrop's pipeline. Until it is rendered, or if rendering fails, the
 * source is shown as plain text: never unsanitized HTML.
 */
export function MarkdownBlock({ source, className }: { readonly source: string; readonly className?: string }) {
  const outcome = useMarkdown(source)
  const slot = useRef<HTMLDivElement>(null)
  const rendered = outcome?.ok ? outcome.fragment : null

  useLayoutEffect(() => {
    const element = slot.current
    if (!element || !rendered) return
    element.replaceChildren(element.ownerDocument.importNode(rendered, true))
  }, [rendered])

  if (source.trim() === '') return null
  if (!rendered) return <div className={cn('review-prose whitespace-pre-wrap', className)}>{source}</div>
  return <div ref={slot} className={cn('review-prose', className)} />
}
