import { titleParts, titleSize, type TitleSize } from '../guide/title.ts'

/** A title's text with its identifiers set as code, so they wrap whole. */
export function TitleText({ text }: { readonly text: string }) {
  return titleParts(text).map((part, index) => (part.kind === 'code' ? <code key={index}>{part.text}</code> : part.text))
}

/** The page's h1 (the tour moves focus to it): a size step from its length, no larger than `largest`. */
export function PageTitle({ text, largest = 'l' }: { readonly text: string; readonly largest?: TitleSize }) {
  return (
    <h1 id="tour-heading" tabIndex={-1} className="headline" data-size={titleSize(text, largest)}>
      <TitleText text={text} />
    </h1>
  )
}
