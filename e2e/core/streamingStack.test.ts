import { EventEmitter } from 'node:events'
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'

import { expect } from 'chai'

import type { MachineRemote } from './machine'
import { machineRemote } from './machine'
import { withFakeMasonHomes } from './masonHomeFakes'
import { BlockedError, HarnessError } from './result'
import {
  attachedLegacyStack,
  followCommand,
  mirrorCommands,
  mirrorsIn,
  nodeDatabaseUrl,
  requireStreamingHandle,
  type StreamingHandle,
  streamingStackEnv
} from './streamingStack'

const MACHINE = 'tm-abcdefgh23'

const HANDLE: StreamingHandle = {
  version: 4,
  id: 'streamtest-1',
  origin: 'https://streamtest.example.test',
  api: 'https://streamtest.example.test/api/v1/',
  machine: MACHINE,
  serverLog: '/example/api.log',
  hlsRoot: '/example/hls/',
  databaseUrl: 'postgres://u:p@127.0.0.1:5432/ts'
}

function thrown(run: () => unknown): Error {
  try {
    run()
  } catch (error) {
    return error as Error
  }
  throw new Error('expected a throw')
}

const wait = async (ms: number): Promise<void> => {
  await new Promise(resolve => setTimeout(resolve, ms))
}

/** A child that writes `out` and exits when killed, or at once when `exits`. */
function fakeChild(out: string, exits: boolean): any {
  const child: any = new EventEmitter()
  child.stdout = new PassThrough()
  child.stdout.write(out)
  child.exitCode = null
  child.signalCode = null
  child.kill = () => {
    child.emit('exit', 0)
  }
  if (exits) {
    setImmediate(() => {
      child.exitCode = 0
      child.emit('exit', 0)
    })
  }
  return child
}

/** A machine whose follows are `child()`'s, recording follows and ends. */
function fakeRemote(child: () => any): {
  remoteFor: (machine: string) => MachineRemote
  calls: string[]
} {
  const calls: string[] = []
  const remoteFor = (machine: string): MachineRemote =>
    ({
      machine,
      follow: (command: string) => {
        calls.push(`follow ${machine} ${command}`)
        return child()
      },
      end: () => {
        calls.push('end')
      },
      rsyncShell: async () => 'ssh -F /example/mason-ssh-config',
      rsyncSource: (path: string) =>
        `${machine}@${machine}:${path.replace(/\/$/, '')}/`
    }) as unknown as MachineRemote
  return { remoteFor, calls }
}

/** A child as `spawn` answers one for `machineRemote`: ssh-config prints its block. */
function masonChild(args: string[], pid: number, exits: boolean): any {
  const child = fakeChild('', false)
  child.pid = pid
  child.stderr = new PassThrough()
  child.stdin = new PassThrough()
  if (args[0] === 'ssh-config') {
    setImmediate(() => {
      child.stdout.end('Host tm-*\n')
      child.exitCode = 0
      child.emit('exit', 0)
      child.emit('close', 0)
    })
  } else if (exits) {
    setImmediate(() => {
      child.exitCode = 0
      child.emit('exit', 0)
    })
  }
  return child
}

const quiet = (): any => fakeChild('', true)

