import { useAtomValue } from '@effect/atom-react'
import { AsyncResult } from 'effect/reactivity'
import { useParams } from 'react-router'
import * as artifacts from '../atoms'

/** The artifact page's breadcrumb: its title once loaded, its id until then. */
export function ArtifactCrumb() {
  const id = useParams().id ?? ''
  const result = useAtomValue(artifacts.detail(id))
  return <>{AsyncResult.isSuccess(result) ? result.value.title || result.value.id : id}</>
}
