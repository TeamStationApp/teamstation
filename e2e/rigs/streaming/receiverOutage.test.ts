import { readdirSync } from 'node:fs'
import { join } from 'node:path'

import { expect } from 'chai'
import { describe, it } from 'mocha'

import type { MaestroDevice } from '../../core/maestro'
import { ROOT } from '../../core/manifest'
import { importClosure } from '../../core/modules'
import { BlockedError } from '../../core/result'
import { DROPPED, type TrafficShape } from '../platform/phoneNetwork'
import { OUTAGE_MS, receiverOutage } from './receiverOutage'
import {
  makeWorld,
  session,
  THREE,
  verdictsOf,
  watcher,
  type World
} from './targetedScenarios.test'

/**
 * A phone Mason shapes: each command is written down with the fake clock's
 * time. `refuse` makes every command answer as a phone Mason cannot shape.
 */
function shapedPhone(
  world: World,
  options: { refuse?: boolean } = {}
): { device: MaestroDevice; calls: string[] } {
  const calls: string[] = []
  const answer = async (call: string): Promise<void> => {
    calls.push(`${call} @${(world.clock.t - makeWorld([]).clock.t) / 1000}s`)
    if (options.refuse === true) {
      throw Object.assign(new Error(`${call}: UNSUPPORTED`), {
        code: 'UNSUPPORTED'
      })
    }
  }
  const device = {
    setTrafficShape: async (shape: TrafficShape) => {
      expect(shape).deep.equals(DROPPED)
      await answer('drop')
    },
    resetTrafficShape: async () => {
      await answer('clear')
    }
  } as unknown as MaestroDevice
  return { device, calls }
}

describe('the receiver-outage scenario', function () {
  it("drops each watcher's own link through Mason for three minutes, clearing it after, and holds a paused moment through another", async function () {
    const world = makeWorld(THREE)
    const iphone = shapedPhone(world)
    const ipad = shapedPhone(world)
    const fake = session(world, [
      watcher(world, 'iphone', [], { device: iphone.device }),
      watcher(world, 'ipad', [], { device: ipad.device })
    ])
    await receiverOutage.run(fake.session)
    expect(verdictsOf(fake.steps)).deep.equals([
      ['iphone', 'receiver-outage-playing', 'passed'],
      ['iphone', 'receiver-outage-paused', 'passed'],
      ['iphone', 'receiver-outage-resumed', 'passed'],
      ['ipad', 'receiver-outage-playing', 'passed']
    ])
    expect(OUTAGE_MS).equals(180_000)
    // Cleared before each outage, dropped, and cleared when it ends.
    expect(iphone.calls).deep.equals([
      'clear @0s',
      'drop @0s',
      'clear @180s',
      'clear @180s',
      'drop @180s',
      'clear @360s'
    ])
    expect(ipad.calls).deep.equals(['clear @360s', 'drop @360s', 'clear @540s'])
  })

  it('fails a watcher that plays on when it should stay paused, and one whose clocks cannot be read', async function () {
    const world = makeWorld(THREE)
    const broken = watcher(world, 'iphone', [], {
      device: shapedPhone(world).device
    })
    // Its pause toggles nothing: the picture keeps moving.
    broken.surface.togglePause = async () => {}
    const fake = session(world, [broken])
    await receiverOutage.run(fake.session)
    expect(verdictsOf(fake.steps)).deep.equals([
      ['iphone', 'receiver-outage-playing', 'passed'],
      ['iphone', 'receiver-outage-paused', 'failed'],
      ['iphone', 'receiver-outage-resumed', 'passed']
    ])
    const unread = makeWorld(THREE)
    const noClocks = session(unread, [
      watcher(unread, 'iphone', ['noClocks'], {
        device: shapedPhone(unread).device
      })
    ])
    await receiverOutage.run(noClocks.session)
    expect(noClocks.steps[1].observed).match(/^held unread; /)
    expect(noClocks.steps[1].verdict).equals('failed')
  })

  it('clears the link in its finally when the outage throws', async function () {
    const world = makeWorld(THREE)
    const phone = shapedPhone(world)
    const fake = session(world, [
      watcher(world, 'android', [], { device: phone.device })
    ])
    fake.session.sleep = async () => {
      throw new Error('the run was stopped')
    }
    const error = (await receiverOutage.run(fake.session).then(
      () => new Error('expected a rejection'),
      (thrown: unknown) => thrown
    )) as Error
    expect(error.message).equals('the run was stopped')
    expect(phone.calls).deep.equals(['clear @0s', 'drop @0s', 'clear @0s'])
    expect(fake.steps).deep.equals([])
  })

  it('is Blocked mason-gap:network-shaping on a phone Mason cannot shape, and blocks a watcher with no leased device', async function () {
    const world = makeWorld(THREE)
    const fake = session(world, [
      watcher(world, 'android'),
      watcher(world, 'iphone', [], {
        device: shapedPhone(world, { refuse: true }).device
      })
    ])
    const error = (await receiverOutage.run(fake.session).then(
      () => new Error('expected a rejection'),
      (thrown: unknown) => thrown
    )) as Error
    expect(error).instanceOf(BlockedError)
    expect(error.message).match(/^mason-gap:network-shaping: /)
    expect(verdictsOf(fake.steps)).deep.equals([
      ['android', 'receiver-outage', 'blocked'],
      ['iphone', 'receiver-outage', 'blocked']
    ])
    expect(fake.steps[0].observed).equals(
      'android is not a device leased through Mason, whose link Mason shapes'
    )
    expect(fake.steps[1].observed).equals(error.message)
  })

  it('watches on the three leased phones', function () {
    expect(receiverOutage.setup.watchers).deep.equals([
      'iphone',
      'android',
      'ipad'
    ])
  })

  it('is the only streaming module that reaches the phone-network helper', function () {
    const tracked = ['e2e/rigs/streaming', 'e2e/tests/streaming']
      .flatMap(dir =>
        (readdirSync(join(ROOT, dir), { recursive: true }) as string[]).map(
          file => `${dir}/${file}`
        )
      )
      .filter(file => file.endsWith('.ts') && !file.endsWith('.test.ts'))
      .sort()
    const reaching = tracked.filter(file =>
      importClosure([file], ROOT).has('e2e/rigs/platform/phoneNetwork.ts')
    )
    expect(reaching).deep.equals([
      'e2e/rigs/streaming/receiverOutage.ts',
      'e2e/tests/streaming/targeted/receiver-outage.e2e.ts'
    ])
  })
})
