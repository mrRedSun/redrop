import { Suspense } from 'react'
import { NavLink, Outlet } from 'react-router'
import { paths } from '@/app/paths'
import { PageHeader } from '@/components/page-header'
import { PageSpinner } from '@/components/spinner'
import { cn } from '@/lib/utils'

const tabs = [
  { to: paths.admin, label: 'Overview', end: true },
  { to: paths.adminUsers, label: 'Users' },
  { to: paths.adminInvites, label: 'Invites' },
  { to: paths.adminArtifacts, label: 'Artifacts' },
  { to: paths.adminReports, label: 'Reports' },
]

/** Admin section (guarded by requireAdmin). Admins see artifact metadata only, never links or content. */
export function Component() {
  return (
    <>
      <PageHeader title="Administration" description="Users, invites, server usage and abuse reports. Artifact metadata only: no links or content." />
      {/* The nav overlaps the wrapper's border, so the active underline covers it and the strip can scroll on phones. */}
      <div className="border-b">
        <nav aria-label="Administration" className="-mb-px flex gap-1 overflow-x-auto">
          {tabs.map((t) => (
            <NavLink
              key={t.to}
              to={t.to}
              end={t.end}
              className={({ isActive }) =>
                cn('border-b-2 px-3 py-2 text-sm font-medium whitespace-nowrap', isActive ? 'border-primary text-foreground' : 'text-muted-foreground hover:text-foreground border-transparent')
              }
            >
              {t.label}
            </NavLink>
          ))}
        </nav>
      </div>
      <Suspense fallback={<PageSpinner />}>
        <Outlet />
      </Suspense>
    </>
  )
}
