import '../styles/pages/card.css'

// Entry for the content apex: the card stylesheet and an optional theme
// switch. Pages that run no script (messages, listings, the e2e intake
// helper) link only this entry's stylesheet. Neither artifacts nor the
// legacy viewer/security bootstrap depend on this module.
const button = document.querySelector<HTMLButtonElement>('[data-share-theme]')
if (button) {
  button.hidden = false
  button.addEventListener('click', async () => {
    try {
      const { toggleTheme } = await import('../theme.ts')
      toggleTheme(document.documentElement, matchMedia('(prefers-color-scheme: dark)').matches)
    } catch {
      // A failed optional chunk leaves the system theme and useful SSR page.
      button.hidden = true
    }
  })
}
