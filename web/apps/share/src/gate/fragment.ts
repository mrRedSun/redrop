// The gate's Open form posts to a fixed action, and the redirect after it
// keeps the fragment of that action (DESIGN.md "End-to-end encrypted links",
// "What still works"). Copying the page's fragment onto the action as the
// form submits keeps an end-to-end link's key, or a page's own #part,
// through the gate. The fragment never reaches the server. The action is
// rebuilt from its server-rendered value on every submit, so a second submit
// (a double click, or a page restored from the back-forward cache) never
// stacks fragments.
export function keepFragmentOnSubmit(doc: Pick<Document, 'querySelectorAll'>, location: Pick<Location, 'hash'>): void {
  for (const form of doc.querySelectorAll<HTMLFormElement>('form[data-keep-fragment]')) {
    const action = form.getAttribute('action') ?? ''
    form.addEventListener('submit', () => {
      form.setAttribute('action', action + location.hash)
    })
  }
}
