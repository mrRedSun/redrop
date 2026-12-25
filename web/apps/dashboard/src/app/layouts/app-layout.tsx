import { Suspense } from 'react'
import { useAtomSuspense } from '@effect/atom-react'
import { Option } from 'effect'
import { Outlet } from 'react-router'
import { PageSpinner } from '@/components/spinner'
import { ThemeToggle } from '@/components/theme-toggle'
import { Separator } from '@redrop/ui/ui/separator'
import { SidebarInset, SidebarProvider, SidebarTrigger } from '@redrop/ui/ui/sidebar'
import * as auth from '@/features/auth/atoms'
import { AppSidebar } from './app-sidebar'
import { Breadcrumbs } from './breadcrumbs'

/**
 * Shell for signed-in pages: shadcn's sidebar layout. requireSession guards
 * the first render; a session that ends later is handled by session-watch
 * (full reload to login).
 */
export function AppLayout() {
  const me = Option.getOrUndefined(useAtomSuspense(auth.session).value)
  return (
    <SidebarProvider>
      <AppSidebar me={me} />
      <SidebarInset>
        <header className="flex h-12 shrink-0 items-center gap-2 border-b px-4 lg:px-6">
          <SidebarTrigger className="-ml-1" />
          <Separator orientation="vertical" className="mr-2 data-[orientation=vertical]:h-4" />
          <Breadcrumbs />
          <ThemeToggle className="ml-auto shrink-0" />
        </header>
        {/* Pages render their sections as direct children, spaced by the gap. */}
        <div className="@container/main flex min-w-0 flex-1 flex-col gap-6 p-4 lg:p-6">
          <Suspense fallback={<PageSpinner />}>
            <Outlet />
          </Suspense>
        </div>
      </SidebarInset>
    </SidebarProvider>
  )
}
