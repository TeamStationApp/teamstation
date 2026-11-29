import { expect } from 'chai'
import { describe, it } from 'mocha'

import { type Deps, option, run } from './cli'
import { droplet, fakeDo, fakeState } from './fakeDo'

function deps(overrides: Partial<Deps> = {}): {
  deps: Deps
  printed: unknown[]
  sshCalls: Array<{ target: { ip: string; name: string }; command: string[] }>
  state: ReturnType<typeof fakeState>
} {
  const state = fakeState()
  const { api } = fakeDo(state)
  const printed: unknown[] = []
  const sshCalls: Array<{
    target: { ip: string; name: string }
    command: string[]
  }> = []
  return {
    state,
    printed,
    sshCalls,
    deps: {
      api,
      print: line => printed.push(line),
      callerIp: async () => '198.51.100.4',
      publicKey: () => 'ssh-ed25519 AAAAmilk paul@milk',
      ssh: (target, command) => {
        sshCalls.push({ target, command })
        return 0
      },
      copyTo: () => 0,
      remote: () => ({ status: 0, stdout: '[]' }),
      writeSecret: () => {},
      readText: () => '{}',
      review: async () => 'http://127.0.0.1:1/',
      sleep: async () => {},
      now: () => new Date('2026-11-28T20:00:00Z'),
      ...overrides
    }
  }
}

describe('the autodirector command line', function () {
  it('reads an option, its fallback, and refuses one with no value', function () {
    expect(option(['--size', 'a'], 'size')).equals('a')
    expect(option([], 'hours', '3')).equals('3')
    expect(() => option(['--size', '--wait'], 'size')).throws(
      '--size needs a value'
    )
    expect(() => option(['--size'], 'size')).throws('--size needs a value')
  })

  it('starts a Droplet and waits for its first boot to finish', async function () {
    const t = deps()
    let polls = 0
    t.deps.sleep = async () => {
      polls++
      const made = t.state.droplets[0]
      made.status = 'active'
      made.networks = { v4: [{ ip_address: '203.0.113.20', type: 'public' }] }
    }
    t.deps.ssh = (target, command) => {
      t.sshCalls.push({ target, command })
      return 0
    }
    const code = await run(
      ['gpu', 'up', '--size', 'gpu-4000adax1-20gb', '--hours', '2', '--wait'],
      t.deps
    )
    expect(code).equals(0)
    expect(polls).equals(1)
    const name = t.state.droplets[0].name
    expect(t.printed).deep.equals([
      { created: name, id: t.state.droplets[0].id, size: 'gpu-4000adax1-20gb' },
      { ready: name, ip: '203.0.113.20' }
    ])
    expect(t.sshCalls).deep.equals([
      {
        target: { ip: '203.0.113.20', name },
        command: ['test', '-f', '/var/lib/autodirector-ready']
      }
    ])
  })

  it('gives up waiting after twenty minutes', async function () {
    const t = deps({ ssh: () => 1 })
    let error: Error | undefined
    try {
      await run(['gpu', 'up', '--size', 'gpu-4000adax1-20gb', '--wait'], t.deps)
    } catch (caught) {
      error = caught as Error
    }
    expect(error?.message).contains('did not finish first boot in 20 minutes')
  })

  it('requires a size for up', async function () {
    const t = deps()
    let error: Error | undefined
    try {
      await run(['gpu', 'up'], t.deps)
    } catch (caught) {
      error = caught as Error
    }
    expect(error?.message).equals('--size is required')
  })

  it('prints a status row per Droplet, or a zero count', async function () {
    const t = deps()
    await run(['gpu', 'status'], t.deps)
    expect(t.printed).deep.equals([{ droplets: 0 }])
    t.state.droplets.push(droplet())
    t.printed.length = 0
    await run(['gpu', 'status'], t.deps)
    expect(t.printed).has.length(1)
    expect((t.printed[0] as { name: string }).name).equals(
      'autodirector-4000adax1-1'
    )
  })

  it('runs a command over ssh, with or without the -- separator', async function () {
    const t = deps()
    t.state.droplets.push(droplet())
    expect(
      await run(
        ['gpu', 'ssh', 'autodirector-4000adax1-1', '--', 'nvidia-smi'],
        t.deps
      )
    ).equals(0)
    await run(['gpu', 'ssh', 'autodirector-4000adax1-1', 'uptime'], t.deps)
    expect(t.sshCalls.map(one => one.command)).deep.equals([
      ['nvidia-smi'],
      ['uptime']
    ])
    expect(t.sshCalls[0].target).deep.equals({
      ip: '203.0.113.9',
      name: 'autodirector-4000adax1-1'
    })
  })

  it('refuses ssh without a name or before an address exists', async function () {
    const t = deps()
    t.state.droplets.push(droplet({ networks: undefined }))
    const errors: string[] = []
    for (const args of [
      ['gpu', 'ssh'],
      ['gpu', 'ssh', 'autodirector-4000adax1-1']
    ]) {
      try {
        await run(args, t.deps)
      } catch (caught) {
        errors.push((caught as Error).message)
      }
    }
    expect(errors).deep.equals([
      'gpu ssh needs a Droplet name',
      'autodirector-4000adax1-1 has no public address yet'
    ])
  })

  it('destroys by name, and refuses down without one', async function () {
    const t = deps()
    t.state.droplets.push(droplet())
    await run(['gpu', 'down', 'autodirector-4000adax1-1'], t.deps)
    expect(t.printed).deep.equals([{ destroyed: 'autodirector-4000adax1-1' }])
    let error: Error | undefined
    try {
      await run(['gpu', 'down'], t.deps)
    } catch (caught) {
      error = caught as Error
    }
    expect(error?.message).equals('gpu down needs a Droplet name')
  })

  it('reaps, and prints usage with exit 2 for anything else', async function () {
    const t = deps()
    expect(await run(['reap'], t.deps)).equals(0)
    expect(t.printed).deep.equals([{ reaped: [] }])
    expect(await run(['nope'], t.deps)).equals(2)
    expect(await run(['gpu', 'nope'], t.deps)).equals(2)
    expect(JSON.stringify(t.printed[1])).contains('gpu up --size')
  })

  it('serves the review on loopback, or on the address --host names', async function () {
    const asked: unknown[] = []
    const t = deps({
      review: async options => {
        asked.push(options)
        return `http://${options.host}:${options.port}/`
      }
    })
    const flags = ['--batches', 'b', '--labels', 'l', '--gold', 'g']
    expect(await run(['review', ...flags], t.deps)).equals(0)
    expect(
      await run(
        ['review', ...flags, '--host', '10.0.0.5', '--port', '9'],
        t.deps
      )
    ).equals(0)
    expect(asked).deep.equals([
      {
        batches: 'b',
        labels: 'l',
        gold: 'g',
        port: 8787,
        host: '127.0.0.1',
        subset: undefined
      },
      {
        batches: 'b',
        labels: 'l',
        gold: 'g',
        port: 9,
        host: '10.0.0.5',
        subset: undefined
      }
    ])
    expect(t.printed).deep.equals([
      { review: 'http://127.0.0.1:8787/' },
      { review: 'http://10.0.0.5:9/' }
    ])
  })
})
