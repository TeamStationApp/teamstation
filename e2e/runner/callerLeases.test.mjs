import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, it } from 'node:test'

import {
  CallerLeases,
  leasesByRole,
  leaseValue,
  OPENING_LIMIT_MS,
  parseLeases
} from './callerLeases.mjs'
import { HubWatch } from './hubOutage.mjs'
import { loadMasonClient } from './load.mjs'
import { connectTarget } from './mason.mjs'
import {
  callerLease,
  fakeInstalledMason,
  fakeMaestro,
  fakeReadyLocalDaemon,
  hubAway,
  keepMasonProcessEnv,
  leaseExpired,
  masonError,
  meshDevice,
  startFakeTarget
} from './test/fakes.mjs'

const blocked = message => error => {
  assert.equal(error.name, 'Blocked', error.stack)
  if (message instanceof RegExp) assert.match(error.message, message)
  else assert.equal(error.message, message)
  return true
}

describe('--lease values', () => {
  it('reads a lease and its device, with a role or without, and a device id that holds : or =', () => {
    const values = [
      'L42:FAKEPHONE01@node-b',
      'scorer-a=L43:FAKE13PRO01@node-k',
      'L44:192.0.2.7:5555@node-b',
      'tv=L45:A=B:C@node-b',
      'L46:A=B@node-b',
      // A whole lease id, as Mason gives it: its own node included.
      'tv=4b1d7c02-9e35-4f6a-8d21-0c5e7a913f64@node-b:FAKETV01@node-k'
    ]
    const leases = parseLeases(values)
    assert.deepEqual(leases, [
      { lease: 'L42', device: 'FAKEPHONE01@node-b' },
      { role: 'scorer-a', lease: 'L43', device: 'FAKE13PRO01@node-k' },
      { lease: 'L44', device: '192.0.2.7:5555@node-b' },
      { role: 'tv', lease: 'L45', device: 'A=B:C@node-b' },
      { lease: 'L46', device: 'A=B@node-b' },
      {
        role: 'tv',
        lease: '4b1d7c02-9e35-4f6a-8d21-0c5e7a913f64@node-b',
        device: 'FAKETV01@node-k'
      }
    ])
    // As the run's log spells them back.
    assert.deepEqual(leases.map(leaseValue), values)
    assert.deepEqual(parseLeases(), [])
  })

  for (const [what, value] of [
    ['an empty role', '=L42:P1@node-b'],
    ['no lease id', ':P1@node-b'],
    ['no lease id after a role', 'phone=:P1@node-b'],
    ['a space in the lease id', 'L 42:P1@node-b'],
    ['no device', 'L42:'],
    ['nothing but a lease id', 'L42'],
    ['a role and a lease id alone', 'phone=L42'],
    ['a device with no node', 'L42:P1'],
    ['a device with an empty node', 'L42:P1@']
  ])
    it(`refuses ${what}`, () => {
      assert.throws(
        () => parseLeases([value]),
        blocked(
          `--lease takes [<role>=]<lease id>:<device id>@<node>, not ${value}`
        )
      )
    })

  it('refuses a lease given twice and a device given twice', () => {
    assert.throws(
      () => parseLeases(['a=L42:P1@node-b', 'b=L42:P2@node-b']),
      blocked('--lease names the lease L42 twice')
    )
    assert.throws(
      () => parseLeases(['a=L42:P1@node-b', 'b=L43:P1@node-b']),
      blocked('--lease names the device P1@node-b twice')
    )
  })

  it('gives each role its lease, the only role a value without one', () => {
    const one = { lease: 'L42', device: 'P1@node-b' }
    const two = { lease: 'L43', device: 'P2@node-b' }
    assert.deepEqual(
      [...leasesByRole([one], ['phone'], 'ios-app')],
      [['phone', one]]
    )
    assert.deepEqual(
      [
        ...leasesByRole(
          [
            { role: 'b', ...two },
            { role: 'a', ...one }
          ],
          ['a', 'b'],
          'ios-app'
        )
      ],
      [
        ['b', two],
        ['a', one]
      ]
    )
    assert.equal(leasesByRole([], [], 'web-chromium').size, 0)
  })

  it("refuses a role the surface does not have, one given twice, none on two roles, and any lease on a surface with no device role, naming the surface's roles", () => {
    const [bare, a, again, other] = parseLeases([
      'L42:P1@node-b',
      'a=L43:P2@node-b',
      'a=L44:P3@node-b',
      'c=L45:P4@node-b'
    ])
    assert.throws(
      () => leasesByRole([other], ['a', 'b'], 'ios-app'),
      blocked(
        '--lease c=L45:P4@node-b: no role c; ios-app has the device roles a, b'
      )
    )
    assert.throws(
      () => leasesByRole([a, again], ['a', 'b'], 'ios-app'),
      blocked(
        '--lease names the role a twice; ios-app has the device roles a, b'
      )
    )
    // Once by its name and once as the only role.
    assert.throws(
      () => leasesByRole([a, bare], ['a'], 'ios-app'),
      blocked('--lease names the role a twice; ios-app has the device role a')
    )
    assert.throws(
      () => leasesByRole([bare], ['a', 'b'], 'ios-app'),
      blocked(
        '--lease L42:P1@node-b names no role, and ios-app has the device roles a, b: give it as <role>=L42:P1@node-b'
      )
    )
    assert.throws(
      () => leasesByRole([bare], [], 'web-chromium'),
      blocked('--lease L42:P1@node-b: web-chromium has no device role')
    )
  })
})

