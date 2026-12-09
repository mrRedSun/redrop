// The batched abuse-report alert: one digest per operator address listing
// report metadata only (never report text, contact or URLs — DESIGN.md
// "Abuse handling"). Exported to internal/mail/alert.html and rendered by
// Go with html/template; the report loop and the queue link are actions.

import { Button, Link, Section, Text } from 'react-email'

import { EmailLayout, t } from './layout'

export const AlertEmail = () => (
  <EmailLayout
    title="Abuse report alert"
    preheaderText="New abuse reports are waiting in the moderation queue"
    heading="Abuse report alert"
  >
    <Section>
      <Text className="m-0 mb-4 text-body leading-mail text-foreground rd-mail-text">
        {t('{{.Count}}')} new report{t('{{if .Plural}}')}s{t('{{end}}')} since
        the last alert:
      </Text>
      <table className="w-full">
        <tbody>
          {t('{{range .Reports}}')}
          <tr>
            <td className="w-[16px] pr-2 align-top text-body leading-[22px] text-muted-foreground rd-mail-muted">•</td>
            <td className="pb-3 align-top text-body leading-[22px] text-foreground rd-mail-text">
              {t('{{.Category}}')}, {t('{{.Source}}')}, filed {t('{{.Created}}')} UTC (report {t('{{.ID}}')})
            </td>
          </tr>
          {t('{{end}}')}
        </tbody>
      </table>
      <Text className="m-0 mb-6 text-body leading-mail text-foreground rd-mail-text">
        Open the moderation queue to review them. Reports show no details,
        contact or content until you open them there.
      </Text>
      <Section className="mb-6 text-center">
        <Button
          href="{{.QueueURL}}"
          className="rounded-md bg-primary rd-mail-button px-5 py-3 text-center text-body font-medium text-primary-foreground no-underline"
        >
          Open the moderation queue
        </Button>
      </Section>
      <Text className="m-0 mb-6 text-center text-xs leading-compact text-muted-foreground rd-mail-muted">
        Or copy and paste this link into your browser:
        <br />
        <Link
          href="{{.QueueURL}}"
          className="text-link rd-mail-link no-underline"
          style={{ wordBreak: 'break-all' }}
        >
          {t('{{.QueueURL}}')}
        </Link>
      </Text>
      <Text className="m-0 text-xs leading-compact text-muted-foreground rd-mail-muted">
        At most one alert per {t('{{.Interval}}')}.
      </Text>
    </Section>
  </EmailLayout>
)

export default AlertEmail
