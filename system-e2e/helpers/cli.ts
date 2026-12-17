import { spawn, type ChildProcessByStdio } from 'node:child_process'
import { mkdirSync } from 'node:fs'
import type { Readable, Writable } from 'node:stream'
import { env } from './env'

export interface CliResult {
  /** Exit code; null when the process was killed by a signal. */
  code: number | null
  stdout: string
  stderr: string
}

export interface RunOptions {
  /** Added to the CLI's environment; undefined removes a variable. */
  env?: Record<string, string | undefined>
  /** Written to stdin, which is then closed. */
  input?: string
  cwd?: string
  /** Kills the process after this long (default 60s). */
  timeoutMs?: number
  /** Run this binary instead of the image's CLI. */
  bin?: string
}

/** A CLI process that keeps running (watch, tunnel, review wait). */
export class Running {
  private out = ''
  private err = ''
  private waiters: Array<() => void> = []
  readonly exited: Promise<CliResult>

  constructor(private readonly child: ChildProcessByStdio<Writable, Readable, Readable>) {
    child.stdout.setEncoding('utf8')
    child.stderr.setEncoding('utf8')
    child.stdout.on('data', (d: string) => this.append('out', d))
    child.stderr.on('data', (d: string) => this.append('err', d))
    this.exited = new Promise((resolve, reject) => {
      child.on('error', reject)
      child.on('close', (code) => {
        resolve({ code, stdout: this.out, stderr: this.err })
        this.wake()
      })
    })
    this.exited.catch(() => undefined)
  }

  private append(which: 'out' | 'err', data: string) {
    if (which === 'out') this.out += data
    else this.err += data
    this.wake()
  }

  private wake() {
    for (const w of this.waiters.splice(0)) w()
  }

  get stdout(): string {
    return this.out
  }
  get stderr(): string {
    return this.err
  }
  get hasExited(): boolean {
    return this.child.exitCode !== null || this.child.signalCode !== null
  }

  /** Resolves with the first match of `pattern` in stdout or stderr, which may already have been printed. */
  async waitForOutput(pattern: RegExp, timeoutMs = 30_000): Promise<RegExpMatchArray> {
    const deadline = Date.now() + timeoutMs
    for (;;) {
      const m = pattern.exec(`${this.out}\n${this.err}`)
      if (m) return m
      if (this.hasExited) throw new Error(`process exited (${this.child.exitCode ?? this.child.signalCode}) before printing ${pattern}\nstdout: ${this.out}\nstderr: ${this.err}`)
      const left = deadline - Date.now()
      if (left <= 0) throw new Error(`timed out after ${timeoutMs}ms waiting for ${pattern}\nstdout: ${this.out}\nstderr: ${this.err}`)
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, left)
        this.waiters.push(() => {
          clearTimeout(timer)
          resolve()
        })
      })
    }
  }

  write(data: string) {
    this.child.stdin.write(data)
  }

  /** Sends a signal and resolves with the final result. */
  async stop(signal: NodeJS.Signals = 'SIGTERM'): Promise<CliResult> {
    if (!this.hasExited) this.child.kill(signal)
    return this.exited
  }
}

/**
 * The redrop CLI as a user runs it: its own HOME and config file, none of the
 * runner's REDROP_* variables, and the test CA for TLS. Each instance is
 * isolated, so specs never share saved logins.
 */
export class Cli {
  readonly home: string
  readonly configPath: string

  constructor(
    readonly dir: string,
    private readonly bin = env.cli,
  ) {
    this.home = `${dir}/home`
    this.configPath = `${dir}/redrop-cli.json`
    mkdirSync(this.home, { recursive: true })
  }

  environment(extra: Record<string, string | undefined> = {}): NodeJS.ProcessEnv {
    const base: Record<string, string | undefined> = {
      PATH: process.env.PATH,
      HOME: this.home,
      LANG: 'C.UTF-8',
      TMPDIR: process.env.TMPDIR,
      REDROP_CONFIG: this.configPath,
      SSL_CERT_FILE: process.env.SSL_CERT_FILE,
      NO_COLOR: '1',
    }
    const merged = { ...base, ...extra }
    return Object.fromEntries(Object.entries(merged).filter(([, v]) => v !== undefined)) as NodeJS.ProcessEnv
  }

  private launch(args: string[], opts: RunOptions) {
    return spawn(opts.bin ?? this.bin, args, { cwd: opts.cwd, env: this.environment(opts.env), stdio: ['pipe', 'pipe', 'pipe'] })
  }

  /** Runs to completion and returns the exit code and both streams. */
  async run(args: string[], opts: RunOptions = {}): Promise<CliResult> {
    const child = this.launch(args, opts)
    const running = new Running(child)
    child.stdin.on('error', () => undefined)
    child.stdin.end(opts.input ?? '')
    const timer = setTimeout(() => child.kill('SIGKILL'), opts.timeoutMs ?? 60_000)
    try {
      return await running.exited
    } finally {
      clearTimeout(timer)
    }
  }

  /** Runs and requires exit code 0. */
  async ok(args: string[], opts: RunOptions = {}): Promise<CliResult> {
    const r = await this.run(args, opts)
    if (r.code !== 0) throw new Error(`redrop ${args.join(' ')} exited ${r.code}\nstdout: ${r.stdout}\nstderr: ${r.stderr}`)
    return r
  }

  /** Runs with --json, requires exit code 0 and parses stdout. */
  async json<T>(args: string[], opts: RunOptions = {}): Promise<T> {
    const r = await this.ok([...args, '--json'], opts)
    try {
      return JSON.parse(r.stdout) as T
    } catch (err) {
      throw new Error(`redrop ${args.join(' ')} --json printed invalid JSON (${String(err)}): ${r.stdout}\nstderr: ${r.stderr}`)
    }
  }

  /** Starts a process that keeps running; stdin stays open for write(). */
  start(args: string[], opts: RunOptions = {}): Running {
    return new Running(this.launch(args, opts))
  }

  /** Saves a login the way `redrop login` does, with the token on stdin. */
  async login(url: string, token: string): Promise<void> {
    await this.ok(['login', '--url', url, '--token-stdin'], { input: `${token}\n` })
  }
}
