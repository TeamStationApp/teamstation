import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'

import { masonHomesOf } from '../mason.mjs'
import { fakeRemote } from './fakeRemote.mjs'
import {
  execFile,
  MACHINE_ID,
  NOT_FOUND,
  REFUSED,
  relayOnlySsh,
  remote,
  TIMED_OUT,
  UNREACHED,
  versionRefusal
} from './remote.mjs'

const ID = 'tm-abcdefgh23'

/** The run's Mason homes every mason ssh and scp runs under (../mason.mjs masonHomesOf): a scratch directory's, never ~/.mason. */
const HOMES = masonHomesOf(join(tmpdir(), 'remote-test-run'))
const HOMES_ENV = {
  MASON_DAEMON_HOME: HOMES.daemon,
  MASON_CONFIG: HOMES.config,
  HOME: HOMES.cli
}

/** An exec that records each call and answers `answer(args)`, else success. */
function recorder(answer = () => undefined) {
  const calls = []
  const exec = async (file, args, options = {}) => {
    calls.push({ file, args, options })
    return answer(args) ?? { code: 0, stdout: '', stderr: '' }
  }
  return { exec, calls }
}

const gone = pid => {
  try {
    process.kill(pid, 0)
    return false
  } catch {
    return true
  }
}

async function until(test, ms = 5000) {
  const end = Date.now() + ms
  while (!test()) {
    if (Date.now() > end) throw new Error('timed out')
    await new Promise(resolve => setTimeout(resolve, 20))
  }
}

