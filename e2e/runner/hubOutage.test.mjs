import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import {
  HUB_BACKOFF_MS,
  HUB_OUTAGE_MS,
  hubOutageOf,
  HubWatch,
  rideOutHubOutage
} from './hubOutage.mjs'
import { deviceInUse, hubAway } from './test/fakes.mjs'

/** A call that answers `code` for its first `times` tries, then `answer`. */
const away = (
  times,
  { code = 'DAEMON_UNAVAILABLE', answer = 'listed' } = {}
) => {
  const tries = { n: 0 }
  const once = async () => {
    tries.n++
    if (tries.n <= times) throw hubAway(code)
    return answer
  }
  return { once, tries }
}

/** A clock that a sleep moves on. */
const clocked = () => {
  const state = { now: 0, slept: [] }
  return {
    state,
    clock: () => state.now,
    sleep: async ms => {
      state.slept.push(ms)
      return (state.now += ms)
    }
  }
}

describe('a hub outage', () => {
  it('is DAEMON_UNAVAILABLE or PEER_UNAVAILABLE on the error, and nothing else', () => {
    assert.equal(hubOutageOf(hubAway()), 'DAEMON_UNAVAILABLE')
    assert.equal(hubOutageOf(hubAway('PEER_UNAVAILABLE')), 'PEER_UNAVAILABLE')
    assert.equal(hubOutageOf(deviceInUse('X')), undefined)
    assert.equal(hubOutageOf(new Error('fetch failed')), undefined)
    assert.equal(hubOutageOf(undefined), undefined)
    assert.equal(HUB_OUTAGE_MS, 300_000)
  })

  for (const code of ['DAEMON_UNAVAILABLE', 'PEER_UNAVAILABLE']) {
    it(`is ridden out on ${code}: one line, a re-connect before each try, a backoff, then the answer`, async () => {
      const { once, tries } = away(3, { code })
      const { state, clock, sleep } = clocked()
      const said = []
      let reconnects = 0
      const answer = await rideOutHubOutage(once, {
        what: 'listing',
        reconnect: async () => reconnects++,
        say: line => said.push(line),
        sleep,
        clock
      })
      assert.equal(answer, 'listed')
      assert.equal(tries.n, 4)
      assert.equal(reconnects, 3)
      assert.deepEqual(state.slept, HUB_BACKOFF_MS.slice(0, 3))
      assert.equal(said.length, 1)
      assert.match(
        said[0],
        new RegExp(
          `^listing: the hub is away \\(${code}: .*\\); re-connecting and retrying for up to 5 min$`
        )
      )
    })
  }

  it('fails as it would have at once when the hub stays away for five minutes', async () => {
    const { once, tries } = away(Infinity)
    const { state, clock, sleep } = clocked()
    const said = []
    await assert.rejects(
      rideOutHubOutage(once, { say: line => said.push(line), sleep, clock }),
      /ECONNREFUSED \(DAEMON_UNAVAILABLE\)$/
    )
    assert.equal(state.now, HUB_OUTAGE_MS)
    assert.ok(state.slept.every(ms => ms <= 30_000))
    assert.ok(tries.n > 10)
    assert.equal(said.length, 1)
  })

  it('tells onRide how long the ride-out took once it ends, answered or failed', async () => {
    const rides = []
    const onRide = ride => {
      rides.push({ ...ride })
      return ({ ms }) => (rides.at(-1).ms = ms)
    }
    const answered = clocked()
    await rideOutHubOutage(away(2).once, {
      what: 'listing',
      sleep: answered.sleep,
      clock: answered.clock,
      onRide
    })
    const failed = clocked()
    await assert.rejects(
      rideOutHubOutage(away(Infinity).once, {
        what: 'leasing',
        sleep: failed.sleep,
        clock: failed.clock,
        onRide
      }),
      /DAEMON_UNAVAILABLE/
    )
    assert.deepEqual(rides, [
      {
        code: 'DAEMON_UNAVAILABLE',
        what: 'listing',
        ms: HUB_BACKOFF_MS[0] + HUB_BACKOFF_MS[1]
      },
      { code: 'DAEMON_UNAVAILABLE', what: 'leasing', ms: HUB_OUTAGE_MS }
    ])
    // A call that answers at once rides nothing out, and tells nothing.
    await rideOutHubOutage(async () => 'at once', {
      onRide: () => assert.fail('no ride-out')
    })
  })

  it('waits on a real timer when the caller passes no sleep', async () => {
    const { once, tries } = away(1)
    const started = Date.now()
    assert.equal(await rideOutHubOutage(once, { delays: [20] }), 'listed')
    assert.equal(tries.n, 2)
    assert.ok(Date.now() - started >= 15)
  })

  it('counts the waits slept when the clock stands still', async () => {
    const { once } = away(Infinity)
    const slept = []
    await assert.rejects(
      rideOutHubOutage(once, {
        sleep: async ms => slept.push(ms),
        clock: () => 0
      }),
      /DAEMON_UNAVAILABLE/
    )
    assert.equal(
      slept.reduce((a, b) => a + b, 0),
      HUB_OUTAGE_MS
    )
  })

  it('never retries another error, and a re-connect that fails otherwise ends it', async () => {
    const slept = []
    for (const error of [
      deviceInUse('IPHONE1@node-m'),
      Object.assign(new Error('tapOn: no such element (COMMAND_FAILED)'), {
        code: 'COMMAND_FAILED'
      }),
      new Error('plain')
    ]) {
      let tries = 0
      await assert.rejects(
        rideOutHubOutage(
          async () => {
            tries++
            throw error
          },
          { sleep: async ms => slept.push(ms) }
        ),
        error
      )
      assert.equal(tries, 1)
    }
    assert.deepEqual(slept, [])
    const { once } = away(1)
    await assert.rejects(
      rideOutHubOutage(once, {
        sleep: async () => {},
        reconnect: async () => Promise.reject(new Error('bad token (USAGE)'))
      }),
      /bad token/
    )
    // A re-connect that meets the same outage is the same outage: the call is tried again.
    const again = away(2)
    let reconnects = 0
    assert.equal(
      await rideOutHubOutage(again.once, {
        sleep: async () => {},
        reconnect: async () => {
          reconnects++
          throw hubAway()
        }
      }),
      'listed'
    )
    assert.equal(reconnects, 2)
  })
})

