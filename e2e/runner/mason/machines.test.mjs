import assert from 'node:assert/strict'
import { tmpdir } from 'node:os'
import { describe, it } from 'node:test'

import { masonHomesOf } from '../mason.mjs'
import { FAKE_KEY, startFakeMason } from './fakeMason.mjs'
import {
  MasonError,
  masonFor,
  masonMachines,
  platformOf,
  PUBLIC_ADDRESS_COMMAND,
  PUBLIC_ADDRESS_MIN_TRY_MS,
  PUBLIC_ADDRESS_PAUSE_MS,
  PUBLIC_ADDRESS_TRY_MS,
  PUBLIC_ADDRESS_WAIT_MS,
  publicAddressOf,
  RATE_BACKOFF_MS,
  rateLimited,
  READ_RETRIES,
  relayEnvOf,
  requestOf,
  sizeOf,
  SPACE_CREATE_CALL_MS,
  spaceGone,
  validLabel
} from './machines.mjs'
import { execFile, remote } from './remote.mjs'

const clientOf = (fake, extra = {}) =>
  masonMachines({
    url: fake.url,
    key: fake.key,
    fetchFn: fake.fetchFn,
    sleep: async () => {},
    pollMs: 0,
    ...extra
  })
const request = (extra = {}) =>
  requestOf({
    purpose: 'test',
    labels: ['teamstation-test'],
    ttlMinutes: 30,
    size: '1x1',
    ...extra
  })