const PHONE = 'IPHONE1@node-m'
const ROLES = [{ role: 'phone', needs: ['ios-phone', 'camera'] }]
const NOW = Date.parse('2026-12-24T12:00:00Z')

describe("a run's use of its caller's leases", () => {
  /** The caller's lease L42 on PHONE for the phone role, against a fake client; `lease` and `device` override Mason's answers. */
  const heldPhone = ({
    lease = {},
    leases = [callerLease('L42', PHONE, lease)],
    device = meshDevice('IPHONE1', { features: ['camera'] }),
    devices = [device, meshDevice('IPHONE2')],
    failures = {},
    excluded = new Set()
  } = {}) => {
    const maestro = fakeMaestro({ devices, leases, failures })
    const said = []
    const held = new CallerLeases({
      maestro,
      byRole: new Map([['phone', { lease: 'L42', device: PHONE }]]),
      excluded,
      clock: () => NOW,
      say: line => said.push(line)
    })
    const named = name => maestro.calls.filter(call => call[0] === name)
    return { maestro, held, said, leases, devices, named }
  }
  const at = `--lease phone=L42:${PHONE}`

  for (const [what, setup, message] of [
    [
      'an ended or unknown lease',
      { leases: [] },
      `${at}: the lease is no longer live: it has ended, or is unknown (lease L42 has ended (LEASE_EXPIRED))`
    ],
    [
      'one not started',
      { lease: { state: 'scheduled' } },
      `${at}: the lease has not started (lease L42 on ${PHONE} starts later (LEASE_NOT_STARTED))`
    ],
    [
      'one whose device cannot be found',
      { devices: [] },
      `${at}: the lease's device cannot be found (no device ${PHONE} (DEVICE_NOT_FOUND))`
    ],
    [
      'one whose state is not active',
      { lease: { state: 'ended' } },
      `${at}: the lease is not active but ended; it was to end at 2099-01-01T00:00:00Z`
    ],
    [
      'one past its end',
      { lease: { expiresAt: '2026-12-24T11:59:00Z' } },
      `${at}: the lease is no longer live: it ended at 2026-12-24T11:59:00Z`
    ],
    [
      'one Mason says has ended, its end just past',
      { lease: { state: 'expired', expiresAt: '2026-12-24T12:00:00Z' } },
      `${at}: the lease is no longer live: it ended at 2026-12-24T12:00:00Z`
    ],
    [
      "another device's lease, naming both",
      { lease: { device: 'IPHONE2@node-m' } },
      `${at}: the lease is on IPHONE2@node-m, not on ${PHONE}`
    ],
    [
      'an excluded device',
      { excluded: new Set([PHONE]) },
      `${at}: ${PHONE} is excluded (excludeDevices)`
    ],
    [
      'a simulator',
      {
        device: meshDevice('IPHONE1', {
          kind: 'simulator',
          features: ['camera']
        })
      },
      `${at}: ${PHONE} is a simulator; --lease takes a physical phone, tablet or TV`
    ],
    [
      'a cloud phone',
      {
        device: meshDevice('IPHONE1', {
          location: 'cloud',
          features: ['camera']
        })
      },
      `${at}: ${PHONE} is a cloud phone; --lease takes a physical phone, tablet or TV`
    ],
    [
      'a device of another class',
      { device: meshDevice('IPHONE1', { cls: 'ipad', features: ['camera'] }) },
      `${at}: ${PHONE} is no ios-phone camera, which the role needs`
    ],
    [
      'a device short of a feature',
      { device: meshDevice('IPHONE1') },
      `${at}: ${PHONE} is no ios-phone camera, which the role needs`
    ],
    [
      'a device that is not ready',
      {
        device: {
          ...meshDevice('IPHONE1', { features: ['camera'] }),
          ready: false
        }
      },
      `${at}: ${PHONE} is not ready, so it cannot be attached`
    ]
  ])
    it(`refuses ${what}, sending no detach`, async () => {
      const { held, devices, named } = heldPhone(setup)
      await assert.rejects(held.check(ROLES, devices), blocked(message))
      assert.deepEqual(named('detach'), [])
    })

  it('refuses a device Mason does not list', async () => {
    const { held, named } = heldPhone()
    await assert.rejects(
      held.check(ROLES, [meshDevice('IPHONE2')]),
      blocked(`${at}: Mason lists no device ${PHONE}`)
    )
    assert.deepEqual(named('detach'), [])
  })

  it('passes on any other failure of the claim, and of the detach, as it is', async () => {
    const failure = masonError('INTERNAL', 'the hub is confused')
    const claiming = heldPhone({ failures: { claim: [failure] } })
    await assert.rejects(
      claiming.held.check(ROLES, claiming.devices),
      error => error === failure
    )
    const detaching = heldPhone({ failures: { detach: [failure] } })
    await assert.rejects(
      detaching.held.check(ROLES, detaching.devices),
      error => error === failure
    )
  })

  it('sends one detach once the device is checked, whether it is attached or not, and none while another role is refused', async () => {
    for (const attached of [true, false]) {
      const { held, devices, maestro, named } = heldPhone({
        device: {
          ...meshDevice('IPHONE1', { features: ['camera'] }),
          attached
        }
      })
      await held.check(ROLES, devices)
      assert.deepEqual(named('detach'), [['detach', PHONE]])
      assert.deepEqual(
        maestro.calls.map(call => call[0]),
        ['claim', 'detach']
      )
      assert.deepEqual([...held.devices], [PHONE])
    }
    const maestro = fakeMaestro({
      devices: [meshDevice('IPHONE1'), meshDevice('IPHONE2')],
      leases: [callerLease('L42', PHONE)]
    })
    const two = new CallerLeases({
      maestro,
      byRole: new Map([
        ['a', { lease: 'L42', device: PHONE }],
        ['b', { lease: 'L43', device: 'IPHONE2@node-m' }]
      ])
    })
    await assert.rejects(
      two.check(
        [
          { role: 'a', needs: ['ios-phone'] },
          { role: 'free', needs: ['ios-phone'] },
          { role: 'b', needs: ['ios-phone'] }
        ],
        [meshDevice('IPHONE1'), meshDevice('IPHONE2')]
      ),
      blocked(/^--lease b=L43:IPHONE2@node-m: the lease is no longer live/)
    )
    assert.deepEqual(
      maestro.calls.map(call => call[0]),
      ['claim', 'claim']
    )
  })

  it('refuses a lease that ends between its claim and the detach as an ended one', async () => {
    const { held, devices } = heldPhone({
      failures: { detach: [leaseExpired('L42')] }
    })
    await assert.rejects(
      held.check(ROLES, devices),
      blocked(/: the lease is no longer live: it has ended, or is unknown/)
    )
  })

  it("makes the claim's refusals again when the device is taken, listing nothing", async () => {
    const { held, devices, leases, named } = heldPhone()
    await held.check(ROLES, devices)
    const [lease] = leases
    leases[0] = { ...lease, expiresAt: '2026-12-24T11:59:00Z' }
    await assert.rejects(
      held.take('phone'),
      blocked(/it ended at 2026-12-24T11:59:00Z$/)
    )
    leases[0] = { ...lease, device: 'IPHONE2@node-m' }
    await assert.rejects(
      held.take('phone'),
      blocked(/the lease is on IPHONE2@node-m, not on IPHONE1@node-m$/)
    )
    leases.length = 0
    await assert.rejects(held.take('phone'), blocked(/no longer live/))
    assert.deepEqual(named('devices'), [])
  })

  it('refuses a device that stopped being ready since the check, leaving its session open and listing nothing', async () => {
    const { held, devices, maestro, named } = heldPhone()
    await held.check(ROLES, devices)
    await maestro.attach({ device: PHONE })
    devices[0].ready = false
    await assert.rejects(
      held.take('phone'),
      blocked(`${at}: ${PHONE} is not ready, so it cannot be attached`)
    )
    assert.equal(named('detach').length, 1, "the check's alone")
    assert.deepEqual(named('devices'), [])
  })

  it('answers the device from the listing it was checked against, with its lease, and closes a session opened since', async () => {
    const { held, devices, maestro, named } = heldPhone()
    await held.check(ROLES, devices)
    const quiet = await held.take('phone')
    assert.equal(named('detach').length, 1, 'nothing was attached since')
    assert.equal(quiet.device, devices[0])
    assert.equal(quiet.callerLease.id, 'L42')
    assert.equal(quiet.handle.lease.id, 'L42')
    await maestro.attach({ device: PHONE })
    await held.take('phone')
    assert.equal(named('detach').length, 2)
    // One that is gone by the time its detach arrives is closed all the same.
    const raced = heldPhone({
      failures: {
        detach: [masonError('DEVICE_NOT_ATTACHED', 'no session', 404)]
      }
    })
    await raced.maestro.attach({ device: PHONE })
    await raced.held.take('phone')
    assert.equal(raced.named('detach').length, 1)
  })

  it('at the end reads the lease, detaches once and leaves the lease; sends nothing to a device not attached', async () => {
    const { held, devices, maestro, said, named } = heldPhone()
    await held.check(ROLES, devices)
    const taken = await held.take('phone')
    await maestro.attach({ device: PHONE })
    maestro.calls.length = 0
    await taken.release()
    assert.deepEqual(
      maestro.calls.map(call => call[0]),
      ['claim', 'detach']
    )
    await taken.release()
    assert.equal(named('detach').length, 1)
    assert.deepEqual(named('release'), [])
    assert.deepEqual(said, [
      `detached ${PHONE}; the caller's lease L42 is left as it is`,
      `${PHONE} is not attached; the caller's lease L42 is left as it is`
    ])
  })

  it('at the end sends nothing once the lease is no longer live, nor when it cannot be read, which it passes on', async () => {
    const { held, devices, leases, maestro, said, named } = heldPhone()
    await held.check(ROLES, devices)
    const taken = await held.take('phone')
    await maestro.attach({ device: PHONE })
    maestro.calls.length = 0
    const [lease] = leases
    leases[0] = { ...lease, expiresAt: '2026-12-24T11:59:00Z' }
    await taken.release()
    leases.length = 0
    await taken.release()
    const over = `the caller's lease L42 is no longer live; ${PHONE} is left as it is`
    assert.deepEqual(said, [over, over])
    const failures = { claim: [] }
    const unread = heldPhone({ failures })
    const handed = await unread.held.take('phone')
    await unread.maestro.attach({ device: PHONE })
    failures.claim.push(hubAway())
    await assert.rejects(handed.release(), /DAEMON_UNAVAILABLE/)
    assert.deepEqual([...named('detach'), ...unread.named('detach')], [])
    assert.deepEqual(unread.said, [])
  })

  it('takes a detach at the end refused DEVICE_NOT_ATTACHED or LEASE_EXPIRED as done, and passes on any other refusal', async () => {
    for (const [error, line] of [
      [
        masonError('DEVICE_NOT_ATTACHED', 'no session', 404),
        `${PHONE} is not attached; the caller's lease L42 is left as it is`
      ],
      [
        leaseExpired('L42'),
        `the caller's lease L42 is no longer live; ${PHONE} is left as it is`
      ],
      [masonError('INTERNAL', 'the driver hung')]
    ]) {
      const { held, maestro, said } = heldPhone({
        failures: { detach: [error] }
      })
      const taken = await held.take('phone')
      await maestro.attach({ device: PHONE })
      if (line == null)
        await assert.rejects(taken.release(), failed => failed === error)
      else await taken.release()
      assert.deepEqual(said, line == null ? [] : [line])
    }
  })

  it('says a taken lease is no longer live in one wording, whether it ran out or was released, with the end it had when it was taken', async () => {
    const { held, leases, said } = heldPhone()
    // One no role has taken yet is not asked about.
    assert.equal(await held.ended(), undefined)
    await held.take('phone')
    assert.equal(await held.ended(), undefined)
    const over = `the caller's lease L42 on ${PHONE} (role phone) is no longer live (when the run took it, it was to end at 2099-01-01T00:00:00Z)`
    const [lease] = leases
    // Renewed or shortened by the caller since: live until its new end, and named by the end the run knew.
    leases[0] = { ...lease, expiresAt: '2099-01-02T00:00:00Z' }
    assert.equal(await held.ended(), undefined)
    leases[0] = { ...lease, expiresAt: '2026-12-24T11:59:00Z' }
    assert.equal(await held.ended(), over)
    leases[0] = { ...lease, state: 'released' }
    assert.equal(await held.ended(), over)
    leases.length = 0
    assert.equal(await held.ended(), over)
    assert.deepEqual(said, [])
  })

  it("takes a lease Mason calls active for live while its end is under a minute past by this machine's clock", async () => {
    const { held, devices, leases, maestro, said, named } = heldPhone({
      lease: { expiresAt: '2026-12-24T11:59:01Z' }
    })
    await held.check(ROLES, devices)
    const taken = await held.take('phone')
    await maestro.attach({ device: PHONE })
    assert.equal(await held.ended(), undefined)
    await taken.release()
    assert.equal(named('detach').length, 2)
    assert.deepEqual(said, [
      `detached ${PHONE}; the caller's lease L42 is left as it is`
    ])
    // Mason's own word that it has ended counts at once.
    leases.length = 0
    assert.match(await held.ended(), /is no longer live/)
  })

  it('takes a lease it cannot read for live, saying one line', async () => {
    const failures = { claim: [] }
    const { held, said } = heldPhone({ failures })
    await held.take('phone')
    failures.claim.push(hubAway())
    assert.equal(await held.ended(), undefined)
    assert.equal(said.length, 1)
    assert.match(
      said[0],
      /^could not check whether the caller's lease L42 on IPHONE1@node-m is still live: .*DAEMON_UNAVAILABLE/
    )
  })
})

