import { Upload } from 'lucide-react'

/** Full-page hint shown while files are dragged over a page that accepts them. Decorative: the page's own drop zone carries the accessible name. */
export function DropOverlay({ visible, title, hint }: { visible: boolean; title: string; hint?: string }) {
  if (!visible) return null
  return (
    <div aria-hidden className="bg-background/80 pointer-events-none fixed inset-0 z-50 flex items-center justify-center p-4 backdrop-blur-sm">
      <div className="border-primary bg-card text-card-foreground flex max-w-md flex-col items-center gap-2 rounded-xl border-2 border-dashed px-8 py-10 text-center shadow-lg">
        <Upload className="text-primary size-8" />
        <p className="text-lg font-medium">{title}</p>
        {hint && <p className="text-muted-foreground text-sm">{hint}</p>}
      </div>
    </div>
  )
}
