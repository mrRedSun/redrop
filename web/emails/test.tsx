// The mail-test message sent by `redrop-server mail-test --to ADDR`.
// Exported to internal/mail/test.html and rendered by Go with
// html/template; the server name is the one action.

import { Section, Text } from 'react-email'

import { EmailLayout, t } from './layout'

export const TestEmail = () => (
  <EmailLayout title="Mail test" preheaderText="This is a test message from redrop" heading="Mail test">
    <Section>
      <Text className="m-0 mb-4 text-[14px] leading-[24px] text-[#0a0a0a]">
        This is a test message from redrop.
      </Text>
      <Text className="m-0 text-[14px] leading-[24px] text-[#0a0a0a]">
        If you can read this, outbound mail works on server{' '}
        <strong className="font-semibold text-[#0a0a0a]">{t('{{.ServerName}}')}</strong>.
      </Text>
    </Section>
  </EmailLayout>
)

export default TestEmail
