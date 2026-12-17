import { expect } from '@playwright/test'
import { env } from './env'

export interface MailAddress {
  Name: string
  Address: string
}

export interface MailSummary {
  ID: string
  Subject: string
  From: MailAddress
  To: MailAddress[]
  Created: string
  Snippet: string
}

export interface MailMessage extends MailSummary {
  Text: string
  HTML: string
}

export interface MailMatch {
  to?: string
  subject?: string | RegExp
}

/** Mailpit's HTTP API: the mail the server sends over SMTP, as a test reads it. */
export const mailpit = {
  async list(query: string): Promise<MailSummary[]> {
    const res = await fetch(`${env.mailpitUrl}/api/v1/search?${new URLSearchParams({ query, limit: '100' })}`)
    if (!res.ok) throw new Error(`mailpit search ${query}: HTTP ${res.status}`)
    const body = (await res.json()) as { messages: MailSummary[] }
    return body.messages
  },

  async get(id: string): Promise<MailMessage> {
    const res = await fetch(`${env.mailpitUrl}/api/v1/message/${encodeURIComponent(id)}`)
    if (!res.ok) throw new Error(`mailpit message ${id}: HTTP ${res.status}`)
    return (await res.json()) as MailMessage
  },

  /** Waits until a message to `to` with a matching subject exists, and returns it in full. */
  async waitFor(match: MailMatch, timeout = 30_000): Promise<MailMessage> {
    const query = match.to ? `to:${match.to}` : ''
    let found: MailSummary | undefined
    await expect
      .poll(
        async () => {
          found = (await this.list(query)).find((m) =>
            match.subject === undefined ? true : typeof match.subject === 'string' ? m.Subject.includes(match.subject) : match.subject.test(m.Subject),
          )
          return found?.ID ?? ''
        },
        { message: `no mail to ${match.to ?? 'anyone'} with subject ${String(match.subject ?? '(any)')}`, timeout, intervals: [100, 250, 500, 1000] },
      )
      .not.toBe('')
    return this.get(found!.ID)
  },

  /** Asserts nothing arrives for `to` that matches; used after the event that must not send mail has fully completed. */
  async count(match: MailMatch): Promise<number> {
    const query = match.to ? `to:${match.to}` : ''
    return (await this.list(query)).filter((m) =>
      match.subject === undefined ? true : typeof match.subject === 'string' ? m.Subject.includes(match.subject) : match.subject.test(m.Subject),
    ).length
  },

  /** Every http(s) URL in a message body, in order, without trailing punctuation. */
  links(msg: MailMessage): string[] {
    const text = `${msg.Text}\n${msg.HTML}`
    const found = text.match(/https?:\/\/[^\s"'<>)\]]+/g) ?? []
    return [...new Set(found.map((u) => u.replace(/[.,;]+$/, '').replaceAll('&amp;', '&')))]
  },
}
