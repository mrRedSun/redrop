// Player keyboard shortcuts as a pure mapping from a key event and context to
// an action. The player applies the action; this module decides only what a
// key means, and when a key must be left to the page.
import { FALLBACK_FPS, SEEK_LONG, SEEK_SHORT, VOLUME_STEP } from './state.ts'

export type ShortcutAction =
  | { type: 'play' }
  | { type: 'seekBy'; seconds: number }
  | { type: 'seekFraction'; fraction: number }
  | { type: 'volumeBy'; amount: number }
  | { type: 'mute' }
  | { type: 'step'; direction: 1 | -1 }
  | { type: 'fullscreen' }
  | { type: 'theater' }
  | { type: 'toggleHelp' }
  | { type: 'closeHelp' }

export type ShortcutResult =
  | { kind: 'ignore' } // not a shortcut here: leave the key to the page
  | { kind: 'swallow' } // a held toggle key: prevent its repeats, do nothing
  | { kind: 'action'; action: ShortcutAction }

export interface ShortcutKey {
  key: string
  repeat: boolean
  ctrlKey: boolean
  altKey: boolean
  metaKey: boolean
  isComposing: boolean
  defaultPrevented: boolean
}

export interface ShortcutContext {
  video: boolean
  helpOpen: boolean
  panelOpen: boolean // the info panel is over the page
  inTextField: boolean // the key goes to an input, select or editable text
  onActivatable: boolean // focus is on a button or link
}

// Keys that toggle something: holding one must not flip it repeatedly.
const TOGGLES = new Set(['k', ' ', 'f', 'm', 't', '?'])

const ignore: ShortcutResult = { kind: 'ignore' }
const act = (action: ShortcutAction): ShortcutResult => ({ kind: 'action', action })

export function resolveShortcut(e: ShortcutKey, ctx: ShortcutContext): ShortcutResult {
  if (e.defaultPrevented || e.ctrlKey || e.altKey || e.metaKey || e.isComposing) return ignore
  if (ctx.inTextField) return ignore
  if (ctx.helpOpen) return e.key === 'Escape' || e.key === '?' ? act({ type: 'closeHelp' }) : ignore
  if (ctx.panelOpen) return ignore
  // Keep native Space/Enter activation on focused buttons and links.
  if ((e.key === ' ' || e.key === 'Enter') && ctx.onActivatable) return ignore
  const key = e.key.toLowerCase()
  if (e.repeat && TOGGLES.has(key)) return { kind: 'swallow' }
  return keyAction(key, ctx.video)
}

function keyAction(key: string, video: boolean): ShortcutResult {
  switch (key) {
    case ' ':
    case 'k':
      return act({ type: 'play' })
    case 'j':
      return act({ type: 'seekBy', seconds: -SEEK_LONG })
    case 'l':
      return act({ type: 'seekBy', seconds: SEEK_LONG })
    case 'arrowleft':
      return act({ type: 'seekBy', seconds: -SEEK_SHORT })
    case 'arrowright':
      return act({ type: 'seekBy', seconds: SEEK_SHORT })
    case 'arrowup':
      return act({ type: 'volumeBy', amount: VOLUME_STEP })
    case 'arrowdown':
      return act({ type: 'volumeBy', amount: -VOLUME_STEP })
    case 'm':
      return act({ type: 'mute' })
    case ',':
      return video ? act({ type: 'step', direction: -1 }) : ignore
    case '.':
      return video ? act({ type: 'step', direction: 1 }) : ignore
    case 'f':
      return video ? act({ type: 'fullscreen' }) : ignore
    case 't':
      return act({ type: 'theater' })
    case '?':
      return act({ type: 'toggleHelp' })
  }
  if (/^[0-9]$/.test(key)) return act({ type: 'seekFraction', fraction: Number(key) / 10 })
  return ignore
}

// Where keys belong to a control rather than the player.
export const TEXT_FIELD_SELECTOR = 'input,textarea,select,[contenteditable]:not([contenteditable="false"]),[role="textbox"]'
export const ACTIVATABLE_SELECTOR = 'button,a'

// The keys a control's label names, as the help lists them.
export const SHORTCUT_KEYS = { play: 'Space / K', mute: 'M', fullscreen: 'F' } as const

export const SHORTCUT_HELP = [
  `${SHORTCUT_KEYS.play}: play or pause`,
  `J / L: back or forward ${SEEK_LONG} seconds`,
  `← / →: back or forward ${SEEK_SHORT} seconds`,
  '↑ / ↓: volume',
  `${SHORTCUT_KEYS.mute}: mute`,
  '0–9: seek to 0–90%',
  'T: theater',
  '?: shortcuts',
  'Esc: close',
]

export const VIDEO_SHORTCUT_HELP = [`, / .: previous or next frame (${FALLBACK_FPS} fps fallback)`, `${SHORTCUT_KEYS.fullscreen}: fullscreen`]
