import { Suspense } from 'react'
import { Outlet } from 'react-router'
import { PageSpinner } from '@/components/spinner'

/** Centered card shell for sign-in, setup, invite, reset and report pages (shadcn's login-03). */
export function PublicLayout() {
  return (
    <main className="bg-muted flex min-h-svh flex-col items-center justify-center gap-6 p-6 md:p-10">
      <div className="flex w-full max-w-sm flex-col gap-6">
        <div className="flex items-center gap-2 self-center font-medium">
          <img src="/favicon.svg" alt="" className="size-6 rounded-md" />
          redrop
        </div>
        <Suspense fallback={<PageSpinner />}>
          <Outlet />
        </Suspense>
      </div>
    </main>
  )
}