describe("a run's watch on its hub", () => {
  /** A hub client whose calls answer `away[name]` outages first, recording each try. */
  const hubOf = (outages = {}) => {
    const calls = []
    const left = { ...outages }
    const call =
      (name, answer) =>
      async (...args) => {
        calls.push(name)
        if ((left[name] ?? 0) > 0) {
          left[name]--
          throw hubAway()
        }
        return typeof answer === 'function' ? answer(...args) : answer
      }
    const device = {
      id: 'IPHONE1@node-m',
      lease: { id: 'lease-1' },
      run: call('run', { ok: true }),
      screenshot: call('screenshot', 'png'),
      release: call('release', {}),
      renew: call('renew', { id: 'lease-1' })
    }
    const client = {
      calls,
      status: call('status', { daemon: { hub: true } }),
      devices: call('devices', ['IPHONE1@node-m']),
      lease: call('lease', () => device),
      claim: call('claim', () => device),
      createDevice: call('createDevice', { id: 'SIM-1@node-m' }),
      events: () => 'iterable',
      device
    }
    return client
  }

  it('rides out an outage on a call safe to send again, and on the device handles it answers', async () => {
    const hub = hubOf({ devices: 2, lease: 1, screenshot: 1 })
    const said = []
    const watch = new HubWatch(hub, {
      say: line => said.push(line),
      sleep: async () => {}
    })
    assert.deepEqual(await watch.client.devices(), ['IPHONE1@node-m'])
    const device = await watch.client.lease({
      device: 'IPHONE1@node-m',
      ttlSec: 60
    })
    assert.notEqual(device, hub.device)
    assert.deepEqual(device.lease, { id: 'lease-1' })
    assert.equal(await device.screenshot(), 'png')
    assert.equal(watch.client.events(), 'iterable')
    // A renewal is left to its own timer: neither ridden out nor recorded.
    hub.device.renew = async () => Promise.reject(hubAway())
    await assert.rejects(device.renew({ ttlSec: 60 }), /DAEMON_UNAVAILABLE/)
    assert.equal(watch.escaped, undefined)
    assert.equal(watch.client.calls, hub.calls)
    assert.equal(watch.escaped, undefined)
    assert.equal(watch.midStep('scenario'), undefined)
    assert.deepEqual(
      said.map(line => line.split(':')[0]),
      [
        'the hub devices',
        'the hub lease',
        'the hub device IPHONE1@node-m screenshot'
      ]
    )
    // Before each try again, the hub is asked whether it answers.
    assert.deepEqual(hub.calls, [
      'devices',
      'status',
      'devices',
      'status',
      'devices',
      'lease',
      'status',
      'lease',
      'screenshot',
      'status',
      'screenshot'
    ])
  })

  it('sends a claim again after an outage, as it only reads, and watches the handle it answers', async () => {
    const hub = hubOf({ claim: 1, screenshot: 1 })
    const watch = new HubWatch(hub, { sleep: async () => {} })
    const device = await watch.client.claim('lease-1', { attach: false })
    assert.notEqual(device, hub.device)
    assert.equal(await device.screenshot(), 'png')
    assert.equal(watch.escaped, undefined)
    assert.deepEqual(hub.calls, [
      'claim',
      'status',
      'claim',
      'screenshot',
      'status',
      'screenshot'
    ])
  })

  it('never sends a step again: its outage escapes at once, named for the sweep', async () => {
    const hub = hubOf({ run: 1, createDevice: 1 })
    const watch = new HubWatch(hub, {
      sleep: async () => assert.fail('no wait')
    })
    const device = await watch.client.lease({ device: 'IPHONE1@node-m' })
    await assert.rejects(
      device.run([{ tapOn: 'Sign in' }]),
      /DAEMON_UNAVAILABLE/
    )
    assert.equal(hub.calls.filter(name => name === 'run').length, 1)
    assert.deepEqual(watch.midStep('scenario'), {
      code: 'DAEMON_UNAVAILABLE',
      call: 'the hub device IPHONE1@node-m run',
      during: 'scenario'
    })
    assert.match(
      watch.reason('tapOn failed'),
      /^the hub was away \(DAEMON_UNAVAILABLE\) during the hub device IPHONE1@node-m run, away mid-step, which is not sent again: .*; the scenario: tapOn failed$/
    )
    // The first outage is the one named.
    await assert.rejects(
      watch.client.createDevice({ platform: 'ios' }),
      /DAEMON_UNAVAILABLE/
    )
    assert.equal(watch.escaped.call, 'the hub device IPHONE1@node-m run')
    assert.equal(new HubWatch(hub).reason('as it was'), 'as it was')
  })

  it('never sends a cloud lease again, which launches a billed phone each time', async () => {
    const hub = hubOf({ lease: 1 })
    const watch = new HubWatch(hub, {
      sleep: async () => assert.fail('no wait')
    })
    await assert.rejects(
      watch.client.lease({
        select: { platform: 'ios' },
        cloud: { provider: 'devicefarm' }
      }),
      /DAEMON_UNAVAILABLE/
    )
    assert.equal(watch.midStep('setup').during, 'setup')
  })

  it('after riding out five minutes in vain, fails the calls after it at once, and names no mid-step outage', async () => {
    const hub = hubOf({ devices: Infinity, release: Infinity })
    const slept = []
    const watch = new HubWatch(hub, {
      sleep: async ms => slept.push(ms),
      clock: () => 0
    })
    await assert.rejects(watch.client.devices(), /DAEMON_UNAVAILABLE/)
    const waited = slept.length
    await assert.rejects(
      watch.watch(hub.device, 'the hub device').release(),
      /DAEMON_UNAVAILABLE/
    )
    assert.equal(slept.length, waited, 'the release did not wait again')
    assert.equal(watch.midStep('scenario'), undefined)
    assert.match(
      watch.reason('gone'),
      /during the hub devices, still away after 5 min: .*; the scenario: gone$/
    )
  })
})
