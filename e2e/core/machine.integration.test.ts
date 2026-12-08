import { type ChildProcess, spawn } from 'node:child_process'
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  writeFileSync
} from 'node:fs'
import { connect } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { expect } from 'chai'
import { describe, it } from 'mocha'

import { type MachineDeps, machineRemote, sshConfigFile } from './machine'
import { ROOT } from './manifest'
import { withFakeMasonHomes } from './masonHomeFakes'

const MACHINE = 'tm-abcdefgh23'

/**
 * A stand-in for `mason`, run as a real process: it records its pid and argv,
 * runs `ssh <id> -- <command>` in a shell of its own (printing that shell's
 * pid on stderr), copies for `scp` with the `<id>:` side read as a local
 * path, prints a block for `ssh-config`, and for `--forward <port>:<remote>`
 * listens on the port: once and then exits 255 while `FAKE_MASON_DROP_ONCE`
 * names a marker file that is not there yet.
 */
const FAKE_MASON = `#!/usr/bin/env node
const { appendFileSync, copyFileSync, existsSync, writeFileSync } = require('node:fs')
const { createServer } = require('node:net')
const { spawn } = require('node:child_process')
const argv = process.argv.slice(2)
const { HOME: home, MASON_DAEMON_HOME: daemonHome, MASON_CONFIG: config } = process.env
appendFileSync(process.env.FAKE_MASON_LOG, JSON.stringify({ pid: process.pid, argv, home, daemonHome, config }) + '\\n')
const local = side => side.replace(/^tm-[a-z2-7]{10}:/, '')
if (argv[0] === 'ssh-config') {
  process.stdout.write('Host tm-*\\n  User root\\n')
} else if (argv[0] === 'scp') {
  copyFileSync(local(argv[1]), local(argv[2]))
} else if (argv[0] === 'ssh' && argv[2] === '--forward') {
  const port = Number(argv[3].split(':')[0])
  const server = createServer(socket => {
    // A probe that hangs up at once resets the socket: no crash of ours.
    socket.on('error', () => undefined)
    socket.end('fake postgres\\n')
  })
  server.listen(port, '127.0.0.1')
  const marker = process.env.FAKE_MASON_DROP_ONCE
  if (marker != null && marker !== '' && !existsSync(marker)) {
    writeFileSync(marker, '')
    setTimeout(() => process.exit(255), 400)
  }
} else if (argv[0] === 'ssh' && argv[2] === '--') {
  const shell = spawn('/bin/sh', ['-c', argv[3]], { stdio: 'inherit' })
  process.stderr.write('fake-shell ' + shell.pid + '\\n')
  shell.on('exit', code => process.exit(code ?? 1))
} else {
  process.stderr.write('fake mason: ' + argv.join(' ') + '\\n')
  process.exit(2)
}
`

interface Scratch {
  dir: string
  log: string
  deps: MachineDeps
}

function scratch(env: Record<string, string> = {}): Scratch {
  const dir = mkdtempSync(join(tmpdir(), 'e2e-mason-fake-'))
  const mason = join(dir, 'mason')
  writeFileSync(mason, FAKE_MASON)
  chmodSync(mason, 0o755)
  const log = join(dir, 'mason.log')
  writeFileSync(log, '')
  return {
    dir,
    log,
    deps: { mason, env: { FAKE_MASON_LOG: log, ...env }, probeMs: 50 }
  }
}

/** What the fake `mason` was run with, in order, and its pid each time. */
interface Run {
  pid: number
  argv: string[]
  home?: string
  daemonHome?: string
  config?: string
}

function runs(log: string): Run[] {
  return readFileSync(log, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map(line => JSON.parse(line) as Run)
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== 'ESRCH'
  }
}

const wait = async (ms: number): Promise<void> => {
  await new Promise(resolve => setTimeout(resolve, ms))
}

/** Whether `pid` is gone within `ms`. */
async function gone(pid: number, ms = 3000): Promise<boolean> {
  const until = Date.now() + ms
  while (alive(pid)) {
    if (Date.now() >= until) return false
    await wait(50)
  }
  return true
}