describe("Mason's test machines", () => {
  it("sends the key, answers the JSON, and throws MasonError with Mason's sentence, never the key", async () => {
    const fake = startFakeMason()
    const machines = clientOf(fake)
    assert.deepEqual(await machines.list(), [])
    await assert.rejects(
      masonMachines({
        url: fake.url,
        key: 'wrong-key-value',
        fetchFn: fake.fetchFn
      }).list(),
      error => {
        assert.ok(error instanceof MasonError)
        assert.equal(error.status, 401)
        assert.equal(
          error.message,
          'Mason GET /api/v2/test-machines answered 401: Not signed in'
        )
        assert.ok(!error.message.includes('wrong-key-value'))
        return true
      }
    )
    assert.throws(
      () => masonMachines({ url: fake.url }),
      /no Mason key was given/
    )
  })

  it('asks a read again after a network failure or a gateway status, three times, and never repeats a write', async () => {
    const fake = startFakeMason()
    const slept = []
    const machines = clientOf(fake, { sleep: async ms => slept.push(ms) })
    fake.refuse('GET', /test-machines$/, 0, '', new TypeError('fetch failed'))
    fake.refuse('GET', /test-machines$/, 502, 'Bad gateway')
    fake.refuse('GET', /test-machines$/, 504, 'Gateway timeout')
    assert.deepEqual(await machines.list(), [])
    assert.equal(slept.length, 3)
    for (let i = 0; i <= READ_RETRIES; i++)
      fake.refuse('GET', /test-machines$/, 503, 'Unavailable')
    await assert.rejects(machines.list(), /answered 503: Unavailable/)
    fake.refuse('POST', /test-machines$/, 0, '', new TypeError('fetch failed'))
    await assert.rejects(
      machines.create(request()),
      /Mason POST \/api\/v2\/test-machines failed: fetch failed/
    )
    assert.equal(fake.calls.filter(call => call.method === 'POST').length, 1)
    fake.refuse('GET', /test-machines$/, 0, '', new Error('boom'))
    await assert.rejects(machines.list(), /failed: boom/)
  })

  it('makes a machine and waits for it to be ready, telling each state', async () => {
    const fake = startFakeMason()
    const machines = clientOf(fake)
    const states = []
    const created = []
    const made = await machines.make(request(), {
      onCreated: row => created.push(row.id)
    })
    assert.equal(made.state, 'ready')
    assert.deepEqual(created, [made.id])
    assert.equal(
      (
        await machines.waitFor(made.id, ['ready'], {
          onState: row => states.push(row.state)
        })
      ).id,
      made.id
    )
    assert.deepEqual(states, ['ready'])
    const body = fake.calls.find(call => call.method === 'POST').body
    assert.deepEqual(body, {
      platform: { os: 'ubuntu', version: '24.04' },
      minCores: 1,
      minMemoryGb: 1,
      ttlMinutes: 30,
      purpose: 'test',
      labels: ['teamstation-test']
    })
  })

  it("throws a failed init with Mason's reason and the init log's end, destroying the machine, and a destroyed one with its reason", async () => {
    const fake = startFakeMason()
    const machines = clientOf(fake)
    fake.endWith({
      state: 'init-failed',
      reason: 'The init script exited 1',
      log: 'one\ntwo\napt failed\n'
    })
    await assert.rejects(machines.make(request()), error => {
      assert.match(
        error.message,
        /is init-failed: The init script exited 1\none\ntwo\napt failed$/
      )
      return true
    })
    assert.equal(fake.live().length, 0)
    fake.endWith({ state: 'destroyed', reason: 'stuck: no SSH' })
    await assert.rejects(
      machines.make(request()),
      /is destroyed: stuck: no SSH$/
    )
    fake.endWith({ state: 'destroyed' })
    await assert.rejects(machines.make(request()), /is destroyed$/)
  })

  it('gives up waiting after the timeout, naming the state, and on a machine Mason does not have', async () => {
    const fake = startFakeMason({
      machines: [{ id: 'tm-stuck', state: 'initializing' }]
    })
    let now = 0
    const machines = clientOf(fake, { clock: () => (now += 1000) })
    await assert.rejects(
      machines.waitFor('tm-stuck', ['ready'], { timeoutMs: 2500 }),
      /tm-stuck is still initializing after 3 s/
    )
    await assert.rejects(
      machines.waitFor('tm-none', ['ready']),
      /Mason has no machine tm-none/
    )
  })

  it('asks again for a machine whose create DigitalOcean rate-limited, after each backoff, and gives up after the last', async () => {
    const fake = startFakeMason()
    const slept = []
    const said = []
    const machines = clientOf(fake, { sleep: async ms => slept.push(ms) })
    fake.endWith({
      state: 'destroyed',
      reason:
        'create-failed: DigitalOcean POST /droplets: 429 Too many requests'
    })
    const made = await machines.make(request(), {
      say: line => said.push(line)
    })
    assert.equal(made.state, 'ready')
    assert.deepEqual(slept, [RATE_BACKOFF_MS[0]])
    assert.match(
      said[0],
      /create was rate-limited .*asking for another in 15 s, retry 1 of 3/
    )
    const limited = { state: 'destroyed', reason: 'create-failed: rate' }
    fake.endWith(limited, limited, limited, limited)
    await assert.rejects(
      machines.make(request()),
      /is destroyed: create-failed: rate/
    )
    fake.endWith({
      state: 'destroyed',
      reason: 'create-failed: DigitalOcean answered 422 region unavailable'
    })
    await assert.rejects(machines.make(request()), /422 region unavailable/)
    assert.equal(
      rateLimited({ state: 'destroyed', reason: 'create-failed: 429' }),
      true
    )
    assert.equal(rateLimited({ state: 'destroyed', reason: 'ttl' }), false)
    assert.equal(
      rateLimited({ state: 'ready', reason: 'create-failed: 429' }),
      false
    )
  })

  it('destroys a machine, and counts one already gone as done; any other refusal throws', async () => {
    const fake = startFakeMason()
    const machines = clientOf(fake)
    const made = await machines.make(request())
    assert.equal((await machines.destroy(made.id)).state, 'destroying')
    assert.equal(
      (await machines.waitFor(made.id, ['destroyed'])).state,
      'destroyed'
    )
    assert.equal(await machines.destroy(made.id), undefined)
    assert.equal(await machines.destroy('tm-never'), undefined)
    fake.refuse('DELETE', /test-machines/, 403, 'Not allowed')
    await assert.rejects(machines.destroy(made.id), /answered 403: Not allowed/)
    assert.equal(await machines.get('tm-never'), undefined)
    fake.refuse('GET', /test-machines\/tm-x$/, 403, 'Not allowed')
    await assert.rejects(machines.get('tm-x'), /403/)
  })

  it('builds requests from sizes, platforms and labels', () => {
    assert.deepEqual(sizeOf('s-4vcpu-8gb-amd'), { minCores: 4, minMemoryGb: 8 })
    assert.deepEqual(sizeOf('s-1vcpu-2gb'), { minCores: 1, minMemoryGb: 2 })
    assert.deepEqual(sizeOf('16x32'), { minCores: 16, minMemoryGb: 32 })
    assert.deepEqual(sizeOf('so-8vcpu-64gb'), { minCores: 8, minMemoryGb: 64 })
    assert.deepEqual(sizeOf('gd-4vcpu-16gb-intel'), {
      minCores: 4,
      minMemoryGb: 16
    })
    assert.deepEqual(sizeOf('c2-8vcpu-16gb'), { minCores: 8, minMemoryGb: 16 })
    assert.deepEqual(sizeOf('s-1vcpu-512mb-10gb'), {
      minCores: 1,
      minMemoryGb: 1
    })
    assert.throws(
      () => sizeOf('large'),
      /large is no size: give a DigitalOcean slug that names its cores and memory/
    )
    assert.throws(() => sizeOf('c-8'), /c-8 is no size/)
    assert.deepEqual(platformOf('ubuntu-24-04-x64'), {
      os: 'ubuntu',
      version: '24.04'
    })
    assert.deepEqual(platformOf('centos-stream-9-x64'), {
      os: 'centos-stream',
      version: '9'
    })
    assert.deepEqual(platformOf(), { os: 'ubuntu', version: '24.04' })
    assert.throws(
      () => platformOf('ubuntu-24-04-arm64'),
      /is not a <distribution>-<version>-x64 image/
    )
    assert.equal(
      validLabel('run:e2e-stack-x-20261207-120000'),
      'run:e2e-stack-x-20261207-120000'
    )
    for (const bad of ['', 'mason-tm', 'a b', 'x'.repeat(61), 7])
      assert.throws(() => validLabel(bad), /is not a Mason machine label/)
    assert.deepEqual(
      requestOf({
        purpose: 'p'.repeat(300),
        ttlMinutes: 60,
        fromSnapshot: 'teamstation-daily-abc',
        addressPairName: 'pool-07.stacks.example.test',
        publicIp: true,
        initScript: '#!/bin/bash\n'
      }),
      {
        fromSnapshot: 'teamstation-daily-abc',
        ttlMinutes: 60,
        purpose: 'p'.repeat(200),
        labels: [],
        addressPair: true,
        addressPairName: 'pool-07.stacks.example.test',
        publicIp: true,
        initScript: '#!/bin/bash\n'
      }
    )
    assert.deepEqual(
      requestOf({
        purpose: 'x',
        ttlMinutes: 5,
        platform: { os: 'debian', version: '13' }
      }).platform,
      { os: 'debian', version: '13' }
    )
    assert.equal(
      requestOf({ purpose: 'x', ttlMinutes: 5, region: 'sfo3' }).region,
      'sfo3'
    )
    assert.equal('region' in requestOf({ purpose: 'x', ttlMinutes: 5 }), false)
    assert.throws(
      () =>
        requestOf({
          purpose: 'x',
          ttlMinutes: 5,
          labels: Array.from({ length: 11 }, (_, i) => `l${i}`)
        }),
      /at most 10 labels/
    )
  })

  it('lists the address pairs, all or the free alone', async () => {
    const fake = startFakeMason({
      pairs: [
        { name: 'pool-07.stacks.example.test', ip: '203.0.113.7' },
        {
          name: 'pool-08.stacks.example.test',
          ip: '203.0.113.8',
          state: 'outside'
        }
      ]
    })
    const machines = clientOf(fake)
    assert.deepEqual(
      (await machines.addresses()).map(row => row.state),
      ['free', 'outside']
    )
    assert.deepEqual(
      (await machines.addresses({ available: true })).map(row => row.name),
      ['pool-07.stacks.example.test']
    )
    const made = await machines.make(
      request({ addressPairName: 'pool-07.stacks.example.test' })
    )
    assert.deepEqual(made.addressPair, {
      name: 'pool-07.stacks.example.test',
      ip: '203.0.113.7'
    })
    await assert.rejects(
      machines.create(
        request({ addressPairName: 'pool-07.stacks.example.test' })
      ),
      /422: Address pair pool-07.stacks.example.test is assigned/
    )
    await assert.rejects(
      machines.create(
        request({ addressPairName: 'pool-99.stacks.example.test' })
      ),
      /422: No address pair pool-99/
    )
    fake.refuse('GET', /addresses/, 200, undefined)
    assert.deepEqual(await machines.addresses(), [])
  })

  it('reads, takes and waits on snapshots, and makes a machine from one', async () => {
    const fake = startFakeMason()
    const machines = clientOf(fake)
    assert.equal(await machines.snapshot('teamstation-daily-abc'), undefined)
    const builder = await machines.make(request())
    const taken = await machines.takeSnapshot(builder.id, {
      name: 'teamstation-daily-abc',
      ttlHours: 48
    })
    assert.equal(taken.state, 'creating')
    assert.deepEqual(fake.calls.at(-1).body, {
      name: 'teamstation-daily-abc',
      ttlHours: 48,
      mode: 'stop'
    })
    await assert.rejects(
      machines.takeSnapshot(builder.id, { name: 'teamstation-daily-abc' }),
      /409: Snapshot name teamstation-daily-abc is taken/
    )
    assert.equal(
      (await machines.waitSnapshot('teamstation-daily-abc')).state,
      'available'
    )
    assert.equal(
      (await machines.snapshot('teamstation-daily-abc')).state,
      'available'
    )
    assert.equal(
      (await machines.make(request({ fromSnapshot: 'teamstation-daily-abc' })))
        .state,
      'ready'
    )
    await machines.takeSnapshot(builder.id, {})
    assert.deepEqual(fake.calls.at(-1).body, { mode: 'stop' })
    await assert.rejects(
      machines.create(request({ fromSnapshot: 'nothing' })),
      /404: No snapshot nothing/
    )
  })

  it('throws on a snapshot that failed, went, or outlasted the wait', async () => {
    const fake = startFakeMason({
      snapshots: [
        {
          id: 'ts-failed',
          name: 'bad',
          state: 'failed',
          reason: 'The master restarted'
        },
        { id: 'ts-slow', name: 'slow', state: 'creating', ending: 'creating' }
      ]
    })
    let now = 0
    const machines = clientOf(fake, { clock: () => (now += 1000) })
    await assert.rejects(
      machines.waitSnapshot('ts-failed'),
      /the snapshot ts-failed is failed: The master restarted/
    )
    await assert.rejects(
      machines.waitSnapshot('gone'),
      /the snapshot gone is gone/
    )
    await assert.rejects(
      machines.waitSnapshot('ts-slow', { timeoutMs: 1500 }),
      /the snapshot ts-slow is still creating after 2 s/
    )
    fake.state.snapshots.set('ts-deleted', {
      id: 'ts-deleted',
      state: 'deleted'
    })
    await assert.rejects(machines.waitSnapshot('ts-deleted'), /is deleted$/)
  })

  it('makes a Space with its own key, hides the secret, and deletes it; one gone or going counts as done', async () => {
    const fake = startFakeMason()
    const machines = clientOf(fake)
    const made = await machines.createSpace({
      name: 'e2e-stack-x-20261207-120000',
      region: 'sfo3',
      ttlHours: 30
    })
    assert.equal(
      made.secretAccessKey,
      'fake-space-secret-e2e-stack-x-20261207-120000'
    )
    assert.deepEqual(fake.calls.at(-1).body, {
      name: 'e2e-stack-x-20261207-120000',
      region: 'sfo3',
      ttlHours: 30
    })
    await machines.createSpace({
      name: 'e2e-stack-y-20261207-120000',
      region: 'sfo3'
    })
    assert.deepEqual(fake.calls.at(-1).body, {
      name: 'e2e-stack-y-20261207-120000',
      region: 'sfo3'
    })
    // A CORS rule goes in the body; Mason answers it with its defaults filled in, and refuses a bad one naming the field.
    const cors = {
      origins: ['https://pool-01.stacks.example.test'],
      methods: ['GET', 'HEAD'],
      allowedHeaders: ['Range']
    }
    const withCors = await machines.createSpace({
      name: 'e2e-stack-c-20261207-120000',
      region: 'sfo3',
      cors
    })
    assert.deepEqual(fake.calls.at(-1).body, {
      name: 'e2e-stack-c-20261207-120000',
      region: 'sfo3',
      cors
    })
    assert.deepEqual(withCors.cors, { ...cors, maxAgeSeconds: 3000 })
    await assert.rejects(
      machines.createSpace({
        name: 'e2e-stack-d-20261207-120000',
        region: 'sfo3',
        cors: { ...cors, origins: ['https://pool-01.stacks.example.test/path'] }
      }),
      /400: cors\.origins is 1 to 20 origins/
    )
    await assert.rejects(
      machines.createSpace({
        name: 'e2e-stack-d-20261207-120000',
        region: 'sfo3',
        cors: { ...cors, methods: ['PATCH'] }
      }),
      /400: cors\.methods is 1 to 5 of/
    )
    await assert.rejects(
      machines.createSpace({
        name: 'e2e-stack-x-20261207-120000',
        region: 'sfo3'
      }),
      /409: A test Space named/
    )
    assert.equal((await machines.spaces()).length, 3)
    assert.equal(
      (await machines.space('e2e-stack-x-20261207-120000')).state,
      'ready'
    )
    assert.equal(
      (await machines.deleteSpace('e2e-stack-x-20261207-120000')).state,
      'deleting'
    )
    assert.equal(
      spaceGone(await machines.space('e2e-stack-x-20261207-120000')),
      true
    )
    assert.equal(
      await machines.deleteSpace('e2e-stack-x-20261207-120000'),
      undefined
    )
    assert.equal(await machines.space('nothing'), undefined)
    assert.equal(spaceGone(undefined), true)
    assert.equal(spaceGone({ state: 'ready' }), false)
    fake.refuse('DELETE', /test-storage/, 403, 'Not allowed')
    await assert.rejects(machines.deleteSpace('z'), /403/)
    fake.refuse('GET', /test-storage$/, 200, undefined)
    assert.deepEqual(await machines.spaces(), [])
    const { hide } = await import('../redact.mjs')
    assert.equal(
      hide(`key ${made.secretAccessKey} and ${FAKE_KEY}`),
      'key <hidden> and <hidden>'
    )
  })

  it('waits out a Space whose create is still running before deleting it, and gives up after the wait', async () => {
    const fake = startFakeMason({
      spaces: [{ name: 'e2e-stack-z-20261207-120000', state: 'creating' }]
    })
    let now = 0
    const machines = clientOf(fake, { clock: () => (now += 60_000) })
    fake.refuse(
      'DELETE',
      /test-storage/,
      409,
      'Test Space e2e-stack-z-20261207-120000 is still being created; delete it once the create ends'
    )
    fake.refuse(
      'DELETE',
      /test-storage/,
      409,
      'Test Space e2e-stack-z-20261207-120000 is still being created; delete it once the create ends'
    )
    assert.equal(
      (await machines.deleteSpace('e2e-stack-z-20261207-120000')).state,
      'deleting'
    )
    for (let i = 0; i < 8; i++)
      fake.refuse(
        'DELETE',
        /test-storage/,
        409,
        'Test Space x is still being created; delete it once the create ends'
      )
    await assert.rejects(
      machines.deleteSpace('x'),
      /the Space x was still being created after 300 s/
    )
  })

  it("takes a machine's public address from Mason's record, without asking the machine", async () => {
    const host = {
      machine: 'tm-a',
      ssh: async () => assert.fail('the record gives the address')
    }
    assert.equal(
      await publicAddressOf(host, {
        machine: { id: 'tm-a', address: '203.0.113.7' }
      }),
      '203.0.113.7'
    )
  })

  /**
   * A host whose metadata reads answer `answers` in turn, the last one ever
   * after, and a clock its pauses move; with `tryTakes`, each try also takes
   * that long (or its whole timeout, for 'timeout').
   */
  const metadataHost = (answers, { tryTakes = 0 } = {}) => {
    let now = 0
    const tries = []
    const timeouts = []
    const pauses = []
    return {
      tries,
      timeouts,
      pauses,
      now: () => now,
      host: {
        machine: 'tm-a',
        ssh: async (command, input, options) => {
          assert.equal(command, PUBLIC_ADDRESS_COMMAND)
          assert.ok(options?.timeoutMs <= PUBLIC_ADDRESS_TRY_MS)
          tries.push(now)
          timeouts.push(options.timeoutMs)
          now += tryTakes === 'timeout' ? options.timeoutMs : tryTakes
          return answers[Math.min(tries.length, answers.length) - 1]
        }
      },
      options: {
        sleep: async ms => {
          pauses.push(ms)
          now += ms
        },
        clock: () => now
      }
    }
  }
  const timedOut = {
    code: 28,
    stdout: '',
    stderr: 'curl: (28) Connection timed out after 5001 milliseconds'
  }

  it('reads the metadata service again after a miss when the record has no address', async () => {
    const { host, options, tries, pauses } = metadataHost([
      timedOut,
      { code: 0, stdout: '203.0.113.9\n', stderr: '' }
    ])
    assert.equal(
      await publicAddressOf(host, {
        ...options,
        machine: { id: 'tm-a', address: '' }
      }),
      '203.0.113.9'
    )
    assert.equal(tries.length, 2)
    assert.deepEqual(pauses, [PUBLIC_ADDRESS_PAUSE_MS[0]])
  })

  it('counts a body that is no address as a miss', async () => {
    const { host, options, tries } = metadataHost([
      { code: 0, stdout: '<html>', stderr: '' },
      { code: 0, stdout: '', stderr: '' },
      { code: 0, stdout: '198.51.100.4', stderr: '' }
    ])
    assert.equal(await publicAddressOf(host, options), '198.51.100.4')
    assert.equal(tries.length, 3)
  })

  it('gives up after the bound with the last miss, its pauses doubling to the cap', async () => {
    const { host, options, tries, pauses } = metadataHost([
      { code: 255, stdout: '', stderr: 'Permission denied (publickey)' },
      timedOut
    ])
    await assert.rejects(
      publicAddressOf(host, options),
      new RegExp(
        `could not read tm-a's public address in \\d+ tries over ${PUBLIC_ADDRESS_WAIT_MS / 1000} s: curl: \\(28\\) Connection timed out`
      )
    )
    assert.deepEqual(pauses.slice(0, 4), [2000, 4000, 8000, 15_000])
    assert.ok(pauses.every(ms => ms <= PUBLIC_ADDRESS_PAUSE_MS[1]))
    const waited = pauses.reduce((sum, ms) => sum + ms, 0)
    assert.ok(waited <= PUBLIC_ADDRESS_WAIT_MS, `${waited} ms`)
    assert.ok(
      waited >
        PUBLIC_ADDRESS_WAIT_MS -
          PUBLIC_ADDRESS_PAUSE_MS[1] -
          PUBLIC_ADDRESS_MIN_TRY_MS
    )
    assert.equal(tries.length, pauses.length + 1)
  })

  it('holds the bound when each try runs to its timeout: the last try is cut to what is left', async () => {
    const { host, options, tries, timeouts, now } = metadataHost([timedOut], {
      tryTakes: 'timeout'
    })
    await assert.rejects(
      publicAddressOf(host, options),
      /could not read tm-a's public address/
    )
    assert.ok(now() <= PUBLIC_ADDRESS_WAIT_MS, `${now()} ms in all`)
    assert.ok(
      now() >
        PUBLIC_ADDRESS_WAIT_MS -
          PUBLIC_ADDRESS_PAUSE_MS[1] -
          PUBLIC_ADDRESS_MIN_TRY_MS,
      `${now()} ms in all`
    )
    // 0: 30 s try, 2 s pause; 32: 30 s, 4 s; 66: 30 s, 8 s; 104: 16 s left, cut to it.
    assert.deepEqual(tries, [0, 32_000, 66_000, 104_000])
    assert.deepEqual(timeouts, [30_000, 30_000, 30_000, 16_000])
    assert.ok(timeouts.every(ms => ms >= PUBLIC_ADDRESS_MIN_TRY_MS))
  })

  it('takes no pause when a whole try would not fit after it', async () => {
    // Each try takes 1 s: it stops once the next pause and a shortest try would pass the bound.
    const { host, options, tries, now } = metadataHost([timedOut], {
      tryTakes: 1000
    })
    await assert.rejects(publicAddressOf(host, options))
    const last = tries.at(-1)
    assert.ok(now() <= PUBLIC_ADDRESS_WAIT_MS)
    assert.ok(
      last + 1000 + PUBLIC_ADDRESS_PAUSE_MS[1] + PUBLIC_ADDRESS_MIN_TRY_MS >
        PUBLIC_ADDRESS_WAIT_MS,
      `${last}`
    )
  })

  it('says the machine and the exit when a miss says nothing', async () => {
    await assert.rejects(
      publicAddressOf(
        { ssh: async () => ({ code: 7 }) },
        { waitMs: 0, sleep: async () => {} }
      ),
      /could not read the machine's public address in 1 try over 0 s: exit 7/
    )
  })

  it("finds the runner's Mason on the Mason target, and says why there is none at the first machine call", () => {
    const target = () => ({
      origin: 'https://m.example.test',
      key: 'k',
      source: 'MASON_API_KEY'
    })
    assert.deepEqual(masonFor({}, target), {
      url: 'https://m.example.test',
      key: 'k'
    })
    // The environment is what the target is resolved from.
    assert.deepEqual(
      masonFor({
        MASON_URL: 'https://m',
        MASON_API_KEY: 'k',
        MASON_CONFIG: '/nowhere/config.json'
      }),
      { url: 'https://m', key: 'k' }
    )
    const none = masonFor({ MASON_CONFIG: '/nowhere/config.json' })
    assert.equal(none.url, undefined)
    assert.equal(none.key, undefined)
    assert.match(none.why, /no Mason target/)
    assert.throws(
      () => masonMachines(none),
      /^Error: no Mason key was given: .*no Mason target/
    )
    assert.throws(
      () => masonMachines({}),
      /no Mason key was given: set MASON_API_KEY \(and MASON_URL\), or run mason login/
    )
    // Anything but Blocked is not "no target".
    assert.throws(
      () =>
        masonFor({}, () => {
          throw new TypeError('broken')
        }),
      /broken/
    )
  })

  it('hands the relay the key and URL the machines are made with, and nothing without a key', () => {
    assert.deepEqual(relayEnvOf({ url: 'https://m.example.test/', key: 'k' }), {
      MASON_URL: 'https://m.example.test',
      MASON_API_KEY: 'k',
      MASON_TARGET: '',
      MASON_PIN: ''
    })
    // No address, no relay environment: the runner names no Mason of its own.
    assert.equal(relayEnvOf({ key: 'k' }), undefined)
    assert.equal(relayEnvOf({ url: 'https://m' }), undefined)
    assert.equal(relayEnvOf({ url: 'https://m', key: '' }), undefined)
    assert.equal(relayEnvOf(), undefined)
  })

  it("sends the relay to the machines' own Mason over a target and pin the caller's shell exports", async () => {
    const saved = {
      MASON_TARGET: process.env.MASON_TARGET,
      MASON_PIN: process.env.MASON_PIN
    }
    process.env.MASON_TARGET = 'another-target'
    process.env.MASON_PIN = 'sha256//another-pin'
    try {
      // The program run is a shell that prints what the mason CLI would read, through the real execFile and its environment.
      const exec = async (file, args, options) =>
        await execFile(
          '/bin/sh',
          ['-c', 'printf "%s|%s|%s" "$MASON_TARGET" "$MASON_PIN" "$MASON_URL"'],
          options
        )
      const host = remote('tm-abcdefgh23', {
        homes: masonHomesOf(tmpdir()),
        exec,
        mason: 'mason',
        env: relayEnvOf({ url: 'https://m.example.test', key: 'k' })
      })
      assert.equal((await host.ssh('true')).stdout, '||https://m.example.test')
      const bare = remote('tm-abcdefgh23', {
        homes: masonHomesOf(tmpdir()),
        exec,
        mason: 'mason',
        env: relayEnvOf({})
      })
      assert.equal(
        (await bare.ssh('true')).stdout.split('|')[0],
        'another-target'
      )
    } finally {
      for (const [name, value] of Object.entries(saved)) {
        if (value == null) delete process.env[name]
        else process.env[name] = value
      }
    }
  })

  it("waits out a Space's create past the call limit, and no other call", async () => {
    const answerAfter =
      ms =>
      async (url, { signal }) =>
        await new Promise((resolve, reject) => {
          const timer = setTimeout(
            () =>
              resolve({
                status: 201,
                text: async () =>
                  JSON.stringify({
                    name: 's',
                    secretAccessKey: 'slow-space-secret'
                  })
              }),
            ms
          )
          signal.addEventListener('abort', () => {
            clearTimeout(timer)
            return reject(signal.reason)
          })
        })
    const machines = masonMachines({
      url: 'https://m',
      key: 'k',
      fetchFn: answerAfter(80),
      timeoutMs: 20
    })
    assert.equal(
      (await machines.createSpace({ name: 's', region: 'sfo3' }))
        .secretAccessKey,
      'slow-space-secret'
    )
    await assert.rejects(
      machines.create(request()),
      /Mason POST \/api\/v2\/test-machines failed: .*(timed out|aborted)/i
    )
    assert.ok(SPACE_CREATE_CALL_MS > 3 * 60 * 1000)
  })

  it('gives each call a time limit, and asks a read that timed out again', async () => {
    let calls = 0
    const stalling = async (url, { signal }) => {
      calls++
      if (calls === 1) {
        return await new Promise((resolve, reject) => {
          signal.addEventListener('abort', () => reject(signal.reason))
        })
      }
      return { status: 200, text: async () => '[]' }
    }
    const slept = []
    const machines = masonMachines({
      url: 'https://m',
      key: 'k',
      fetchFn: stalling,
      sleep: async ms => slept.push(ms),
      timeoutMs: 20
    })
    assert.deepEqual(await machines.list(), [])
    assert.equal(calls, 2)
    assert.equal(slept.length, 1)
    const writes = masonMachines({
      url: 'https://m',
      key: 'k',
      fetchFn: async (url, { signal }) =>
        await new Promise((resolve, reject) =>
          signal.addEventListener('abort', () => reject(signal.reason))
        ),
      timeoutMs: 20
    })
    await assert.rejects(
      writes.create(request()),
      /Mason POST \/api\/v2\/test-machines failed: .*(timed out|aborted)/i
    )
  })

  it('reads an answer that is not JSON as its text', async () => {
    const machines = masonMachines({
      url: 'https://m/',
      key: 'k',
      fetchFn: async () => ({ status: 500, text: async () => 'Internal error' })
    })
    await assert.rejects(
      machines.destroy('tm-a'),
      /Mason DELETE \/api\/v2\/test-machines\/tm-a answered 500: Internal error/
    )
    const empty = masonMachines({
      url: 'https://m',
      key: 'k',
      fetchFn: async () => ({ status: 202, text: async () => '' })
    })
    assert.deepEqual(await empty.destroy('tm-a'), {})
  })

  it('serves the fake routes it does not know as 404, and fixes a machine that ends destroying', async () => {
    const fake = startFakeMason({
      machines: [{ id: 'tm-going', state: 'destroying' }]
    })
    const machines = clientOf(fake)
    await assert.rejects(
      machines.call('GET', '/api/v2/nothing'),
      /404: No route GET/
    )
    assert.equal((await machines.get('tm-going')).state, 'destroyed')
    assert.equal(await machines.logs('tm-none'), undefined)
    await assert.rejects(machines.takeSnapshot('tm-none', {}), /404/)
    assert.equal(fake.machine('tm-going').state, 'destroyed')
  })
})
