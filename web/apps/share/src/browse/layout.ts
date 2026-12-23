// The stylesheet owns the stacking breakpoint. Both browsers read its flag
// after insertion, so their initial disclosure state follows the same layout.
export function collapseStackedTree(tree: HTMLDetailsElement, win: Pick<Window, 'getComputedStyle'>): void {
  if (win.getComputedStyle(tree).getPropertyValue('--browse-stacked').trim() === '1') tree.open = false
}
