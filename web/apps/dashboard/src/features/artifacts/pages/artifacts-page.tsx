import { useEffect, useRef, useState } from 'react'
import { useAtomValue } from '@effect/atom-react'
import { FileStack, Search } from 'lucide-react'
import { Link, useSearchParams } from 'react-router'
import { paths } from '@/app/paths'
import { AsyncResultView } from '@/components/async-result-view'
import { EmptyState } from '@redrop/ui/components/empty-state'
import { PageHeader } from '@/components/page-header'
import { Input } from '@redrop/ui/ui/input'
import { useDebouncedValue } from '@/hooks/use-debounced-value'
import { useKeepPrevious } from '@/runtime/use-keep-previous'
import * as artifacts from '../atoms'
import { ArtifactStatusTabs, ArtifactTable } from '@redrop/artifact-views/artifact-table'
import { LinkActions } from '../components/link-actions'
import { NewArtifactUpload } from '../components/upload/upload-panels'
import { defaultFilter, filterFromSearch, type Artifact } from '../schemas'

/** Your artifacts. The URL owns the filter (shareable, back/forward works). */
export function Component() {
  const [search, setSearch] = useSearchParams()
  const filter = filterFromSearch(search)
  const result = useKeepPrevious(useAtomValue(artifacts.list(filter)))

  // Search box: local draft, debounced into the URL (replace, so typing does not spam history).
  const [draft, setDraft] = useState(filter.q)
  const q = useDebouncedValue(draft.trim(), 300)
  const writtenSearch = useRef(filter.q)
  useEffect(() => {
    // A back/forward navigation updates the input. A response to our own
    // debounced write must not overwrite text typed since that write.
    if (filter.q !== writtenSearch.current) {
      writtenSearch.current = filter.q
      setDraft(filter.q)
    }
  }, [filter.q])
  useEffect(() => {
    if (q === filter.q) return
    writtenSearch.current = q
    setSearch((p) => (q ? p.set('q', q) : p.delete('q'), p), { replace: true })
    // Only typing writes the URL; back/forward must not be undone by a stale draft.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q])

  const setStatus = (status: string) =>
    setSearch((p) => (status === defaultFilter.status ? p.delete('status') : p.set('status', status), p), { replace: true })

  return (
    <>
      <PageHeader title="Artifacts" description="Pages, files and sites you shared. Drop files here to publish, or use the redrop CLI." />
      <NewArtifactUpload />
      <div className="flex flex-col gap-4">
        <div className="flex flex-wrap items-center gap-3">
          <ArtifactStatusTabs value={filter.status} onValueChange={setStatus} />
          <div className="relative w-full @xl/main:ml-auto @xl/main:w-72">
            <Search className="text-muted-foreground absolute top-2.5 left-2.5 size-4" />
            <Input value={draft} onChange={(e) => setDraft(e.target.value)} placeholder="Search title, id, or token" className="pl-8" />
          </div>
        </div>
        <AsyncResultView result={result} loading={<ArtifactList rows={undefined} />}>
          {(items, waiting) => <ArtifactList rows={[...items]} stale={waiting} filtered={filter.q !== '' || filter.status !== 'all'} />}
        </AsyncResultView>
      </div>
    </>
  )
}

function ArtifactList({ rows, stale, filtered }: { rows: Artifact[] | undefined; stale?: boolean; filtered?: boolean }) {
  return (
    <ArtifactTable<Artifact>
      rows={rows}
      stale={stale}
      empty={
        filtered
          ? <EmptyState icon={Search} title="Nothing matches" hint="Try another status or search term." />
          : <EmptyState icon={FileStack} title="No artifacts yet" hint={<>Drop a file or folder above, or create an API token and run <code>redrop share ./report.html</code>.</>} />
      }
      renderTitle={(a, content) => (
        <Link to={paths.artifact(a.id)} className="flex items-center gap-1.5 font-medium hover:underline">
          {content}
        </Link>
      )}
      renderActions={(a) => <LinkActions artifact={a} />}
    />
  )
}
