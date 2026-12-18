// User-initiated copying. Success is reported only after the clipboard says
// so; when it refuses (permissions, an insecure context, no API), the text
// is offered in a selectable read-only field instead.

export interface ClipboardLike {
  writeText(text: string): Promise<void>
}

export type CopyResult = 'copied' | 'fallback'

/**
 * Copy `text`, or show it in `fallback` (a read-only textarea that starts
 * hidden) selected for manual copying.
 */
export async function copyText(text: string, clipboard: ClipboardLike | undefined, fallback: HTMLTextAreaElement): Promise<CopyResult> {
  fallback.hidden = true
  fallback.value = ''
  if (clipboard) {
    try {
      await clipboard.writeText(text)
      return 'copied'
    } catch {
      // Refused: fall through to manual copying.
    }
  }
  fallback.value = text
  fallback.hidden = false
  fallback.focus()
  fallback.select()
  return 'fallback'
}
