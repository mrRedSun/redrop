import type { Browser } from '@playwright/test'

export interface MediaFixtures {
  png: Buffer
  webm: Buffer
  pdf: Buffer
}

/**
 * Real media files without an encoder in the image: Chromium draws a frame on
 * a canvas, saves it as a PNG, and records a short VP8 WebM from the canvas
 * stream. The PDF is a one-page document written by hand.
 */
export async function makeMedia(browser: Browser): Promise<MediaFixtures> {
  const context = await browser.newContext()
  const page = await context.newPage()
  try {
    await page.goto('about:blank')
    const { png, webm } = await page.evaluate(async () => {
      const canvas = document.createElement('canvas')
      canvas.width = 160
      canvas.height = 90
      const g = canvas.getContext('2d')!
      const paint = (n: number) => {
        g.fillStyle = `hsl(${(n * 40) % 360} 70% 50%)`
        g.fillRect(0, 0, 160, 90)
        g.fillStyle = '#fff'
        g.font = '20px sans-serif'
        g.fillText(`frame ${n}`, 20, 50)
      }
      paint(1)
      const toBase64 = async (blob: Blob) => {
        const bytes = new Uint8Array(await blob.arrayBuffer())
        let s = ''
        for (const b of bytes) s += String.fromCharCode(b)
        return btoa(s)
      }
      const pngBlob = await new Promise<Blob>((resolve) => canvas.toBlob((b) => resolve(b!), 'image/png'))
      const recorder = new MediaRecorder(canvas.captureStream(30), { mimeType: 'video/webm;codecs=vp8' })
      const chunks: Blob[] = []
      recorder.ondataavailable = (e) => e.data.size > 0 && chunks.push(e.data)
      const stopped = new Promise<void>((resolve) => (recorder.onstop = () => resolve()))
      recorder.start()
      for (let n = 2; n < 14; n++) {
        paint(n)
        await new Promise((r) => setTimeout(r, 60))
      }
      recorder.stop()
      await stopped
      return { png: await toBase64(pngBlob), webm: await toBase64(new Blob(chunks, { type: 'video/webm' })) }
    })
    return { png: Buffer.from(png, 'base64'), webm: Buffer.from(webm, 'base64'), pdf: minimalPdf('system e2e pdf') }
  } finally {
    await context.close()
  }
}

/** A valid one-page PDF with a text line. */
function minimalPdf(text: string): Buffer {
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 100] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    '',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ]
  const stream = `BT /F1 14 Tf 20 50 Td (${text}) Tj ET`
  objects[3] = `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`
  let out = '%PDF-1.4\n'
  const offsets: number[] = []
  objects.forEach((body, i) => {
    offsets.push(out.length)
    out += `${i + 1} 0 obj\n${body}\nendobj\n`
  })
  const xref = out.length
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`
  for (const o of offsets) out += `${String(o).padStart(10, '0')} 00000 n \n`
  out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`
  return Buffer.from(out, 'latin1')
}
