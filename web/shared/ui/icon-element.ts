// Decorative SVG icons built from the shared path data, for DOM code.
import { ICONS, ICON_ATTRIBUTES, type IconName } from './icons.ts'

const SVG = 'http://www.w3.org/2000/svg'

/** An aria-hidden icon; size overrides the registry's 20 px. */
export function iconElement(doc: Document, name: IconName, size?: number): SVGSVGElement {
  const svg = doc.createElementNS(SVG, 'svg')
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
