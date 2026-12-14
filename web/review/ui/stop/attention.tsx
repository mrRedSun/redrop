import type { Attention } from '../../contract/guide.ts'
import { ATTENTION_LABELS } from '../../guide/labels.ts'
import { ATTENTION_ICONS } from './attention-icons.ts'

/** The call the guide says only a human maintainer can make. */
export function AttentionCallout({ attention }: { readonly attention: Attention }) {
  const Icon = ATTENTION_ICONS[attention.kind]
  return (
    <section aria-label={ATTENTION_LABELS[attention.kind]} className="rounded-lg border border-notice-foreground/25 bg-notice p-4 text-notice-foreground">
      <p className="flex items-center gap-2 text-sm font-semibold">
        <Icon aria-hidden className="size-4 shrink-0" />
        {ATTENTION_LABELS[attention.kind]}
      </p>
      <p className="mt-1 text-sm leading-6 whitespace-pre-wrap">{attention.note}</p>
    </section>
  )
}
