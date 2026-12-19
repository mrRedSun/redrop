// Decorative SVG icons built from the shared path data, for DOM code.
import { ICONS, ICON_ATTRIBUTES, type IconName } from './icons.ts'

const SVG = 'http://www.w3.org/2000/svg'

export interface IconOptions {
  /** Overrides the registry's 20 px. */
  readonly size?: number
  readonly className?: string
}

/** An aria-hidden icon. */
export function iconElement(doc: Document, name: IconName, { size, className }: IconOptions = {}): SVGSVGElement {
  const svg = doc.createElementNS(SVG, 'svg')
  if (className) svg.setAttribute('class', className)
  for (const [key, value] of Object.entries(ICON_ATTRIBUTES)) svg.setAttribute(key, value)
  if (size) {
    svg.setAttribute('width', String(size))
    svg.setAttribute('height', String(size))
  }
  for (const path of ICONS[name]) {
    const p = doc.createElementNS(SVG, 'path')
    p.setAttribute('d', path.d)
    if (path.fill) {
      p.setAttribute('fill', 'currentColor')
      p.setAttribute('stroke', 'none')
    }
    svg.appendChild(p)
  }
  return svg
}
