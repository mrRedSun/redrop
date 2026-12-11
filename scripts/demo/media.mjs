// Small, reproducible fixtures made without external assets or media tools.
import { writeFile } from 'node:fs/promises'
import path from 'node:path'

export async function makeMedia(directory) {
  await writeFile(path.join(directory, 'garden-chord.wav'), makeChord())
  await writeFile(path.join(directory, 'spring-review.pdf'), makeBrief())
}

function makeChord() {
  // Four seconds of a quiet C-major chord, PCM mono, 16-bit, 8 kHz.
  const sampleRate = 8000
  const seconds = 4
  const samples = sampleRate * seconds
  const wav = Buffer.alloc(44 + samples * 2)
  wav.write('RIFF')
  wav.writeUInt32LE(wav.length - 8, 4)
  wav.write('WAVEfmt ', 8)
  wav.writeUInt32LE(16, 16)
  wav.writeUInt16LE(1, 20)
  wav.writeUInt16LE(1, 22)
  wav.writeUInt32LE(sampleRate, 24)
  wav.writeUInt32LE(sampleRate * 2, 28)
  wav.writeUInt16LE(2, 32)
  wav.writeUInt16LE(16, 34)
  wav.write('data', 36)
  wav.writeUInt32LE(samples * 2, 40)
  for (let sample = 0; sample < samples; sample++) {
    const time = sample / sampleRate
    const envelope = Math.min(time * 4, 1, (seconds - time) * 2)
    const chord =
      [261.63, 329.63, 392].reduce(
        (sum, frequency) => sum + Math.sin(2 * Math.PI * frequency * time),
        0,
      ) / 3
    wav.writeInt16LE(Math.round(chord * envelope * 3000), 44 + sample * 2)
  }
  return wav
}

function makeBrief() {
  // A valid one-page PDF with explicit byte offsets and no metadata.
  const stream = [
    'BT /F1 28 Tf 60 740 Td (Fieldnotes / Spring review) Tj',
    '0 -55 Td /F1 14 Tf (Fictional community garden research brief.) Tj',
    '0 -35 Td (Weekly garden visits grew from 32 to 76.) Tj',
    '0 -35 Td (Next: try one evening session each week.) Tj ET',
  ].join(' ')
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    `<< /Length ${Buffer.byteLength(stream)} >>\nstream\n${stream}\nendstream`,
  ]
  let pdf = '%PDF-1.4\n'
  const offsets = [0]
  for (const [index, object] of objects.entries()) {
    offsets.push(Buffer.byteLength(pdf))
    pdf += `${index + 1} 0 obj\n${object}\nendobj\n`
  }
  const xrefOffset = Buffer.byteLength(pdf)
  const entries = offsets
    .slice(1)
    .map((offset) => `${String(offset).padStart(10, '0')} 00000 n \n`)
  pdf += 'xref\n0 6\n0000000000 65535 f \n'
  pdf += entries.join('')
  pdf += `trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`
  return pdf
}