describe("a caller's lease through the real Mason client, against a fake Mason target", () => {
  let dir
  let target
  let client
  let maestro
  let hook
  const putBack = keepMasonProcessEnv()

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'e2e-caller-lease-'))
    hook = undefined
    target = await startFakeTarget({
      attach: true,
      devices: [
        meshDevice('IPHONE1', { features: ['camera'] }),
        meshDevice('IPHONE2')
      ],
      onRequest: async call => await hook?.(call)
    })
    const bin = fakeInstalledMason(join(dir, 'installed'))
    const { home } = await fakeReadyLocalDaemon({ bin })({ scratch: dir })
    process.env.MASON_CLI_BIN = bin
    client = await connectTarget({
      Mason: loadMasonClient().Mason,
      target: { origin: target.url, key: 'mason-key-value-31' },
      home
    })
    maestro = new HubWatch(client, { sleep: async () => {} }).client
  })
  afterEach(async () => {
    await client.close()
    await target.close()
    rmSync(dir, { recursive: true, force: true })
    putBack()
  })

  const holding = (lease, say = () => {}) =>
    new CallerLeases({
      maestro,
      byRole: new Map([['phone', { lease: lease.id, device: lease.device }]]),
      say
    })
  /** The requests that would end, renew or take a lease. */
  const leaseWrites = () =>
    target.calls
      .filter(
        ({ method, path }) =>
          method === 'DELETE' ||
          (method === 'POST' && /\/leases(\/[^/]+\/renew)?$/.test(path))
      )
      .map(({ method, path }) => `${method} ${path}`)
  const detaches = () =>
    target.calls.filter(call => call.path.endsWith('/detach'))

  it("leaves the caller's lease as it was after a check, a take, an attach and the client's close, which still ends a lease the client took", async () => {
    const lease = target.grant({ device: PHONE, label: 'lane-a' })
    const before = { ...lease }
    const held = holding(lease)
    await held.check(ROLES, await maestro.devices())
    await held.take('phone')
    await maestro.attach({ device: PHONE, platform: 'ios' })
    const attach = target.calls.find(call => call.path.endsWith('/attach'))
    assert.equal(attach.lease, lease.id)
    await client.close()
    assert.deepEqual(leaseWrites(), [])
    assert.deepEqual(target.leases, [before])
    await maestro.lease({
      device: 'IPHONE2@node-m',
      ttlSec: 60,
      attach: false
    })
    await client.close()
    assert.deepEqual(leaseWrites(), [
      'POST /api/v2/test-devices/leases',
      'DELETE /api/v2/test-devices/leases/L2'
    ])
    assert.deepEqual(target.leases, [before])
  })

  it('refuses a device that stopped being ready since the check from the claim alone, asking nothing more', async () => {
    const lease = target.grant({ device: PHONE, label: 'lane-a' })
    const held = holding(lease)
    const listed = await maestro.devices()
    await held.check(ROLES, listed)
    hook = async call => {
      if (call.path.endsWith(`/devices/${PHONE}`))
        Object.assign(
          target.devices.find(row => row.id === PHONE),
          { ready: false, attached: true }
        )
    }
    const before = target.calls.length
    await assert.rejects(
      held.take('phone'),
      blocked(
        `--lease phone=${lease.id}:${PHONE}: ${PHONE} is not ready, so it cannot be attached`
      )
    )
    assert.deepEqual(
      target.calls.slice(before).map(({ method, path }) => `${method} ${path}`),
      [
        `GET /api/v2/test-devices/leases/${lease.id}`,
        `GET /api/v2/test-devices/devices/${PHONE}`
      ]
    )
  })

  it('leaves it too when the client is to close while a claim is in flight', async () => {
    const lease = target.grant({ device: PHONE, label: 'lane-a' })
    const held = holding(lease)
    let answer
    const asked = new Promise(resolve => {
      hook = async call => {
        if (!call.path.endsWith(`/devices/${PHONE}`)) return
        resolve()
        await new Promise(_resolve => (answer = _resolve))
      }
    })
    const taking = held.take('phone')
    await asked
    let closed = false
    // The run's release order: settled, then the client's close.
    const closing = held
      .settled()
      .then(async () => await client.close())
      .then(() => (closed = true))
    for (let i = 0; i < 20; i++)
      await new Promise(resolve => setImmediate(resolve))
    assert.equal(closed, false)
    answer()
    await Promise.all([taking, closing])
    assert.deepEqual(leaseWrites(), [])
    assert.deepEqual(
      target.leases.map(row => row.id),
      [lease.id]
    )
  })

  describe('fenced once the run lets go of the device', () => {
    const attach = { device: PHONE, platform: 'ios' }
    const phone = () => target.devices.find(row => row.id === PHONE)
    /** What was asked of the phone since call `from`, but for reads of its record. */
    const asked = from =>
      target.calls
        .slice(from)
        .filter(call => call.path.includes(`/devices/${PHONE}/`))
        .map(call => call.path.split('/').at(-1))
    /** Holds the answer to the next attach until the function it resolves to is called. */
    const holdAttach = () =>
      new Promise(resolve => {
        hook = async call => {
          if (!call.path.endsWith('/attach')) return
          hook = undefined
          await new Promise(_resolve => resolve(_resolve))
        }
      })
    /** The phone taken for its role, with the run's fenced client, what it said and the work it left for later. */
    const taken = async (extra = {}) => {
      const lease = target.grant({ device: PHONE, label: 'lane-a' })
      const said = []
      const late = []
      const held = new CallerLeases({
        byRole: new Map([['phone', { lease: lease.id, device: PHONE }]]),
        say: line => said.push(line),
        late: work => late.push(work),
        ...extra
      })
      const run = new HubWatch(held.fence(client), { sleep: async () => {} })
        .client
      held.maestro = run
      const { release } = await held.take('phone')
      return { held, run, release, said, late }
    }
    const refused = blocked(
      `the run has let go of ${PHONE}, which is its caller's`
    )

    it('refuses every call that names it or goes through its handle, and none that does not', async () => {
      const { run, release, said, late } = await taken()
      const own = new AbortController()
      const device = await run.attach(attach)
      const cancellable = await run.attach({ ...attach, signal: own.signal })
      await release()
      assert.deepEqual(said, [
        `detached ${PHONE}; the caller's lease L1 is left as it is`
      ])
      assert.deepEqual(late, [])
      const from = target.calls.length
      for (const call of [
        async () => await run.attach(attach),
        async () => await run.lease({ device: PHONE, ttlSec: 60 }),
        async () => await run.detach(PHONE),
        async () => await run.stopDevice(device)
      ])
        await assert.rejects(call(), refused)
      for (const call of [
        async () => await device.hierarchy(),
        async () => await device.tapOn('Login'),
        async () => await device.detach(),
        async () => await cancellable.screenshot()
      ])
        await assert.rejects(call(), error => error.code === 'INTERRUPTED')
      assert.deepEqual(asked(from), [])
      const other = await run.lease({
        device: 'IPHONE2@node-m',
        ttlSec: 60,
        attach: false
      })
      assert.equal(other.id, 'IPHONE2@node-m')
      assert.equal((await run.devices()).length, 2)
    })

    it('attaches again by itself while the run has the device, and detaches one under way as it is let go of', async () => {
      const { held, run, release, said, late } = await taken()
      const device = await run.attach(attach)
      phone().attached = false
      const from = target.calls.length
      // Asks for the session, attaches, and asks again; the fake answers no hierarchy.
      const reading = device.hierarchy().catch(error => error)
      while (asked(from).length < 3)
        await new Promise(resolve => setImmediate(resolve))
      assert.deepEqual(asked(from), ['hierarchy', 'attach', 'hierarchy'])
      phone().attached = false
      const attaching = holdAttach()
      const second = device.screenshot().catch(error => error)
      const answer = await attaching
      await release()
      assert.equal((await reading).code, 'INTERRUPTED')
      assert.equal(late.length, 1)
      assert.deepEqual(said, [
        `${PHONE} is still being attached: it is detached once that is answered`
      ])
      let settled = false
      const settling = held.settled().then(() => (settled = true))
      await new Promise(resolve => setTimeout(resolve, 20))
      assert.equal(settled, false)
      const answered = target.calls.length
      answer()
      refused(await second)
      await Promise.all([...late, settling])
      assert.deepEqual(asked(answered), ['detach'])
      assert.equal(phone().attached, false)
      assert.match(said[1], /^detached IPHONE1@node-m; /)
    })

    it('says so when the detach after a late attach fails, and when an attach is not answered in time', async () => {
      const { held, run, release, said } = await taken({ openingLimitMs: 1 })
      const attaching = holdAttach()
      const attached = run.attach(attach).catch(error => error)
      const answer = await attaching
      await release()
      await held.settled()
      assert.equal(
        said.at(-1),
        `an attach to ${PHONE} was not answered in time: its session may be left open`
      )
      held.leave = async () => {
        throw new Error('the hub is confused')
      }
      answer()
      refused(await attached)
      assert.equal(
        said.at(-1),
        `could not detach ${PHONE}: the hub is confused`
      )
    })

    it('waits for an unanswered attach to one limit, counted from when the run let go, and says so once', async () => {
      let now = 0
      const { held, run, release, said, late } = await taken({
        clock: () => now,
        openingLimitMs: 40
      })
      const attaching = holdAttach()
      const attached = run.attach(attach).catch(error => error)
      const answer = await attaching
      await release()
      assert.equal(late.length, 1)
      await late[0]
      now = 40
      const unanswered = `an attach to ${PHONE} was not answered in time: its session may be left open`
      assert.equal(said.at(-1), unanswered)
      await held.settled()
      assert.equal(said.filter(line => line === unanswered).length, 1)
      answer()
      refused(await attached)
    })

    it('waits no second limit for it once the first is over, as after a stack teardown', async () => {
      let now = 0
      const { held, run, release, said } = await taken({ clock: () => now })
      const attaching = holdAttach()
      const attached = run.attach(attach).catch(error => error)
      const answer = await attaching
      await release()
      // OPENING_LIMIT_MS passes on the clock alone: a wait of its own would last five minutes.
      now = OPENING_LIMIT_MS
      await held.settled()
      assert.match(said.at(-1), /was not answered in time/)
      answer()
      refused(await attached)
    })

    it("passes on an attach's own failure while the run has the device", async () => {
      const { run } = await taken()
      hook = async () => {
        hook = undefined
        target.devices.length = 0
      }
      await assert.rejects(
        run.attach(attach),
        error => error.code === 'DEVICE_NOT_FOUND'
      )
    })
  })

  it('refuses a lease another Mason key holds, which it can read but not detach under, and an ended one', async () => {
    const other = target.grant({
      device: PHONE,
      label: 'lane-b',
      holder: 'key:k-other'
    })
    await assert.rejects(
      holding(other).check(ROLES, await maestro.devices()),
      blocked(
        /^--lease phone=L1:IPHONE1@node-m: the lease is held under another Mason key than the runner's \(/
      )
    )
    assert.equal(detaches().length, 1)
    target.end(other.id)
    await assert.rejects(
      holding(other).take('phone'),
      blocked(/the lease is no longer live/)
    )
  })

  it('sends no detach once the lease has ended, though the client has dropped it, and every one it sent carried the lease', async () => {
    const lease = target.grant({ device: PHONE, label: 'lane-a' })
    const said = []
    const held = holding(lease, line => said.push(line))
    await held.check(ROLES, await maestro.devices())
    const taken = await held.take('phone')
    await maestro.attach({ device: PHONE, platform: 'ios' })
    target.end(lease.id)
    await assert.rejects(
      taken.handle.detach(),
      error => error.code === 'LEASE_EXPIRED'
    )
    const sent = detaches().length
    await taken.release()
    assert.equal(detaches().length, sent)
    assert.deepEqual(said, [
      `the caller's lease ${lease.id} is no longer live; ${PHONE} is left as it is`
    ])
    assert.deepEqual(
      detaches().map(call => call.lease),
      detaches().map(() => lease.id)
    )
  })
})
