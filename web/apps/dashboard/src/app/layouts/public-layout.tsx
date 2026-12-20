import { Suspense } from 'react'
import { Outlet } from 'react-router'
import { BrandMark } from '@redrop/ui/components/brand-mark'
import { PageSpinner } from '@/components/spinner'
import { ThemeToggle } from '@/components/theme-toggle'

/** Centered card shell for sign-in, setup, invite, reset and report pages (shadcn's login-03). */
export function PublicLayout() {
  return (
    <main className="bg-muted relative flex min-h-svh flex-col items-center justify-center gap-6 p-6 md:p-10">
      <div className="absolute top-4 right-4">
        <ThemeToggle />
      </div>
      <div className="flex w-full max-w-sm flex-col gap-6">
        <div className="flex items-center gap-2 self-center text-lg font-semibold tracking-[-0.01em]">
          <BrandMark className="size-7" />
          <span>redrop</span>
        </div>
        <Suspense fallback={<PageSpinner />}>
          <Outlet />
        </Suspense>
      </div>
    </main>
  )
}
