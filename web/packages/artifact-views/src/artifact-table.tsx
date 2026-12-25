import type { ReactNode } from 'react'
import { Lock } from 'lucide-react'
import { DataTable } from '@redrop/ui/components/data-table'
import { Tabs, TabsList, TabsTrigger } from '@redrop/ui/ui/tabs'
import { formatBytes, relativeTime } from './format'
import { tunnelState, type ArtifactKind, type ArtifactStatus } from './model'
import { E2EBadge } from './e2e'
import { ArtifactStatusBadge } from './status-badge'

/** The fields one row of the artifact list shows. */
export interface ArtifactRow {
  readonly id: string
  readonly title: string
  readonly kind: ArtifactKind
  readonly status: ArtifactStatus
  readonly revoked_by_admin: boolean
  readonly has_password: boolean
  readonly e2e: boolean
  readonly online: boolean
  readonly views: number
  readonly max_views: number
  readonly size: number
  readonly expires_at: Date | null
}

const statusTabs = ['all', 'active', 'expired', 'exhausted', 'revoked'] as const

/** The status filter above the list. */
export function ArtifactStatusTabs({ value, onValueChange }: { value: string; onValueChange: (status: string) => void }) {
  return (
    <Tabs value={value} onValueChange={onValueChange}>
      <TabsList>
        {statusTabs.map((s) => <TabsTrigger key={s} value={s} className="capitalize">{s}</TabsTrigger>)}
      </TabsList>
    </Tabs>
  )
}

interface ArtifactTableProps<T extends ArtifactRow> {
  /** Undefined while loading: the table shows skeleton rows. */
  rows: T[] | undefined
  stale?: boolean
  /** Shown when rows is an empty array. */
  empty: ReactNode
  /** Wraps a row's title content (lock, title, e2e badge), for example in a link. */
  renderTitle: (row: T, content: ReactNode) => ReactNode
  /** The row's actions column; no column without it. */
  renderActions?: (row: T) => ReactNode
  /** Relative expiry times are counted from here (epoch ms); defaults to the current time. */
  now?: number
}

/** The artifact list. Presentational: what a title or action does is the caller's. */
export function ArtifactTable<T extends ArtifactRow>({ rows, stale, empty, renderTitle, renderActions, now }: ArtifactTableProps<T>) {
  return (
    <DataTable<T>
      rows={rows}
      stale={stale}
      rowKey={(a) => a.id}
      empty={empty}
      columns={[
        {
          header: 'Title',
          cell: (a) =>
            renderTitle(
              a,
              <>
                {a.has_password && <Lock className="text-muted-foreground size-3.5" aria-label="Password protected" />}
                <span className="max-w-72 truncate">{a.title || a.id}</span>
                {a.e2e && <E2EBadge />}
              </>,
            ),
        },
        { header: 'Status', cell: (a) => <ArtifactStatusBadge artifact={a} /> },
        { header: 'Kind', className: 'hidden md:table-cell', cell: (a) => <span className="text-muted-foreground">{a.kind === 'tunnel' ? `tunnel, ${tunnelState(a)}` : a.kind}</span> },
        { header: 'Views', cell: (a) => (a.max_views ? `${a.views} / ${a.max_views}` : a.views) },
        { header: 'Expires', className: 'hidden md:table-cell', cell: (a) => (a.expires_at ? relativeTime(a.expires_at, now) : 'never') },
        { header: 'Size', className: 'hidden lg:table-cell text-right', cell: (a) => (a.kind === 'tunnel' ? '—' : formatBytes(a.size)) },
        ...(renderActions ? [{ header: '', className: 'w-10', cell: renderActions }] : []),
      ]}
    />
  )
}
