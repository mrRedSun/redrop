// The invite email. Exported to internal/mail/invite.html and rendered by
// Go with html/template; every action below is a Go template action passed
// through the `t` helper. Contextual escaping replaces the manual esc():
// {{.Link}} inside href is URL-escaped and context-quoted, {{.Inviter}} and
// {{.Note}} are HTML-escaped. validLink still gates the link beforehand —
// escaping cannot make a javascript: URL safe.

import { Button, Link, Section, Text } from 'react-email'

import { EmailLayout, t } from './layout'

export const InviteEmail = () => (
  <EmailLayout title={t('{{if .Admin}}You are invited to redrop as an administrator{{else}}You are invited to redrop{{end}}')} preheaderText="Open this one-time link to create your account" heading="You are invited">
    <Section>
      <Text className="m-0 mb-4 text-[14px] leading-[24px] text-[#0a0a0a]">
        Someone has invited you to redrop, a self-hosted artifact sharing
        server.
      </Text>
      {t('{{if .Inviter}}')}
      <Text className="m-0 mb-4 text-[14px] leading-[24px] text-[#0a0a0a]">
        Invited by <strong className="font-semibold text-[#0a0a0a]">{t('{{.Inviter}}')}</strong>.
      </Text>
      {t('{{end}}')}
      {t('{{if .Note}}')}
      <Text className="m-0 mb-4 rounded-md border border-solid border-[#e5e5e5] bg-[#fafafa] p-4 text-[14px] leading-[24px] text-[#0a0a0a]">
        {t('{{.Note}}')}
      </Text>
      {t('{{end}}')}
      <Text className="m-0 mb-6 text-[14px] leading-[24px] text-[#0a0a0a]">
        Open this one-time link to create your account. It expires{' '}
        {t('{{.Expires}}')} and can only be used once.
      </Text>
      <Section className="mb-6 text-center">
        <Button
          href="{{.Link}}"
          className="rounded-md bg-[#171717] px-5 py-3 text-center text-[14px] font-medium text-white no-underline"
        >
          Create your account
        </Button>
      </Section>
      <Text className="m-0 mb-6 text-center text-[12px] leading-[20px] text-[#737373]">
        Or copy and paste this link into your browser:
        <br />
        <Link
          href="{{.Link}}"
          className="text-[#171717] no-underline"
          style={{ wordBreak: 'break-all' }}
        >
          {t('{{.Link}}')}
        </Link>
      </Text>
      {t('{{if .Inviter}}')}
      <Text className="m-0 text-[12px] leading-[20px] text-[#737373]">
        Invited by {t('{{.Inviter}}')}.
      </Text>
      {t('{{end}}')}
    </Section>
  </EmailLayout>
)

export default InviteEmail
