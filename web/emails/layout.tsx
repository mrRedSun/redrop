// Shared chrome for redrop's emails: wordmark, card, footer.
//
// The design mirrors the dashboard's shadcn/ui look with the same neutral
// palette (web/src/index.css) inlined as hex values: primary #171717,
// foreground #0a0a0a, muted-foreground #737373, border #e5e5e5, radius
// 0.625rem. No images, no remote fonts or stylesheets, no tracking; every
// style is inline (what React Email produces).
//
// Go renders the exported HTML with html/template, so template actions are
// passed through as plain strings (the `t` helper) — writing `{{.Link}}`
// directly in JSX would be parsed as an expression.

import {
  Body,
  Container,
  Head,
  Heading,
  Hr,
  Html,
  Preview,
  Section,
  Tailwind,
  Text,
  pixelBasedPreset,
} from 'react-email'

/** Marks a Go html/template action so it survives the JSX transform. */
export const t = (s: string) => s

/**
 * Tailwind config for redrop mail: the dashboard palette, pixel-based so
 * clients that cannot handle rem still size text and spacing correctly.
 */
export const tailwindConfig = {
  presets: [pixelBasedPreset],
}

export const preheader = (text: string) => text

export function EmailLayout({
  title,
  preheaderText,
  heading,
  children,
}: {
  title: string
  preheaderText: string
  heading: string
  children: React.ReactNode
}) {
  return (
    <Html lang="en" data-tmpl-title={title}>
      <Tailwind config={tailwindConfig}>
        <Head />
        <Preview>{preheaderText}</Preview>
        <Body className="m-0 bg-[#fafafa] p-0 font-sans">
          <Container className="mx-auto my-10 max-w-[465px] px-2">
            <Section className="mx-0 mb-6 mt-0">
              <Text className="m-0 text-[20px] font-semibold tracking-tight text-[#0a0a0a]">redrop</Text>
              <Text className="m-0 text-[13px] leading-[20px] text-[#737373]">
                Self-hosted sharing for agent artifacts
              </Text>
            </Section>
            <Container className="mx-0 my-0 max-w-full rounded-lg border border-solid border-[#e5e5e5] bg-white p-6">
              <Heading className="m-0 mb-4 text-[20px] font-semibold leading-[28px] text-[#0a0a0a]">
                {heading}
              </Heading>
              {children}
              <Hr className="mx-0 my-6 w-full border border-solid border-[#e5e5e5]" />
              <Text className="m-0 text-[12px] leading-[20px] text-[#737373]">
                This message was sent by a redrop server. It contains no
                images or remote content. If you were not expecting it, you
                can safely ignore it.
              </Text>
            </Container>
            <Text className="mx-0 mb-0 mt-4 text-center text-[12px] leading-[20px] text-[#a3a3a3]">redrop</Text>
          </Container>
        </Body>
      </Tailwind>
    </Html>
  )
}

export default EmailLayout
