import { BotIcon } from 'lucide-react'
import type { Note } from '../../contract/guide.ts'
import { MarkdownBlock } from '../markdown-block.tsx'

/** A note the guide anchored to a line, shown under that line. */
export function GuideNote({ note }: { readonly note: Note }) {
  return (
    <aside aria-label={`Guide note: ${note.title}`} className="rounded-md border border-dashed bg-muted/40 p-3 text-sm">
      <p className="flex items-center gap-1.5 font-medium">
        <BotIcon aria-hidden className="size-4 text-muted-foreground" />
        {note.title}
      </p>
      <MarkdownBlock source={note.body} className="mt-1 text-muted-foreground" />
    </aside>
  )
}