describe('remote', () => {
  it('takes only a Mason test machine id', () => {
    assert.ok(MACHINE_ID.test(ID))
    assert.throws(
      () => remote('203.0.113.9', { mason: 'mason' }),
      /203\.0\.113\.9 is not a Mason test machine id/
    )
    assert.throws(
      () => remote(undefined, { mason: 'mason' }),
      /is not a Mason test machine id/
    )
  })

  it("runs commands and copies through mason ssh and mason scp, with the environment given and the run's Mason homes", async () => {
    const { exec, calls } = recorder(args =>
      args[0] === 'ssh' ? { code: 3, stdout: 'out', stderr: 'err' } : undefined
    )
    const host = remote(ID, {
      homes: HOMES,
      exec,
      mason: '/opt/mason',
      env: { MASON_TARGET: 'teamstation' }
    })
    assert.equal(host.machine, ID)
    assert.deepEqual(await host.ssh('bash -s', 'echo hi'), {
      code: 3,
      stdout: 'out',
      stderr: 'err'
    })
    await host.copyTo('/local/a.tgz', '/root/a.tgz')
    await host.copyBack('/root/b.log', '/local/b.log')
    assert.deepEqual(
      calls.map(call => [call.file, call.args, call.options]),
      [
        [
          '/opt/mason',
          ['ssh', ID, '--', 'bash -s'],
          {
            input: 'echo hi',
            env: { MASON_TARGET: 'teamstation', ...HOMES_ENV }
          }
        ],
        [
          '/opt/mason',
          ['scp', '/local/a.tgz', `${ID}:/root/a.tgz`],
          { env: { MASON_TARGET: 'teamstation', ...HOMES_ENV } }
        ],
        [
          '/opt/mason',
          ['scp', `${ID}:/root/b.log`, '/local/b.log'],
          { env: { MASON_TARGET: 'teamstation', ...HOMES_ENV } }
        ]
      ]
    )
    // With no environment given, only the run's Mason homes are added to this process's: HOME the run's CLI home, where mason keeps its ssh store.
    const bare = recorder()
    await remote(ID, { homes: HOMES, exec: bare.exec, mason: 'mason' }).copyTo(
      '/a',
      '/b'
    )
    assert.deepEqual(bare.calls[0].options, { env: HOMES_ENV })
  })

  it("runs no mason without the run's Mason homes, or with one inside ~/.mason: each call answers REFUSED, and waitForSsh fails at once", async () => {
    const home = mkdtempSync(join(tmpdir(), 'remote-home-'))
    const before = process.env.HOME
    // The account's home here is a temporary one: nothing touches the real ~/.mason.
    process.env.HOME = home
    try {
      const nothing = () => assert.fail('no mason runs')
      for (const homes of [
        undefined,
        { ...HOMES, daemon: '' },
        { ...HOMES, config: join(home, '.mason', 'config.json') },
        { ...HOMES, cli: join(home, '.mason') }
      ]) {
        const host = remote(ID, { homes, exec: nothing, mason: 'mason' })
        const ran = await host.ssh('true')
        assert.equal(ran.code, REFUSED)
        assert.match(
          ran.stderr,
          homes == null
            ? /the run's Mason homes for mason ssh and scp is not set/
            : /is not set|on a Mason node that is the node's own engine's/
        )
        assert.equal((await host.copyTo('/a', '/b')).code, REFUSED)
        await assert.rejects(
          host.waitForSsh({ pollMs: 1 }),
          new RegExp(`^Error: could not run mason to reach ${ID}: `)
        )
      }
    } finally {
      process.env.HOME = before
    }
  })

  it('gives exec its deadline: the one a call names, else the default remote was given, else none', async () => {
    const { exec, calls } = recorder()
    const host = remote(ID, {
      homes: HOMES,
      exec,
      mason: 'mason',
      timeoutMs: 5000
    })
    await host.ssh('true')
    await host.ssh('bash -s', 'echo hi', { timeoutMs: 60_000 })
    await host.copyTo('/a', '/b', { timeoutMs: 1_800_000 })
    await host.copyBack('/c', '/d')
    assert.deepEqual(
      calls.map(call => call.options),
      [
        { input: undefined, timeoutMs: 5000 },
        { input: 'echo hi', timeoutMs: 60_000 },
        { timeoutMs: 1_800_000 },
        { timeoutMs: 5000 }
      ].map(options => ({ ...options, env: HOMES_ENV }))
    )
    const bare = recorder()
    await remote(ID, { homes: HOMES, exec: bare.exec, mason: 'mason' }).ssh(
      'true',
      undefined,
      { timeoutMs: 30 }
    )
    assert.deepEqual(bare.calls[0].options, {
      input: undefined,
      timeoutMs: 30,
      env: HOMES_ENV
    })
  })

  it('runs the installed mason when none is given, and answers NOT_FOUND when there is none, which blocks waitForSsh', async () => {
    const { exec, calls } = recorder()
    let asked = 0
    const host = remote(ID, {
      homes: HOMES,
      exec,
      installed: async () => {
        asked++
        return '/opt/mason/2.8.0/bin/mason'
      }
    })
    await host.ssh('true')
    await host.copyBack('/a', '/b')
    assert.deepEqual(
      calls.map(call => call.file),
      ['/opt/mason/2.8.0/bin/mason', '/opt/mason/2.8.0/bin/mason']
    )
    assert.equal(asked, 2)
    const none = remote(ID, {
      homes: HOMES,
      exec: () => assert.fail('nothing runs'),
      installed: async () => Promise.reject(new Error('no mason here'))
    })
    assert.deepEqual(await none.ssh('true'), {
      code: NOT_FOUND,
      stdout: '',
      stderr: 'no mason here'
    })
    await assert.rejects(
      none.waitForSsh({ pollMs: 1 }),
      error =>
        error.name === 'Blocked' &&
        error.message ===
          'could not run mason to reach tm-abcdefgh23: no mason here'
    )
  })

  it("blocks on a host's refusal of mason's version, at the first try and from every call, naming mason update", async () => {
    const refusal =
      'This mason CLI (2.5.0) is older than the oldest host 2.8.0 accepts (2.7.0). Run `mason update`.'
    const { exec, calls } = recorder(() => ({
      code: 1,
      stdout: '',
      stderr: `${refusal}\n`
    }))
    const host = remote(ID, { homes: HOMES, exec, mason: '/old/bin/mason' })
    const refused = error =>
      error.name === 'Blocked' &&
      error.message === `the Mason host refuses /old/bin/mason: ${refusal}`
    await assert.rejects(host.waitForSsh({ pollMs: 1 }), refused)
    assert.equal(calls.length, 1)
    await assert.rejects(host.ssh('true'), refused)
    await assert.rejects(host.copyTo('/a', '/b'), refused)
    await assert.rejects(host.copyBack('/a', '/b'), refused)
    // A command that only prints such a line, and succeeds, is no refusal.
    const said = recorder(() => ({ code: 0, stdout: '', stderr: refusal }))
    assert.equal(
      (
        await remote(ID, { homes: HOMES, exec: said.exec, mason: 'mason' }).ssh(
          'true'
        )
      ).code,
      0
    )
    assert.equal(versionRefusal(`a rig: Error: ${refusal} (exit 1)`), refusal)
    assert.equal(
      versionRefusal(
        'This mason CLI (3.0.0) speaks Mason 3; this host runs 2.8.0. Run `mason update`.'
      ),
      'This mason CLI (3.0.0) speaks Mason 3; this host runs 2.8.0. Run `mason update`.'
    )
    assert.equal(versionRefusal('HTTP 404: No test machine'), undefined)
    assert.equal(versionRefusal(undefined), undefined)
  })

  it('answers TIMED_OUT for a mason that never exits, and ends its process group', async () => {
    // A stand-in for a stalled `mason ssh`: a shell that never exits, with a child of its own.
    const mason = join(mkdtempSync(join(tmpdir(), 'remote-test-')), 'mason')
    writeFileSync(
      mason,
      '#!/bin/sh\necho "$$"\nsleep 30 &\necho "$!"\nwait\n',
      { mode: 0o700 }
    )
    const started = Date.now()
    const ran = await remote(ID, { homes: HOMES, mason, timeoutMs: 300 }).ssh(
      'true'
    )
    assert.ok(Date.now() - started < 5000)
    assert.equal(ran.code, TIMED_OUT)
    assert.equal(
      ran.stderr,
      `${mason} did not finish within 300 ms: its process group was killed\n`
    )
    const pids = ran.stdout.trim().split('\n').map(Number)
    assert.equal(pids.length, 2)
    await new Promise(resolve => setTimeout(resolve, 100))
    for (const pid of pids)
      assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' })
  })

  it('waits for the machine to answer, and gives up after its tries', async () => {
    let downs = 2
    const { exec, calls } = recorder(() =>
      downs-- > 0
        ? {
            code: UNREACHED,
            stdout: '',
            stderr: 'Connection closed by UNKNOWN port 65535'
          }
        : undefined
    )
    await remote(ID, { homes: HOMES, exec, mason: 'mason' }).waitForSsh({
      pollMs: 1
    })
    assert.equal(calls.length, 3)
    assert.deepEqual(calls[0].args, ['ssh', ID, '--', 'true'])
    const down = recorder(() => ({
      code: 1,
      stdout: '',
      stderr: `mason: machine ${ID} is not connected\n`
    }))
    await assert.rejects(
      remote(ID, { homes: HOMES, exec: down.exec, mason: 'mason' }).waitForSsh({
        tries: 2,
        pollMs: 1
      }),
      new RegExp(
        `${ID} did not answer through mason ssh: mason: machine ${ID} is not connected$`
      )
    )
    assert.equal(down.calls.length, 2)
    // A mason that could not be run fails at once, with its reason.
    const missing = recorder(() => ({
      code: NOT_FOUND,
      stdout: '',
      stderr: 'Error: spawn mason ENOENT'
    }))
    await assert.rejects(
      remote(ID, {
        homes: HOMES,
        exec: missing.exec,
        mason: 'mason'
      }).waitForSsh({ pollMs: 1 }),
      new RegExp(
        `^Blocked: could not run mason to reach ${ID}: Error: spawn mason ENOENT$`
      )
    )
    assert.equal(missing.calls.length, 1)
  })

  it('bounds each try, so a try that stalls on the relay counts as one that failed', async () => {
    // An exec that never answers, unless a deadline ends it as execFile would.
    const calls = []
    const exec = async (_file, _args, options) => {
      calls.push(options)
      if (options.timeoutMs == null) return await new Promise(() => undefined)
      return await new Promise(resolve =>
        setTimeout(
          () =>
            resolve({
              code: TIMED_OUT,
              stdout: '',
              stderr: `mason did not finish within ${options.timeoutMs} ms: its process group was killed\n`
            }),
          options.timeoutMs
        )
      )
    }
    await assert.rejects(
      remote(ID, { homes: HOMES, exec, mason: 'mason' }).waitForSsh({
        tries: 3,
        pollMs: 1,
        tryTimeoutMs: 20
      }),
      new RegExp(
        `${ID} did not answer through mason ssh: mason did not finish within 20 ms`
      )
    )
    assert.deepEqual(calls, [
      { input: undefined, timeoutMs: 20, env: HOMES_ENV },
      { input: undefined, timeoutMs: 20, env: HOMES_ENV },
      { input: undefined, timeoutMs: 20, env: HOMES_ENV }
    ])
    // Thirty seconds a try unless told otherwise.
    const { exec: quick, calls: asked } = recorder()
    await remote(ID, {
      homes: HOMES,
      exec: quick,
      mason: 'mason',
      timeoutMs: 5000
    }).waitForSsh()
    assert.deepEqual(asked[0].options, {
      input: undefined,
      timeoutMs: 30_000,
      env: HOMES_ENV
    })
  })
})

