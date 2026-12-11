import { Fragment, type ReactNode } from 'react'
import { Link, useMatches } from 'react-router'
import {
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbLink,
  BreadcrumbList,
  BreadcrumbPage,
  BreadcrumbSeparator,
} from '@/components/ui/breadcrumb'

/** One step of the header's trail. Routes declare theirs as `handle: { crumbs }`. */
export type Crumb = { readonly label: ReactNode; readonly to?: string }
export type CrumbHandle = { readonly crumbs: ReadonlyArray<Crumb> }

const hasCrumbs = (handle: unknown): handle is CrumbHandle =>
  typeof handle === 'object' && handle !== null && 'crumbs' in handle

/** The matched routes' crumbs, outermost first; the last one is the current page. */
export function Breadcrumbs() {
  const crumbs = useMatches().flatMap((match) => (hasCrumbs(match.handle) ? match.handle.crumbs : []))
  return (
    <Breadcrumb className="min-w-0">
      <BreadcrumbList>
        {crumbs.map((crumb, i) => (
          <Fragment key={i}>
            {i > 0 && <BreadcrumbSeparator />}
            <BreadcrumbItem className="min-w-0">
              {i === crumbs.length - 1 || !crumb.to ? (
                <BreadcrumbPage className="truncate">{crumb.label}</BreadcrumbPage>
              ) : (
                <BreadcrumbLink asChild>
                  <Link to={crumb.to}>{crumb.label}</Link>
                </BreadcrumbLink>
              )}
            </BreadcrumbItem>
          </Fragment>
        ))}
      </BreadcrumbList>
    </Breadcrumb>
  )
}
