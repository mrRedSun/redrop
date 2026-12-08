// Browser screenshot gate for phase 1. Uses the repository's existing Chromium
// over CDP approach, without a network-installed browser or test runtime.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, mkdir, readFile, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'

const [base, output] = process.argv.slice(2)
assert.match(base, /^http:\/\/127\.0\.0\.1:\d+$/)
const tokens = JSON.parse(await readFile(new URL('../design/tokens.json', import.meta.url), 'utf8'))
const profile = await mkdtemp(path.join(tmpdir(), 'redrop-theme-browser-'))
await mkdir(output, { recursive: true })
const chrome = spawn(process.env.CHROMIUM || 'chromium', ['--headless=new', '--no-sandbox', '--disable-gpu', '--no-first-run', '--remote-debugging-port=0', `--user-data-dir=${profile}`, 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] })
const sockets = new Set()
const deadline = setTimeout(() => chrome.kill('SIGKILL'), 110000)
const summary = []
function connect(url) {
  const ws = new WebSocket(url)
  sockets.add(ws)
  let id = 0
  const pending = new Map()
  const listeners = new Set()
  ws.onmessage = e => {
    const msg = JSON.parse(e.data)
    if (msg.id) {
      pending.get(msg.id)?.(msg)
      pending.delete(msg.id)
    } else for (const listener of listeners) listener(msg)
  }
  const ready = once(ws, 'open')
  return {
    ready,
    close: () => { sockets.delete(ws); ws.close() },
    on: listener => listeners.add(listener),
    async send(method, params = {}) {
      await ready
      const result = await new Promise((resolve, reject) => {
        const key = ++id
        const timer = setTimeout(() => { pending.delete(key); reject(new Error(`${method} timed out`)) }, 10000)
        pending.set(key, msg => { clearTimeout(timer); resolve(msg) })
        ws.send(JSON.stringify({ id: key, method, params }))
      })
      if (result.error) throw new Error(`${method}: ${result.error.message}`)
      return result.result
    },
  }
}
try {
  const endpoint = await new Promise((resolve, reject) => {
    let buffer = ''
    const timer = setTimeout(() => reject(new Error('Chromium did not start')), 15000)
    chrome.once('error', reject)
    chrome.once('exit', code => reject(new Error(`Chromium exited ${code}`)))
    chrome.stderr.on('data', data => {
      buffer = (buffer + data).slice(-8192)
      const match = /DevTools listening on (ws:\/\/\S+)/.exec(buffer)
      if (match) { clearTimeout(timer); resolve(match[1]) }
    })
  })
  const browser = connect(endpoint)
  for (const theme of ['light', 'dark']) for (const js of [true, false]) {
    const { browserContextId } = await browser.send('Target.createBrowserContext')
    const { targetId } = await browser.send('Target.createTarget', { url: 'about:blank', browserContextId })
    const page = connect(`ws://127.0.0.1:${new URL(endpoint).port}/devtools/page/${targetId}`)
    const violations = []
    page.on(msg => { if (msg.method === 'Log.entryAdded' && msg.params.entry.source === 'security') violations.push(msg.params.entry.text) })
    await page.send('Page.enable')
    await page.send('Log.enable')
    await page.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: theme }, { name: 'prefers-reduced-motion', value: 'reduce' }] })
    await page.send('Emulation.setScriptExecutionDisabled', { value: !js })
    const evaluate = async expression => {
      const result = await page.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
      if (result.exceptionDetails) throw new Error(JSON.stringify(result.exceptionDetails))
      return result.result.value
    }
    async function waitFor(expression) {
      const until = Date.now() + 10000
      while (Date.now() < until) {
        if (await evaluate(expression)) return
        await new Promise(resolve => setTimeout(resolve, 50))
      }
      throw new Error(`Page did not become ready: ${expression}`)
    }
    for (const width of [1280, 320]) for (const name of ['login', 'gate', 'text', 'image', 'audio', 'frame']) {
      // Framed artifact and dashboard get desktop captures. Card/media layouts
      // also get phone-width captures in both themes, with and without scripts.
      if (width === 320 && ['login', 'frame'].includes(name)) continue
      await page.send('Emulation.setDeviceMetricsOverride', { width, height: 800, deviceScaleFactor: 1, mobile: false })
      const route = name === 'login' ? '/login' : `/fixtures/${name}`
      await page.send('Page.navigate', { url: base + route })
      await waitFor(name === 'frame' ? `document.body?.classList.contains('rd-viewer') && document.readyState === 'complete'` : `location.pathname === ${JSON.stringify(route)} && document.readyState === 'complete'`)
      if (name === 'login') {
        await waitFor(js ? `!!document.querySelector('input[type=password]')` : `!!document.querySelector('noscript')`)
      }
      if (name === 'audio') {
        await waitFor(`document.querySelector('audio')?.readyState >= 1`)
        if (js) await waitFor(`!!document.querySelector('.rd-controls')`)
        else assert.equal(await evaluate(`document.querySelector('audio').controls`), true, 'native audio fallback')
      }
      if (name === 'image' && js) {
        await waitFor(`!!document.querySelector('.rd-size-options')`)
        await evaluate(`document.querySelector('.rd-size-options button:nth-child(2)').click()`)
        assert.equal(await evaluate(`document.querySelector('[data-file-viewer]').dataset.mediaMode`), 'actual', 'image actual-size mode survives token migration')
        await evaluate(`document.querySelector('.rd-size-options button').click()`)
      }
      if (width === 320 && ['image', 'audio'].includes(name)) assert.equal(await evaluate(`getComputedStyle(document.body).paddingLeft`), '16px', 'mobile media inset')
      if (name === 'frame') {
        await waitFor(`document.querySelector('iframe')?.contentDocument?.readyState === 'complete'`)
        assert.equal(await evaluate(`document.querySelector('iframe').contentDocument.styleSheets.length`), 0, 'no stylesheet enters uploaded artifact')
        // Activate the native popover with a real browser click, including
        // when page scripts are disabled, not by calling showPopover in JS.
        const point = await evaluate(`(() => { const r = document.querySelector('.rd-i').getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 } })()`)
        await page.send('Input.dispatchMouseEvent', { type: 'mousePressed', ...point, button: 'left', clickCount: 1 })
        await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...point, button: 'left', clickCount: 1 })
        await waitFor(`document.getElementById('rd-info').matches(':popover-open')`)
      }
      const expected = tokens.colors[tokens.themes[theme].foreground]
      const foreground = await evaluate(`getComputedStyle(document.documentElement).getPropertyValue('--rd-foreground').trim()`)
      assert.equal(foreground, `#${expected.map(v => v.toString(16).padStart(2, '0')).join('')}`, `${name} ${theme} generated foreground`)
      const surface = name === 'frame' ? '.rd-panel' : name === 'login' ? js ? '[data-slot=card]' : 'body' : '.card'
      const role = name === 'frame' ? 'popover' : name === 'login' && !js ? 'background' : 'card'
      const rgb = tokens.colors[tokens.themes[theme][role]]
      assert.equal(await evaluate(`getComputedStyle(document.querySelector(${JSON.stringify(surface)})).backgroundColor`), `rgb(${rgb.join(', ')})`, `${name} actual surface uses generated ${role}`)
      assert.equal(await evaluate(`document.documentElement.scrollWidth <= innerWidth`), true, `${name} ${width} no page overflow`)
      if (name === 'gate') {
        await evaluate(`document.documentElement.dataset.theme = '${theme === 'dark' ? 'light' : 'dark'}'`)
        const explicit = await evaluate(`getComputedStyle(document.documentElement).colorScheme`)
        assert.equal(explicit, theme === 'dark' ? 'light' : 'dark', 'explicit theme overrides system')
        await evaluate(`delete document.documentElement.dataset.theme`)
      }
      const file = `${name}-${theme}-${js ? 'js' : 'no-js'}-${width}.png`
      const { data } = await page.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false })
      await writeFile(path.join(output, file), Buffer.from(data, 'base64'))
      summary.push({ file, foreground })
    }
    assert.deepEqual(violations, [], 'production stylesheet and script CSP')
    page.close()
    await browser.send('Target.disposeBrowserContext', { browserContextId })
  }
  await writeFile(path.join(output, 'screenshots.json'), JSON.stringify(summary, null, 2) + '\n')
  console.log(`${summary.length} light/dark, JS/no-JS screenshots passed; dashboard, gate, source, image, audio and frame. Output: ${output}`)
} finally {
  clearTimeout(deadline)
  for (const ws of sockets) ws.close()
  if (chrome.exitCode === null && chrome.signalCode === null) {
    const exited = once(chrome, 'exit')
    chrome.kill('SIGTERM')
    const forceStop = setTimeout(() => chrome.kill('SIGKILL'), 3000)
    await exited
    clearTimeout(forceStop)
  }
  await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
}
