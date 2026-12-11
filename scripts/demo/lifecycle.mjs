// Track only this run's processes, listeners and private temporary state.
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { chmod, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'

async function stopProcess(child) {
  if (child.exitCode !== null || child.signalCode !== null) return
  const exited = once(child, 'exit')
  child.kill('SIGTERM')
  const force = setTimeout(() => child.kill('SIGKILL'), 5000)
  try {
    await exited
  } finally {
    clearTimeout(force)
  }
}

export async function createRuntime(root) {
  const work = await mkdtemp(path.join(tmpdir(), 'redrop-demo-'))
  // Browser wrappers may change UID. Keep sockets outside private state and
  // permit writes here without granting access to credentials in work.
  let scratch
  try {
    scratch = await mkdtemp(path.join(tmpdir(), 'redrop-demo-tmp-'))
    await chmod(scratch, 0o1777)
  } catch (error) {
    await rm(work, { recursive: true, force: true })
    if (scratch) await rm(scratch, { recursive: true, force: true })
    throw error
  }
  return new DemoRuntime(root, work, scratch)
}

class DemoRuntime {
  children = new Set()
  listeners = new Set()
  cleanupPromise = null

  constructor(root, work, scratch) {
    this.root = root
    this.work = work
    this.scratch = scratch
    this.env = {
      ...process.env,
      TMPDIR: scratch,
      REDROP_CONFIG: path.join(work, 'cli.json'),
      TZ: 'UTC',
    }
    this.onSignal = () => {
      void this.cleanup().then(() => process.exit(0))
    }
    for (const signal of ['SIGINT', 'SIGTERM']) {
      process.on(signal, this.onSignal)
    }
  }

  start(command, args, options = {}) {
    const child = spawn(command, args, {
      cwd: this.root,
      env: this.env,
      stdio: ['ignore', 'pipe', 'pipe'],
      ...options,
    })
    this.children.add(child)
    child.on('exit', () => this.children.delete(child))
    child.on('error', () => this.children.delete(child))
    return child
  }

  async command(command, args, options = {}) {
    const child = this.start(command, args, options)
    let stdout = ''
    let stderr = ''
    // Cap diagnostics. Never include arguments containing encrypted links.
    child.stdout?.on('data', (chunk) => {
      stdout = (stdout + chunk).slice(-1000000)
    })
    child.stderr?.on('data', (chunk) => {
      stderr = (stderr + chunk).slice(-4000)
    })
    const timer = setTimeout(() => {
      void stopProcess(child)
    }, 180000)
    try {
      const [code] = await once(child, 'exit')
      if (code !== 0) {
        throw new Error(
          `${path.basename(command)} ${args[0]} failed (${code}): ${stderr}`,
        )
      }
      return stdout
    } finally {
      clearTimeout(timer)
    }
  }

  ownListener(server) {
    this.listeners.add(server)
  }

  cleanup() {
    this.cleanupPromise ??= this.removeOwnedResources()
    return this.cleanupPromise
  }

  async removeOwnedResources() {
    await Promise.all([...this.children].map(stopProcess))
    for (const listener of this.listeners) {
      await new Promise((resolve) => listener.close(resolve))
    }
    await Promise.all(
      [this.work, this.scratch].map((directory) =>
        rm(directory, { recursive: true, force: true }),
      ),
    )
    for (const signal of ['SIGINT', 'SIGTERM']) {
      process.removeListener(signal, this.onSignal)
    }
  }
}
