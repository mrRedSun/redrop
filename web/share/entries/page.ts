import '../styles/enhancement.css'

// Only the content apex uses this entry during the build migration. Neither
// artifacts nor the legacy viewer/security bootstrap depend on this module.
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
