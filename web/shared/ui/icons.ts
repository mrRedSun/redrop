// The icon registry of redrop's own UIs. The path data is generated from
// design/icons.json (npm run gen:contract), which the code browser's Go
// templates draw from too. Icons are decorative; every control carries a
// text label.

export { FILE_TYPE_ICONS, ICONS, type FileTypeIcon, type IconName, type IconPath } from './icons.gen.ts'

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
