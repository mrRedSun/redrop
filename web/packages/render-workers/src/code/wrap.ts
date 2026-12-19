// The wrap toggle: a real button with aria-pressed. Wrapping defaults off
// for code and on for prose; the choice is the one preference kept, per
// kind, and storage failures (private windows, blocked storage) are ignored.
import { Scope, type Dispose } from '../lifecycle.ts'

export interface WrapOptions {
  readonly button: HTMLButtonElement
  readonly target: HTMLElement
  readonly prose: boolean
  readonly storage: () => Pick<Storage, 'getItem' | 'setItem'> | null
}

export function wrapKey(prose: boolean): string {
  return prose ? 'redrop:wrap:prose' : 'redrop:wrap:code'
}

function stored(options: WrapOptions): boolean | null {
  try {
    const value = options.storage()?.getItem(wrapKey(options.prose))
    return value === '1' ? true : value === '0' ? false : null
  } catch {
    return null
  }
}

export function mountWrap(options: WrapOptions): Dispose {
  const scope = new Scope()
  const set = (on: boolean) => {
    options.button.setAttribute('aria-pressed', String(on))
    options.target.toggleAttribute('data-wrap', on)
  }
  set(stored(options) ?? options.prose)
  scope.listen(options.button, 'click', () => {
    const on = options.button.getAttribute('aria-pressed') !== 'true'
    set(on)
    try {
      options.storage()?.setItem(wrapKey(options.prose), on ? '1' : '0')
    } catch {
      // The choice still applies to this page.
    }
  })
  scope.add(() => options.target.removeAttribute('data-wrap'))
  return scope.dispose
}
