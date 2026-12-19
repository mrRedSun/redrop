// Image preview: click, Enter or Space zooms between the fitted view and
// actual size; in actual size a primary-pointer drag pans the stage. A drag
// of more than a few pixels is a pan, not a click.
import { mount, type Dispose, type Scope } from '@redrop/render-workers/lifecycle'
import type { MediaPageData } from '../page-data.ts'
import { setPressed } from './controls.ts'
import type { MediaLayout } from './layout.ts'

const DRAG_THRESHOLD = 5

export function mountImage(data: MediaPageData, image: HTMLImageElement, layout: MediaLayout): Dispose {
  return mount(scope => buildImage(scope, data, image, layout))
}

function buildImage(scope: Scope, data: MediaPageData, image: HTMLImageElement, layout: MediaLayout): void {
  const stage = data.preview
  let drag: { x: number; y: number; left: number; top: number } | null = null
  let moved = false

  const showInfo = () => {
    if (image.naturalWidth) data.info.textContent = ` · ${image.naturalWidth} × ${image.naturalHeight}`
    layout.fit()
  }

  image.tabIndex = 0
  image.setAttribute('role', 'button')
  image.draggable = false
  scope.add(() => {
    image.removeAttribute('tabindex')
    image.removeAttribute('role')
    image.removeAttribute('aria-label')
    image.removeAttribute('aria-pressed')
    image.removeAttribute('draggable')
    data.info.textContent = ''
  })
  scope.add(layout.onMode(mode => {
    image.setAttribute('aria-label', mode === 'actual' ? 'Zoom out' : 'Zoom to actual size')
    setPressed(image, mode === 'actual')
  }))

  scope.listen(image, 'click', () => { if (!moved) layout.zoom() })
  scope.listen(image, 'keydown', (event: KeyboardEvent) => {
    if (event.key !== 'Enter' && event.key !== ' ') return
    event.preventDefault()
    layout.zoom()
  })
  scope.listen(stage, 'pointerdown', (event: PointerEvent) => {
    moved = false
    if (layout.mode() !== 'actual' || !event.isPrimary || event.button !== 0) return
    drag = { x: event.clientX, y: event.clientY, left: stage.scrollLeft, top: stage.scrollTop }
    stage.setPointerCapture(event.pointerId)
  })
  scope.listen(stage, 'pointermove', (event: PointerEvent) => {
    if (!drag) return
    if (Math.abs(event.clientX - drag.x) + Math.abs(event.clientY - drag.y) > DRAG_THRESHOLD) moved = true
    stage.scrollLeft = drag.left - (event.clientX - drag.x)
    stage.scrollTop = drag.top - (event.clientY - drag.y)
  })
  scope.listen(stage, 'pointerup', (event: PointerEvent) => {
    // Capturing on the stage retargets click away from the image.
    if (drag && !moved) layout.zoom()
    drag = null
    if (stage.hasPointerCapture(event.pointerId)) stage.releasePointerCapture(event.pointerId)
  })
  scope.listen(stage, 'pointercancel', () => {
    drag = null
    moved = true
  })
  scope.listen(image, 'load', showInfo)
  showInfo()
  layout.setMode(layout.mode())
}