describe('the streaming scripts against an attached stack', function () {
  // The run's Mason homes, as the runner hands them: never ~/.mason.
  withFakeMasonHomes()
  it('needs the handle to name the API, machine, log, HLS root and database', function () {
    expect(requireStreamingHandle(HANDLE)).equals(HANDLE)
    const error = thrown(() =>
      requireStreamingHandle({
        version: 4,
        id: 'bare',
        origin: 'https://x.test',
        machine: ''
      })
    )
    expect(error).instanceOf(HarnessError)
    expect(error.message).includes(
      'no api, machine, serverLog, hlsRoot, databaseUrl'
    )
  })

  it('refuses a handle reached over its own SSH, and one naming no Mason machine', function () {
    const { machine, ...rest } = HANDLE
    const old = thrown(() =>
      requireStreamingHandle({ ...rest, ssh: 'stack@203.0.113.7' })
    )
    expect(old).instanceOf(HarnessError)
    expect(old.message).includes('its handle has no machine')
    expect(machine).equals(MACHINE)
    const other = thrown(() =>
      requireStreamingHandle({ ...HANDLE, machine: 'stack@203.0.113.7' })
    )
    expect(other).instanceOf(HarnessError)
    expect(other.message).includes(
      'names stack@203.0.113.7, which is not a Mason test machine id'
    )
  })

  it('points every origin at the stack, every file at its mirror here, and the database at its forward', function () {
    const mirrors = mirrorsIn('/m')
    const forwarded = {
      ...HANDLE,
      databaseUrl: 'postgres://u:p@127.0.0.1:40123/ts'
    }
    const env = streamingStackEnv(forwarded, mirrors)
    expect(env.TS_STREAM_API).equals('https://streamtest.example.test/api/v1')
    expect(env.TS_E2E_HOST).equals('https://streamtest.example.test')
    expect(env.TS_STREAM_WEB).equals(HANDLE.origin)
    expect(env.TS_E2E_DATABASE_URL).equals('postgres://u:p@127.0.0.1:40123/ts')
    expect(env.TS_DATABASE).equals('postgres://u:p@127.0.0.1:40123/ts')
    expect(env.TS_STREAM_SERVER_LOG).equals('/m/api.log')
    expect(env.TS_STREAM_HLS_ROOT).equals('/m/hls')
    expect(env.TS_STREAM_APP_ID).equals('app.teamstation.develop')
    expect(env).not.has.property('TS_STREAM_RTMP')
    expect(
      streamingStackEnv({ ...HANDLE, rtmp: 'rtmp://x.test/live' }, mirrors)
        .TS_STREAM_RTMP
    ).equals('rtmp://x.test/live')
    const local = Object.entries(env).filter(
      ([name, value]) =>
        !['TS_E2E_DATABASE_URL', 'TS_DATABASE'].includes(name) &&
        /127\.0\.0\.1|localhost/.test(value)
    )
    expect(local).deep.equals([])
  })

  it('mirrors through mason: the follow on the machine, rsync over its ssh-config', async function () {
    const { remoteFor } = fakeRemote(quiet)
    const { tail, rsync } = await mirrorCommands(
      HANDLE,
      mirrorsIn('/m'),
      remoteFor(MACHINE)
    )
    expect(tail).equals('tail -n 0 -F /example/api.log')
    expect(followCommand(HANDLE)).equals(tail)
    expect(rsync).deep.equals([
      'rsync',
      [
        '-a',
        '--delete',
        '-e',
        'ssh -F /example/mason-ssh-config',
        'tm-abcdefgh23@tm-abcdefgh23:/example/hls/',
        '/m/hls/'
      ]
    ])
  })

  it('follows the log into its mirror, copies HLS, and stops both', async function () {
    const dir = mkdtempSync(join(tmpdir(), 'e2e-attached-'))
    const { remoteFor, calls } = fakeRemote(() =>
      fakeChild('line one\n', false)
    )
    const spawned: Array<[string, string[]]> = []
    const stack = attachedLegacyStack(HANDLE, dir, {
      everyMs: 10,
      remoteFor,
      spawn: (command, args) => {
        spawned.push([command, args])
        return fakeChild('', true)
      }
    })
    await wait(40)
    await stack.ensureApi()
    await stack.stop()
    await wait(20)
    expect(readFileSync(stack.apiLog, 'utf8')).equals('line one\n')
    expect(calls).deep.equals([
      'follow tm-abcdefgh23 tail -n 0 -F /example/api.log',
      'end'
    ])
    expect(spawned.length).greaterThan(1)
    expect(spawned.every(([command]) => command === 'rsync')).equals(true)
    expect(spawned[0][1]).includes('ssh -F /example/mason-ssh-config')
    expect(stack.env.TS_STREAM_SERVER_LOG).equals(stack.apiLog)
    expect(stack.speech).equals(false)
    expect(
      thrown(() => {
        stack.reseed()
      })
    ).instanceOf(BlockedError)
    let restart: unknown
    await stack.restartApi().catch((error: unknown) => (restart = error))
    expect(restart).instanceOf(BlockedError)
  })

  it('keeps ensureApi from throwing when mason ssh-config fails once: it warns, skips that copy, and the next copy asks again', async function () {
    const dir = mkdtempSync(join(tmpdir(), 'e2e-attached-'))
    const { remoteFor: base } = fakeRemote(() => fakeChild('', false))
    let asks = 0
    const remoteFor = (machine: string): MachineRemote => ({
      ...base(machine),
      rsyncShell: async () => {
        asks++
        if (asks === 1)
          throw new HarnessError('mason ssh-config exited 1: no key')
        return 'ssh -F /example/mason-ssh-config'
      }
    })
    const spawned: Array<[string, string[]]> = []
    const warned: string[] = []
    const stack = attachedLegacyStack(HANDLE, dir, {
      everyMs: 60_000,
      remoteFor,
      spawn: (command, args) => {
        spawned.push([command, args])
        return fakeChild('', true)
      },
      warn: line => warned.push(line)
    })
    // As the sweep awaits it after a file's runs: it resolves, so the file's verdict stands.
    await stack.ensureApi()
    expect(spawned).has.length(0)
    expect(warned).deep.equals([
      `copying ${HANDLE.machine}'s HLS tree failed, and the next copy asks again: mason ssh-config exited 1: no key`
    ])
    await stack.ensureApi()
    await stack.stop()
    expect(warned).has.length(1)
    expect(asks).equals(2)
    expect(spawned).has.length(2)
    expect(spawned[0][1]).includes('ssh -F /example/mason-ssh-config')
  })

  it("tells failed copies to stderr once, and stop() still resolves, so it never replaces a caller's error", async function () {
    const dir = mkdtempSync(join(tmpdir(), 'e2e-attached-'))
    const { remoteFor: base } = fakeRemote(() => fakeChild('', false))
    const remoteFor = (machine: string): MachineRemote => ({
      ...base(machine),
      rsyncShell: async () => {
        throw new HarnessError('mason ssh-config exited 1: no key')
      }
    })
    const warned: string[] = []
    const stack = attachedLegacyStack(HANDLE, dir, {
      everyMs: 60_000,
      remoteFor,
      spawn: quiet,
      warn: line => warned.push(line)
    })
    await stack.ensureApi()
    // As legacySweep's finally runs it: the try body's error is the one passed on.
    const thrown = new HarnessError('forward to tm-abcdefgh23 ended: gone')
    let passedOn: unknown
    try {
      try {
        throw thrown
      } finally {
        await stack.stop()
      }
    } catch (error) {
      passedOn = error
    }
    expect(passedOn).equals(thrown)
    expect(warned).deep.equals([
      `copying ${HANDLE.machine}'s HLS tree failed, and the next copy asks again: mason ssh-config exited 1: no key`
    ])
  })

  it('follows the log again when the follow cannot start, without throwing', async function () {
    const dir = mkdtempSync(join(tmpdir(), 'e2e-attached-'))
    let tails = 0
    const { remoteFor } = fakeRemote(() => {
      tails++
      const child = fakeChild('', false)
      // Unheard, an error event is thrown.
      if (tails === 1) {
        setImmediate(() => {
          child.emit('error', new Error('spawn mason ENOENT'))
          child.emit('exit', -2)
        })
      }
      return child
    })
    const stack = attachedLegacyStack(HANDLE, dir, {
      everyMs: 1000,
      remoteFor,
      spawn: quiet
    })
    await wait(2300)
    await stack.stop()
    expect(tails).equals(2)
  }).timeout(5000)

  it('follows the log again when the follow drops', async function () {
    const dir = mkdtempSync(join(tmpdir(), 'e2e-attached-'))
    let tails = 0
    const { remoteFor } = fakeRemote(() => fakeChild('', ++tails === 1))
    const stack = attachedLegacyStack(HANDLE, dir, {
      everyMs: 1000,
      remoteFor,
      spawn: quiet
    })
    await wait(2300)
    await stack.stop()
    expect(tails).equals(2)
  }).timeout(5000)

  it('starts no follow again once stopped inside the retry window, and signals none that ended', async function () {
    const dir = mkdtempSync(join(tmpdir(), 'e2e-attached-'))
    const kills: Array<[number, string]> = []
    let follows = 0
    const stack = attachedLegacyStack(HANDLE, dir, {
      everyMs: 60_000,
      spawn: quiet,
      remoteFor: id =>
        machineRemote(id, {
          mason: '/example/mason-retry-window',
          kill: (pid, signal) => kills.push([pid, signal]),
          spawn: (command, args) => {
            if (args[0] === 'ssh') follows++
            return masonChild(args, 4100 + follows, true)
          }
        })
    })
    await wait(100)
    await stack.stop()
    await wait(2100)
    expect(follows).equals(1)
    expect(kills).deep.equals([])
  }).timeout(5000)

  it("ends the follow's process group on stop, and writes nothing it prints after", async function () {
    const dir = mkdtempSync(join(tmpdir(), 'e2e-attached-'))
    const kills: Array<[number, string]> = []
    let follow: any
    const stack = attachedLegacyStack(HANDLE, dir, {
      everyMs: 60_000,
      spawn: quiet,
      remoteFor: id =>
        machineRemote(id, {
          mason: '/example/mason-stop',
          kill: (pid, signal) => kills.push([pid, signal]),
          spawn: (command, args) => {
            const child = masonChild(args, 4321, false)
            if (args[0] === 'ssh') follow = child
            return child
          }
        })
    })
    await wait(20)
    follow.stdout.write('before stop\n')
    await wait(20)
    await stack.stop()
    expect(kills).deep.equals([[-4321, 'SIGTERM']])
    follow.stdout.write('after stop\n')
    await wait(50)
    expect(readFileSync(stack.apiLog, 'utf8')).equals('before stop\n')
  })
})

describe("node's view of the stack database", function () {
  it('gives sslmode=require its libpq meaning, once, and leaves other URLs alone', function () {
    const url = 'postgres://u:p@h/d?sslmode=require'
    expect(nodeDatabaseUrl(url)).equals(`${url}&uselibpqcompat=true`)
    expect(nodeDatabaseUrl(`${url}&uselibpqcompat=true`)).equals(
      `${url}&uselibpqcompat=true`
    )
    expect(nodeDatabaseUrl('postgres://u:p@h/d?sslmode=verify-full')).equals(
      'postgres://u:p@h/d?sslmode=verify-full'
    )
    expect(nodeDatabaseUrl('postgres://h/d')).equals('postgres://h/d')
  })
})