describe('relayOnlySsh', () => {
  it('admits SSH from the address the init script was reached from', async () => {
    const { stdout } = await execFile(
      'bash',
      ['-c', `ufw() { echo "$@"; }; ${relayOnlySsh()}`],
      { env: { SSH_CLIENT: '198.51.100.7 51234 22' } }
    )
    assert.equal(stdout, 'allow proto tcp from 198.51.100.7 to any port 22\n')
  })

  it('admits nothing where no relay connection ran it, and lets the script enable the firewall after', async () => {
    const ran = await execFile('env', [
      '-u',
      'SSH_CLIENT',
      'sh',
      '-c',
      `set -e; ufw() { echo "$@"; }; ufw --force reset; ${relayOnlySsh()}; ufw --force enable`
    ])
    assert.equal(ran.code, 0)
    assert.equal(ran.stdout, '--force reset\n--force enable\n')
    assert.equal(
      ran.stderr,
      'relay-only ssh: no SSH_CLIENT, so no relay to admit; 22 stays shut\n'
    )
  })
})

describe('execFile', () => {
  it('answers a program that ends within its deadline as it ended, keeping what it wrote', async () => {
    const ran = await execFile('sh', ['-c', 'echo out; echo err >&2; exit 3'], {
      timeoutMs: 10_000
    })
    assert.deepEqual(ran, { code: 3, stdout: 'out\n', stderr: 'err\n' })
    const late = await execFile(
      'sh',
      ['-c', 'printf partial >&2; exec sleep 30'],
      { timeoutMs: 200 }
    )
    assert.deepEqual(late, {
      code: TIMED_OUT,
      stdout: '',
      stderr:
        'partial\nsh did not finish within 200 ms: its process group was killed\n'
    })
  })

  it('ends a timed program’s group when the process is signalled while it runs, and lets it go after', async () => {
    const counts = () =>
      ['SIGINT', 'SIGTERM', 'SIGHUP'].map(name => process.listenerCount(name))
    let heard = 0
    const mine = () => {
      heard++
    }
    process.on('SIGTERM', mine)
    const before = counts()
    try {
      // A shell with a child of its own, as `mason scp` has its ssh.
      const running = execFile(
        'sh',
        ['-c', 'echo "$$"; sleep 30 & echo "$!"; wait'],
        { timeoutMs: 60_000 }
      )
      await until(() => counts()[0] === before[0] + 1)
      await new Promise(resolve => setTimeout(resolve, 200))
      process.kill(process.pid, 'SIGTERM')
      await until(() => heard === 1)
      const ran = await running
      assert.notEqual(ran.code, 0)
      const pids = ran.stdout.trim().split('\n').map(Number)
      assert.equal(pids.length, 2)
      await until(() => pids.every(gone))
      assert.deepEqual(counts(), before)
      // One that ends by itself is let go: no listener stays.
      assert.equal((await execFile('true', [], { timeoutMs: 10_000 })).code, 0)
      assert.deepEqual(counts(), before)
    } finally {
      process.removeListener('SIGTERM', mine)
    }
  })

  it('adds the environment given to this process’s', async () => {
    const { stdout } = await execFile(
      'node',
      [
        '-e',
        'process.stdout.write(process.env.REMOTE_TEST_A + process.env.PATH.length)'
      ],
      { env: { REMOTE_TEST_A: 'a' } }
    )
    assert.equal(stdout, `a${process.env.PATH.length}`)
  })
})

