// A part of the page that loads on first use, in a chunk of its own: while
// it loads a quiet status shows, and if its chunk cannot be fetched the
// reviewer is told to reload instead of the whole page failing.
import { Component, Suspense, type ReactNode } from 'react'

class LoadFailure extends Component<{ readonly children: ReactNode }, { readonly failed: boolean }> {
  override state = { failed: false }
  static getDerivedStateFromError() {
    return { failed: true }
  }
  override render() {
    return this.state.failed ? (
      <p role="alert" className="px-3 py-3 text-sm text-deletion">
        This part of the page could not be loaded. Reload the page to try again.
      </p>
    ) : (
      this.props.children
    )
  }
}

export function LazyPart({ children }: { readonly children: ReactNode }) {
  return (
    <LoadFailure>
      <Suspense fallback={<p role="status" className="px-3 py-3 text-sm text-muted-foreground">Loading…</p>}>{children}</Suspense>
    </LoadFailure>
  )
}