async function answers(port: number): Promise<boolean> {
  return await new Promise(resolve => {
    const socket = connect({ host: '127.0.0.1', port })
    socket.once('connect', () => {
      socket.destroy()
      resolve(true)
    })
    socket.once('error', () => {
      resolve(false)
    })
  })
}

/** Lines `child` printed on `stream` once one matches `pattern`. */
async function printed(
  child: ChildProcess,
  stream: 'stdout' | 'stderr',
  pattern: RegExp
): Promise<RegExpExecArray> {
  return await new Promise((resolve, reject) => {
    let text = ''
    const timer = setTimeout(() => {
      reject(new Error(`never printed ${String(pattern)}: ${text}`))
    }, 10000)
    child[stream]?.on('data', (bytes: Buffer) => {
      text += String(bytes)
      const match = pattern.exec(text)
      if (match != null) {
        clearTimeout(timer)
        resolve(match)
      }
    })
  })
}

/**
 * A node process that opens a forward through the fake and prints its port,
 * then exits at once (`exit`) or waits to be signalled (`wait`).
 */
function holder(fake: Scratch, mode: 'exit' | 'wait'): ChildProcess {
  const script = join(fake.dir, `holder-${mode}.ts`)
  writeFileSync(
    script,
    `import { machineRemote } from ${JSON.stringify(join(ROOT, 'e2e/core/machine'))}
void machineRemote(${JSON.stringify(MACHINE)}, ${JSON.stringify(fake.deps)})
  .forward(5432)
  .then(forward => {
    console.log('forward ' + forward.port)
    if (${JSON.stringify(mode)} === 'exit') process.exit(0)
    setInterval(() => undefined, 1000)
  })
`
  )
  return spawn(process.execPath, ['-r', 'sucrase/register', script], {
    cwd: ROOT,
    stdio: ['ignore', 'pipe', 'pipe']
  })
}

async function exited(
  child: ChildProcess
): Promise<{ code: number | null; signal: NodeJS.Signals | null }> {
  if (child.exitCode != null || child.signalCode != null) {
    return { code: child.exitCode, signal: child.signalCode }
  }
  return await new Promise(resolve => {
    child.once('exit', (code, signal) => {
      resolve({ code, signal })
    })
  })
}