describe('fakeRemote', () => {
  it('records each call and answers what it is told', async () => {
    const { remoteFor, calls } = fakeRemote({
      answer: call =>
        call.op === 'ssh' && call.args[0] === 'false'
          ? { code: 1, stdout: '', stderr: 'no' }
          : undefined
    })
    const host = remoteFor(ID)
    assert.equal(host.machine, ID)
    assert.deepEqual(await host.ssh('true'), {
      code: 0,
      stdout: '',
      stderr: ''
    })
    assert.deepEqual(await host.ssh('false', 'in'), {
      code: 1,
      stdout: '',
      stderr: 'no'
    })
    await host.copyTo('/a', '/b')
    await host.copyBack('/c', '/d')
    await host.waitForSsh({ pollMs: 1 })
    assert.deepEqual(calls, [
      { machine: ID, op: 'ssh', args: ['true'] },
      { machine: ID, op: 'ssh', args: ['false', 'in'] },
      { machine: ID, op: 'copyTo', args: ['/a', '/b'] },
      { machine: ID, op: 'copyBack', args: ['/c', '/d'] },
      { machine: ID, op: 'waitForSsh', args: [{ pollMs: 1 }] }
    ])
    assert.throws(
      () => remoteFor('tester@203.0.113.9'),
      /is not a Mason test machine id/
    )
    const failing = fakeRemote({
      answer: () => {
        throw new Error('relay down')
      }
    })
    await assert.rejects(failing.remoteFor(ID).waitForSsh(), /relay down/)
  })
})
