import { useEffect, useRef, useState } from 'react'

const carriesFiles = (e: DragEvent) => e.dataTransfer?.types.includes('Files') ?? false

/**
 * Accepts files dropped anywhere on the page while `enabled`, and reports
 * whether files are being dragged over it (for an overlay). Drags of text
 * or links are left to the browser. While disabled, nothing is intercepted.
 */
export function useFileDrop(onDrop: (data: DataTransfer) => void, enabled: boolean): boolean {
  const [dragging, setDragging] = useState(false)
  const latest = useRef(onDrop)
  useEffect(() => {
    latest.current = onDrop
  })

  useEffect(() => {
    if (!enabled) return
    // dragenter/dragleave fire for every child element crossed: count them.
    let depth = 0
    const enter = (e: DragEvent) => {
      if (!carriesFiles(e)) return
      e.preventDefault()
      depth++
      setDragging(true)
    }
    const over = (e: DragEvent) => {
      if (!carriesFiles(e)) return
      e.preventDefault() // allows the drop instead of opening the file
      if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy'
    }
    const leave = (e: DragEvent) => {
      if (!carriesFiles(e)) return
      depth = Math.max(0, depth - 1)
      if (depth === 0) setDragging(false)
    }
    const drop = (e: DragEvent) => {
      if (!carriesFiles(e)) return
      e.preventDefault()
      depth = 0
      setDragging(false)
      if (e.dataTransfer) latest.current(e.dataTransfer)
    }
    const cancel = () => {
      depth = 0
      setDragging(false)
    }
    window.addEventListener('dragenter', enter)
    window.addEventListener('dragover', over)
    window.addEventListener('dragleave', leave)
    window.addEventListener('drop', drop)
    window.addEventListener('dragend', cancel)
    window.addEventListener('blur', cancel)
    return () => {
      window.removeEventListener('dragenter', enter)
      window.removeEventListener('dragover', over)
      window.removeEventListener('dragleave', leave)
      window.removeEventListener('drop', drop)
      window.removeEventListener('dragend', cancel)
      window.removeEventListener('blur', cancel)
      setDragging(false)
    }
  }, [enabled])
  return enabled && dragging
}
