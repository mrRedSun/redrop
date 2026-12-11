import { createBrowserRouter, redirect } from 'react-router'
import * as artifacts from '@/features/artifacts/atoms'
import { filterFromSearch } from '@/features/artifacts/schemas'
import * as auth from '@/features/auth/atoms'
import { prefetch } from '@/runtime/runtime'
import { PageSpinner } from '@/components/spinner'
import { ArtifactCrumb } from '@/features/artifacts/components/artifact-crumb'
import { requireAdmin, requireGuest, requireSession } from './guards'
import { AppLayout } from './layouts/app-layout'
import type { CrumbHandle } from './layouts/breadcrumbs'
import { PublicLayout } from './layouts/public-layout'
import { paths } from './paths'
import { NotFoundPage, RouteError } from './route-error'

const crumbs = (...list: CrumbHandle['crumbs']): CrumbHandle => ({ crumbs: list })

/**
 * Every page is a lazy route module exporting `Component`. Loaders only guard
 * and prefetch (fire-and-forget, so the chunk and the data load in parallel);
 * pages read the same atoms through hooks, so there is one cache.
 */
export const router = createBrowserRouter([
  {
    errorElement: <RouteError />,
    HydrateFallback: PageSpinner,
    children: [
      {
        Component: PublicLayout,
        children: [
          { path: paths.login, loader: requireGuest, lazy: () => import('@/features/auth/pages/login-page') },
          { path: `${paths.setupPrefix}:token`, loader: () => (prefetch(auth.config), null), lazy: () => import('@/features/onboarding/pages/setup-page') },
          { path: `${paths.invitePrefix}:token`, lazy: () => import('@/features/onboarding/pages/invite-page') },
          { path: `${paths.resetPrefix}:token`, lazy: () => import('@/features/onboarding/pages/reset-page') },
          // Public, signed in or not: visitors of shared links report abuse here.
          { path: paths.report, lazy: () => import('@/features/reports/pages/report-page') },
        ],
      },
      {
        loader: requireSession,
        Component: AppLayout,
        children: [
          { index: true, loader: () => redirect(paths.artifacts) },
          {
            path: paths.artifacts,
            handle: crumbs({ label: 'Artifacts' }),
            loader: async (args) => {
              await requireSession(args)
              prefetch(artifacts.list(filterFromSearch(new URL(args.request.url).searchParams)))
              return null
            },
            lazy: () => import('@/features/artifacts/pages/artifacts-page'),
          },
          {
            path: '/artifacts/:id',
            handle: crumbs({ label: 'Artifacts', to: paths.artifacts }, { label: <ArtifactCrumb /> }),
            loader: async (args) => {
              await requireSession(args)
              prefetch(artifacts.detail(args.params.id ?? ''))
              return null
            },
            lazy: () => import('@/features/artifacts/pages/artifact-page'),
          },
          { path: paths.tokens, handle: crumbs({ label: 'API tokens' }), lazy: () => import('@/features/tokens/pages/tokens-page') },
          { path: paths.account, handle: crumbs({ label: 'Account' }), lazy: () => import('@/features/account/pages/account-page') },
          {
            path: paths.admin,
            handle: crumbs({ label: 'Admin', to: paths.admin }),
            loader: requireAdmin,
            lazy: () => import('@/features/admin/pages/admin-layout'),
            children: [
              { index: true, handle: crumbs({ label: 'Overview' }), lazy: () => import('@/features/admin/pages/overview-page') },
              { path: paths.adminUsers, handle: crumbs({ label: 'Users' }), lazy: () => import('@/features/admin/pages/users-page') },
              { path: paths.adminInvites, handle: crumbs({ label: 'Invites' }), lazy: () => import('@/features/admin/pages/invites-page') },
              { path: paths.adminArtifacts, handle: crumbs({ label: 'Artifacts' }), lazy: () => import('@/features/admin/pages/artifacts-page') },
              { path: paths.adminReports, handle: crumbs({ label: 'Reports' }), lazy: () => import('@/features/admin/pages/reports-page') },
            ],
          },
          { path: '*', handle: crumbs({ label: 'Not found' }), Component: NotFoundPage },
        ],
      },
    ],
  },
])
