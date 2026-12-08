// Static icon path data shared by redrop's own UIs. Paths use a 24×24 view
// box and are drawn with currentColor: "line" paths are stroked, "fill" paths
// filled. Icons are decorative; every control carries a text label.

export interface IconPath {
  readonly d: string
  readonly fill: boolean
}

const line = (d: string): IconPath => ({ d, fill: false })
const fill = (d: string): IconPath => ({ d, fill: true })

export const ICONS = {
  play: [fill('M8 5v14l11-7Z')],
  pause: [fill('M6 5h4v14H6ZM14 5h4v14h-4Z')],
  sound: [line('M11 4 6 8H3v8h3l5 4ZM15 8a6 6 0 0 1 0 8M18 5a10 10 0 0 1 0 14')],
  muted: [line('M11 4 6 8H3v8h3l5 4ZM16 9l6 6M22 9l-6 6')],
  previous: [fill('M18 5 7 12l11 7Z'), line('M5 5v14')],
  next: [fill('M6 5v14l11-7Z'), line('M19 5v14')],
  loop: [line('M17 2l4 4-4 4M21 6H7a4 4 0 0 0-4 4M7 22l-4-4 4-4M3 18h14a4 4 0 0 0 4-4')],
  pip: [line('M4 3h16a1 1 0 0 1 1 1v16a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1Z'), fill('M12 12h6v6h-6Z')],
  fullscreen: [line('M8 3H3v5M16 3h5v5M3 16v5h5M21 16v5h-5')],
  exitFullscreen: [line('M3 8h5V3M21 8h-5V3M8 21v-5H3M16 21v-5h5')],
  help: [line('M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0ZM9.1 8a3 3 0 0 1 5.8 1c0 2-3 3-3 3v1M12 17h.01')],
  // File-type icons. The code browser's Go templates draw the same paths
  // (internal/content/browse_view.go), checked by a Go test against this file.
  folder: [line('M3 6a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z')],
  file: [line('M14 3H6a1 1 0 0 0-1 1v16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V8ZM14 3v5h5')],
  code: [line('M14 3H6a1 1 0 0 0-1 1v16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V8ZM14 3v5h5M10 12l-2 2 2 2M14 12l2 2-2 2')],
  document: [line('M14 3H6a1 1 0 0 0-1 1v16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V8ZM14 3v5h5M9 13h6M9 17h6')],
  image: [line('M4 4h16v16H4ZM4 16l5-5 4 4 2-2 5 5M15 9h.01')],
} as const satisfies Record<string, readonly IconPath[]>

export type IconName = keyof typeof ICONS

// The SVG presentation attributes every icon shares.
export const ICON_ATTRIBUTES: Readonly<Record<string, string>> = {
  viewBox: '0 0 24 24',
  width: '20',
  height: '20',
  'aria-hidden': 'true',
  focusable: 'false',
  fill: 'none',
  stroke: 'currentColor',
  'stroke-width': '1.8',
  'stroke-linecap': 'round',
  'stroke-linejoin': 'round',
}
