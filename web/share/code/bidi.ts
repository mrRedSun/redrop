/** Inclusive code point ranges. */
type CodePointRange = readonly [first: number, last: number]

/** Bidirectional formatting characters that can reorder displayed source ("Trojan Source"). */
const BIDI_CONTROLS: readonly CodePointRange[] = [
  [0x061c, 0x061c], // Arabic letter mark
  [0x200e, 0x200f], // left-to-right / right-to-left marks
  [0x202a, 0x202e], // embeddings, overrides and pop
  [0x2066, 0x2069], // isolates and pop
]

/** Invisible or non-printing characters. Tab, LF and CR are ordinary source and not listed. */
const INVISIBLE_CONTROLS: readonly CodePointRange[] = [
  [0x0000, 0x0008],
  [0x000b, 0x000c],
  [0x000e, 0x001f],
  [0x007f, 0x009f], // DEL and C1 controls
  [0x180e, 0x180e], // Mongolian vowel separator
  [0x200b, 0x200d], // zero-width space, non-joiner, joiner
  [0x2060, 0x2064], // word joiner and invisible operators
  [0xfeff, 0xfeff], // zero-width no-break space / BOM
  [0xe0000, 0xe007f], // tag characters
]

/** Whether text holds a bidirectional formatting character. */
export function hasBidiControl(text: string): boolean {
  for (const character of text) {
    if (inRanges(character.codePointAt(0)!, BIDI_CONTROLS)) return true
  }
  return false
}

export interface SourceWarnings {
  /** Code points, not offsets, so the result stays small for any input. */
  readonly bidiCount: number
  readonly controlCount: number
}

function inRanges(point: number, ranges: readonly CodePointRange[]): boolean {
  return ranges.some(([first, last]) => point >= first && point <= last)
}

/** Count suspicious characters for a warning. The source, selection and clipboard are untouched. */
export function detectSourceWarnings(source: string): SourceWarnings {
  let bidiCount = 0
  let controlCount = 0
  for (const character of source) {
    const point = character.codePointAt(0)!
    if (inRanges(point, BIDI_CONTROLS)) bidiCount++
    else if (inRanges(point, INVISIBLE_CONTROLS)) controlCount++
  }
  return { bidiCount, controlCount }
}
