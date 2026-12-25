// The browser's event environment: random ids and wall-clock times.
// crypto.getRandomValues works outside secure contexts too, unlike randomUUID.
import type { EventEnvironment } from './commands.ts'

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_'

/** 22 URL-safe characters of 6 random bits each (132 bits), matching EventId. */
export function randomEventId(random: (bytes: Uint8Array<ArrayBuffer>) => Uint8Array = bytes => crypto.getRandomValues(bytes)): string {
  const bytes = random(new Uint8Array(22))
  let id = ''
  for (const byte of bytes) id += ALPHABET[byte & 63]
  return id
}

export const browserEventEnvironment: EventEnvironment = {
  newId: () => randomEventId(),
  now: () => new Date().toISOString(),
}
