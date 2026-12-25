// Shared chrome for redrop's emails: wordmark, card, footer.
//
// Generated semantic tokens become inline literals. Dark-mode overrides are
// optional: clients that strip the head still receive a readable light email.
// No images, remote fonts, stylesheets or tracking.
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

import { emailTokens } from '@redrop/design/email-tokens'

const { light, dark, dimensions: size } = emailTokens
const px = (value: number) => `${value}px`
const mailDarkCSS = `
@media (prefers-color-scheme: dark) {
  .rd-mail-canvas { background-color: ${dark.canvas} !important; }
  .rd-mail-card { background-color: ${dark.card} !important; border-color: ${dark.border} !important; }
  .rd-mail-text { color: ${dark.foreground} !important; }
  .rd-mail-muted { color: ${dark['muted-foreground']} !important; }
  .rd-mail-note { background-color: ${dark.canvas} !important; color: ${dark.foreground} !important; border-color: ${dark.border} !important; }
  .rd-mail-border { border-color: ${dark.border} !important; }
  .rd-mail-button { background-color: ${dark.primary} !important; color: ${dark['primary-foreground']} !important; }
  .rd-mail-link { color: ${dark.link} !important; }
}`

/** Marks a Go html/template action so it survives the JSX transform. */
export const t = (s: string) => s

/**
 * Tailwind config for redrop mail: the dashboard palette, pixel-based so
 * clients that cannot handle rem still size text and spacing correctly.
 */
export const tailwindConfig = {
  presets: [pixelBasedPreset],
  theme: {
    extend: {
      colors: light,
      fontFamily: { sans: emailTokens.fonts.sans },
      borderRadius: { md: px(size['radius-sm']), lg: px(size.radius) },
      fontSize: { xs: px(size['text-xs']), sm: px(size['text-sm']), body: px(size['text-body']), title: px(size['text-title']) },
      lineHeight: { mail: px(size['leading-body']), compact: px(size['leading-sm']), title: px(size['leading-title']) },
      spacing: Object.fromEntries([1, 2, 3, 4, 5, 6].map(n => [n, px(size[`space-${n}` as keyof typeof size])])),
    },
  },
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
        <Head>
          <meta name="color-scheme" content="light dark" />
          <meta name="supported-color-schemes" content="light dark" />
          <style>{mailDarkCSS}</style>
        </Head>
        <Preview>{preheaderText}</Preview>
        <Body className="m-0 bg-canvas rd-mail-canvas p-0 font-sans">
          <Container className="mx-auto my-10 max-w-[465px] px-2">
            <Section className="mx-0 mb-6 mt-0">
              <Text className="m-0 text-title font-semibold tracking-tight text-foreground rd-mail-text">redrop</Text>
              <Text className="m-0 text-sm leading-compact text-muted-foreground rd-mail-muted">
                Self-hosted sharing for agent artifacts
              </Text>
            </Section>
            <Container className="mx-0 my-0 max-w-full rounded-lg border border-solid border-border rd-mail-border bg-card rd-mail-card p-6">
              <Heading className="m-0 mb-4 text-title font-semibold leading-title text-foreground rd-mail-text">
                {heading}
              </Heading>
              {children}
              <Hr className="mx-0 my-6 w-full border border-solid border-border rd-mail-border" style={{ borderTop: `1px solid ${light.border}` }} />
              <Text className="m-0 text-xs leading-compact text-muted-foreground rd-mail-muted">
                This message was sent by a redrop server. It contains no
                images or remote content. If you were not expecting it, you
                can safely ignore it.
              </Text>
            </Container>
            <Text className="mx-0 mb-0 mt-4 text-center text-xs leading-compact text-muted-foreground rd-mail-muted">redrop</Text>
          </Container>
        </Body>
      </Tailwind>
    </Html>
  )
}

export default EmailLayout
