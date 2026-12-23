// Saving a file the page decrypted (the encrypted viewer's Download button
// and the encrypted code browser's): an object URL clicked as a download,
// revoked a minute later. The bytes never leave the browser.

const OBJECT_URL_MS = 60000

export function saveFile(doc: Document, blob: Blob, name: string, setTimeout: (fn: () => void, ms: number) => number): void {
  const url = URL.createObjectURL(blob)
  const a = doc.createElement('a')
  a.href = url
  a.download = name
  doc.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), OBJECT_URL_MS)
}
