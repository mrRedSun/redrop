import { Upload } from 'lucide-react'

/** Full-page hint shown while files are dragged over a page that accepts them. Decorative: the page's own drop zone carries the accessible name. */
export function DropOverlay({ visible, title, hint }: { visible: boolean; title: string; hint?: string }) {
  if (!visible) return null
  return (
    <div aria-hidden className="bg-background/80 pointer-events-none fixed inset-0 z-50 flex items-center justify-center p-4 backdrop-blur-sm">
      <div className="border-primary bg-card text-card-foreground flex max-w-md flex-col items-center gap-2 rounded-xl border border-dashed px-8 py-10 text-center shadow-lg">
        <div className="bg-muted mb-2 flex size-10 items-center justify-center rounded-lg">
          <Upload className="size-5" />
        </div>
        <p className="font-medium">{title}</p>
        {hint && <p className="text-muted-foreground text-sm">{hint}</p>}
      </div>
    </div>
  )
}
