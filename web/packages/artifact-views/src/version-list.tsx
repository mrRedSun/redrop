import { DataTable, type Column } from '@redrop/ui/components/data-table'
import { EmptyState } from '@redrop/ui/components/empty-state'
import { StatusBadge } from '@redrop/ui/components/status-badge'
import { Badge } from '@redrop/ui/ui/badge'
import { Button } from '@redrop/ui/ui/button'
import { formatBytes, formatDate } from './format'

/** The fields one row of the version history shows. */
export interface VersionRow {
  readonly number: number
  readonly size: number
  readonly files: number
  readonly note: string
  readonly note_public: boolean
  readonly created_at: Date
  readonly token_name?: string
  readonly current: boolean
}

interface VersionListProps<V extends VersionRow> {
  versions: ReadonlyArray<V>
  /** Make an older version live; without it, rows have no Make live button. */
  onActivate?: (version: V) => void
  /** Without it, rows have no Delete button. */
  onDelete?: (version: V) => void
}

/** Version history, newest first as the server lists it. Action buttons appear only for the callbacks given. */
export function VersionList<V extends VersionRow>({ versions, onActivate, onDelete }: VersionListProps<V>) {
  const columns: Column<V>[] = [
    { header: 'Version', cell: (v) => <span className="flex items-center gap-2">v{v.number}{v.current && <StatusBadge tone="success">live</StatusBadge>}</span> },
    { header: 'Published', cell: (v) => formatDate(v.created_at) },
    { header: 'Size', cell: (v) => `${formatBytes(v.size)} · ${v.files} file(s)` },
    { header: 'Note', cell: (v) => <span className="text-muted-foreground">{v.note || (v.token_name ? `via ${v.token_name}` : '—')}{v.note && <Badge variant="outline" className="ml-2">{v.note_public ? 'shown to viewers' : 'private'}</Badge>}</span> },
  ]
  if (onActivate || onDelete) {
    columns.push({
      header: '',
      className: 'text-right',
      cell: (v) =>
        v.current ? null : (
          <div className="flex justify-end gap-2">
            {onActivate && <Button size="sm" variant="outline" onClick={() => onActivate(v)}>Make live</Button>}
            {onDelete && <Button size="sm" variant="ghost" onClick={() => onDelete(v)}>Delete</Button>}
          </div>
        ),
    })
  }
  return <DataTable<V> rows={[...versions]} rowKey={(v) => String(v.number)} empty={<EmptyState title="No versions" />} columns={columns} />
}
