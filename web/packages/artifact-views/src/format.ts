const BYTE_UNITS = ['kB', 'MB', 'GB', 'TB', 'PB', 'EB'] as const

/**
 * A byte count in decimal units (1 kB is 1000 bytes): whole bytes below 1000,
 * then one decimal below 100 of a unit and none from 100 up, rounding half
 * up. A count that rounds to 1000 of a unit shows in the next unit. The
 * server's humanize.Bytes (Go) is the same rule; both pass
 * design/byte-format.json. Integer arithmetic, so the two never differ by a
 * floating-point rounding.
 */
export function formatBytes(n: number): string {
  if (!Number.isFinite(n)) return '—'
  n = Math.round(n)
  if (n < 1000) return `${n} B`
  let div = 1000
  let i = 0
  while (i < BYTE_UNITS.length - 1 && n >= div * 1000) {
    div *= 1000
    i++
  }
  for (;;) {
    const r = n % div
    const q = (n - r) / div
    const tenths = q * 10 + Math.floor((r * 10 + div / 2) / div)
    if (tenths < 1000) return `${Math.floor(tenths / 10)}.${tenths % 10} ${BYTE_UNITS[i]}`
    const whole = q + (r >= div / 2 ? 1 : 0)
    if (whole < 1000 || i === BYTE_UNITS.length - 1) return `${whole} ${BYTE_UNITS[i]}`
    div *= 1000
    i++
  }
}

const rtf = new Intl.RelativeTimeFormat(undefined, { numeric: 'auto' })

/** `date` relative to `now` (epoch ms): "in 6 days", "2 hours ago". */
export function relativeTime(date: Date | null | undefined, now: number = Date.now()): string {
  if (!date) return '—'
  const diff = date.getTime() - now
  const abs = Math.abs(diff)
  const units: [Intl.RelativeTimeFormatUnit, number][] = [
    ['year', 365 * 864e5],
    ['month', 30 * 864e5],
    ['week', 7 * 864e5],
    ['day', 864e5],
    ['hour', 36e5],
    ['minute', 6e4],
  ]
  for (const [unit, ms] of units) {
    if (abs >= ms) return rtf.format(Math.round(diff / ms), unit)
  }
  return diff >= 0 ? 'in a moment' : 'just now'
}

export function formatDate(date: Date | null | undefined): string {
  if (!date) return '—'
  return date.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })
}

export function generatePassword(): string {
  const alphabet = 'abcdefghjkmnpqrstuvwxyzABCDEFGHJKMNPQRSTUVWXYZ23456789'
  const bytes = new Uint32Array(20)
  crypto.getRandomValues(bytes)
  let out = ''
  bytes.forEach((b, i) => {
    if (i > 0 && i % 5 === 0) out += '-'
    out += alphabet[b % alphabet.length]
  })
  return out
}

/** Bytes <-> whole GB for quota inputs (decimal units, matching formatBytes). */
export const GB = 1_000_000_000

export function isPast(date: Date): boolean {
  return date.getTime() < Date.now()
}