describe("a stack's Mason machine, through a real mason process", function () {
  // The run's Mason homes, as the runner hands them: never ~/.mason.
  const masonHomes = withFakeMasonHomes()
  this.timeout(60000)

  it('runs a command with its stdin, and keeps its exit code', async function () {
    const fake = scratch()
    const remote = machineRemote(MACHINE, fake.deps)
    const ran = await remote.ssh('cat; exit 7', { input: 'from stdin\n' })
    expect(ran.code).equals(7)
    expect(ran.stdout).equals('from stdin\n')
    expect(ran.stderr).matches(/^fake-shell \d+\n$/)
    expect(await remote.run('echo ok')).equals('ok\n')
    expect(runs(fake.log).map(run => run.argv)).deep.equals([
      ['ssh', MACHINE, '--', 'cat; exit 7'],
      ['ssh', MACHINE, '--', 'echo ok']
    ])
  })

  it('copies both ways through mason scp', async function () {
    const fake = scratch()
    const remote = machineRemote(MACHINE, fake.deps)
    const from = join(fake.dir, 'from.txt')
    const there = join(fake.dir, 'there.txt')
    const back = join(fake.dir, 'back.txt')
    writeFileSync(from, 'payload\n')
    expect((await remote.copyTo(from, there)).code).equals(0)
    expect((await remote.copyBack(there, back)).code).equals(0)
    expect(readFileSync(back, 'utf8')).equals('payload\n')
    expect(runs(fake.log).map(run => run.argv)).deep.equals([
      ['scp', from, `${MACHINE}:${there}`],
      ['scp', `${MACHINE}:${there}`, back]
    ])
    expect(await remote.rsyncShell()).equals(
      `env HOME=${masonHomes.TS_E2E_MASON_HOME} ssh -F ${sshConfigFile(String(fake.deps.mason), { ...process.env, ...fake.deps.env })}`
    )
    // Each a client command: HOME is the run's TS_E2E_MASON_HOME, with the
    // run's other homes beside it, so nothing reaches ~/.mason.
    for (const run of runs(fake.log)) {
      expect(run.home).equals(masonHomes.TS_E2E_MASON_HOME)
      expect(run.daemonHome).equals(masonHomes.MASON_DAEMON_HOME)
      expect(run.config).equals(masonHomes.MASON_CONFIG)
    }
  })

  it('streams a follow, and end leaves neither mason nor its child running', async function () {
    const fake = scratch()
    const remote = machineRemote(MACHINE, fake.deps)
    const file = join(fake.dir, 'api.log')
    writeFileSync(file, 'old line\n')
    const follow = remote.follow(`tail -n 0 -F ${file}`)
    const shell = Number(
      (await printed(follow, 'stderr', /fake-shell (\d+)\n/))[1]
    )
    const seen = printed(follow, 'stdout', /new line\n/)
    // tail opens the file after the shell starts: write until it is seen.
    const writer = setInterval(() => {
      writeFileSync(file, 'new line\n', { flag: 'a' })
    }, 100)
    try {
      expect((await seen)[0]).equals('new line\n')
    } finally {
      clearInterval(writer)
    }
    const pid = Number(follow.pid)
    expect(alive(pid)).equals(true)
    expect(alive(shell)).equals(true)
    remote.end(follow)
    expect(await exited(follow)).deep.equals({ code: null, signal: 'SIGTERM' })
    expect(await gone(pid)).equals(true)
    expect(await gone(shell)).equals(true)
  })

  it('forwards a port that answers, and close leaves nothing listening', async function () {
    const fake = scratch()
    const forward = await machineRemote(MACHINE, fake.deps).forward(5432)
    expect(await answers(forward.port)).equals(true)
    const [run] = runs(fake.log)
    expect(run.argv).deep.equals([
      'ssh',
      MACHINE,
      '--forward',
      `${forward.port}:5432`
    ])
    await forward.close()
    expect(await answers(forward.port)).equals(false)
    expect(await gone(run.pid)).equals(true)
  })

  it('starts a dropped forward again on the same port', async function () {
    const marker = join(mkdtempSync(join(tmpdir(), 'e2e-mason-drop-')), 'once')
    const fake = scratch({ FAKE_MASON_DROP_ONCE: marker })
    const forward = await machineRemote(MACHINE, fake.deps).forward(5432, {
      restartMs: 100
    })
    for (let i = 0; i < 100 && runs(fake.log).length < 2; i++) await wait(50)
    for (let i = 0; i < 100 && !(await answers(forward.port)); i++) {
      await wait(50)
    }
    expect(existsSync(marker)).equals(true)
    expect(await answers(forward.port)).equals(true)
    expect(forward.ended()).equals(undefined)
    expect(runs(fake.log).map(run => run.argv[3])).deep.equals([
      `${forward.port}:5432`,
      `${forward.port}:5432`
    ])
    await forward.close()
    expect(await answers(forward.port)).equals(false)
  })

  it('ends a forward still open when its process exits', async function () {
    const fake = scratch()
    const child = holder(fake, 'exit')
    const port = Number((await printed(child, 'stdout', /forward (\d+)\n/))[1])
    expect(await exited(child)).deep.equals({ code: 0, signal: null })
    const [run] = runs(fake.log)
    expect(await gone(run.pid)).equals(true)
    expect(await answers(port)).equals(false)
  })

  it('ends a forward when its process is sent SIGTERM, and ends by it', async function () {
    const fake = scratch()
    const child = holder(fake, 'wait')
    const port = Number((await printed(child, 'stdout', /forward (\d+)\n/))[1])
    const [run] = runs(fake.log)
    expect(alive(run.pid)).equals(true)
    child.kill('SIGTERM')
    expect(await exited(child)).deep.equals({ code: null, signal: 'SIGTERM' })
    expect(await gone(run.pid)).equals(true)
    expect(await answers(port)).equals(false)
  })
})
