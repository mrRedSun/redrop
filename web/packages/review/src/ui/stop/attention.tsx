import type { Attention } from '../../contract/guide.ts'
import { ATTENTION_SHORT } from '../../guide/labels.ts'
import { ATTENTION_ICONS } from './attention-icons.ts'

export function AttentionCallout({ attention }: { readonly attention: Attention }) {
  const Icon = ATTENTION_ICONS[attention.kind]
  return (
    <section className="callout" aria-label="Your call">
      <h2 className="flex items-center gap-2 font-semibold">
        <Icon aria-hidden className="size-5" /> Your call
        <span className="ml-auto text-sm font-medium">{ATTENTION_SHORT[attention.kind]}</span>
      </h2>
      <p className="max-w-[65ch] whitespace-pre-wrap">{attention.note}</p>
    </section>
  )
}
