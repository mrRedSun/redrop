import { BotIcon } from 'lucide-react'
import type { Note } from '../../contract/guide.ts'
import { MarkdownBlock } from '../markdown-block.tsx'

/** A note the guide anchored to a line, shown under that line. */
export function GuideNote({ note }: { readonly note: Note }) {
  return (
    <details className="rounded-md bg-muted/50 px-3 text-sm">
      <summary>
        <BotIcon aria-hidden className="size-4 text-muted-foreground" />
        {note.title}
      </summary>
      <MarkdownBlock source={note.body} className="pb-3 text-muted-foreground" />
    </details>
  )
}
