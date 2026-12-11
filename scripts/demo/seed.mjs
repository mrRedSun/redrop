// Seed through the production API and CLI, never fixture endpoints or storage.
import assert from 'node:assert/strict'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { DemoApi } from './api.mjs'
import { makeMedia } from './media.mjs'
import { startTunnel } from './tunnel.mjs'
import { createVisitor } from './visits.mjs'

export async function seedDemo(runtime, { app, content, setupToken }) {
  const api = new DemoApi(app)
  const password = 'demo-garden-only-2026'
  const sessions = await createAccounts(api, setupToken, password)
  const { value: token } = await api.createToken(
    'Garden notebook agent',
    sessions['demo-gardener'],
  )
  await api.createToken('Weekly report job', sessions['demo-gardener'])
  await api.createToken('Local development', sessions['demo-admin'])

  const cliEnv = { ...runtime.env, REDROP_URL: app, REDROP_TOKEN: token.secret }
  const cli = (...args) =>
    runtime.command(path.join(runtime.work, 'redrop'), args, { env: cliEnv })
  const contentDirectory = path.join(runtime.root, 'scripts/demo/content')
  const artifacts = {}
  async function share(name, filename, ...flags) {
    artifacts[name] = JSON.parse(
      await cli('share', filename, ...flags, '--json'),
    )
    // Storage timestamps have second precision. Preserve newest-first order
    // without relying on tied timestamps or random IDs.
    await delay(1050)
    return artifacts[name]
  }

  await mkdir(path.join(runtime.work, 'media'))
  await makeMedia(path.join(runtime.work, 'media'))
  await publishReport(runtime.work, contentDirectory, share, cli)
  await publishExamples(runtime.work, contentDirectory, share)

  const visit = createVisitor(app)
  await addReportActivity(visit, artifacts.report.url)
  await api.report(
    artifacts.site.url,
    'Fictional moderation exercise: please review whether this outdated opening time should stay published.',
  )

  artifacts.tunnel = await startTunnel(runtime, cliEnv)
  await visit(artifacts.tunnel.url)
  await delay(1050)

  const transcript = await captureTranscript(cli, contentDirectory)
  await waitForExpiry(cli, artifacts.expired.id)
  return {
    app,
    content,
    artifacts,
    sessions,
    password,
    clock: new Date().toISOString(),
    transcript,
  }
}

async function createAccounts(api, setupToken, password) {
  const admin = await api.setup(setupToken, {
    username: 'demo-admin',
    password,
  })
  const sessions = { 'demo-admin': admin.cookie }
  for (const username of ['demo-gardener', 'demo-reviewer']) {
    const { value: invite } = await api.invite(username, admin.cookie)
    const token = new URL(invite.url).pathname.split('/').pop()
    sessions[username] = (
      await api.acceptInvite(token, { username, password })
    ).cookie
  }
  return sessions
}

async function publishReport(work, contentDirectory, share, cli) {
  const reportHTML = await readFile(
    path.join(contentDirectory, 'report.html'),
    'utf8',
  )
  const firstVersion = reportHTML
    .replace('Next experiment', 'Next question')
    .replace(
      'Weekly garden visits keep growing',
      'A first look at garden visits',
    )
  const secondVersion = reportHTML.replace(
    'Try one evening session each week.',
    'Try evening sessions.',
  )
  await writeFile(path.join(work, 'report-v1.html'), firstVersion)
  await writeFile(path.join(work, 'report-v2.html'), secondVersion)
  const report = await share(
    'report',
    path.join(work, 'report-v1.html'),
    '--title',
    'Spring garden review',
    '--feedback',
    '--old-versions',
    '--note',
    'First six months of the pilot',
  )
  await cli(
    'update',
    report.id,
    path.join(work, 'report-v2.html'),
    '--note',
    'Add the monthly visit breakdown',
  )
  await cli(
    'update',
    report.id,
    path.join(contentDirectory, 'report.html'),
    '--note',
    'Clarify the evening-session experiment',
  )
}

async function publishExamples(work, contentDirectory, share) {
  await share(
    'site',
    path.join(contentDirectory, 'site'),
    '--title',
    'Open garden / visitor guide',
    '--browse-files',
  )
  await share(
    'markdown',
    path.join(contentDirectory, 'notes.md'),
    '--title',
    'Research notes / April plans',
  )
  await share(
    'image',
    path.join(contentDirectory, 'poster.png'),
    '--title',
    'Open garden / poster',
  )
  await share(
    'media',
    path.join(work, 'media/garden-chord.wav'),
    '--title',
    'Garden sessions / opening chord',
  )
  await share(
    'pdf',
    path.join(work, 'media/spring-review.pdf'),
    '--title',
    'Spring review / printable brief',
  )
  await share(
    'code',
    path.join(contentDirectory, 'source'),
    '--title',
    'Fieldnotes / visit counter',
  )
  await share(
    'password',
    path.join(contentDirectory, 'notes.md'),
    '--title',
    'Committee briefing / password required',
    '--password',
    'garden-review',
  )
  await share(
    'limited',
    path.join(contentDirectory, 'poster.png'),
    '--title',
    'Print proof / three visits',
    '--max-views',
    '3',
  )
  await share(
    'expired',
    path.join(contentDirectory, 'notes.md'),
    '--title',
    'Winter planning / expired',
    '--ttl',
    '1s',
  )
  await share(
    'e2e',
    path.join(contentDirectory, 'notes.md'),
    '--title',
    'Private committee notes',
    '--e2e',
  )
}

async function addReportActivity(visit, reportUrl) {
  await visit(reportUrl)
  await visit(reportUrl, {
    ip: '198.51.100.24',
    agent: 'Mozilla/5.0 DemoBrowser/2.0',
  })
  await visit(reportUrl, {
    ip: '203.0.113.18',
    agent: 'Slackbot-LinkExpanding 1.0',
  })
  const comments = [
    {
      name: 'Demo reviewer',
      body: 'The monthly breakdown makes the trend much clearer. Can we try Thursday evenings first?',
      quote: {
        exact: 'Try one evening session each week.',
        prefix: '',
        suffix: '',
      },
    },
    {
      name: 'Demo volunteer',
      body: 'The welcome sheet is ready to print. I will bring copies on Saturday.',
    },
  ]
  for (const comment of comments) {
    await visit(reportUrl + '__redrop/feedback', {
      body: { ...comment, version: 3, page: '/' },
    })
  }
}

async function captureTranscript(cli, contentDirectory) {
  // Real CLI output, unmodified. Only the command's displayed path is relative.
  const prompt =
    '$ redrop share ./report.html --title "Spring garden review / CLI demo" --feedback\n'
  const output = await cli(
    'share',
    path.join(contentDirectory, 'report.html'),
    '--title',
    'Spring garden review / CLI demo',
    '--feedback',
  )
  return prompt + output
}

async function waitForExpiry(cli, artifactId) {
  for (let attempt = 0; attempt < 30; attempt++) {
    const artifact = JSON.parse(await cli('info', artifactId, '--json'))
    if (artifact.status === 'expired') return
    await delay(100)
  }
  assert.fail('short-lived demo artifact did not expire')
}
