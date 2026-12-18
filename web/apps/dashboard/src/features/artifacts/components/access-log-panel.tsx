import { useAtomValue } from '@effect/atom-react'
import { Activity } from 'lucide-react'
import { AsyncResultView } from '@/components/async-result-view'
import { DataTable } from '@redrop/ui/components/data-table'
import { EmptyState } from '@redrop/ui/components/empty-state'
import { StatusBadge, type StatusTone } from '@redrop/ui/components/status-badge'
import { formatDate } from '@redrop/artifact-views/format'
import * as artifacts from '../atoms'
import type { View } from '../schemas'

const outcomes: Record<string, { label: string; tone: StatusTone }> = {
  view: { label: 'view', tone: 'success' },
  preview: { label: 'link preview', tone: 'neutral' },
  denied: { label: 'denied', tone: 'neutral' },
  bad_password: { label: 'wrong password', tone: 'destructive' },
}

/** Recent access log (newest first, up to 200 entries). */
export function AccessLogPanel({ id }: { id: string }) {
  const result = useAtomValue(artifacts.views(id))
  return (
    <AsyncResultView result={result}>
      {(views) => (
        <DataTable<View>
          rows={[...views]}
          rowKey={(v) => String(views.indexOf(v))}
          empty={<EmptyState icon={Activity} title="No visits yet" hint="Views, link previews and wrong passwords appear here." />}
          columns={[
            { header: 'When', cell: (v) => formatDate(v.at) },
            { header: 'Outcome', cell: (v) => { const o = outcomes[v.outcome] ?? { label: v.outcome, tone: 'neutral' as const }; return <StatusBadge tone={o.tone}>{o.label}</StatusBadge> } },
            { header: 'Client', cell: (v) => v.client },
            { header: 'Country', cell: (v) => v.country || '—' },
          ]}
        />
      )}
    </AsyncResultView>
  )
}
