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
      sshRead: () => ({
        status: 0,
        stdout: 'ssh-ed25519 AAAAcopy autodirector-copy\n'
      }),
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

/** A tor1 corpus volume, and the GPU size offered only in sfo3. */
function awayFromCorpus(t: ReturnType<typeof deps>): void {
  t.state.sizes[0] = { ...t.state.sizes[0], regions: ['sfo3'] }
  t.state.volumes.push({
    id: 'vol-tor',
    name: 'autodirector-corpus',
    region: { slug: 'tor1' },
    droplet_ids: [],
    tags: ['autodirector']
  })
  // Every Droplet boots by the first poll, each on its own address.
  t.deps.sleep = async () => {
    for (const made of t.state.droplets) {
      made.status = 'active'
      made.networks = {
        v4: [{ ip_address: `203.0.113.${made.id % 250}`, type: 'public' }]
      }
    }
  }
}

async function failure(promise: Promise<unknown>): Promise<string> {
  try {
    await promise
  } catch (caught) {
    return (caught as Error).message
  }
  throw new Error('expected a failure')
}

const UP = ['gpu', 'up', '--size', 'gpu-4000adax1-20gb']

describe('gpu up away from the corpus', function () {
  it('copies the corpus from the newest volume, then tears the source down', async function () {
    const t = deps()
    awayFromCorpus(t)
    const firewallsSeen: string[] = []
    t.deps.ssh = (target, command) => {
      t.sshCalls.push({ target, command })
      firewallsSeen.push(JSON.stringify(t.state.firewalls[0]?.inbound_rules))
      return 0
    }
    expect(await run(UP, t.deps)).equals(0)

    const gpuName = t.printed.map(
      line => (line as { created?: string }).created
    )[0]
    const source = t.printed.find(line => 'copySource' in (line as object)) as {
      copySource: string
      region: string
    }
    expect(source.region).equals('tor1')
    const commands = t.sshCalls.map(one => [one.target.name, one.command[0]])
    expect(commands.map(one => one[0])).deep.equals([
      gpuName,
      source.copySource,
      source.copySource,
      gpuName
    ])
    expect(commands[2][1]).equals(
      "echo 'ssh-ed25519 AAAAcopy autodirector-copy' >> /root/.ssh/authorized_keys"
    )
    const sourceIp = t.sshCalls[1].target.ip
    expect(commands[3][1]).matches(/^rsync -a /)
    expect(commands[3][1]).contains(
      `root@${sourceIp}:/mnt/autodirector-corpus/ /mnt/autodirector-corpus/`
    )
    // The GPU Droplet is let in for the copy only.
    expect(firewallsSeen[3]).contains(`${t.sshCalls[0].target.ip}/32`)
    expect(JSON.stringify(t.state.firewalls[0].inbound_rules)).not.contains(
      t.sshCalls[0].target.ip
    )
    expect(t.state.droplets.map(one => one.name)).deep.equals([gpuName])
    const sfo = t.state.volumes.find(one => one.region.slug === 'sfo3')
    expect(sfo?.tags).contains('autodirector-corpus-current')
    expect(t.state.volumes[0].tags).not.contains('autodirector-corpus-current')
    expect(t.printed.slice(-3)).deep.equals([
      { copied: { from: 'tor1', to: 'sfo3', minutes: 0 } },
      { destroyed: source.copySource },
      { ready: gpuName, ip: t.sshCalls[0].target.ip }
    ])
  })

  it('destroys the source and narrows the firewall when the copy fails, and keeps tor1 newest', async function () {
    const t = deps()
    awayFromCorpus(t)
    t.deps.ssh = (target, command) => (command[0].startsWith('rsync') ? 23 : 0)
    const message = await failure(run(UP, t.deps))
    const gpuName = t.state.droplets[0].name
    expect(message).equals(
      `copying the corpus from tor1 to sfo3 exited 23; \`gpu copy ${gpuName}\` resumes it`
    )
    expect(t.state.droplets.map(one => one.name)).deep.equals([gpuName])
    expect(t.state.firewalls[0].inbound_rules).deep.equals([
      {
        protocol: 'tcp',
        ports: '22',
        sources: { addresses: ['198.51.100.4/32'] }
      }
    ])
    expect(t.state.volumes[0].tags).deep.equals(['autodirector'])
  })

  it('refuses a copy key that is not one it made, or a source that will not take it', async function () {
    for (const stdout of [
      '',
      'ssh-rsa AAAA x',
      "ssh-ed25519 AAAA'; rm x autodirector-copy"
    ]) {
      const t = deps({ sshRead: () => ({ status: 0, stdout }) })
      awayFromCorpus(t)
      expect(await failure(run(UP, t.deps))).contains(
        'could not make a copy key'
      )
      expect(t.state.droplets).has.length(1)
    }
    const failed = deps({ sshRead: () => ({ status: 1, stdout: '' }) })
    awayFromCorpus(failed)
    expect(await failure(run(UP, failed.deps))).contains(
      'could not make a copy key'
    )

    const t = deps()
    awayFromCorpus(t)
    t.deps.ssh = (_target, command) => (command[0].startsWith('echo') ? 1 : 0)
    expect(await failure(run(UP, t.deps))).matches(
      /could not let .* into autodirector-copy-/
    )
  })

  it('copies again for a named Droplet, or says no copy is needed', async function () {
    const t = deps()
    awayFromCorpus(t)
    t.deps.ssh = (_target, command) => (command[0].startsWith('rsync') ? 23 : 0)
    await failure(run(UP, t.deps))
    const gpuName = t.state.droplets[0].name
    t.deps.ssh = () => 0
    t.printed.length = 0
    expect(await run(['gpu', 'copy', gpuName], t.deps)).equals(0)
    expect(t.printed).deep.include({
      copied: { from: 'tor1', to: 'sfo3', minutes: 0 }
    })
    t.printed.length = 0
    expect(await run(['gpu', 'copy', gpuName], t.deps)).equals(0)
    expect(t.printed).deep.equals([{ copy: 'not needed', region: 'sfo3' }])
  })

  it('refuses gpu copy without a name or before a region exists', async function () {
    const t = deps()
    t.state.droplets.push(droplet({ region: undefined }))
    expect(await failure(run(['gpu', 'copy'], t.deps))).equals(
      'gpu copy needs a Droplet name'
    )
    expect(
      await failure(run(['gpu', 'copy', 'autodirector-4000adax1-1'], t.deps))
    ).equals('autodirector-4000adax1-1 has no region yet')
  })
})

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
      {
        created: name,
        id: t.state.droplets[0].id,
        size: 'gpu-4000adax1-20gb',
        region: 'tor1'
      },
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
