import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, it } from 'node:test'

import { variantRequest, variantRun } from '../appVariants.mjs'
import { BROWSER_TAG } from '../browserDroplets.mjs'
import { DEFAULTS } from '../config.mjs'
import {
  appsOf,
  ceilingReason,
  clearStackFault,
  runCeilingMs,
  runItem,
  runnerArgs,
  slugOf
} from '../harness.mjs'
import { HeldReleases } from '../held.mjs'
import { TEAMSTATION_ROOT } from '../load.mjs'
import { masonHomesOf } from '../mason.mjs'
import { fakeRemoteFor, startFakeMason } from '../mason/fakeMason.mjs'
import { fakeRemote } from '../mason/fakeRemote.mjs'
import { masonMachines } from '../mason/machines.mjs'
import { execFile, remote } from '../mason/remote.mjs'
import { GOLDEN_CHROMIUM_BUILD } from '../meshBrowsers.mjs'
import { Blocked } from '../secrets.mjs'
import { labelFromBranch } from '../stacks/names.mjs'
import {
  fakeLeases,
  fakeMason,
  fakeReadyLocalDaemon,
  faultServer,
  hubAway,
  meshBrowser,
  meshDevice,
  PRINCIPAL
} from '../test/fakes.mjs'
import {
  browserNeedOf,
  dealLongestFirst,
  expectedSeconds,
  itemsOf,
  keyOf,
  leasesBrowser,
  longestFirst,
  placementOf,
  readDurations,
  readManifest,
  writeDurations
} from './items.mjs'
import {
  ALL_RETIRED,
  cloudable,
  DeviceQuarantine,
  devicesFor,
  HUB_OUTAGE_RETRIES,
  neverMet,
  outageRetry,
  QUARANTINE_AFTER,
  runMacPass,
  StackSlots,
  summarize
} from './scheduler.mjs'
import {
  checkoutFor,
  claimSweepDir,
  installMismatch,
  oneStackNote,
  refRefused,
  RUN_RELEASE_GRACE_MS,
  runSweep,
  SERVER_SIDE,
  SERVER_SIDE_TIMEOUT_MS,
  serverSide,
  STACK_STOP_GRACE_MS,
  stackLabels,
  stackNames,
  stacksNeeded,
  sweepBuilds,
  sweepDefaults,
  sweepDevSpace,
  sweepSecrets,
  sweepVariants
} from './sweep.mjs'

/** A manifest scenario, as TeamStation's `manifest` writes it. */
const scenario = (
  id,
  {
    surfaces = {
      'web-chromium': { devices: [], browser: { role: 'browser', needs: [] } }
    },
    minutes = 2,
    exclusive = false,
    manual = false,
    services = [],
    secrets = [],
    fixtures = [],
    file
  } = {}
) => ({
  id,
  kind: 'e2e',
  stack: 'isolated',
  fixtures,
  exclusive,
  surfaces,
  services,
  apps: [],
  secrets,
  minutes,
  manual,
  spec: id.split('#')[0],
  file: file ?? `e2e/tests/${id.split('#')[0]}.e2e.ts`
})
const ios = (needs = ['ios-phone'], simulator = 'never', role = 'app') => ({
  role,
  needs,
  simulator
})
const deviceSurface = (...roles) => ({ 'ios-app': { devices: roles } })

describe("the sweep's own changes to its checkout", () => {
  it('leaves out the golden pins --accept-goldens rewrites, and nothing else', async () => {
    const { ownChangesLeftOut } = await import('./sweep.mjs')
    assert.equal(
      ownChangesLeftOut(
        ' M e2e/goldens/app-shell/home/home.sha256\n M e2e/runner/cli.mjs\nA  e2e/goldens/x/y.png\n'
      ),
      ' M e2e/runner/cli.mjs\nA  e2e/goldens/x/y.png'
    )
    assert.equal(ownChangesLeftOut(' M e2e/goldens/a/b.sha256'), '')
  })
})

describe('the sweep items', () => {
  let dir
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'e2e-items-'))
  })
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true })
    // A sweep's readied Mason home (fakeReadyLocalDaemon sets this process's) goes with its test.
    delete process.env.MASON_DAEMON_HOME
  })

  it('takes each scenario on each surface, streaming included, by category and --only, and refuses an --only that matches nothing', () => {
    const scenarios = [
      scenario('app-shell/search/live-jev#real-ranking'),
      scenario('app-shell/splash/phone-launch#frames', {
        surfaces: {
          ...deviceSurface(ios()),
          'web-chromium': {
            devices: [],
            browser: { role: 'browser', needs: ['gpu'] }
          }
        }
      }),
      scenario('streaming/basic/four-synthetic#scrub', {
        file: 'e2e/tests/streaming/basic/four-synthetic.e2e.ts'
      }),
      scenario('account/sign-in/password#baseline-account')
    ]
    assert.deepEqual(itemsOf(scenarios).map(keyOf), [
      'app-shell/search/live-jev#real-ranking@web-chromium',
      'app-shell/splash/phone-launch#frames@ios-app',
      'app-shell/splash/phone-launch#frames@web-chromium',
      'streaming/basic/four-synthetic#scrub@web-chromium',
      'account/sign-in/password#baseline-account@web-chromium'
    ])
    assert.deepEqual(itemsOf(scenarios, { category: 'account' }).map(keyOf), [
      'account/sign-in/password#baseline-account@web-chromium'
    ])
    assert.deepEqual(
      itemsOf(scenarios, {
        only: [
          'app-shell/splash/phone-launch#frames@ios-app',
          'app-shell/search/live-jev#real-ranking'
        ]
      }).map(keyOf),
      [
        'app-shell/search/live-jev#real-ranking@web-chromium',
        'app-shell/splash/phone-launch#frames@ios-app'
      ]
    )
    assert.throws(
      () => itemsOf(scenarios, { only: ['app-shell/nope#x'] }),
      /^Blocked: --only names no scenario of the sweep: app-shell\/nope#x$/
    )
    const [item] = itemsOf(scenarios, {
      only: ['app-shell/search/live-jev#real-ranking']
    })
    assert.equal(item.scenario, 'real-ranking')
    assert.equal(item.file, 'e2e/tests/app-shell/search/live-jev.e2e.ts')
    // The spec's installs ride with its items, and an item of a spec with none carries no key.
    assert.equal(Object.hasOwn(item, 'installs'), false)
    const installs = { frames: { app: ['teamstation-baseline'] } }
    assert.deepEqual(
      itemsOf([{ ...scenarios[1], installs }], {
        only: ['app-shell/splash/phone-launch#frames@ios-app']
      })[0].installs,
      installs
    )
  })

  it('selects the streaming scenarios, each exclusive and on the Mac, owner-panel included', () => {
    const video = {
      'web-chromium': {
        devices: [],
        browser: { role: 'browser', needs: ['video'] }
      }
    }
    const watchers = {
      'web-chromium': {
        devices: [ios(), ios(['android-phone'], 'never', 'android')],
        browser: { role: 'browser', needs: ['video'] }
      }
    }
    const slowMotion = {
      ...deviceSurface(ios()),
      'android-app': { devices: [ios(['android-phone'], 'never', 'android')] }
    }
    const streaming = [
      scenario('streaming/targeted/owner-panel#unanswered-read', {
        file: 'e2e/tests/streaming/targeted/owner-panel.e2e.ts',
        exclusive: true,
        surfaces: video,
        services: ['stream-publisher']
      }),
      scenario('streaming/targeted/gap-seek#paused', {
        file: 'e2e/tests/streaming/targeted/gap-seek.e2e.ts',
        exclusive: true,
        surfaces: watchers,
        services: ['stream-publisher']
      }),
      scenario('streaming/targeted/slow-motion#release', {
        file: 'e2e/tests/streaming/targeted/slow-motion.e2e.ts',
        exclusive: true,
        surfaces: slowMotion
      })
    ]
    const scenarios = [
      scenario('account/sign-in/password#baseline-account'),
      ...streaming
    ]
    const checkout = join(dir, 'ts')
    const items = itemsOf(scenarios, { category: 'streaming', checkout })
    assert.deepEqual(items.map(keyOf), [
      'streaming/targeted/owner-panel#unanswered-read@web-chromium',
      'streaming/targeted/gap-seek#paused@web-chromium',
      'streaming/targeted/slow-motion#release@ios-app',
      'streaming/targeted/slow-motion#release@android-app'
    ])
    for (const item of items) {
      assert.equal(item.exclusive, true, keyOf(item))
      assert.equal(item.placement, 'mac', keyOf(item))
    }
    assert.deepEqual(items[0].services, ['stream-publisher'])
  })

  it('places a no-video, no-GPU browser scenario on a droplet, and video, GPU, devices and dump worlds on the Mac', () => {
    const checkout = join(dir, 'ts')
    mkdirSync(join(checkout, 'e2e', 'fixtures', 'dumps'), { recursive: true })
    writeFileSync(
      join(checkout, 'e2e', 'fixtures', 'dumps', 'coach-season-dump.dump'),
      'dump'
    )
    const browser = needs => ({
      'web-chromium': { devices: [], browser: { role: 'browser', needs } }
    })
    assert.equal(placementOf(scenario('a/b/c#d'), 'web-chromium'), 'droplet')
    assert.equal(
      placementOf(
        scenario('a/b/c#d', { surfaces: browser(['video']) }),
        'web-chromium'
      ),
      'mac'
    )
    assert.equal(
      placementOf(
        scenario('a/b/c#d', { surfaces: browser(['gpu']) }),
        'web-chromium'
      ),
      'mac'
    )
    assert.equal(
      placementOf(
        scenario('a/b/c#d', { surfaces: deviceSurface(ios()) }),
        'ios-app'
      ),
      'mac'
    )
    assert.equal(
      placementOf(
        scenario('a/b/c#d', {
          surfaces: { 'web-safari-ios': { devices: [ios()] } }
        }),
        'web-safari-ios'
      ),
      'mac'
    )
    assert.equal(
      placementOf(
        scenario('a/b/c#d', { fixtures: ['coach-season-dump'] }),
        'web-chromium',
        { checkout }
      ),
      'mac'
    )
    assert.equal(
      placementOf(
        scenario('a/b/c#d', { fixtures: ['team-with-roster'] }),
        'web-chromium',
        { checkout }
      ),
      'droplet'
    )
  })

  it('orders longest first on recorded durations, else the spec minutes, and deals shares that end together', () => {
    const items = itemsOf([
      scenario('a/x/one#s', { minutes: 1 }),
      scenario('a/x/two#s', { minutes: 5 }),
      scenario('a/x/three#s', { minutes: 3 }),
      scenario('a/x/four#s', { minutes: 2 })
    ])
    assert.deepEqual(
      longestFirst(items).map(item => item.id),
      ['a/x/two#s', 'a/x/three#s', 'a/x/four#s', 'a/x/one#s']
    )
    // Recorded: one took ten minutes last time, two only thirty seconds.
    const durations = {
      'a/x/one#s@web-chromium': 600,
      'a/x/two#s@web-chromium': 30
    }
    assert.deepEqual(
      longestFirst(items, durations).map(item => item.id),
      ['a/x/one#s', 'a/x/three#s', 'a/x/four#s', 'a/x/two#s']
    )
    assert.equal(expectedSeconds(items[2], durations), 180)
    const shares = dealLongestFirst(items, 2, durations)
    assert.deepEqual(
      shares.map(share => share.map(item => item.id)),
      [['a/x/one#s'], ['a/x/three#s', 'a/x/four#s', 'a/x/two#s']]
    )
    assert.deepEqual(dealLongestFirst(items, 0), [])
    assert.equal(dealLongestFirst(items.slice(0, 1), 3).length, 1)
  })

  it('records the seconds each item ran, keeping the others, and nothing for a blocked one or a harness error', () => {
    const file = join(dir, 'durations.json')
    assert.deepEqual(readDurations(file), {})
    assert.deepEqual(readDurations(undefined), {})
    writeFileSync(file, 'not json')
    assert.deepEqual(readDurations(file), {})
    writeFileSync(file, JSON.stringify({ 'kept@web-chromium': 42 }))
    writeDurations(file, [
      { key: 'ran@web-chromium', status: 'failed', seconds: 61.4 },
      { key: 'blocked@ios-app', status: 'blocked', seconds: 0 },
      { key: 'no-time@ios-app', status: 'passed' },
      // A run ended at its ceiling, and one ended once every stack was retired: neither is the scenario's time.
      {
        key: 'kept@web-chromium',
        status: 'harness-error',
        ceiling: true,
        seconds: 52 * 60
      },
      {
        key: 'retired@web-chromium',
        status: 'harness-error',
        reason: ALL_RETIRED,
        seconds: 0
      }
    ])
    assert.deepEqual(readDurations(file), {
      'kept@web-chromium': 42,
      'ran@web-chromium': 61
    })
    writeDurations(undefined, [])
  })

  it("reads the checkout's manifest, and blocks on a checkout without one", () => {
    mkdirSync(join(dir, 'e2e'), { recursive: true })
    assert.throws(() => readManifest(dir), /has no e2e\/manifest.json/)
    writeFileSync(
      join(dir, 'e2e', 'manifest.json'),
      JSON.stringify({ scenarios: [scenario('a/b/c#d')] })
    )
    assert.equal(readManifest(dir).length, 1)
  })
})

describe('the sweep scheduler', () => {
  const stacksOf = (count = 1, perStack = 3) =>
    new StackSlots(
      Array.from({ length: count }, (_, i) => ({
        name: `pool-0${i + 1}`,
        services: i === 1 ? ['reverse-proxy'] : [],
        file: `/h/${i}`
      })),
      perStack
    )

  it('gives a real-dictation scenario only a stack brought up with it, waiting for one, and others that stack last', async () => {
    const stacks = new StackSlots(
      [
        { name: 'pool-01', services: ['dictation-model'], file: '/h/0' },
        { name: 'pool-02', services: ['dictation-model'], file: '/h/1' },
        { name: 'pool-03', services: ['real-dictation'], file: '/h/2' }
      ],
      1
    )
    const real = { exclusive: false, services: ['real-dictation'] }
    const first = stacks.tryTake(real)
    assert.equal(first.stack.name, 'pool-03')
    // Its one slot is held: the scenario waits for it, though the stand-ins' stacks are free.
    assert.equal(stacks.tryTake(real), undefined)
    let got
    stacks.take(real).then(slot => (got = slot))
    // A scenario that does not declare it takes the stand-ins' stacks first, and the real one only when they are full.
    const plain = [
      stacks.tryTake({ services: [] }),
      stacks.tryTake({ services: [] })
    ]
    assert.deepEqual(plain.map(slot => slot.stack.name).sort(), [
      'pool-01',
      'pool-02'
    ])
    first.release()
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(got?.stack.name, 'pool-03')
    got.release()
    assert.equal(stacks.tryTake({ services: [] }).stack.name, 'pool-03')
    // With no stack brought up with it, any stack takes it, and the runner blocks naming it.
    const none = new StackSlots(
      [{ name: 'pool-01', services: ['dictation-model'], file: '/h/0' }],
      1
    )
    assert.equal(none.tryTake(real).stack.name, 'pool-01')
  })

  it('gives a google-maps, a real-dictation and a two-service scenario each a stack that has every one it declares, the one with no others first', () => {
    const stacks = new StackSlots(
      [
        { name: 'pool-01', services: ['dictation-model'], file: '/h/0' },
        { name: 'pool-02', services: ['real-dictation'], file: '/h/1' },
        {
          name: 'pool-03',
          services: ['google-maps', 'dictation-model'],
          file: '/h/2'
        },
        {
          name: 'pool-04',
          services: ['real-dictation', 'google-maps'],
          file: '/h/3'
        }
      ],
      1
    )
    const maps = { services: ['google-maps'] }
    const both = { services: ['real-dictation', 'google-maps'] }
    assert.equal(stacks.tryTake(both).stack.name, 'pool-04')
    assert.equal(stacks.tryTake(maps).stack.name, 'pool-03')
    // The maps stacks are full: neither the plain stack nor the real-dictation one serves it.
    assert.equal(stacks.tryTake(maps), undefined)
    assert.equal(
      stacks.tryTake({ services: ['real-dictation'] }).stack.name,
      'pool-02'
    )
    assert.equal(stacks.tryTake({ services: [] }).stack.name, 'pool-01')
    // With the one-service stacks free and the two-service one too, a one-service scenario takes its own first.
    const fresh = new StackSlots(
      [
        {
          name: 'pool-01',
          services: ['real-dictation', 'google-maps'],
          file: '/h/0'
        },
        { name: 'pool-02', services: ['google-maps'], file: '/h/1' }
      ],
      1
    )
    assert.equal(fresh.tryTake(maps).stack.name, 'pool-02')
    assert.equal(fresh.tryTake(maps).stack.name, 'pool-01')
    assert.equal(fresh.tryTake(both), undefined)
  })

  it('lets stack-builds and log-collector choose nothing: every stack has them, an exclusive stack-builds item takes any free stack, a plain item a stack with no keyed service first', () => {
    const stacks = new StackSlots(
      [
        {
          name: 'pool-01',
          services: ['real-model', 'stack-builds', 'log-collector'],
          file: '/h/0'
        },
        {
          name: 'pool-02',
          services: ['mail-capture', 'stack-builds', 'log-collector'],
          file: '/h/1'
        },
        {
          name: 'pool-03',
          services: ['mail-capture', 'stack-builds', 'log-collector'],
          file: '/h/2'
        }
      ],
      2
    )
    const plain = stacks.tryTake({ services: [] })
    assert.equal(plain.stack.name, 'pool-02')
    // The exclusive item takes a free stack, the one with no other user and no keyed service first.
    const builds = stacks.tryTake({
      exclusive: true,
      services: ['stack-builds']
    })
    assert.equal(builds.stack.name, 'pool-03')
    // With both plain stacks taken alone or shared, the next exclusive one takes the real-model stack: stack-builds keys nothing.
    assert.equal(
      stacks.tryTake({ exclusive: true, services: ['stack-builds'] }).stack
        .name,
      'pool-01'
    )
    assert.equal(
      stacks.tryTake({ exclusive: true, services: ['stack-builds'] }),
      undefined
    )
    builds.release()
    // A real-model item waits for the stack brought up with it, though pool-03 is free.
    assert.equal(
      stacks.tryTake({ services: ['real-model', 'log-collector'] }),
      undefined
    )
    // log-collector alone chooses nothing either: the least used plain stack.
    assert.equal(
      stacks.tryTake({ services: ['log-collector'] }).stack.name,
      'pool-03'
    )
  })

  it('shares a stack up to its slots, gives an exclusive scenario a stack alone, and prefers a stack that supplies the services', async () => {
    const stacks = stacksOf(2, 2)
    const plain = { exclusive: false, services: [] }
    const a = stacks.tryTake(plain)
    const b = stacks.tryTake(plain)
    assert.notEqual(a.stack.name, b.stack.name)
    const c = stacks.tryTake(plain)
    const d = stacks.tryTake(plain)
    assert.equal(stacks.tryTake(plain), undefined)
    assert.equal(stacks.tryTake({ exclusive: true }), undefined)
    for (const slot of [a, b, c, d]) slot.release()
    a.release()
    const exclusive = stacks.tryTake({
      exclusive: true,
      services: ['reverse-proxy']
    })
    assert.equal(exclusive.stack.name, 'pool-02')
    const other = stacks.tryTake(plain)
    assert.equal(other.stack.name, 'pool-01')
    other.release()
    const waited = stacks.take({ exclusive: true, services: ['reverse-proxy'] })
    let got
    waited.then(slot => (got = slot))
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(got?.stack.name, 'pool-01')
    const blocked = stacks.take({ exclusive: true })
    let second
    blocked.then(slot => (second = slot))
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(second, undefined)
    exclusive.release()
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(second.stack.name, 'pool-02')
  })

  it('sets a device aside for each role, waits on a held one, counts simulators, and knows a need no device on the mesh meets', () => {
    const devices = [
      meshDevice('IPHONE1'),
      meshDevice('IPHONE2', { hub: 'node-k', features: ['camera'] }),
      meshDevice('HELD', { cls: 'ipad', lease: { id: 'l' } })
    ]
    const two = {
      roles: [
        ios(['ios-phone'], 'never', 'coach'),
        ios(['ios-phone'], 'never', 'parent')
      ]
    }
    // node-k holds no lease and node-m one: node-k's iPhone first.
    assert.deepEqual(devicesFor(two, devices), {
      assigned: { coach: 'IPHONE2@node-k', parent: 'IPHONE1@node-m' },
      simulators: 0
    })
    assert.deepEqual(
      devicesFor(two, devices, { reserved: new Set(['IPHONE1@node-m']) }),
      { wait: 'parent: every physical ios-phone is held' }
    )
    assert.deepEqual(devicesFor({ roles: [ios(['ipad'])] }, devices), {
      wait: 'app: every physical ipad is held'
    })
    assert.deepEqual(
      devicesFor({ roles: [ios(['ios-phone', 'microphone'])] }, devices),
      {
        never:
          'no physical ios-phone microphone on the mesh (asked: node-m, node-k)'
      }
    )
    assert.deepEqual(
      devicesFor({ roles: [ios(['android-phone'], 'allowed')] }, devices, {
        simulatorsFree: 1
      }),
      { assigned: { app: 'simulator' }, simulators: 1 }
    )
    assert.deepEqual(
      devicesFor({ roles: [ios(['android-phone'], 'allowed')] }, devices, {
        simulatorsFree: 0
      }),
      { wait: 'no simulator slot is free' }
    )
    assert.equal(
      leasesBrowser({
        roles: [],
        surface: 'web-chromium',
        browser: { needs: [] }
      }),
      true
    )
    assert.equal(leasesBrowser({ roles: [], surface: 'web-chromium' }), true)
    assert.equal(
      leasesBrowser({
        roles: [ios()],
        surface: 'web-safari-ios',
        browser: { needs: [] }
      }),
      true
    )
    assert.equal(
      leasesBrowser({ roles: [ios()], surface: 'ios-app', browser: undefined }),
      false
    )
  })

  it('holds no more physical devices of a class than maxDevices, taking a simulator where one is allowed', () => {
    const devices = [
      meshDevice('IPHONE1'),
      meshDevice('IPHONE2', { hub: 'node-k' }),
      meshDevice('PIXEL1', { cls: 'android-phone' })
    ]
    const caps = { 'ios-phone': 1, 'android-phone': 1 }
    assert.deepEqual(
      devicesFor({ roles: [ios()] }, devices, {
        maxDevices: caps,
        held: { 'ios-phone': 1 }
      }),
      { wait: 'app: the sweep holds its 1 ios-phone (maxDevices)' }
    )
    assert.deepEqual(
      devicesFor({ roles: [ios(['ios-phone'], 'allowed')] }, devices, {
        maxDevices: caps,
        held: { 'ios-phone': 1 },
        simulatorsFree: 1
      }),
      { assigned: { app: 'simulator' }, simulators: 1 }
    )
    // A class not named is not capped, and an android-phone counts only against its own cap.
    assert.deepEqual(
      devicesFor(
        {
          roles: [
            ios(['ios-phone'], 'never', 'a'),
            ios(['android-phone'], 'never', 'b')
          ]
        },
        devices,
        { maxDevices: { 'android-phone': 1 } }
      ),
      { assigned: { a: 'IPHONE1@node-m', b: 'PIXEL1@node-m' }, simulators: 0 }
    )
    // Two iPhone roles under a cap of one: the second takes a simulator, or the item could never run.
    const two = role => ({
      roles: [
        ios(['ios-phone'], 'never', 'coach'),
        ios(['ios-phone'], role, 'parent')
      ]
    })
    assert.deepEqual(
      devicesFor(two('allowed'), devices, {
        maxDevices: caps,
        simulatorsFree: 1
      }),
      {
        assigned: { coach: 'IPHONE1@node-m', parent: 'simulator' },
        simulators: 1
      }
    )
    assert.deepEqual(devicesFor(two('never'), devices, { maxDevices: caps }), {
      never: 'device cap ios-phone=1: needs 2 physical ios-phone at once'
    })
  })

  it('blocks a role whose class is capped at 0 when no simulator may be made, and takes no simulator with simulatorSlots 0', () => {
    const devices = [
      meshDevice('IPHONE1'),
      meshDevice('PIXEL1', { cls: 'android-phone' })
    ]
    const zero = { 'ios-phone': 0, 'android-phone': 0 }
    // The spec allows no simulator: the cap of 0 blocks it at once.
    assert.deepEqual(
      devicesFor({ roles: [ios()] }, devices, {
        maxDevices: zero,
        simulatorSlots: 2,
        simulatorsFree: 2
      }),
      { never: 'device cap ios-phone=0: needs 1 physical ios-phone at once' }
    )
    // The spec allows one, but simulatorSlots is 0: blocked too, naming both.
    assert.deepEqual(
      devicesFor({ roles: [ios(['android-phone'], 'allowed')] }, devices, {
        maxDevices: zero,
        simulatorSlots: 0
      }),
      {
        never:
          'device cap android-phone=0: needs 1 physical android-phone at once, and no simulator slots (simulatorSlots 0)'
      }
    )
    // simulatorSlots 0 and no such device on the mesh: blocked, not given a simulator.
    assert.deepEqual(
      devicesFor({ roles: [ios(['ipad'], 'allowed')] }, devices, {
        simulatorSlots: 0
      }),
      {
        never:
          'no physical ipad on the mesh (asked: node-m), and no simulator slots (simulatorSlots 0)'
      }
    )
    // A cap of 0 with simulator slots and a spec that allows one: a simulator, never the free iPhone.
    assert.deepEqual(
      devicesFor({ roles: [ios(['ios-phone'], 'allowed')] }, devices, {
        maxDevices: zero,
        simulatorSlots: 1,
        simulatorsFree: 1
      }),
      { assigned: { app: 'simulator' }, simulators: 1 }
    )
    // A cap above 0 with a free device still sets it aside.
    assert.deepEqual(
      devicesFor({ roles: [ios(['ios-phone'], 'allowed')] }, devices, {
        maxDevices: { 'ios-phone': 1 },
        simulatorSlots: 0
      }),
      { assigned: { app: 'IPHONE1@node-m' }, simulators: 0 }
    )
    // At a cap above 0 with simulatorSlots 0: it waits for the sweep's own iPhone, never a simulator.
    assert.deepEqual(
      devicesFor({ roles: [ios(['ios-phone'], 'allowed')] }, devices, {
        maxDevices: { 'ios-phone': 1 },
        held: { 'ios-phone': 1 },
        simulatorSlots: 0
      }),
      {
        wait: 'app: the sweep holds its 1 ios-phone (maxDevices), and no simulator slots'
      }
    )
  })

  it('never sets an excluded device aside or counts it toward the mesh, and blocks a role whose every match is excluded, naming them', () => {
    const devices = [
      meshDevice('FAKE13PRO01', { hub: 'node-k' }),
      meshDevice('IPHONE1'),
      meshDevice('FAKEPHONE01', { hub: 'node-b', lease: { id: 'x' } }),
      meshDevice('FAKEPIXEL801', { hub: 'node-k', cls: 'android-phone' })
    ]
    const excluded = new Set([
      'FAKE13PRO01@node-k',
      'FAKEPHONE01@node-b',
      'FAKEPIXEL801@node-k'
    ])
    const two = {
      roles: [
        ios(['ios-phone'], 'never', 'coach'),
        ios(['ios-phone'], 'never', 'parent')
      ]
    }
    assert.deepEqual(devicesFor({ roles: [ios()] }, devices, { excluded }), {
      assigned: { app: 'IPHONE1@node-m' },
      simulators: 0
    })
    assert.deepEqual(
      devicesFor({ roles: [ios()] }, devices, {
        excluded,
        reserved: new Set(['IPHONE1@node-m'])
      }),
      { wait: 'app: every physical ios-phone is held' }
    )
    assert.deepEqual(
      devicesFor({ roles: [ios(['android-phone'])] }, devices, { excluded }),
      {
        never:
          "no physical android-phone that is not excluded: the mesh's matching android-phone devices are excluded: FAKEPIXEL801@node-k (excludeDevices; asked: node-k, node-m, node-b)"
      }
    )
    assert.deepEqual(devicesFor(two, devices, { excluded }), {
      never:
        'needs 2 physical ios-phone at once; the mesh has 1 (asked: node-k, node-m, node-b), besides the excluded FAKE13PRO01@node-k, FAKEPHONE01@node-b (excludeDevices)'
    })
    // A device seen on an earlier listing counts no more than one listed now.
    assert.deepEqual(
      devicesFor({ roles: [ios(['android-phone'])] }, [], {
        excluded,
        seen: [devices[3]]
      }).never.startsWith('no physical android-phone that is not excluded'),
      true
    )
    // A role that may take a simulator still gets one.
    assert.deepEqual(
      devicesFor({ roles: [ios(['android-phone'], 'allowed')] }, devices, {
        excluded,
        simulatorsFree: 1
      }),
      { assigned: { app: 'simulator' }, simulators: 1 }
    )
    assert.match(
      neverMet([ios(['android-phone'])], devices, 'node-k', {}, 2, excluded),
      /excluded: FAKEPIXEL801@node-k/
    )
    assert.equal(
      neverMet([ios(['android-phone'])], devices, 'node-k'),
      undefined
    )
  })

  /** A Mac pass over `items`, whose runs finish when the test says. */
  const pass = (
    items,
    {
      devices = [],
      stacks = stacksOf(1),
      browserSlots = 2,
      durations,
      maxDevices,
      simulatorSlots,
      excluded
    } = {}
  ) => {
    const started = []
    // The browser the pass handed each started row, and the row's onBrowser hook, by the row's key.
    const handed = new Map()
    const finishers = new Map()
    const said = []
    let poll
    const run = runMacPass(items, {
      start: async (
        item,
        { stack, assigned, avoid, browser, onBrowser, claimedElsewhere }
      ) => {
        handed.set(keyOf(item), { browser, onBrowser, claimedElsewhere })
        started.push({
          key: keyOf(item),
          stack: stack.name,
          assigned,
          ...(avoid.length === 0 ? {} : { avoid })
        })
        return await new Promise(resolve =>
          finishers.set(keyOf(item), status =>
            resolve({
              key: keyOf(item),
              id: item.id,
              surface: item.surface,
              status,
              placement: 'mac',
              seconds: 1
            })
          )
        )
      },
      listDevices: async () => devices,
      stacks,
      browserSlots,
      durations,
      ...(maxDevices == null ? {} : { maxDevices }),
      ...(simulatorSlots == null ? {} : { simulatorSlots }),
      ...(excluded == null ? {} : { excluded }),
      pollMs: 1,
      sleep: () => new Promise(resolve => (poll = resolve)),
      say: line => said.push(line)
    })
    const tick = async () => {
      for (let i = 0; i < 5; i++)
        await new Promise(resolve => setImmediate(resolve))
    }
    const done = async (key, status = 'passed') => {
      finishers.get(key)(status)
      await tick()
    }
    return {
      run,
      started,
      handed,
      done,
      tick,
      said,
      poll: () => poll?.()
    }
  }

  it('starts a scenario only when every one of its roles can be met, and a waiting one never holds back one behind it', async () => {
    const devices = [
      meshDevice('IPHONE1'),
      meshDevice('IPHONE2', { lease: { id: 'someone' } })
    ]
    const items = itemsOf([
      // Longest: needs two iPhones, and only one is free.
      scenario('people/roster/two-phones#invite', {
        minutes: 9,
        surfaces: deviceSurface(
          ios(['ios-phone'], 'never', 'coach'),
          ios(['ios-phone'], 'never', 'parent')
        )
      }),
      scenario('app-shell/splash/phone-launch#frames', {
        minutes: 2,
        surfaces: deviceSurface(ios())
      }),
      scenario('account/sign-in/password#baseline-account', { minutes: 1 })
    ])
    const sweep = pass(items, { devices })
    await sweep.tick()
    // The two-phone scenario waits; the one-phone and the browser ones behind it start.
    assert.deepEqual(
      sweep.started.map(row => row.key),
      [
        'app-shell/splash/phone-launch#frames@ios-app',
        'account/sign-in/password#baseline-account@web-chromium'
      ]
    )
    assert.deepEqual(sweep.started[0].assigned, { app: 'IPHONE1@node-m' })
    await sweep.done('app-shell/splash/phone-launch#frames@ios-app')
    sweep.poll()
    await sweep.tick()
    assert.equal(sweep.started.length, 2, 'still one iPhone short')
    // The other person's lease ends: both iPhones are free now.
    delete devices[1].lease
    devices[1].available = true
    sweep.poll()
    await sweep.tick()
    assert.deepEqual(sweep.started.at(-1), {
      key: 'people/roster/two-phones#invite@ios-app',
      stack: 'pool-01',
      assigned: { coach: 'IPHONE1@node-m', parent: 'IPHONE2@node-m' }
    })
    await sweep.done('account/sign-in/password#baseline-account@web-chromium')
    await sweep.done('people/roster/two-phones#invite@ios-app', 'failed')
    const rows = await sweep.run
    assert.deepEqual(
      rows.map(row => row.status),
      ['passed', 'passed', 'failed']
    )
  })

  it('runs a one-iPhone scenario whenever the one iPhone is free, even after it drops out of a listing, and blocks a two-iPhone one on a mesh of one at once', async () => {
    const devices = [meshDevice('IPHONE1')]
    const items = itemsOf([
      scenario('scoring/concurrent/two-phones#follow', {
        minutes: 9,
        surfaces: deviceSurface(
          ios(['ios-phone'], 'never', 'scorer'),
          ios(['ios-phone'], 'never', 'follower')
        )
      }),
      scenario('a/x/long-browser#s', { minutes: 6 }),
      scenario('scoring/walk-up/dj-game#first', {
        minutes: 3,
        surfaces: deviceSurface(ios())
      }),
      scenario('scoring/walk-up/dj-game#second', {
        minutes: 2,
        surfaces: deviceSurface(ios())
      })
    ])
    const sweep = pass(items, { devices })
    await sweep.tick()
    assert.deepEqual(
      sweep.started.map(row => row.key),
      [
        'a/x/long-browser#s@web-chromium',
        'scoring/walk-up/dj-game#first@ios-app'
      ]
    )
    // The iPhone re-enumerates as its run ends: the next listing leaves it out.
    devices.length = 0
    await sweep.done('scoring/walk-up/dj-game#first@ios-app')
    sweep.poll()
    await sweep.tick()
    assert.equal(
      sweep.started.length,
      2,
      'the second waits for the iPhone, it is not blocked'
    )
    devices.push(meshDevice('IPHONE1'))
    sweep.poll()
    await sweep.tick()
    assert.deepEqual(sweep.started.at(-1), {
      key: 'scoring/walk-up/dj-game#second@ios-app',
      stack: 'pool-01',
      assigned: { app: 'IPHONE1@node-m' }
    })
    await sweep.done('scoring/walk-up/dj-game#second@ios-app')
    await sweep.done('a/x/long-browser#s@web-chromium')
    const rows = await sweep.run
    assert.deepEqual(
      rows.map(row => [row.key, row.status, row.reason]),
      [
        [
          'scoring/concurrent/two-phones#follow@ios-app',
          'blocked',
          'needs 2 physical ios-phone at once; the mesh has 1 (asked: node-m)'
        ],
        ['scoring/walk-up/dj-game#first@ios-app', 'passed', undefined],
        ['scoring/walk-up/dj-game#second@ios-app', 'passed', undefined],
        ['a/x/long-browser#s@web-chromium', 'passed', undefined]
      ]
    )
  })

  it('counts every device seen on the mesh toward what it has, and judges roles together', () => {
    const iphone = meshDevice('IPHONE1')
    // Out of this listing, but seen before: the role waits.
    assert.deepEqual(devicesFor({ roles: [ios()] }, [], { seen: [iphone] }), {
      wait: 'app: every physical ios-phone is held'
    })
    assert.deepEqual(devicesFor({ roles: [ios()] }, []), {
      never: 'no physical ios-phone on the mesh (asked: )'
    })
    // Two iPhones on the mesh, one held: the two-phone scenario waits; both free, it has both.
    const held = meshDevice('IPHONE2', { lease: { id: 'someone' } })
    const two = {
      roles: [
        ios(['ios-phone'], 'never', 'a'),
        ios(['ios-phone'], 'never', 'b')
      ]
    }
    assert.deepEqual(devicesFor(two, [iphone, held]), {
      wait: 'b: every physical ios-phone is held'
    })
    assert.deepEqual(devicesFor(two, [iphone], { seen: [held] }), {
      wait: 'b: every physical ios-phone is held'
    })
    // A role that may use a simulator needs no physical device.
    assert.deepEqual(
      devicesFor(
        {
          roles: [
            ios(['ios-phone'], 'never', 'a'),
            ios(['ios-phone'], 'allowed', 'b')
          ]
        },
        [iphone],
        { simulatorsFree: 1 }
      ),
      { assigned: { a: 'IPHONE1@node-m', b: 'simulator' }, simulators: 1 }
    )
    // Two needs one device could each meet, but not both at once.
    const camera = meshDevice('CAM', { features: ['camera', 'gpu'] })
    const roles = [
      ios(['ios-phone', 'camera'], 'never', 'a'),
      ios(['ios-phone', 'gpu'], 'never', 'b')
    ]
    assert.equal(
      neverMet(roles, [camera], 'node-m'),
      'no set of physical devices on the mesh meets every role at once (asked: node-m)'
    )
    assert.equal(
      neverMet(
        roles,
        [camera, meshDevice('GPU', { features: ['gpu'] })],
        'node-m'
      ),
      undefined
    )
  })

  it('hands each run the devices the others hold, and a simulator slot when no physical device is free', async () => {
    const devices = [meshDevice('PIXEL1', { cls: 'android-phone' })]
    const items = itemsOf([
      scenario('a/x/phone#s', {
        minutes: 5,
        surfaces: {
          'android-app': { devices: [ios(['android-phone'], 'allowed')] }
        }
      }),
      scenario('a/x/sim#s', {
        minutes: 2,
        surfaces: {
          'android-app': { devices: [ios(['android-phone'], 'allowed')] }
        }
      })
    ])
    const sweep = pass(items, { devices })
    await sweep.tick()
    assert.deepEqual(sweep.started, [
      {
        key: 'a/x/phone#s@android-app',
        stack: 'pool-01',
        assigned: { app: 'PIXEL1@node-m' }
      },
      {
        key: 'a/x/sim#s@android-app',
        stack: 'pool-01',
        assigned: { app: 'simulator' },
        avoid: ['PIXEL1@node-m']
      }
    ])
    await sweep.done('a/x/phone#s@android-app')
    await sweep.done('a/x/sim#s@android-app')
    assert.equal((await sweep.run).length, 2)
  })

  it('starts longest first on recorded durations, within the browser slots', async () => {
    const items = itemsOf([
      scenario('a/x/one#s', { minutes: 1 }),
      scenario('a/x/two#s', { minutes: 5 }),
      scenario('a/x/three#s', { minutes: 3 })
    ])
    const sweep = pass(items, {
      browserSlots: 1,
      durations: { 'a/x/one#s@web-chromium': 900 }
    })
    await sweep.tick()
    assert.deepEqual(
      sweep.started.map(row => row.key),
      ['a/x/one#s@web-chromium']
    )
    await sweep.done('a/x/one#s@web-chromium')
    await sweep.done('a/x/two#s@web-chromium')
    await sweep.done('a/x/three#s@web-chromium')
    assert.deepEqual(
      sweep.started.map(row => row.key),
      [
        'a/x/one#s@web-chromium',
        'a/x/two#s@web-chromium',
        'a/x/three#s@web-chromium'
      ]
    )
    assert.equal((await sweep.run).length, 3)
  })

  it('starts a browser row only once the mesh lists a free browser no started row has claimed, holding no stack while it waits, and blocks one no browser carries', async () => {
    const gpu = meshBrowser('browser-gpu-1', {
      features: ['gpu'],
      lease: { id: 'another-lane' }
    })
    const devices = [meshBrowser('browser-generic-1'), gpu]
    const browserOf = needs => ({
      'web-chromium': { devices: [], browser: { role: 'browser', needs } }
    })
    const items = itemsOf([
      scenario('a/x/gpu#s', { minutes: 5, surfaces: browserOf(['gpu']) }),
      scenario('a/x/video#s', { minutes: 4, surfaces: browserOf(['video']) }),
      scenario('a/x/one#s', { minutes: 3 }),
      scenario('a/x/two#s', { minutes: 2 })
    ])
    const sweep = pass(items, { devices, browserSlots: 4 })
    await sweep.tick()
    // The GPU browser is another holder's and the only generic one goes to the longest generic row.
    assert.deepEqual(
      sweep.started.map(row => row.key),
      ['a/x/one#s@web-chromium']
    )
    // A check before the started row has leased its browser (its stack setup runs first) starts nothing on it.
    sweep.poll()
    await sweep.tick()
    assert.deepEqual(
      sweep.started.map(row => row.key),
      ['a/x/one#s@web-chromium']
    )
    // The started row's runner leases the generic browser, and says so.
    Object.assign(devices[0], { lease: { id: 'lease-one' }, available: false })
    sweep.handed
      .get('a/x/one#s@web-chromium')
      .onBrowser('browser-generic-1@node-m')
    // Another holder lets the GPU browser go: its row starts; the second generic row still waits.
    delete gpu.lease
    gpu.available = true
    sweep.poll()
    await sweep.tick()
    assert.deepEqual(
      sweep.started.map(row => row.key),
      ['a/x/one#s@web-chromium', 'a/x/gpu#s@web-chromium']
    )
    // The first row ends and lets its browser go: the second generic row starts on it.
    delete devices[0].lease
    devices[0].available = true
    await sweep.done('a/x/one#s@web-chromium')
    assert.equal(sweep.started.at(-1).key, 'a/x/two#s@web-chromium')
    await sweep.done('a/x/gpu#s@web-chromium')
    await sweep.done('a/x/two#s@web-chromium')
    const rows = await sweep.run
    assert.deepEqual(
      rows.find(row => row.key === 'a/x/video#s@web-chromium'),
      {
        key: 'a/x/video#s@web-chromium',
        id: 'a/x/video#s',
        surface: 'web-chromium',
        status: 'blocked',
        reason:
          'runner:needs-mason-browser:videoDecode: no free Mason browser carries videoDecode (the mesh lists browser-generic-1@node-m, browser-gpu-1@node-m [gpu] (held))',
        placement: 'mac',
        seconds: 0
      }
    )
  })

  it('G6 golden build: a golden item claims only a browser of the pinned Chromium build, and waits for one while another build is free; a plain item takes either', async () => {
    const other = `Chrome/${Number(GOLDEN_CHROMIUM_BUILD) + 1}.0.8200.0`
    const pinned = meshBrowser('browser-generic-2', {
      model: `Chrome/${GOLDEN_CHROMIUM_BUILD}.0.8127.0`,
      lease: { id: 'another-lane' }
    })
    const devices = [meshBrowser('browser-generic-1', { model: other }), pinned]
    const items = itemsOf(
      [
        scenario('a/x/golden#s', { minutes: 5 }),
        scenario('a/x/plain#s', { minutes: 3 })
      ],
      { golden: id => id === 'a/x/golden#s' }
    )
    assert.deepEqual(
      items.map(item => [keyOf(item), item.golden === true]),
      [
        ['a/x/golden#s@web-chromium', true],
        ['a/x/plain#s@web-chromium', false]
      ]
    )
    assert.equal(browserNeedOf(items[0]).build, GOLDEN_CHROMIUM_BUILD)
    assert.equal(browserNeedOf(items[1]).build, undefined)
    const sweep = pass(items, { devices, browserSlots: 2 })
    await sweep.tick()
    // The pinned build is held: the golden row waits, and the plain row starts on the other build.
    assert.deepEqual(
      sweep.started.map(row => row.key),
      ['a/x/plain#s@web-chromium']
    )
    assert.equal(
      sweep.handed.get('a/x/plain#s@web-chromium').browser,
      'browser-generic-1@node-m'
    )
    Object.assign(devices[0], {
      lease: { id: 'lease-plain' },
      available: false
    })
    sweep.handed
      .get('a/x/plain#s@web-chromium')
      .onBrowser('browser-generic-1@node-m')
    // The pinned build frees: the golden row starts on it.
    delete pinned.lease
    pinned.available = true
    sweep.poll()
    await sweep.tick()
    assert.equal(sweep.started.at(-1).key, 'a/x/golden#s@web-chromium')
    assert.equal(
      sweep.handed.get('a/x/golden#s@web-chromium').browser,
      'browser-generic-2@node-m'
    )
    await sweep.done('a/x/plain#s@web-chromium')
    await sweep.done('a/x/golden#s@web-chromium')
    assert.equal((await sweep.run).length, 2)
  })

  it('U6 claim: keeps a claim on a browser listed not ready, attached or busy without a lease, and drops it once the browser is listed leased', async () => {
    const devices = [meshBrowser('browser-generic-1')]
    const items = itemsOf([
      scenario('a/x/one#s', { minutes: 3 }),
      scenario('a/x/two#s', { minutes: 2 })
    ])
    const sweep = pass(items, { devices, browserSlots: 4 })
    await sweep.tick()
    assert.deepEqual(
      sweep.started.map(row => row.key),
      ['a/x/one#s@web-chromium']
    )
    assert.equal(
      sweep.handed.get('a/x/one#s@web-chromium').browser,
      'browser-generic-1@node-m'
    )
    // Briefly not ready, attached or busy, but not leased: the claim holds, the second row waits.
    for (const brief of [
      { ready: false },
      { attached: true },
      { busy: true }
    ]) {
      Object.assign(devices[0], brief)
      sweep.poll()
      await sweep.tick()
      Object.assign(devices[0], { ready: true, attached: false, busy: false })
      sweep.poll()
      await sweep.tick()
      assert.deepEqual(
        sweep.started.map(row => row.key),
        ['a/x/one#s@web-chromium'],
        JSON.stringify(brief)
      )
    }
    // The listing shows it leased by another holder: the claim drops (the listing guards it now), and the first row's run leases another.
    devices[0].lease = { id: 'lease-one' }
    sweep.poll()
    await sweep.tick()
    sweep.handed
      .get('a/x/one#s@web-chromium')
      .onBrowser('browser-generic-9@node-m')
    // That lease ends while the first row still runs: the second row may now start on it.
    delete devices[0].lease
    sweep.poll()
    await sweep.tick()
    assert.deepEqual(
      sweep.started.map(row => row.key),
      ['a/x/one#s@web-chromium', 'a/x/two#s@web-chromium']
    )
    assert.equal(
      sweep.handed.get('a/x/two#s@web-chromium').browser,
      'browser-generic-1@node-m'
    )
    await sweep.done('a/x/one#s@web-chromium')
    await sweep.done('a/x/two#s@web-chromium')
    assert.equal((await sweep.run).length, 2)
  })

  it('U6d claim: while a started row whose claimed browser another holder leased has leased none, no new browser row starts, so the next free browser is left to it', async () => {
    const devices = [meshBrowser('browser-generic-1')]
    const items = itemsOf([
      scenario('a/x/one#s', { minutes: 3 }),
      scenario('a/x/two#s', { minutes: 2 })
    ])
    const sweep = pass(items, { devices, browserSlots: 4 })
    await sweep.tick()
    assert.deepEqual(
      sweep.started.map(row => row.key),
      ['a/x/one#s@web-chromium']
    )
    // Another holder leases the first row's browser during its setup, and a second browser frees up.
    devices[0].lease = { id: 'theirs' }
    devices.push(meshBrowser('browser-generic-2'))
    sweep.poll()
    await sweep.tick()
    assert.deepEqual(
      sweep.started.map(row => row.key),
      ['a/x/one#s@web-chromium'],
      'the second row waits while the first has no browser'
    )
    // The first row's run leases the free browser and says so: the second row waits for a browser of its own.
    devices[1].lease = { id: 'one' }
    sweep.handed
      .get('a/x/one#s@web-chromium')
      .onBrowser('browser-generic-2@node-m')
    delete devices[0].lease
    sweep.poll()
    await sweep.tick()
    assert.deepEqual(
      sweep.started.map(row => row.key),
      ['a/x/one#s@web-chromium', 'a/x/two#s@web-chromium']
    )
    assert.equal(
      sweep.handed.get('a/x/two#s@web-chromium').browser,
      'browser-generic-1@node-m'
    )
    await sweep.done('a/x/one#s@web-chromium')
    await sweep.done('a/x/two#s@web-chromium')
    assert.equal((await sweep.run).length, 2)
  })

  it('U6e claim: a starved row keeps only the free browser it would lease: a row another browser serves starts on that one meanwhile', async () => {
    // The GPU browser is another holder's at first, so only the first row can start.
    const gpu = meshBrowser('browser-gpu-1', {
      features: ['gpu'],
      lease: { id: 'another-lane' }
    })
    const devices = [meshBrowser('browser-generic-1'), gpu]
    const browserOf = needs => ({
      'web-chromium': { devices: [], browser: { role: 'browser', needs } }
    })
    const items = itemsOf([
      scenario('a/x/one#s', { minutes: 5 }),
      scenario('a/x/gpu#s', { minutes: 4, surfaces: browserOf(['gpu']) }),
      scenario('a/x/two#s', { minutes: 3 })
    ])
    const sweep = pass(items, { devices, browserSlots: 4 })
    await sweep.tick()
    assert.deepEqual(
      sweep.started.map(row => row.key),
      ['a/x/one#s@web-chromium']
    )
    // Another holder leases the first row's browser; a GPU browser and a second generic one free up.
    devices[0].lease = { id: 'theirs' }
    delete gpu.lease
    gpu.available = true
    devices.push(meshBrowser('browser-generic-2'))
    sweep.poll()
    await sweep.tick()
    // The GPU row starts on the GPU browser; the generic one is kept for the first row, so the second generic row waits.
    assert.deepEqual(
      sweep.started.map(row => row.key),
      ['a/x/one#s@web-chromium', 'a/x/gpu#s@web-chromium']
    )
    assert.equal(
      sweep.handed.get('a/x/gpu#s@web-chromium').browser,
      'browser-gpu-1@node-m'
    )
    // The kept browser is the first row's: the GPU row's run passes over it, and the first row's does not.
    assert.deepEqual(
      sweep.handed.get('a/x/gpu#s@web-chromium').claimedElsewhere(),
      ['browser-generic-2@node-m']
    )
    assert.deepEqual(
      sweep.handed.get('a/x/one#s@web-chromium').claimedElsewhere(),
      ['browser-gpu-1@node-m']
    )
    await sweep.done('a/x/one#s@web-chromium')
    await sweep.done('a/x/gpu#s@web-chromium')
    assert.equal(sweep.started.at(-1).key, 'a/x/two#s@web-chromium')
    await sweep.done('a/x/two#s@web-chromium')
    assert.equal((await sweep.run).length, 3)
  })

  it('U6f claim: a browser row the wait fallback starts without a browser still gets the claim hooks, and the next free browser is kept for it', async () => {
    // Every browser is another holder's: nothing can start, so the pass starts the first row to wait in its runner.
    const devices = [
      meshBrowser('browser-generic-1', { lease: { id: 'theirs' } })
    ]
    const items = itemsOf([
      scenario('a/x/one#s', { minutes: 5 }),
      scenario('a/x/two#s', { minutes: 3 })
    ])
    const sweep = pass(items, { devices, browserSlots: 4 })
    await sweep.tick()
    assert.deepEqual(
      sweep.started.map(row => row.key),
      ['a/x/one#s@web-chromium']
    )
    const one = sweep.handed.get('a/x/one#s@web-chromium')
    assert.equal(one.browser, undefined)
    assert.equal(typeof one.onBrowser, 'function')
    // The browser frees up: it is kept for the waiting row, so the second row does not start on it.
    delete devices[0].lease
    sweep.poll()
    await sweep.tick()
    assert.deepEqual(
      sweep.started.map(row => row.key),
      ['a/x/one#s@web-chromium']
    )
    assert.deepEqual(one.claimedElsewhere(), [])
    // The waiting row leases it and says so; a second browser frees up and the second row starts on it.
    devices[0].lease = { id: 'one' }
    one.onBrowser('browser-generic-1@node-m')
    devices.push(meshBrowser('browser-generic-2'))
    sweep.poll()
    await sweep.tick()
    assert.deepEqual(
      sweep.started.map(row => row.key),
      ['a/x/one#s@web-chromium', 'a/x/two#s@web-chromium']
    )
    const two = sweep.handed.get('a/x/two#s@web-chromium')
    assert.equal(two.browser, 'browser-generic-2@node-m')
    await sweep.done('a/x/one#s@web-chromium')
    await sweep.done('a/x/two#s@web-chromium')
    assert.equal((await sweep.run).length, 2)
  })

  it('U6 claim: drops a claim when its row ends, so a waiting browser row starts on the browser', async () => {
    const devices = [meshBrowser('browser-generic-1')]
    const items = itemsOf([
      scenario('a/x/one#s', { minutes: 3 }),
      scenario('a/x/two#s', { minutes: 2 })
    ])
    const sweep = pass(items, { devices, browserSlots: 4 })
    await sweep.tick()
    sweep.poll()
    await sweep.tick()
    assert.equal(sweep.started.length, 1)
    await sweep.done('a/x/one#s@web-chromium')
    assert.equal(sweep.started.at(-1).key, 'a/x/two#s@web-chromium')
    assert.equal(
      sweep.handed.get('a/x/two#s@web-chromium').browser,
      'browser-generic-1@node-m'
    )
    await sweep.done('a/x/two#s@web-chromium')
    assert.equal((await sweep.run).length, 2)
  })

  it('holds a web-chromium row without a browser need and a row with phones beside its browser until the mesh lists a free browser', async () => {
    const generic = meshBrowser('browser-generic-1', {
      lease: { id: 'another-lane' }
    })
    const devices = [meshDevice('IPHONE1'), generic]
    const items = itemsOf([
      scenario('a/x/plain#s', {
        minutes: 3,
        surfaces: { 'web-chromium': { devices: [] } }
      }),
      scenario('a/x/mixed#s', {
        minutes: 5,
        surfaces: {
          'web-safari-ios': {
            devices: [ios()],
            browser: { role: 'browser', needs: [] }
          }
        }
      })
    ])
    const sweep = pass(items, { devices, browserSlots: 4 })
    await sweep.tick()
    // Both wait on the held browser: with nothing running, the longest goes to the runner to wait for it.
    assert.deepEqual(
      sweep.started.map(row => row.key),
      ['a/x/mixed#s@web-safari-ios']
    )
    assert.ok(
      sweep.said.includes(
        'a/x/mixed#s@web-safari-ios waits on a held device: the runner waits for it'
      )
    )
    // The other holder lets it go and the running row leases it: the plain row still waits.
    generic.lease = { id: 'mixed' }
    sweep.poll()
    await sweep.tick()
    assert.equal(sweep.started.length, 1)
    delete generic.lease
    generic.available = true
    await sweep.done('a/x/mixed#s@web-safari-ios')
    assert.equal(sweep.started.at(-1).key, 'a/x/plain#s@web-chromium')
    await sweep.done('a/x/plain#s@web-chromium')
    assert.equal((await sweep.run).length, 2)
  })

  it('blocks a manual scenario and one no device on the mesh could meet without a runner call, and hands one waiting on a held device to the runner once nothing else runs', async () => {
    const devices = [
      meshDevice('IPAD1', { cls: 'ipad', lease: { id: 'someone' } })
    ]
    const items = itemsOf([
      scenario('a/x/manual#s', { manual: true }),
      scenario('a/x/mic#s', {
        surfaces: deviceSurface(ios(['ios-phone', 'microphone']))
      }),
      scenario('a/x/ipad#s', { surfaces: deviceSurface(ios(['ipad'])) })
    ])
    const sweep = pass(items, { devices })
    await sweep.tick()
    assert.deepEqual(sweep.started, [
      { key: 'a/x/ipad#s@ios-app', stack: 'pool-01', assigned: {} }
    ])
    assert.ok(
      sweep.said.includes(
        'a/x/ipad#s@ios-app waits on a held device: the runner waits for it'
      )
    )
    await sweep.done('a/x/ipad#s@ios-app', 'blocked')
    const rows = await sweep.run
    assert.deepEqual(
      rows.map(row => [row.key, row.status, row.reason]),
      [
        ['a/x/manual#s@web-chromium', 'blocked', 'manual: a person must act'],
        [
          'a/x/mic#s@ios-app',
          'blocked',
          'no physical ios-phone microphone on the mesh (asked: node-m)'
        ],
        ['a/x/ipad#s@ios-app', 'blocked', undefined]
      ]
    )
  })

  it('starts an iPhone scenario only once the one iPhone maxDevices allows is free again', async () => {
    const devices = [
      meshDevice('IPHONE1'),
      meshDevice('IPHONE2', { hub: 'node-k' })
    ]
    const items = itemsOf([
      scenario('a/x/first#s', { minutes: 3, surfaces: deviceSurface(ios()) }),
      scenario('a/x/second#s', { minutes: 2, surfaces: deviceSurface(ios()) })
    ])
    const sweep = pass(items, { devices, maxDevices: { 'ios-phone': 1 } })
    await sweep.tick()
    assert.deepEqual(
      sweep.started.map(row => row.key),
      ['a/x/first#s@ios-app']
    )
    await sweep.done('a/x/first#s@ios-app')
    sweep.poll()
    await sweep.tick()
    assert.deepEqual(
      sweep.started.map(row => row.key),
      ['a/x/first#s@ios-app', 'a/x/second#s@ios-app']
    )
    assert.equal(Object.keys(sweep.started[1].assigned).length, 1)
    await sweep.done('a/x/second#s@ios-app')
    await sweep.run
  })

  it('starts no scenario on an excluded device, and blocks, without a runner call, one whose every match is excluded', async () => {
    const devices = [
      meshDevice('IPHONE1', { hub: 'node-k' }),
      meshDevice('IPHONE2'),
      meshDevice('PIXEL1', { cls: 'android-phone' })
    ]
    const items = itemsOf([
      scenario('a/x/phone#s', { minutes: 2, surfaces: deviceSurface(ios()) }),
      scenario('a/x/pixel#s', {
        minutes: 1,
        surfaces: deviceSurface(ios(['android-phone']))
      })
    ])
    const sweep = pass(items, {
      devices,
      excluded: new Set(['IPHONE1@node-k', 'PIXEL1@node-m'])
    })
    await sweep.tick()
    assert.deepEqual(
      sweep.started.map(row => [row.key, row.assigned]),
      [['a/x/phone#s@ios-app', { app: 'IPHONE2@node-m' }]]
    )
    await sweep.done('a/x/phone#s@ios-app')
    const rows = await sweep.run
    assert.deepEqual(
      rows.find(row => row.key === 'a/x/pixel#s@ios-app').status,
      'blocked'
    )
    assert.match(
      rows.find(row => row.key === 'a/x/pixel#s@ios-app').reason,
      /excluded: PIXEL1@node-m/
    )
  })

  it('blocks, without a runner call, phone scenarios whose class is capped at 0 under simulatorSlots 0', async () => {
    const devices = [
      meshDevice('IPHONE1'),
      meshDevice('PIXEL1', { cls: 'android-phone' })
    ]
    const items = itemsOf([
      scenario('a/x/phone#s', {
        minutes: 2,
        surfaces: deviceSurface(ios(['ios-phone'], 'allowed'))
      }),
      scenario('a/x/pixel#s', {
        minutes: 1,
        surfaces: deviceSurface(ios(['android-phone'], 'allowed'))
      })
    ])
    const sweep = pass(items, {
      devices,
      maxDevices: { 'ios-phone': 0, 'android-phone': 0 },
      simulatorSlots: 0
    })
    const rows = await sweep.run
    assert.deepEqual(sweep.started, [])
    assert.deepEqual(
      rows.map(row => [row.key, row.status, row.reason]),
      [
        [
          'a/x/phone#s@ios-app',
          'blocked',
          'device cap ios-phone=0: needs 1 physical ios-phone at once, and no simulator slots (simulatorSlots 0)'
        ],
        [
          'a/x/pixel#s@ios-app',
          'blocked',
          'device cap android-phone=0: needs 1 physical android-phone at once, and no simulator slots (simulatorSlots 0)'
        ]
      ]
    )
  })

  it('cloud mode: sends every role a cloud phone can take to one, up to cloudSlots, and keeps the rest as before', () => {
    const excludedAll = new Set(['IPHONE1@node-m', 'PIXEL1@node-m'])
    const devices = [
      meshDevice('IPHONE1'),
      meshDevice('PIXEL1', { cls: 'android-phone' })
    ]
    // Every physical phone excluded: before, blocked; with "only", a cloud phone.
    assert.match(
      devicesFor({ roles: [ios()] }, devices, { excluded: excludedAll }).never,
      /excluded/
    )
    assert.deepEqual(
      devicesFor({ roles: [ios()] }, devices, {
        excluded: excludedAll,
        cloudOnly: true,
        allowCloud: true
      }),
      { assigned: { app: 'cloud' }, simulators: 0, clouds: 1 }
    )
    assert.equal(cloudable(ios(['android-phone'])), true)
    // A feature a cloud phone lacks, or a class Device Farm has none of here, stays physical.
    assert.equal(cloudable(ios(['ios-phone', 'camera'])), false)
    assert.equal(cloudable(ios(['ipad'])), false)
    assert.match(
      devicesFor({ roles: [ios(['ipad'])] }, devices, {
        excluded: excludedAll,
        cloudOnly: true,
        allowCloud: true
      }).never,
      /no physical ipad/
    )
    // Two cloud roles with one cloud slot free wait.
    const two = {
      roles: [
        ios(['ios-phone'], 'never', 'coach'),
        ios(['android-phone'], 'never', 'parent')
      ]
    }
    assert.deepEqual(
      devicesFor(two, devices, {
        excluded: excludedAll,
        cloudOnly: true,
        allowCloud: true,
        cloudSlots: 2,
        cloudFree: 1
      }),
      { wait: 'no cloud phone slot is free (cloudSlots)', cloud: true }
    )
    // More cloud phones at once than the sweep may ever hold: blocked, never waited on (a run would lease them past cloudSlots).
    assert.deepEqual(
      devicesFor(two, devices, {
        excluded: excludedAll,
        cloudOnly: true,
        allowCloud: true,
        cloudSlots: 1,
        cloudFree: 1
      }),
      { never: 'needs 2 cloud phones at once (cloudSlots 1)' }
    )
  })

  it('places a network-shaping role only on a shapeable phone, and blocks it at once naming mason-gap:network-shaping when the mesh has none', async () => {
    const shapedRole = (name = 'app') =>
      ios(['ios-phone', 'network-shaping'], 'never', name)
    const plain = meshDevice('IPHONE1')
    const shapeable = meshDevice('SHAPED1', {
      hub: 'node-k',
      trafficShaping: true
    })
    assert.deepEqual(devicesFor({ roles: [shapedRole()] }, [plain]), {
      never:
        'mason-gap:network-shaping: no physical ios-phone on the mesh has network-shaping (asked: node-m)'
    })
    assert.deepEqual(
      devicesFor({ roles: [shapedRole()] }, [plain, shapeable]),
      { assigned: { app: 'SHAPED1@node-k' }, simulators: 0 }
    )
    // The spec's other scenario, which declares no shaping, still takes the unshaped phone.
    assert.deepEqual(devicesFor({ roles: [ios()] }, [plain], {}), {
      assigned: { app: 'IPHONE1@node-m' },
      simulators: 0
    })
    // A shapeable phone that is excluded still counts: the excluded reason applies, not the gap.
    assert.match(
      devicesFor({ roles: [shapedRole()] }, [plain, shapeable], {
        excluded: new Set(['SHAPED1@node-k'])
      }).never,
      /^no physical ios-phone network-shaping that is not excluded: .*SHAPED1@node-k/
    )
    // Two roles each needing ios-phone gpu network-shaping, on two gpu iPhones of which one is shapeable: a gap, not a wait.
    const two = {
      roles: [
        ios(['ios-phone', 'gpu', 'network-shaping'], 'never', 'a'),
        ios(['ios-phone', 'gpu', 'network-shaping'], 'never', 'b')
      ]
    }
    const gpuShaped = meshDevice('G1', {
      features: ['gpu'],
      trafficShaping: true
    })
    assert.equal(
      neverMet(
        two.roles,
        [gpuShaped, meshDevice('G2', { features: ['gpu'] })],
        'node-m'
      ),
      'mason-gap:network-shaping: needs 2 physical ios-phone gpu at once; the mesh has 1 with network-shaping (asked: node-m)'
    )
    assert.equal(
      neverMet(
        two.roles,
        [
          gpuShaped,
          meshDevice('G2', { features: ['gpu'], trafficShaping: true })
        ],
        'node-m'
      ),
      undefined
    )
    assert.equal(
      neverMet(two.roles, [gpuShaped], 'node-m'),
      'needs 2 physical ios-phone gpu network-shaping at once; the mesh has 1 (asked: node-m)'
    )
    // A held shapeable phone is a wait, as any held device is.
    assert.deepEqual(
      devicesFor({ roles: [shapedRole()] }, [
        plain,
        meshDevice('SHAPED1', { trafficShaping: true, lease: { id: 'l' } })
      ]),
      { wait: 'app: every physical ios-phone network-shaping is held' }
    )
    // The sweep blocks the two-role item at once, with no runner call.
    const started = []
    const rows = await runMacPass(
      itemsOf([
        scenario('a/x/shaped#two', { surfaces: deviceSurface(...two.roles) })
      ]),
      {
        start: async item => started.push(keyOf(item)),
        listDevices: async () => [
          gpuShaped,
          meshDevice('G2', { features: ['gpu'] })
        ],
        stacks: stacksOf(1),
        sleep: async () => {}
      }
    )
    assert.deepEqual(started, [])
    assert.deepEqual(
      rows.map(row => [row.status, row.reason, row.seconds]),
      [
        [
          'blocked',
          'mason-gap:network-shaping: needs 2 physical ios-phone gpu at once; the mesh has 1 with network-shaping (asked: node-m)',
          0
        ]
      ]
    )
    // A cloud phone takes neither Mason feature.
    assert.equal(cloudable(ios(['ios-phone', 'network-shaping'])), false)
    assert.equal(cloudable(ios(['android-phone', 'appearance'])), false)
  })

  it('gives an appearance role a simulator where it has slots, and blocks it mason-gap:appearance without them', () => {
    const dark = ios(['ios-phone', 'appearance'], 'allowed')
    const devices = [meshDevice('IPHONE1')]
    assert.deepEqual(
      devicesFor({ roles: [dark] }, devices, {
        simulatorSlots: 2,
        simulatorsFree: 2
      }),
      { assigned: { app: 'simulator' }, simulators: 1 }
    )
    assert.deepEqual(
      devicesFor({ roles: [dark] }, devices, { simulatorSlots: 0 }),
      {
        never:
          'mason-gap:appearance: no physical ios-phone on the mesh has appearance (asked: node-m), and no simulator slots (simulatorSlots 0)'
      }
    )
    // A phone Mason lists with appearance takes it first.
    assert.deepEqual(
      devicesFor(
        { roles: [dark] },
        [...devices, meshDevice('DARK1', { features: ['appearance'] })],
        { simulatorSlots: 0 }
      ),
      { assigned: { app: 'DARK1@node-m' }, simulators: 0 }
    )
  })

  it('blocks a Mac-browser item at once with --browser-slots 0, and opens no browser on this Mac', async () => {
    const started = []
    const rows = await runMacPass(itemsOf([scenario('a/x/web#s')]), {
      start: async item => {
        started.push(keyOf(item))
        return {
          key: keyOf(item),
          id: item.id,
          surface: item.surface,
          status: 'passed'
        }
      },
      listDevices: async () => [],
      stacks: stacksOf(1, 1),
      browserSlots: 0,
      sleep: async () => {}
    })
    assert.deepEqual(started, [])
    assert.deepEqual(
      rows.map(row => [row.key, row.status, row.reason]),
      [
        [
          'a/x/web#s@web-chromium',
          'blocked',
          'needs a Mason mesh browser, and the sweep has no browser slots (--browser-slots 0)'
        ]
      ]
    )
  })

  it('turns a runner call that throws into a harness error and frees what it held', async () => {
    const stacks = stacksOf(1, 1)
    const items = itemsOf([scenario('a/x/one#s'), scenario('a/x/two#s')])
    const rows = await runMacPass(items, {
      start: async item => {
        if (item.id === 'a/x/one#s') throw new Error('the runner broke')
        return {
          key: keyOf(item),
          id: item.id,
          surface: item.surface,
          status: 'passed'
        }
      },
      listDevices: async () => [],
      stacks,
      sleep: async () => {}
    })
    assert.deepEqual(
      rows.map(row => [row.key, row.status, row.reason]),
      [
        ['a/x/one#s@web-chromium', 'harness-error', 'the runner broke'],
        ['a/x/two#s@web-chromium', 'passed', undefined]
      ]
    )
  })

  it('runs an item a hub outage stopped mid-step again from its start, once, unless it is exclusive and the outage struck mid-scenario', async () => {
    const outage = during => ({
      code: 'DAEMON_UNAVAILABLE',
      call: 'the hub device IPHONE1@node-m run',
      during
    })
    assert.equal(HUB_OUTAGE_RETRIES, 1)
    assert.equal(outageRetry({}, { status: 'failed' }), undefined)
    assert.equal(
      outageRetry({}, { hubOutage: outage('scenario') }),
      'the hub was away (DAEMON_UNAVAILABLE) during the hub device IPHONE1@node-m run, mid-scenario'
    )
    assert.equal(
      outageRetry({}, { hubOutage: outage('scenario') }, 1),
      undefined,
      'once only'
    )
    assert.equal(
      outageRetry({ exclusive: true }, { hubOutage: outage('scenario') }),
      undefined
    )
    assert.equal(
      outageRetry({ exclusive: true }, { hubOutage: outage('setup') }),
      'the hub was away (DAEMON_UNAVAILABLE) during the hub device IPHONE1@node-m run, before the scenario began'
    )
    const items = itemsOf([
      scenario('a/x/stopped#s', { minutes: 5, surfaces: deviceSurface(ios()) }),
      scenario('a/x/whole-stack#s', { minutes: 4, exclusive: true }),
      scenario('a/x/twice#s', { minutes: 3 }),
      scenario('a/x/fine#s', { minutes: 1 })
    ])
    const starts = []
    const said = []
    const rows = await runMacPass(items, {
      start: async item => {
        const key = keyOf(item)
        starts.push(key)
        const tries = starts.filter(one => one === key).length
        const row = {
          key,
          id: item.id,
          surface: item.surface,
          placement: 'mac'
        }
        // The first stopped mid-step once; the exclusive one mid-scenario; the third both times it ran.
        if (
          (item.id === 'a/x/stopped#s' && tries === 1) ||
          item.id === 'a/x/whole-stack#s' ||
          item.id === 'a/x/twice#s'
        )
          return {
            ...row,
            status: 'harness-error',
            reason: 'the hub was away',
            hubOutage: outage('scenario')
          }
        return { ...row, status: 'passed' }
      },
      listDevices: async () => [meshDevice('IPHONE1')],
      stacks: stacksOf(1, 3),
      sleep: async () => {},
      say: line => said.push(line)
    })
    assert.deepEqual(
      starts.filter(key => key === 'a/x/stopped#s@ios-app').length,
      2
    )
    assert.deepEqual(
      starts.filter(key => key === 'a/x/whole-stack#s@web-chromium').length,
      1
    )
    assert.deepEqual(
      starts.filter(key => key === 'a/x/twice#s@web-chromium').length,
      2
    )
    const byKey = Object.fromEntries(rows.map(row => [row.key, row]))
    assert.equal(rows.length, 4, 'one row per item')
    assert.equal(byKey['a/x/stopped#s@ios-app'].status, 'passed')
    assert.equal(byKey['a/x/stopped#s@ios-app'].hubRetries, 1)
    assert.equal(
      byKey['a/x/whole-stack#s@web-chromium'].status,
      'harness-error'
    )
    assert.equal(byKey['a/x/twice#s@web-chromium'].status, 'harness-error')
    assert.equal(byKey['a/x/twice#s@web-chromium'].hubRetries, 1)
    assert.equal(byKey['a/x/fine#s@web-chromium'].status, 'passed')
    assert.deepEqual(
      said.filter(line => line.startsWith('retry ')),
      [
        'retry a/x/stopped#s@ios-app: the hub was away (DAEMON_UNAVAILABLE) during the hub device IPHONE1@node-m run, mid-scenario; it runs again from its start once the hub lists its devices',
        'retry a/x/twice#s@web-chromium: the hub was away (DAEMON_UNAVAILABLE) during the hub device IPHONE1@node-m run, mid-scenario; it runs again from its start once the hub lists its devices'
      ]
    )
  })

  describe('the device quarantine', () => {
    const UNSIGNED =
      'failed to install app: your app is not properly signed for this device'
    /** A Mac pass, one run at a time, whose runs answer what `outcome(device, n)` says for the device set aside. */
    const quarantinePass = (items, devices, outcome) => {
      const started = []
      const said = []
      const quarantine = new DeviceQuarantine({ say: line => said.push(line) })
      const run = runMacPass(items, {
        start: async (item, { assigned, quarantined }) => {
          const device = assigned.app
          started.push({ key: keyOf(item), device, quarantined })
          const row = {
            key: keyOf(item),
            id: item.id,
            surface: item.surface,
            placement: 'mac'
          }
          const status = outcome(
            device,
            started.filter(one => one.device === device).length
          )
          if (status === 'setup')
            return {
              ...row,
              status: 'harness-error',
              reason: `${UNSIGNED}\nthe rest of it`,
              setupFailed: { phase: 'installApp', role: 'app', device }
            }
          return { ...row, status }
        },
        listDevices: async () => devices,
        stacks: stacksOf(1, 1),
        quarantine,
        sleep: async () => {},
        say: line => said.push(line)
      })
      return { run, started, said, quarantine }
    }
    const phones = count =>
      itemsOf(
        Array.from({ length: count }, (_, i) =>
          scenario(`a/x/phone${i}#s`, {
            minutes: 10 - i,
            surfaces: deviceSurface(ios())
          })
        )
      )

    it('quarantines a device after two setup failures in a row, and gives its next items to another matching device', async () => {
      assert.equal(QUARANTINE_AFTER, 2)
      const sweep = quarantinePass(
        phones(4),
        [meshDevice('IPHONE1'), meshDevice('IPHONE2')],
        device => (device === 'IPHONE1@node-m' ? 'setup' : 'passed')
      )
      const rows = await sweep.run
      assert.deepEqual(
        sweep.started.map(one => one.device),
        ['IPHONE1@node-m', 'IPHONE1@node-m', 'IPHONE2@node-m', 'IPHONE2@node-m']
      )
      assert.deepEqual(
        sweep.started[2].quarantined,
        ['IPHONE1@node-m'],
        'and the runner is told, so it never leases it either'
      )
      assert.deepEqual(
        rows.map(row => row.status),
        ['harness-error', 'harness-error', 'passed', 'passed']
      )
      assert.deepEqual(
        sweep.said.filter(line => line.startsWith('quarantine ')),
        [
          `quarantine IPHONE1@node-m: 2 runs in a row failed at device setup (installApp); it gets no more items this sweep: ${UNSIGNED}`
        ]
      )
      assert.deepEqual(sweep.quarantine.entries(), [
        {
          device: 'IPHONE1@node-m',
          phase: 'installApp',
          reason: UNSIGNED,
          strikes: 2,
          key: 'a/x/phone1#s@ios-app'
        }
      ])
      const summary = summarize(phones(4), rows, {
        quarantined: sweep.quarantine.entries()
      })
      assert.deepEqual(
        summary.quarantined.map(entry => entry.device),
        ['IPHONE1@node-m']
      )
      assert.equal(
        summarize(phones(4), rows).quarantined,
        undefined,
        'a sweep that quarantined nothing says nothing'
      )
    })

    it('blocks an item whose only matching devices were quarantined, naming them and their last error, without a runner call', async () => {
      const sweep = quarantinePass(
        phones(3),
        [meshDevice('IPHONE1')],
        () => 'setup'
      )
      const rows = await sweep.run
      assert.equal(sweep.started.length, 2)
      assert.deepEqual(
        rows.map(row => [row.key, row.status]),
        [
          ['a/x/phone0#s@ios-app', 'harness-error'],
          ['a/x/phone1#s@ios-app', 'harness-error'],
          ['a/x/phone2#s@ios-app', 'blocked']
        ]
      )
      assert.equal(
        rows[2].reason,
        `the only matching devices were quarantined this sweep: IPHONE1@node-m (${UNSIGNED})`
      )
    })

    it("counts no scenario's own failure, and a pass resets the count", async () => {
      // setup, scenario failure, setup, pass, setup: never two setup failures in a row.
      const order = ['setup', 'failed', 'setup', 'passed', 'setup', 'passed']
      const sweep = quarantinePass(
        phones(6),
        [meshDevice('IPHONE1')],
        (device, n) => order[n - 1]
      )
      const rows = await sweep.run
      assert.equal(sweep.started.length, 6)
      assert.deepEqual(
        rows.map(row => row.status),
        [
          'harness-error',
          'failed',
          'harness-error',
          'passed',
          'harness-error',
          'passed'
        ]
      )
      assert.deepEqual(sweep.quarantine.entries(), [])
      assert.deepEqual(
        sweep.said.filter(line => line.startsWith('quarantine ')),
        []
      )
    })

    it('counts a setup failure only against the device it names, and nothing for a blocked run, a hub outage, or a step no device owns', () => {
      const quarantine = new DeviceQuarantine()
      const setup = (device, phase = 'attach') => ({
        key: 'k',
        status: 'harness-error',
        reason: 'WDA build failed',
        setupFailed: {
          phase,
          role: 'app',
          ...(device == null ? {} : { device })
        }
      })
      const assigned = { coach: 'A@node-m', parent: 'B@node-m' }
      quarantine.record(setup('B@node-m'), assigned)
      quarantine.record(setup(undefined, 'build'), assigned)
      quarantine.record(
        {
          key: 'k',
          status: 'blocked',
          reason: 'every physical ios-phone is held'
        },
        assigned
      )
      quarantine.record(
        {
          key: 'k',
          status: 'harness-error',
          reason: 'the hub was away',
          hubOutage: { during: 'setup' }
        },
        assigned
      )
      assert.equal(quarantine.has('B@node-m'), false)
      quarantine.record(setup('B@node-m'), assigned)
      assert.deepEqual(
        [quarantine.has('A@node-m'), quarantine.has('B@node-m')],
        [false, true]
      )
      assert.equal(quarantine.entries()[0].reason, 'WDA build failed')
      // A simulator the scheduler handed out is no device to reset.
      quarantine.record({ key: 'k', status: 'passed' }, { app: 'simulator' })
      assert.deepEqual(quarantine.ids(), ['B@node-m'])
    })

    it('leaves a role that may take a simulator its simulator when its physical match is quarantined', () => {
      const quarantine = new DeviceQuarantine()
      quarantine.record({
        key: 'k',
        status: 'harness-error',
        reason: 'x',
        setupFailed: { phase: 'lease', device: 'IPHONE1@node-m' }
      })
      quarantine.record({
        key: 'k',
        status: 'harness-error',
        reason: 'x',
        setupFailed: { phase: 'lease', device: 'IPHONE1@node-m' }
      })
      const devices = [meshDevice('IPHONE1')]
      assert.deepEqual(
        devicesFor({ roles: [ios(['ios-phone'], 'allowed')] }, devices, {
          quarantine,
          simulatorsFree: 1
        }),
        { assigned: { app: 'simulator' }, simulators: 1 }
      )
      assert.deepEqual(
        devicesFor({ roles: [ios()] }, devices, { quarantine }),
        {
          never:
            'the only matching devices were quarantined this sweep: IPHONE1@node-m (x)'
        }
      )
      assert.deepEqual(devicesFor({ roles: [ios()] }, devices, {}), {
        assigned: { app: 'IPHONE1@node-m' },
        simulators: 0
      })
    })
  })

  it('counts each status once per item, the last row of an item winning, and an item with no row as not-run', () => {
    const items = itemsOf([
      scenario('a/x/one#s'),
      scenario('a/x/two#s'),
      scenario('a/x/three#s')
    ])
    const summary = summarize(items, [
      { key: 'a/x/one#s@web-chromium', status: 'harness-error' },
      { key: 'a/x/one#s@web-chromium', status: 'passed' },
      { key: 'a/x/two#s@web-chromium', status: 'failed' }
    ])
    assert.deepEqual(summary.counts, { passed: 1, failed: 1, 'not-run': 1 })
    assert.equal(summary.total, 3)
    assert.deepEqual(
      summary.rows.map(row => row.status),
      ['passed', 'failed', 'not-run']
    )
  })
})

describe('the harness', () => {
  it("takes the caller's app ids over this machine's defaults, and refuses one that is not a string", () => {
    assert.deepEqual(
      appsOf(
        { 'teamstation-ios': 'app.a' },
        { apps: { 'teamstation-ios': 'app.b', 'teamstation-android': 'app.c' } }
      ),
      { 'teamstation-ios': 'app.a', 'teamstation-android': 'app.c' }
    )
    assert.deepEqual(appsOf(undefined, {}), {})
    assert.throws(
      () => appsOf({}, { apps: { x: 3 } }),
      /the app id for x is not a string/
    )
  })

  it('makes one runner command line per scenario, its secrets on stdin', () => {
    const [item] = itemsOf([scenario('app-shell/search/live-jev#real-ranking')])
    assert.equal(
      slugOf(item),
      'app-shell-search-live-jev-real-ranking-web-chromium'
    )
    assert.deepEqual(
      runnerArgs(item, {
        checkout: '/ts',
        apps: { 'teamstation-ios': 'app.x' },
        stackHandle: '/h.json',
        runDir: '/r/1',
        runId: 'b1',
        stage: 'paul_x'
      }),
      [
        'run',
        '/ts/e2e/tests/app-shell/search/live-jev.e2e.ts',
        '--scenario',
        'real-ranking',
        '--surface',
        'web-chromium',
        '--stack-handle',
        '/h.json',
        '--run-dir',
        '/r/1',
        '--run-id',
        'b1',
        '--stage',
        'paul_x',
        '--app',
        'teamstation-ios=app.x',
        '--secrets',
        '-'
      ]
    )
    assert.ok(
      !runnerArgs(item, {
        checkout: '/ts',
        apps: {},
        stackHandle: '/h',
        runDir: '/r',
        runId: 'x'
      }).includes('--stage')
    )
    // A sweep's --fault and --accept-goldens, as run takes them, before the secrets.
    const args = runnerArgs(item, {
      checkout: '/ts',
      apps: {},
      stackHandle: '/h',
      runDir: '/r',
      runId: 'x',
      fault: 'drop-socket',
      acceptGoldens: ['home', 'menu']
    })
    assert.deepEqual(args.slice(args.indexOf('--fault')), [
      '--fault',
      'drop-socket',
      '--accept-goldens',
      'home',
      'menu',
      '--secrets',
      '-'
    ])
    for (const flag of ['--fault', '--accept-goldens', '--build-ref'])
      assert.ok(
        !runnerArgs(item, {
          checkout: '/ts',
          apps: {},
          stackHandle: '/h',
          runDir: '/r',
          runId: 'x',
          acceptGoldens: []
        }).includes(flag)
      )
  })

  it("gives the runner's command line the sweep's ref as its build ref", () => {
    const [item] = itemsOf([
      scenario('app-shell/splash/phone-launch#frames', {
        surfaces: deviceSurface(ios())
      })
    ])
    const args = runnerArgs(item, {
      checkout: '/ts',
      apps: {},
      stackHandle: '/h',
      runDir: '/r',
      runId: 'x',
      stage: 'paul_x',
      buildRef: 'paul/x'
    })
    assert.deepEqual(
      args.slice(args.indexOf('--stage'), args.indexOf('--stage') + 4),
      ['--stage', 'paul_x', '--build-ref', 'paul/x']
    )
    const given = { checkout: '/ts', apps: {}, stackHandle: '/h', runDir: '/r' }
    assert.ok(!args.includes('--app-at-build-ref'))
    const flagged = runnerArgs(item, {
      ...given,
      runId: 'x',
      buildRef: 'beef000',
      appAtBuildRef: true
    })
    assert.deepEqual(
      flagged.slice(flagged.indexOf('--build-ref')).slice(0, 3),
      ['--build-ref', 'beef000', '--app-at-build-ref']
    )
  })

  it("calls the runner in this process with the caller's secrets and the devices set aside, and answers the item's row", async () => {
    const [item] = itemsOf([
      scenario('app-shell/splash/phone-launch#frames', {
        surfaces: deviceSurface(ios())
      })
    ])
    const calls = []
    let now = 1000
    const row = await runItem(item, {
      checkout: '/ts',
      apps: { 'teamstation-ios': 'app.x' },
      secrets: { testingSpace: 'a:b' },
      stackHandle: '/h.json',
      assigned: { app: 'IPHONE1@node-m' },
      avoid: ['IPAD1@node-m'],
      maxDevices: { 'ios-phone': 1 },
      runDir: '/r/1',
      runId: 'm1',
      stage: 'paul_x',
      config: { aiBudgetUsd: 1 },
      clock: () => (now += 30_000),
      deps: {
        // A sweep's Mac items run on the Mac running it.
        placement: 'mac',
        runOne: async (options, deps) => {
          calls.push({ options, secrets: deps.secrets, config: deps.config })
          return { code: 1, result: { status: 'failed', reason: 'tapOn: x' } }
        }
      }
    })
    assert.deepEqual(calls[0].options, {
      file: '/ts/e2e/tests/app-shell/splash/phone-launch.e2e.ts',
      checkout: '/ts',
      scenario: 'frames',
      surface: 'ios-app',
      stackHandle: '/h.json',
      apps: { 'teamstation-ios': 'app.x' },
      runDir: '/r/1',
      runId: 'm1',
      stage: 'paul_x',
      assigned: { app: 'IPHONE1@node-m' },
      avoid: ['IPAD1@node-m'],
      maxDevices: { 'ios-phone': 1 }
    })
    assert.deepEqual(calls[0].secrets, { testingSpace: 'a:b' })
    // The sweep's --fault and --accept-goldens reach the run.
    await runItem(item, {
      checkout: '/ts',
      apps: {},
      secrets: {},
      stackHandle: '/h',
      runDir: '/r/4',
      runId: 'm4',
      fault: 'drop-socket',
      acceptGoldens: ['home'],
      config: {},
      deps: {
        runOne: async options => {
          calls.push({ options })
          return { code: 0, result: { status: 'passed' } }
        }
      }
    })
    assert.deepEqual(
      [calls.at(-1).options.fault, calls.at(-1).options.acceptGoldens],
      ['drop-socket', ['home']]
    )
    assert.equal('buildRef' in calls[0].options, false)
    // The sweep's ref is the run's build ref.
    await runItem(item, {
      checkout: '/ts',
      apps: {},
      secrets: {},
      stackHandle: '/h',
      runDir: '/r/5',
      runId: 'm5',
      buildRef: 'paul/x',
      config: {},
      deps: {
        runOne: async options => {
          calls.push({ options })
          return { code: 0, result: { status: 'passed' } }
        }
      }
    })
    assert.equal(calls.at(-1).options.buildRef, 'paul/x')
    assert.equal('appAtBuildRef' in calls.at(-1).options, false)
    await runItem(item, {
      checkout: '/ts',
      apps: {},
      secrets: {},
      stackHandle: '/h',
      runDir: '/r/5b',
      runId: 'm5b',
      buildRef: 'beef000',
      appAtBuildRef: true,
      config: {},
      deps: {
        runOne: async options => {
          calls.push({ options })
          return { code: 0, result: { status: 'passed' } }
        }
      }
    })
    assert.equal(calls.at(-1).options.appAtBuildRef, true)
    // The principal a run's lease is granted under reaches the sweep's registry, which the sweep's release by label reads.
    const sweepHeld = new HeldReleases()
    await runItem(item, {
      checkout: '/ts',
      apps: {},
      secrets: {},
      stackHandle: '/h',
      runDir: '/r/6',
      runId: 'm6',
      config: {},
      deps: {
        run: { held: sweepHeld },
        runOne: async (options, runDeps) => {
          runDeps.held.notePrincipal(PRINCIPAL)
          runDeps.held.notePrincipal('key:other')
          return { code: 0, result: { status: 'passed' } }
        }
      }
    })
    assert.equal(sweepHeld.principal, PRINCIPAL)
    assert.deepEqual(row, {
      key: 'app-shell/splash/phone-launch#frames@ios-app',
      id: 'app-shell/splash/phone-launch#frames',
      surface: 'ios-app',
      status: 'failed',
      reason: 'tapOn: x',
      placement: 'mac',
      code: 1,
      seconds: 30,
      runDir: '/r/1'
    })
    const lost = await runItem(item, {
      checkout: '/ts',
      apps: {},
      secrets: {},
      stackHandle: '/h',
      runDir: '/r/2',
      runId: 'm2',
      config: {},
      deps: { runOne: async () => ({ code: 3 }), placement: 'mac' }
    })
    assert.equal(lost.status, 'harness-error')
    assert.equal(lost.placement, 'mac')
    const setupFailed = {
      phase: 'installApp',
      role: 'app',
      device: 'IPHONE1@node-m'
    }
    const unsigned = await runItem(item, {
      checkout: '/ts',
      apps: {},
      secrets: {},
      stackHandle: '/h',
      runDir: '/r/3',
      runId: 'm3',
      config: {},
      deps: {
        runOne: async () => ({
          code: 3,
          result: {
            status: 'harness-error',
            reason: 'not signed',
            runner: { setupFailed }
          }
        }),
        placement: 'mac'
      }
    })
    assert.deepEqual(unsigned.setupFailed, setupFailed)
  })
})

describe('a sweep', () => {
  let dir
  let said
  let slept
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'e2e-sweep-'))
    said = []
    slept = 0
  })
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true })
    // A sweep's readied Mason home (fakeReadyLocalDaemon sets this process's) goes with its test.
    delete process.env.MASON_DAEMON_HOME
  })

  const SECRETS = {
    digitalocean: 'do-token-value-11',
    testingSpace: 'SPACEACCESS44:space-secret-value-44',
    jev: 'jev-key-value-55',
    // Mason's DEV_SPACE, handed over: the dev Space the stacks read their fixtures from.
    devSpace: 'handed-bucket/sfo3'
  }
  const handleFile = (name, i) => {
    const file = join(dir, `handle-${name}.json`)
    writeFileSync(
      file,
      JSON.stringify({
        id: `e2e-stack-x-${i}`,
        name,
        origin: `https://${name}.stacks.example.test`,
        droplet: { id: 100 + i, name: `e2e-stack-x-${i}` },
        services: []
      }),
      { mode: 0o600 }
    )
    return file
  }
  const depsOf = ({
    scenarios,
    runDropletPass,
    runOne,
    stackUp,
    ...extra
  } = {}) => {
    const ups = []
    const downs = []
    let i = 0
    // The browser machines' Mason.
    const mason = startFakeMason()
    return {
      ups,
      downs,
      mason,
      machines: masonMachines({
        url: mason.url,
        key: mason.key,
        fetchFn: mason.fetchFn,
        sleep: async () => {},
        pollMs: 0
      }),
      env: {
        HOME: dir,
        MASON_API_KEY: 'mason-key-value-22',
        MASON_URL: 'https://mason.test'
      },
      config: {
        ...DEFAULTS,
        runsDir: join(dir, 'runs'),
        durations: join(dir, 'durations.json'),
        apps: { 'teamstation-ios': 'app.teamstation.develop' },
        browserSlots: 2,
        testTeamNames: []
      },
      secrets: SECRETS,
      print: line => said.push(line),
      // A sleep moves this test's clock on, as a second sweep's wait for a free stamp does.
      now: () => new Date(Date.parse('2026-11-26T20:00:00Z') + slept),
      sleep: async ms => {
        slept += ms
      },
      pollMs: 1,
      checkoutFor: async () => ({
        checkout: join(dir, 'ts'),
        branch: 'paul/e2eInfraSplit',
        commit: 'c0ffee0123456789c0ffee0123456789c0ffee01'
      }),
      readManifest: () => scenarios,
      api: async (method, path) => {
        if (method === 'GET' && path.startsWith('/droplets?tag_name='))
          return { droplets: [] }
        return {}
      },
      contextOf: () => ({}),
      stackUp:
        stackUp ??
        (async (ctx, options) => {
          ups.push(options)
          const n = ++i
          return handleFile(`pool-0${n}`, n)
        }),
      stackDown: async (ctx, id) => downs.push(id),
      runDropletPass: runDropletPass ?? (async () => []),
      runOne:
        runOne ??
        (async options => ({
          code: 0,
          result: { status: 'passed', runner: { placement: 'mac' } },
          options
        })),
      loadMasonClient: () => ({
        Mason: {
          connect: async () => ({
            devices: async () => [meshDevice('IPHONE1')],
            close: async () => said.push('controller closed')
          })
        }
      }),
      releaseLeasesByHolder: async () => ({ released: [], refused: [] }),
      // Mason holds no testing secret the caller did not hand over.
      fetchTestingSecrets: async () => ({}),
      // The sweep's Mason homes (its directory's), set in this process as the real one does.
      readyLocalDaemon: fakeReadyLocalDaemon(),
      ...extra
    }
  }

  /** A Mason client whose listing is `devices`, read anew each time; `onListing(n)` hears each listing's count. */
  const listingClient = (devices, onListing = () => {}) => {
    let listings = 0
    return {
      Mason: {
        connect: async () => ({
          devices: async () => {
            onListing(++listings)
            return devices.map(device => ({ ...device }))
          },
          close: async () => {}
        })
      }
    }
  }
  /** The scenario's name, as its spec file names it. */
  const rowOf = options => options.file.split('/').at(-1).replace('.e2e.ts', '')

  it("U5 prefer: the Mac pass hands the browser it claimed for a row to that row's runner as preferBrowser, with an onBrowser hook", async () => {
    const runs = []
    const deps = depsOf({
      scenarios: [scenario('a/x/one#s')],
      runOne: async options => {
        runs.push(options)
        return {
          code: 0,
          result: { status: 'passed', runner: { placement: 'mac' } }
        }
      },
      loadMasonClient: () => listingClient([meshBrowser('browser-generic-1')])
    })
    const { code } = await runSweep({ stacks: 1, browserDroplets: 0 }, deps)
    assert.equal(code, 0, said.join('\n'))
    assert.equal(runs.length, 1)
    assert.equal(runs[0].preferBrowser, 'browser-generic-1@node-m')
    assert.equal(typeof runs[0].onBrowser, 'function')
  })

  it('U6b claim: a row that leased another browser than it claimed frees the claimed one at once, and a third row waits rather than start on the leased one', async () => {
    const A = 'browser-generic-a@node-m'
    const B = 'browser-generic-b@node-m'
    // B is another holder's at first, so the first row is the only one that can start, on A.
    const devices = [
      meshBrowser('browser-generic-a'),
      meshBrowser('browser-generic-b', { lease: { id: 'another-lane' } })
    ]
    const events = []
    let openGate
    const gate = new Promise(resolve => (openGate = resolve))
    // The listing when the second row started: five listings later, with the third row still waiting, the first two end.
    let atTwo
    const deps = depsOf({
      scenarios: [
        scenario('a/x/one#s', { minutes: 5 }),
        scenario('a/x/two#s', { minutes: 4 }),
        scenario('a/x/three#s', { minutes: 3 })
      ],
      runOne: async options => {
        const row = rowOf(options)
        events.push(`${row} prefers ${options.preferBrowser}`)
        if (row === 'one') {
          // B frees up and this row's first lease takes it, before any listing shows that lease.
          delete devices[1].lease
          devices[1].available = true
          options.onBrowser(B)
          await gate
        }
        if (row === 'two') {
          atTwo = 0
          await gate
        }
        events.push(`${row} ends`)
        return {
          code: 0,
          result: { status: 'passed', runner: { placement: 'mac' } }
        }
      },
      loadMasonClient: () =>
        listingClient(devices, () => {
          if (atTwo == null) return
          if (++atTwo >= 5) openGate()
        })
    })
    const { code } = await runSweep(
      { stacks: 1, browserDroplets: 0, browserSlots: 4 },
      deps
    )
    assert.equal(code, 0, said.join('\n'))
    // The claim moved from A to B: the second row started on A while the first still ran.
    assert.deepEqual(events.slice(0, 2), [
      `one prefers ${A}`,
      `two prefers ${A}`
    ])
    // The third row did not start on B while the first row held its claim: only once a row ended.
    const third = events.findIndex(event => event.startsWith('three prefers'))
    assert.ok(third > events.indexOf('one ends'), events.join('\n'))
    assert.ok(atTwo >= 5, `listings while the third row waited: ${atTwo}`)
  })

  it("U6c claim: each row's run hears the browsers the other rows claimed, and a row's onBrowser after it ended moves no claim", async () => {
    const A = 'browser-generic-a@node-m'
    const B = 'browser-generic-b@node-m'
    const hooks = {}
    const views = {}
    let openGate
    const gate = new Promise(resolve => (openGate = resolve))
    const deps = depsOf({
      scenarios: [
        scenario('a/x/one#s', { minutes: 5 }),
        scenario('a/x/two#s', { minutes: 4 }),
        scenario('a/x/three#s', { minutes: 3 })
      ],
      runOne: async options => {
        const row = rowOf(options)
        hooks[row] = options
        if (row === 'two') await gate
        if (row === 'three') {
          // The first row ended: its late report (a run abandoned past its ceiling) moves nothing.
          hooks.one.onBrowser(B)
          views.three = hooks.three.claimedElsewhere()
          views.two = hooks.two.claimedElsewhere()
          openGate()
        }
        return {
          code: 0,
          result: { status: 'passed', runner: { placement: 'mac' } }
        }
      },
      loadMasonClient: () =>
        listingClient([
          meshBrowser('browser-generic-a'),
          meshBrowser('browser-generic-b')
        ])
    })
    const { code } = await runSweep(
      { stacks: 1, browserDroplets: 0, browserSlots: 4 },
      deps
    )
    assert.equal(code, 0, said.join('\n'))
    assert.equal(hooks.one.preferBrowser, A)
    assert.equal(hooks.two.preferBrowser, B)
    assert.equal(hooks.three.preferBrowser, A)
    assert.deepEqual(views, { three: [B], two: [A] })
  })

  it("hands --fault and --accept-goldens to every run, the Mac's and the browser droplets', and refuses accepting into a shared stage before anything is up", async () => {
    const macRuns = []
    const dropletPasses = []
    const deps = depsOf({
      scenarios: [
        scenario('a/x/one#s', { surfaces: deviceSurface(ios()) }),
        scenario('a/x/two#s')
      ],
      runOne: async options => {
        macRuns.push(options)
        return {
          code: 0,
          result: { status: 'passed', runner: { placement: 'mac' } }
        }
      },
      runDropletPass: async (shares, options) => {
        dropletPasses.push(options)
        return []
      }
    })
    const { code } = await runSweep(
      {
        stacks: 1,
        browserDroplets: 1,
        benchIp: '203.0.113.9',
        fault: 'drop-socket',
        acceptGoldens: ['home']
      },
      deps
    )
    assert.equal(code, 1)
    assert.deepEqual(
      macRuns.map(options => [options.fault, options.acceptGoldens]),
      [['drop-socket', ['home']]]
    )
    // Every Mac run of the sweep shares the sweep's Mason homes, under its own directory (never ~/.mason), as it shares its process.
    const [sweepDir] = readdirSync(join(dir, 'runs')).filter(name =>
      name.startsWith('e2e-sweep-')
    )
    assert.deepEqual(
      macRuns.map(options => options.masonScratch),
      [join(dir, 'runs', sweepDir)]
    )
    assert.ok(
      deps.readyLocalDaemon.calls.every(
        call => call.scratch === join(dir, 'runs', sweepDir)
      )
    )
    const [pass] = dropletPasses
    assert.deepEqual(
      [pass.fault, pass.acceptGoldens, pass.faultLedger, pass.checkout],
      ['drop-socket', ['home'], deps.config.ledger, join(dir, 'ts')]
    )
    assert.ok(
      said.some(line =>
        line.endsWith('--fault drop-socket --accept-goldens home')
      )
    )
    const shared = depsOf({ scenarios: [scenario('a/x/one#s')] })
    const refused = await runSweep(
      {
        stacks: 1,
        browserDroplets: 0,
        stage: 'develop',
        acceptGoldens: ['home']
      },
      shared
    )
    assert.equal(refused.code, 2)
    assert.ok(
      said.includes(
        "blocked: --accept-goldens writes the run's own stage only, never develop"
      )
    )
    assert.deepEqual(shared.ups, [])
  })

  it("hands every run, the Mac's and the browser droplets', the sweep's build ref: --build-ref, else the checkout's branch, else a detached checkout's commit", async () => {
    const COMMIT = 'c0ffee0123456789c0ffee0123456789c0ffee01'
    const refsOf = async (options, branch) => {
      const macRuns = []
      const dropletPasses = []
      const deps = depsOf({
        scenarios: [
          scenario('a/x/one#s', { surfaces: deviceSurface(ios()) }),
          scenario('a/x/two#s')
        ],
        runOne: async run => {
          macRuns.push(run)
          return {
            code: 0,
            result: { status: 'passed', runner: { placement: 'mac' } }
          }
        },
        runDropletPass: async (shares, pass) => {
          dropletPasses.push(pass)
          return []
        }
      })
      deps.checkoutFor = async () => ({
        checkout: join(dir, 'ts'),
        branch,
        commit: COMMIT
      })
      await runSweep(
        { ...options, stacks: 1, browserDroplets: 1, benchIp: '203.0.113.9' },
        deps
      )
      return [
        macRuns.map(run => run.buildRef),
        dropletPasses.map(pass => pass.buildRef),
        deps.ups.map(up => up.ref),
        ...(options.appAtBuildRef === true
          ? [[...macRuns, ...dropletPasses].map(run => run.appAtBuildRef)]
          : [])
      ]
    }
    assert.deepEqual(
      await refsOf({ buildRef: COMMIT, appAtBuildRef: true }, 'paul/x'),
      [[COMMIT], [COMMIT], [COMMIT], [true, true]]
    )
    assert.deepEqual(await refsOf({ buildRef: 'paul/b' }, 'paul/x'), [
      ['paul/b'],
      ['paul/b'],
      [COMMIT]
    ])
    assert.deepEqual(await refsOf({}, 'paul/fromCheckout'), [
      ['paul/fromCheckout'],
      ['paul/fromCheckout'],
      [COMMIT]
    ])
    assert.deepEqual(await refsOf({}, 'HEAD'), [[COMMIT], [COMMIT], [COMMIT]])
  })

  describe('the builds its Mac items install', () => {
    const COMMIT = 'c0ffee0123456789c0ffee0123456789c0ffee01'
    const BUILT = {
      id: 60,
      app: 'app.teamstation.develop',
      platform: 'ios',
      version: '1.2',
      buildNumber: '7',
      download: '/api/v2/builds/60/download'
    }
    /** Two iPhone items installing the iOS app, at a commit Mason has no build of; `order` the Mason calls and the runs, as they happen. */
    const sweepOf = ({
      branch = 'paul/x',
      items = ['a/x/one#s', 'a/x/two#s'],
      options = {},
      builds = [],
      runs = { listStatus: 403, publishes: [BUILT] }
    } = {}) => {
      const order = []
      const mason = fakeMason(builds, { runs })
      const macRuns = []
      const deps = depsOf({
        scenarios: items.map(id => ({
          ...scenario(id, { surfaces: deviceSurface(ios()) }),
          apps: ['teamstation-ios']
        })),
        runOne: async (run, runDeps) => {
          order.push(`run ${run.runId}`)
          macRuns.push({
            run,
            appBuild: runDeps.appBuild,
            builds: runDeps.builds,
            requested: runDeps.requestedBuilds
          })
          return {
            code: 0,
            result: { status: 'passed', runner: { placement: 'mac' } }
          }
        },
        fetchFn: async (url, init = {}) => {
          order.push(`${init.method ?? 'GET'} ${new URL(url).pathname}`)
          return await mason.fetchFn(url, init)
        }
      })
      deps.env = { ...deps.env, MASON_BUILD_API_KEY: 'build-key-value-77' }
      deps.checkoutFor = async () => ({
        checkout: join(dir, 'ts'),
        branch,
        commit: COMMIT
      })
      return {
        run: async () =>
          await runSweep(
            {
              ...options,
              stacks: 1,
              browserDroplets: 0,
              benchIp: '203.0.113.9'
            },
            deps
          ),
        order,
        mason,
        macRuns,
        deps
      }
    }

    it('asks Mason for no build when the sweep is refused for its dev Space, Mason having no DEV_SPACE', async () => {
      const sweep = sweepOf()
      const deps = sweep.deps
      const { devSpace, ...withoutDevSpace } = deps.secrets
      assert.equal(devSpace, 'handed-bucket/sfo3')
      deps.secrets = withoutDevSpace
      deps.fetchTestingSecrets = async () => {
        throw new Blocked(
          "secret devSpace is not among Mason's teamstation-e2e secrets (DEV_SPACE)"
        )
      }
      const { code } = await sweep.run()
      assert.equal(code, 2, said.join('\n'))
      assert.ok(
        said.some(line => line.includes('DEV_SPACE')),
        said.join('\n')
      )
      // No build or run was looked up or requested, and no stack came up.
      assert.deepEqual(sweep.mason.calls, [])
      assert.deepEqual(deps.ups, [])
    })

    it('obtains each build once for the whole sweep, before its first Mac run, requesting one run on the branch, and hands it to every run', async () => {
      const sweep = sweepOf()
      const { code } = await sweep.run()
      assert.equal(code, 0, said.join('\n'))
      const posts = sweep.mason.calls.filter(call => call.method === 'POST')
      assert.equal(posts.length, 1)
      assert.equal(posts[0].body.branch, 'paul/x')
      assert.equal(
        sweep.mason.calls.filter(
          call => call.authorization !== 'Bearer build-key-value-77'
        ).length,
        0
      )
      const firstRun = sweep.order.findIndex(call => call.startsWith('run '))
      assert.ok(
        firstRun > sweep.order.findLastIndex(call => call.includes('/api/v2/')),
        sweep.order.join('\n')
      )
      assert.equal(sweep.macRuns.length, 2)
      const slot = `${COMMIT}|app.teamstation.develop|ios`
      for (const { builds, requested } of sweep.macRuns) {
        assert.equal((await builds.get(slot)).id, 60)
        assert.equal(requested, sweep.macRuns[0].requested)
      }
      assert.ok(
        said.includes(
          `builds: app.teamstation.develop (ios) at c0ffee0, looked up on paul/x, obtained once before the Mac pass`
        ),
        said.join('\n')
      )
      assert.ok(said.includes(`build ${slot}: Mason build 60`), said.join('\n'))
    })

    it('requests on --build-ref for a ref that is a commit, and without one hands its runs the Blocked naming --build-ref, requesting nothing', async () => {
      const named = sweepOf({
        branch: COMMIT,
        options: { ref: COMMIT, buildRef: 'paul/b' }
      })
      assert.equal((await named.run()).code, 0, said.join('\n'))
      assert.equal(
        named.mason.calls.find(call => call.method === 'POST').body.branch,
        'paul/b'
      )
      assert.deepEqual(
        named.macRuns.map(({ run }) => run.buildRef),
        ['paul/b', 'paul/b']
      )

      const detached = sweepOf({
        branch: 'HEAD',
        options: { checkout: join(dir, 'ts') }
      })
      // git knows the commit, and no branch on origin holds it.
      detached.deps.exec = async () => ({ code: 0, stdout: '', stderr: '' })
      await detached.run()
      assert.deepEqual(
        detached.mason.calls.filter(call => call.method === 'POST'),
        []
      )
      const slot = `${COMMIT}|app.teamstation.develop|ios`
      await assert.rejects(
        detached.macRuns[0].builds.get(slot),
        error =>
          error.name === 'Blocked' &&
          error.message.includes('--build-ref <branch>')
      )
      assert.ok(
        said.some(
          line =>
            line.startsWith(`build ${slot}: Mason has no build`) &&
            line.endsWith('; the runs that install it block on it')
        ),
        said.join('\n')
      )
    })

    it('resolves a shortened --build-ref once for the whole sweep, requests it under its branch, and hands every Mac run the answer and the commit in full', async () => {
      const gitCalls = []
      const sweep = sweepOf({
        items: ['a/x/one#s', 'a/x/two#s', 'a/x/three#s'],
        options: { buildRef: COMMIT.slice(0, 10) }
      })
      sweep.deps.exec = async (file, args) => {
        gitCalls.push(args.find(arg => /^(ls-remote|for-each-ref)$/.test(arg)))
        return {
          code: 0,
          stdout: args.includes('ls-remote')
            ? `${COMMIT}\trefs/heads/paul/x\n`
            : `refs/remotes/origin/paul/x\t${COMMIT}\t\n`,
          stderr: ''
        }
      }
      assert.equal((await sweep.run()).code, 0, said.join('\n'))
      assert.deepEqual(gitCalls, ['ls-remote', 'for-each-ref'])
      assert.deepEqual(
        sweep.mason.calls
          .filter(call => call.method === 'POST')
          .map(call => [call.body.branch, call.body.commit]),
        [['paul/x', COMMIT]]
      )
      assert.deepEqual(
        sweep.macRuns.map(({ run, appBuild }) => [run.buildRef, appBuild]),
        Array(3).fill([
          COMMIT,
          { commit: COMMIT, branches: ['paul/x'], refs: [COMMIT, 'paul/x'] }
        ])
      )
    })

    describe("an app of another commit than HEAD's", () => {
      const AT = 'd00d000123456789d00d000123456789d00d0001'
      /** `sweep` with git listing develop at AT, which a shortened one names; the git commands asked. */
      const gitAt = sweep => {
        const asked = []
        sweep.deps.exec = async (file, args) => {
          asked.push(args[2])
          return {
            code: 0,
            stdout: {
              'ls-remote': `${AT}\trefs/heads/develop\n`,
              'for-each-ref': `refs/remotes/origin/develop\t${AT}\t\n`,
              'rev-parse': `${AT}\n`
            }[args[2]],
            stderr: ''
          }
        }
        return asked
      }

      it('refuses it, full or short, before a build is asked for or a stack is up, and lets a sweep that installs no app name it', async () => {
        for (const buildRef of [AT, AT.slice(0, 10)]) {
          const sweep = sweepOf({ options: { buildRef } })
          gitAt(sweep)
          said.length = 0
          assert.equal((await sweep.run()).code, 2)
          assert.ok(
            said.some(
              line =>
                line.startsWith(
                  `blocked: --build-ref ${buildRef} is at commit d00d000 and the server runs c0ffee0: `
                ) && line.endsWith('add --app-at-build-ref')
            ),
            said.join('\n')
          )
          assert.deepEqual(sweep.order, [])
          assert.deepEqual(sweep.deps.ups, [])
        }
        const refs = []
        const browserOnly = depsOf({
          scenarios: [scenario('a/x/two#s')],
          runOne: async run => {
            refs.push(run.buildRef)
            return {
              code: 0,
              result: { status: 'passed', runner: { placement: 'mac' } }
            }
          }
        })
        await runSweep(
          {
            buildRef: AT,
            stacks: 1,
            browserDroplets: 0,
            benchIp: '203.0.113.9'
          },
          browserOnly
        )
        assert.deepEqual(refs, [AT], said.join('\n'))
      })

      it('refuses --accept-goldens and --fault with it before a build is asked for or a stack is up', async () => {
        for (const [given, why] of [
          [
            { acceptGoldens: ['home'] },
            '--accept-goldens pins the screens of the app run'
          ],
          [
            { fault: 'drop-socket' },
            '--fault records whether the app run catches it'
          ]
        ]) {
          const sweep = sweepOf({
            options: {
              buildRef: AT,
              appAtBuildRef: true,
              ...given
            }
          })
          gitAt(sweep)
          said.length = 0
          assert.equal((await sweep.run()).code, 2)
          assert.ok(
            said.some(line =>
              line.startsWith(
                `blocked: ${why}, and --app-at-build-ref runs the app of d00d000 where the server runs c0ffee0`
              )
            ),
            said.join('\n')
          )
          assert.deepEqual([sweep.order, sweep.deps.ups], [[], []])
        }
      })

      it("with --app-at-build-ref obtains exactly that commit's build once, passing over HEAD's, and hands it to every Mac run", async () => {
        const sweep = sweepOf({
          items: ['a/x/one#s', 'a/x/two#s', 'a/x/three#s'],
          builds: [{ ...BUILT, id: 59, commit: COMMIT, branch: 'develop' }],
          options: { buildRef: AT.slice(0, 10), appAtBuildRef: true }
        })
        const asked = gitAt(sweep)
        assert.equal((await sweep.run()).code, 0, said.join('\n'))
        assert.deepEqual(asked, ['ls-remote', 'rev-parse', 'for-each-ref'])
        assert.deepEqual(
          sweep.mason.calls
            .filter(call => call.method === 'POST')
            .map(call => [call.body.branch, call.body.commit]),
          [['develop', AT]]
        )
        assert.equal(sweep.macRuns.length, 3)
        for (const { run, appBuild, builds } of sweep.macRuns) {
          assert.deepEqual([run.buildRef, run.appAtBuildRef], [AT, true])
          assert.deepEqual(appBuild, {
            commit: AT,
            branches: ['develop'],
            refs: [AT, 'develop']
          })
          // The slot a run looks in is the app's commit's.
          assert.deepEqual(
            [...builds.keys()],
            [`${AT}|app.teamstation.develop|ios`]
          )
          assert.equal((await [...builds.values()][0]).id, 60)
        }
        assert.deepEqual(
          sweep.deps.ups.map(up => up.ref),
          [COMMIT]
        )
        assert.ok(
          said.some(line =>
            line.includes(' --build-ref d00d000123 --app-at-build-ref')
          )
        )
      })
    })

    it('hands every Mac run one variant-run map, so two runs needing the same variant at the commit follow one request', async () => {
      const mason = fakeMason([], {
        runs: { publishes: [{ ...BUILT, id: 62 }] }
      })
      const maps = []
      const deps = depsOf({
        scenarios: ['a/x/one#s', 'a/x/two#s'].map(id => ({
          ...scenario(id, { surfaces: deviceSurface(ios()) }),
          apps: ['teamstation-bench-ios']
        })),
        runOne: async (run, runDeps) => {
          maps.push(runDeps.variantRuns)
          return {
            code: 0,
            result: { status: 'passed', runner: { placement: 'mac' } }
          }
        }
      })
      deps.checkoutFor = async () => ({
        checkout: join(dir, 'ts'),
        branch: 'paul/x',
        commit: COMMIT
      })
      assert.equal(
        (
          await runSweep(
            {
              stacks: 1,
              browserDroplets: 0,
              benchIp: '203.0.113.9'
            },
            deps
          )
        ).code,
        0,
        said.join('\n')
      )
      assert.equal(maps.length, 2)
      assert.ok(maps[0] instanceof Map)
      assert.equal(maps[1], maps[0])
      // Both runs asking at once, as two items of a sweep do, send one request.
      const request = variantRequest('teamstation-bench-ios', {
        commit: COMMIT,
        branches: ['paul/x']
      })
      const options = requested => ({
        origin: 'https://m',
        key: 'k',
        keySource: 'MASON_BUILD_API_KEY',
        fetchFn: mason.fetchFn,
        sleep: async () => {},
        pollMs: 0,
        requested
      })
      const [one, two] = await Promise.all(
        maps.map(map => variantRun(request, options(map)))
      )
      assert.equal(one.id, two.id)
      assert.equal(mason.calls.filter(call => call.method === 'POST').length, 1)
    })

    it('starts each variant run its Mac items need, and follows it to its end, before the first of them runs', async () => {
      const order = []
      const mason = fakeMason([], {
        runs: { publishes: [{ ...BUILT, id: 62 }] }
      })
      const maps = []
      const deps = depsOf({
        scenarios: ['a/x/one#s', 'a/x/two#s'].map(id => ({
          ...scenario(id, { surfaces: deviceSurface(ios()) }),
          apps: ['teamstation-bench-ios']
        })),
        runOne: async (run, runDeps) => {
          order.push(`run ${run.runId}`)
          maps.push(runDeps.variantRuns)
          return {
            code: 0,
            result: { status: 'passed', runner: { placement: 'mac' } }
          }
        },
        fetchFn: async (url, init = {}) => {
          order.push(`${init.method ?? 'GET'} ${new URL(url).pathname}`)
          return await mason.fetchFn(url, init)
        }
      })
      deps.env = { ...deps.env, MASON_BUILD_API_KEY: 'build-key-value-77' }
      deps.checkoutFor = async () => ({
        checkout: join(dir, 'ts'),
        branch: 'paul/x',
        commit: COMMIT
      })
      assert.equal(
        (
          await runSweep(
            {
              stacks: 1,
              browserDroplets: 0,
              benchIp: '203.0.113.9'
            },
            deps
          )
        ).code,
        0,
        said.join('\n')
      )
      const posts = mason.calls.filter(call => call.method === 'POST')
      assert.equal(posts.length, 1)
      assert.equal(posts[0].body.params.chatBench, 'true')
      // Requested, and followed to its end, before any item ran.
      const firstRun = order.findIndex(call => call.startsWith('run '))
      assert.ok(
        firstRun > order.findIndex(call => call === 'POST /api/v2/runs'),
        order.join('\n')
      )
      assert.ok(
        firstRun > order.findLastIndex(call => call.includes('/api/v2/')),
        order.join('\n')
      )
      // Each run finds it in the map it follows its variant runs in: none asks again.
      assert.equal(maps.length, 2)
      assert.equal(maps[1], maps[0])
      // The run, and its iOS build's wait.
      assert.equal(maps[0].size, 2)
      const request = variantRequest('teamstation-bench-ios', {
        commit: COMMIT,
        branches: ['paul/x']
      })
      await variantRun(request, {
        origin: 'https://m',
        key: 'k',
        keySource: 'MASON_BUILD_API_KEY',
        fetchFn: mason.fetchFn,
        sleep: async () => {},
        pollMs: 0,
        requested: maps[0]
      })
      assert.equal(mason.calls.filter(call => call.method === 'POST').length, 1)
      assert.ok(
        said.includes(
          'variant teamstation-bench-ios: its Mason run started before the Mac pass'
        ),
        said.join('\n')
      )
      assert.ok(
        said.some(line =>
          /^variant teamstation-bench-ios: (succeeded|unstable)$/.test(line)
        ),
        said.join('\n')
      )
    })

    it("ends the Mac pass's wait for a variant once its platform's build is listed, with the run still waiting on its Android stage", async () => {
      const order = []
      const run = {
        id: 'run-1',
        number: 401,
        project: 'teamstation',
        workflow: 'build',
        branch: 'paul/x',
        status: 'running',
        commit_sha: COMMIT,
        stages: [
          { name: 'build/ios/archive', status: 'succeeded' },
          { name: 'build/android/compile', status: 'queued' }
        ]
      }
      let listed = false
      const json = body =>
        new Response(JSON.stringify(body), {
          status: 200,
          headers: { 'content-type': 'application/json' }
        })
      // A run that never ends: its iOS build is listed from the second listing on.
      const fetchFn = async (url, init = {}) => {
        const { pathname } = new URL(url)
        order.push(`${init.method ?? 'GET'} ${pathname}`)
        if (pathname === '/api/v2/runs') return json(run)
        if (pathname.startsWith('/api/v2/runs/')) return json(run)
        const rows = listed ? [{ ...BUILT, id: 63, run: 'run-1' }] : []
        listed = true
        return json(rows)
      }
      const deps = depsOf({
        scenarios: [
          {
            ...scenario('a/x/one#s', { surfaces: deviceSurface(ios()) }),
            apps: ['teamstation-bench-ios']
          }
        ],
        runOne: async options => {
          order.push(`run ${options.runId}`)
          return {
            code: 0,
            result: { status: 'passed', runner: { placement: 'mac' } }
          }
        },
        fetchFn
      })
      deps.env = { ...deps.env, MASON_BUILD_API_KEY: 'build-key-value-77' }
      deps.checkoutFor = async () => ({
        checkout: join(dir, 'ts'),
        branch: 'paul/x',
        commit: COMMIT
      })
      assert.equal(
        (
          await runSweep(
            {
              stacks: 1,
              browserDroplets: 0,
              benchIp: '203.0.113.9'
            },
            deps
          )
        ).code,
        0,
        said.join('\n')
      )
      const firstRun = order.findIndex(call => call.startsWith('run '))
      assert.ok(
        firstRun > order.findLastIndex(call => call === 'GET /api/v2/builds'),
        order.join('\n')
      )
      assert.equal(
        order.filter(call => call === 'GET /api/v2/runs/run-1').length,
        1,
        order.join('\n')
      )
      assert.equal(run.status, 'running')
      assert.ok(
        said.includes(
          "variant teamstation-bench-ios: running, its ios build published; its other platform's stages are not waited for"
        ),
        said.join('\n')
      )
    })

    it("follows one run for a variant's -android and -ios kinds, each platform's wait ending on its own build and its line naming that platform", async () => {
      const run = {
        id: 'run-1',
        number: 401,
        project: 'teamstation',
        workflow: 'build',
        branch: 'paul/x',
        status: 'running',
        commit_sha: COMMIT,
        stages: [
          { name: 'build/ios/archive', status: 'succeeded' },
          { name: 'build/android/compile', status: 'running' }
        ]
      }
      let reads = 0
      const posts = []
      const json = body =>
        new Response(JSON.stringify(body), {
          status: 200,
          headers: { 'content-type': 'application/json' }
        })
      // A run that never ends: its iOS build is listed at once, its Android build only once the run has been read twice.
      const fetchFn = async (url, init = {}) => {
        const parsed = new URL(url)
        if (parsed.pathname === '/api/v2/runs')
          return (posts.push(init.method), json(run))
        if (parsed.pathname.startsWith('/api/v2/runs/'))
          return ((reads += 1), json(run))
        const platform = parsed.searchParams.get('platform')
        return json(
          platform === 'ios' || reads >= 2
            ? [
                {
                  ...BUILT,
                  id: platform === 'ios' ? 63 : 64,
                  platform,
                  run: 'run-1'
                }
              ]
            : []
        )
      }
      const androidSurface = {
        'android-app': { devices: [ios(['android-phone'])] }
      }
      const deps = depsOf({
        scenarios: [
          {
            ...scenario('a/x/android#s', { surfaces: androidSurface }),
            apps: ['teamstation-bench-android']
          },
          {
            ...scenario('a/x/ios#s', { surfaces: deviceSurface(ios()) }),
            apps: ['teamstation-bench-ios']
          }
        ],
        runOne: async () => ({
          code: 0,
          result: { status: 'passed', runner: { placement: 'mac' } }
        }),
        fetchFn
      })
      deps.env = { ...deps.env, MASON_BUILD_API_KEY: 'build-key-value-77' }
      deps.checkoutFor = async () => ({
        checkout: join(dir, 'ts'),
        branch: 'paul/x',
        commit: COMMIT
      })
      await runSweep(
        {
          stacks: 1,
          browserDroplets: 0,
          benchIp: '203.0.113.9'
        },
        deps
      )
      assert.deepEqual(posts, ['POST'])
      assert.ok(
        said.includes(
          "variant teamstation-bench-ios: running, its ios build published; its other platform's stages are not waited for"
        ),
        said.join('\n')
      )
      assert.ok(
        said.includes(
          "variant teamstation-bench-android: running, its android build published; its other platform's stages are not waited for"
        ),
        said.join('\n')
      )
    })

    it('obtains nothing up front without the build key, leaving each run to block on its own', async () => {
      let handed
      const deps = depsOf({
        scenarios: [
          {
            ...scenario('a/x/one#s', { surfaces: deviceSurface(ios()) }),
            apps: ['teamstation-ios']
          }
        ],
        runOne: async (options, runDeps) => {
          handed = runDeps.builds.size
          return {
            code: 0,
            result: { status: 'passed', runner: { placement: 'mac' } }
          }
        }
      })
      await runSweep(
        {
          stacks: 1,
          browserDroplets: 0,
          benchIp: '203.0.113.9'
        },
        deps
      )
      assert.equal(handed, 0)
      assert.ok(!said.some(line => line.startsWith('builds: ')))
    })
  })

  it("logs its excluded devices once at its start, the settings' with --exclude-devices added, and hands them to every Mac run", async () => {
    const macRuns = []
    const deps = depsOf({
      scenarios: [
        scenario('a/x/one#s', { minutes: 2, surfaces: deviceSurface(ios()) }),
        scenario('a/x/two#s', { minutes: 1, surfaces: deviceSurface(ios()) })
      ],
      runOne: async options => {
        macRuns.push(options)
        return {
          code: 0,
          result: { status: 'passed', runner: { placement: 'mac' } }
        }
      },
      loadMasonClient: () => ({
        Mason: {
          connect: async () => ({
            devices: async () => [
              meshDevice('IPHONE1', { hub: 'node-k' }),
              meshDevice('IPHONE2')
            ],
            close: async () => {}
          })
        }
      })
    })
    deps.config = { ...deps.config, excludeDevices: ['IPHONE1@node-k'] }
    const { code } = await runSweep(
      {
        stacks: 1,
        browserDroplets: 0,
        excludeDevices: ['PIXEL1@node-k']
      },
      deps
    )
    assert.equal(code, 0)
    assert.deepEqual(
      said.filter(line => line.startsWith('excluded devices')),
      ['excluded devices (never leased): IPHONE1@node-k, PIXEL1@node-k']
    )
    assert.ok(
      said.some(line => line.endsWith('--exclude-devices PIXEL1@node-k'))
    )
    assert.deepEqual(
      macRuns.map(options => [options.assigned, options.excludeDevices]),
      [
        [{ app: 'IPHONE2@node-m' }, ['IPHONE1@node-k', 'PIXEL1@node-k']],
        [{ app: 'IPHONE2@node-m' }, ['IPHONE1@node-k', 'PIXEL1@node-k']]
      ]
    )
    // Each run's leases name the sweep's label (its branch's here), as well as the run.
    assert.deepEqual(
      macRuns.map(options => options.label),
      [
        labelFromBranch('paul/e2eInfraSplit'),
        labelFromBranch('paul/e2eInfraSplit')
      ]
    )
    assert.ok(labelFromBranch('paul/e2eInfraSplit') !== '')
  })

  it('quarantines a device whose setup fails twice in a row for the rest of the sweep, hands its later runs it as excluded, and records it in the summary', async () => {
    const macRuns = []
    const deps = depsOf({
      scenarios: [1, 2, 3].map(i =>
        scenario(`a/x/p${i}#s`, {
          minutes: 10 - i,
          surfaces: deviceSurface(ios())
        })
      ),
      runOne: async options => {
        macRuns.push(options)
        if (options.assigned.app === 'IPHONE1@node-m')
          return {
            code: 3,
            result: {
              status: 'harness-error',
              reason: 'WDA build failed',
              runner: {
                placement: 'mac',
                setupFailed: {
                  phase: 'attach',
                  role: 'app',
                  device: 'IPHONE1@node-m'
                }
              }
            }
          }
        return {
          code: 0,
          result: { status: 'passed', runner: { placement: 'mac' } }
        }
      },
      loadMasonClient: () => ({
        Mason: {
          connect: async () => ({
            devices: async () => [
              meshDevice('IPHONE1'),
              meshDevice('IPHONE2', {
                lease: macRuns.length < 2 ? { id: 'someone' } : undefined
              })
            ],
            close: async () => {}
          })
        }
      })
    })
    const { summary, dir } = await runSweep(
      { stacks: 1, browserDroplets: 0 },
      deps
    )
    assert.deepEqual(
      macRuns.map(options => [options.assigned.app, options.excludeDevices]),
      [
        ['IPHONE1@node-m', undefined],
        ['IPHONE1@node-m', undefined],
        ['IPHONE2@node-m', ['IPHONE1@node-m']]
      ]
    )
    assert.deepEqual(summary.quarantined, [
      {
        device: 'IPHONE1@node-m',
        phase: 'attach',
        reason: 'WDA build failed',
        strikes: 2,
        key: 'a/x/p2#s@ios-app'
      }
    ])
    assert.deepEqual(
      JSON.parse(readFileSync(join(dir, 'summary.json'), 'utf8')).quarantined,
      summary.quarantined
    )
    assert.equal(
      said.filter(line =>
        line.startsWith(
          'quarantine IPHONE1@node-m: 2 runs in a row failed at device setup (attach)'
        )
      ).length,
      1
    )
    assert.ok(
      said.includes('  quarantined\tIPHONE1@node-m\tattach\tWDA build failed')
    )
  })

  it('brings K stacks of the ref up, runs the droplet pass and the Mac pass on them, merges one summary, and takes every stack down', async () => {
    const scenarios = [
      scenario('app-shell/search/live-jev#real-ranking', {
        minutes: 3,
        exclusive: true,
        secrets: ['jev']
      }),
      scenario('account/sign-in/password#baseline-account', { minutes: 2 }),
      scenario('assistant/chat/split-view#video-keeps-playing', {
        surfaces: {
          'web-chromium': {
            devices: [],
            browser: { role: 'browser', needs: ['video', 'gpu'] }
          }
        }
      }),
      scenario('app-shell/splash/phone-launch#frames', {
        surfaces: deviceSurface(ios())
      })
    ]
    const dropletCalls = []
    const macRuns = []
    const deps = depsOf({
      scenarios,
      runDropletPass: async (shares, options) => {
        const { stacks, handles } = await options.ready
        dropletCalls.push({
          shares: shares.map(share => share.map(keyOf)),
          options,
          handles
        })
        const slot = await stacks.take(shares[0][0])
        slot.release()
        const rows = shares.flat().map(item => ({
          key: keyOf(item),
          id: item.id,
          surface: item.surface,
          status: 'passed',
          placement: 'droplet',
          seconds: 90
        }))
        rows.forEach(options.onResult)
        return rows
      },
      runOne: async (options, runDeps) => {
        macRuns.push({ ...options, held: runDeps.held })
        return {
          code: 1,
          result: {
            status: options.surface === 'ios-app' ? 'failed' : 'passed',
            runner: { placement: 'mac' }
          }
        }
      }
    })
    const slept = []
    deps.sleep = async ms => slept.push(ms)
    let poolOptions
    deps.contextOf = options => {
      poolOptions = options
      return {}
    }
    const {
      code,
      summary,
      dir: sweepDir
    } = await runSweep(
      {
        ref: 'paul/e2eInfraSplit',
        stacks: 2,
        browserDroplets: 1,
        benchIp: '203.0.113.9',
        apps: {},
        devSpace: { bucket: 'example-bucket', region: 'sfo3' }
      },
      deps
    )
    assert.equal(code, 1)
    assert.deepEqual(
      slept.filter(ms => ms === 0 || ms === 45_000),
      [0, 45_000],
      'the second stack starts 45 s after the first'
    )
    assert.equal(
      poolOptions.ownLive,
      true,
      "one stack's reap never takes a sibling down"
    )
    assert.equal(
      poolOptions.runsDir,
      deps.config.runsDir,
      "reap reads the sweeps' ledgers there"
    )
    // Brought up in the same second, two stacks still get ids of their own.
    assert.deepEqual(
      deps.ups.map(up => [up.ref, up.label]),
      [
        ['c0ffee0123456789c0ffee0123456789c0ffee01', 'e2e-infra-split-s1'],
        ['c0ffee0123456789c0ffee0123456789c0ffee01', 'e2e-infra-split-s2']
      ]
    )
    assert.equal(dropletCalls[0].options.label, 'e2e-infra-split')
    // The stacks and the browser droplets each take their own default size.
    assert.deepEqual(
      deps.ups.map(up => up.size),
      ['s-4vcpu-8gb-amd', 's-4vcpu-8gb-amd']
    )
    assert.equal(dropletCalls[0].options.size, 's-4vcpu-8gb-amd')
    assert.equal(dropletCalls[0].options.stamp, '20261126-200000')
    assert.deepEqual(dropletCalls[0].shares, [
      [
        'app-shell/search/live-jev#real-ranking@web-chromium',
        'account/sign-in/password#baseline-account@web-chromium'
      ]
    ])
    assert.equal(
      dropletCalls[0].options.ref,
      'c0ffee0123456789c0ffee0123456789c0ffee01'
    )
    assert.equal(dropletCalls[0].options.stage, 'paul_e2eInfraSplit')
    // No maestro-d is built on a browser droplet: the packed Mason client comes with the runner's packages.
    assert.equal('maestroRef' in dropletCalls[0].options, false)
    // Every stack is brought up on --dev-space's Space.
    assert.deepEqual(
      deps.ups.map(up => up.devSpace),
      [
        { bucket: 'example-bucket', region: 'sfo3' },
        { bucket: 'example-bucket', region: 'sfo3' }
      ]
    )
    assert.deepEqual(Object.keys(dropletCalls[0].handles).sort(), [
      'pool-01',
      'pool-02'
    ])
    assert.deepEqual(
      macRuns.map(run => `${run.scenario}@${run.surface}`).sort(),
      ['frames@ios-app', 'video-keeps-playing@web-chromium']
    )
    const phone = macRuns.find(run => run.surface === 'ios-app')
    assert.deepEqual(phone.assigned, { app: 'IPHONE1@node-m' })
    // Each Mac run hands its releases to the sweep's registry, which a signal empties.
    assert.ok(phone.held instanceof HeldReleases)
    assert.deepEqual(phone.apps, {
      'teamstation-ios': 'app.teamstation.develop'
    })
    assert.equal(phone.stage, 'paul_e2eInfraSplit')
    assert.ok(phone.stackHandle.endsWith('.json'))
    assert.deepEqual(summary.counts, { passed: 3, failed: 1 })
    assert.deepEqual(
      summary.rows.map(row => row.placement),
      ['droplet', 'droplet', 'mac', 'mac']
    )
    assert.deepEqual(deps.downs.sort(), ['e2e-stack-x-1', 'e2e-stack-x-2'])
    const ledger = JSON.parse(
      readFileSync(join(sweepDir, 'ledger.json'), 'utf8')
    )
    assert.equal(ledger.state, 'done')
    assert.deepEqual(
      ledger.resources.stacks.map(row => row.down),
      [true, true]
    )
    assert.deepEqual(
      ledger.resources.droplets.map(row => row.role),
      ['stack', 'stack']
    )
    assert.ok(said.includes('controller closed'))
    assert.ok(existsSync(join(sweepDir, 'summary.json')))
    const recorded = readDurations(deps.config.durations)
    assert.equal(
      recorded['app-shell/search/live-jev#real-ranking@web-chromium'],
      90
    )
    assert.equal(
      recorded['account/sign-in/password#baseline-account@web-chromium'],
      90
    )
    assert.equal(
      typeof recorded['app-shell/splash/phone-launch#frames@ios-app'],
      'number'
    )
    assert.ok(
      said.some(line =>
        line.startsWith('summary: 4 item(s): 3 passed, 1 failed')
      )
    )
  })

  describe('when the hub is away for a while', () => {
    /** A hub client whose listing answers the outage until `until()` says it is back, recording each connect. */
    const flakyHub = (until, code = 'DAEMON_UNAVAILABLE') => {
      const hub = { connects: 0, closes: 0, listings: 0 }
      hub.client = () => ({
        Mason: {
          connect: async () => {
            hub.connects++
            if (!until()) throw hubAway(code)
            return {
              devices: async () => {
                hub.listings++
                if (!until()) throw hubAway(code)
                return [meshDevice('IPHONE1')]
              },
              close: async () => hub.closes++
            }
          }
        }
      })
      return hub
    }
    const phoneScenarios = () => [
      scenario('a/x/one#s', { minutes: 3, surfaces: deviceSurface(ios()) }),
      scenario('a/x/two#s', { minutes: 2, surfaces: deviceSurface(ios()) }),
      scenario('a/x/three#s', { minutes: 1, surfaces: deviceSurface(ios()) })
    ]

    it('rides out the outage, re-connecting, and goes on; an item the outage stopped mid-step runs again once the hub is back', async () => {
      let now = 0
      // The hub is away for the first 40 s, and again for 20 s just as the first item's step runs.
      let awayUntil = 40_000
      const hub = flakyHub(() => now >= awayUntil, 'PEER_UNAVAILABLE')
      const macRuns = []
      const deps = depsOf({
        scenarios: phoneScenarios(),
        loadMasonClient: hub.client,
        runOne: async options => {
          macRuns.push(options.runDir)
          if (macRuns.length === 1) {
            awayUntil = now + 20_000
            return {
              code: 3,
              result: {
                status: 'harness-error',
                reason:
                  'the hub was away (DAEMON_UNAVAILABLE) during the hub device IPHONE1@node-m run, away mid-step',
                runner: {
                  placement: 'mac',
                  hubOutage: {
                    code: 'DAEMON_UNAVAILABLE',
                    call: 'the hub device IPHONE1@node-m run',
                    during: 'scenario'
                  }
                }
              }
            }
          }
          return {
            code: 0,
            result: { status: 'passed', runner: { placement: 'mac' } }
          }
        }
      })
      deps.clock = () => now
      deps.sleep = async ms => (now += Math.max(ms, 1))
      const { code, summary } = await runSweep(
        { stacks: 1, browserDroplets: 0 },
        deps
      )
      assert.equal(code, 0)
      assert.deepEqual(summary.counts, { passed: 3 })
      assert.equal(macRuns.length, 4, 'three items, one of them twice')
      assert.equal(summary.rows.filter(row => row.hubRetries === 1).length, 1)
      assert.ok(hub.connects > 2, 're-connected after the outage')
      assert.ok(
        said.some(line =>
          /^listing the devices of https:\/\/mason.test\/api\/v2\/test-devices: the hub is away \(PEER_UNAVAILABLE: hub node-k is not linked \(PEER_UNAVAILABLE\)\); re-connecting and retrying for up to 5 min$/.test(
            line
          )
        )
      )
      assert.equal(
        said.filter(line =>
          line.startsWith(
            'retry a/x/one#s@ios-app: the hub was away (DAEMON_UNAVAILABLE)'
          )
        ).length,
        1
      )
      assert.ok(!said.some(line => line.startsWith('the sweep stopped')))
    })

    it('records an item it may not run again as a harness-error naming the hub, and goes on to the next', async () => {
      const deps = depsOf({
        scenarios: [
          scenario('a/x/whole#s', { minutes: 3, exclusive: true }),
          scenario('a/x/next#s', { minutes: 1 })
        ],
        runOne: async options =>
          options.scenario === 's' && options.file.endsWith('whole.e2e.ts')
            ? {
                code: 3,
                result: {
                  status: 'harness-error',
                  reason:
                    'the hub was away (DAEMON_UNAVAILABLE) during the hub device IPHONE1@node-m run, away mid-step',
                  runner: {
                    placement: 'mac',
                    hubOutage: {
                      code: 'DAEMON_UNAVAILABLE',
                      call: 'the hub device IPHONE1@node-m run',
                      during: 'scenario'
                    }
                  }
                }
              }
            : {
                code: 0,
                result: { status: 'passed', runner: { placement: 'mac' } }
              }
      })
      const { code, summary } = await runSweep(
        { stacks: 1, browserDroplets: 0 },
        deps
      )
      assert.equal(code, 1)
      assert.deepEqual(summary.counts, { 'harness-error': 1, passed: 1 })
      assert.match(
        summary.rows[0].reason,
        /^the hub was away \(DAEMON_UNAVAILABLE\)/
      )
      assert.ok(!said.some(line => line.startsWith('retry ')))
    })

    it('still stops when the hub stays away for five minutes', async () => {
      let now = 0
      const hub = flakyHub(() => false)
      const deps = depsOf({
        scenarios: phoneScenarios(),
        loadMasonClient: hub.client,
        runOne: async () => assert.fail('nothing runs')
      })
      deps.clock = () => now
      deps.sleep = async ms => (now += ms)
      const {
        code,
        summary,
        dir: sweepDir
      } = await runSweep({ stacks: 1, browserDroplets: 0 }, deps)
      assert.equal(code, 3)
      assert.ok(
        now >= 300_000 && now < 330_000,
        `gave up after five minutes, not ${now} ms`
      )
      assert.ok(
        said.includes(
          'the sweep stopped: daemon http://localhost:7433: connect ECONNREFUSED (DAEMON_UNAVAILABLE)'
        )
      )
      assert.equal(
        said.filter(line => line.includes('the hub is away')).length,
        1
      )
      assert.deepEqual(summary.counts, { 'not-run': 3 })
      assert.equal(
        JSON.parse(readFileSync(join(sweepDir, 'ledger.json'), 'utf8')).state,
        'stopped'
      )
    })

    it('never rides out another error code', async () => {
      const deps = depsOf({
        scenarios: phoneScenarios(),
        loadMasonClient: () => ({
          Mason: {
            connect: async () =>
              Promise.reject(
                Object.assign(new Error('bad key (FORBIDDEN)'), {
                  code: 'FORBIDDEN'
                })
              )
          }
        })
      })
      const slept = []
      deps.sleep = async ms => slept.push(ms)
      const { code } = await runSweep({ stacks: 1, browserDroplets: 0 }, deps)
      assert.equal(code, 3)
      assert.ok(said.includes('the sweep stopped: bad key (FORBIDDEN)'))
      assert.ok(!said.some(line => line.includes('the hub is away')))
      assert.deepEqual(
        slept.filter(ms => ms > 0),
        []
      )
    })
  })

  it('takes its stacks and browser machines down when a signal stops it', async () => {
    const { EventEmitter } = await import('node:events')
    const signals = new EventEmitter()
    const exits = []
    let finish
    const deps = depsOf({
      scenarios: [scenario('a/x/one#s'), scenario('a/x/two#s')],
      signals,
      exit: code => exits.push(code),
      runDropletPass: async (shares, options) => {
        await new Promise(resolve => (finish = resolve))
        return []
      }
    })
    // The pass's browser machine, labelled with the sweep's tag.
    deps.mason.state.machines.set('tm-browser1', {
      id: 'tm-browser1',
      state: 'ready',
      labels: [BROWSER_TAG, 'teamstation-e2e-browser-20261126-200000'],
      createdAt: Date.parse('2026-11-26T20:00:05Z')
    })
    // A second stack is still being made when the signal comes: its ledger is written, and its up stops at its next step, taking itself down.
    const selfDowns = []
    const firstUp = deps.stackUp
    deps.stackUp = async (ctx, options) => {
      if (deps.ups.length === 0) return await firstUp(ctx, options)
      deps.ups.push(options)
      options.onLedger('e2e-stack-x-s2-20261126-200000')
      await new Promise(resolve =>
        options.signal.addEventListener('abort', resolve)
      )
      selfDowns.push('e2e-stack-x-s2-20261126-200000')
      throw options.signal.reason
    }
    // A Mac run in flight holds a lease and a browser daemon: they go first, before the stacks.
    deps.held = new HeldReleases()
    const order = []
    deps.held.add(async () =>
      order.push('the run let go of its lease and browser')
    )
    // Then whatever this sweep's runs still hold on Mason, by label and principal: a lease taken with its attach is not the run's until the attach answers.
    deps.held.principal = PRINCIPAL
    const hubAsked = []
    deps.releaseLeasesByHolder = async options => {
      hubAsked.push(options)
      order.push('the hub let go of what its runs still held')
      return hubAsked.length === 1
        ? {
            released: [
              { device: 'IPHONE9@node-m', label: 'e2e-run 20261126-200000-m3' }
            ],
            refused: [
              {
                device: 'IPAD1@node-m',
                label: 'e2e-run 20261126-200000-m4',
                status: 403
              }
            ]
          }
        : { released: [], refused: [] }
    }
    const stackDown = deps.stackDown
    deps.stackDown = async (ctx, id) => {
      order.push(`down ${id}`)
      return await stackDown(ctx, id)
    }
    // The grace a stopped stack is given ends well after its up answers.
    deps.sleep = async ms =>
      ms >= STACK_STOP_GRACE_MS
        ? await new Promise(resolve => setTimeout(resolve, 50))
        : undefined
    const running = runSweep(
      { stacks: 2, browserDroplets: 1, benchIp: '203.0.113.9' },
      deps
    )
    for (let i = 0; i < 20 && signals.listenerCount('SIGTERM') === 0; i++)
      await new Promise(resolve => setImmediate(resolve))
    for (let i = 0; i < 40 && deps.ups.length < 2; i++)
      await new Promise(resolve => setImmediate(resolve))
    signals.emit('SIGTERM', 'SIGTERM')
    signals.emit('SIGINT', 'SIGINT')
    for (let i = 0; i < 100 && exits.length === 0; i++)
      await new Promise(resolve => setTimeout(resolve, 5))
    assert.deepEqual(exits, [130])
    assert.deepEqual(deps.downs.sort(), [
      'e2e-stack-x-1',
      'e2e-stack-x-s2-20261126-200000'
    ])
    // Stopped, the up took itself down, and the sweep then reaped what a create answering late could have left.
    assert.deepEqual(selfDowns, ['e2e-stack-x-s2-20261126-200000'])
    assert.ok(
      said.includes(
        'e2e-stack-x-s2-20261126-200000 is still being made: stopping it, and taking it down'
      )
    )
    assert.equal(deps.mason.machine('tm-browser1').state, 'destroying')
    assert.ok(
      said.includes(
        "SIGTERM: the sweep stops, releasing its runs' devices and browsers, then taking down its stacks and browser droplets"
      )
    )
    assert.equal(order[0], 'the run let go of its lease and browser')
    assert.equal(order[1], 'the hub let go of what its runs still held')
    // Asked again once the stacks are down, just before the sweep exits, for a lease granted meanwhile.
    const asked = {
      target: {
        origin: 'https://mason.test',
        key: 'mason-key-value-22',
        source: 'MASON_API_KEY'
      },
      prefix: 'e2e-run 20261126-200000-m',
      principal: PRINCIPAL
    }
    assert.deepEqual(
      hubAsked.map(({ fetchFn, ...rest }) => rest),
      [asked, asked]
    )
    assert.equal(order.at(-1), 'the hub let go of what its runs still held')
    assert.ok(
      said.includes(
        'released IPHONE9@node-m, which e2e-run 20261126-200000-m3 still held on Mason'
      )
    )
    assert.ok(
      said.includes(
        'Mason answered 403 releasing IPAD1@node-m (e2e-run 20261126-200000-m4); left as it is'
      )
    )
    assert.ok(
      said.includes(
        "Mason: no lease of this sweep's runs left before the sweep exits"
      )
    )
    assert.ok(order.length > 1)
    assert.equal(deps.held.held.size, 0)
    finish()
    await running
    // The sweep's own finally, after the signal's handler, takes nothing down twice.
    assert.deepEqual(deps.downs.sort(), [
      'e2e-stack-x-1',
      'e2e-stack-x-s2-20261126-200000'
    ])
    assert.equal(signals.listenerCount('SIGTERM'), 0)
  })

  it("makes a Mac run's stray error that run's harness-error, carries on with the rest, and takes everything down", async () => {
    const { EventEmitter } = await import('node:events')
    const signals = new EventEmitter()
    const released = []
    const deps = depsOf({
      scenarios: [
        scenario('playback/live-outage/viewers-ride-through#film', {
          minutes: 9,
          surfaces: {
            'web-chromium': {
              devices: [],
              browser: { role: 'browser', needs: ['video'] }
            }
          }
        }),
        scenario('a/x/two#s', { minutes: 1 })
      ],
      signals,
      // A poll that lets the event loop turn, so the spec's timer fires.
      sleep: () => new Promise(resolve => setImmediate(resolve)),
      // As runOne does: the run in a scope of the sweep's containment, its scenario guarded, its holdings released in finally.
      runOne: async (options, runDeps) =>
        await runDeps.containment.within(options.runId, async () => {
          try {
            if (options.scenario === 'film') {
              // The spec's background recording fails, unawaited, while the scenario waits on other work forever.
              setTimeout(
                () =>
                  signals.emit(
                    'unhandledRejection',
                    new Error('startRecording is not supported')
                  ),
                1
              )
              await runDeps.containment.guard(new Promise(() => {}))
            }
            return {
              code: 0,
              result: { status: 'passed', runner: { placement: 'mac' } }
            }
          } catch (error) {
            return {
              code: 3,
              result: {
                status: 'harness-error',
                reason: error.message,
                runner: { placement: 'mac' }
              }
            }
          } finally {
            released.push(options.scenario)
          }
        }),
      runDropletPass: async () => {
        // The sweep's own code, with no run in flight: logged, and the sweep goes on.
        signals.emit('uncaughtException', new Error('a droplet poll threw'))
        return []
      }
    })
    const { code, summary } = await runSweep(
      { stacks: 1, browserDroplets: 0 },
      deps
    )
    assert.equal(code, 1)
    assert.deepEqual(
      summary.rows.map(row => [row.key, row.status, row.reason]),
      [
        [
          'playback/live-outage/viewers-ride-through#film@web-chromium',
          'harness-error',
          'an unhandled rejection during the scenario: startRecording is not supported'
        ],
        ['a/x/two#s@web-chromium', 'passed', undefined]
      ]
    )
    assert.deepEqual(released.sort(), ['film', 's'])
    assert.deepEqual(deps.downs, ['e2e-stack-x-1'])
    assert.ok(
      said.includes(
        'an uncaught exception with no scenario running: a droplet poll threw (the sweep carries on)'
      )
    )
    for (const event of ['unhandledRejection', 'uncaughtException'])
      assert.equal(signals.listenerCount(event), 0)
  })

  it('brings each stack up on the pool name --names gives, and refuses names that are not pool names, twice, or not one per stack', async () => {
    const deps = depsOf({ scenarios: [scenario('a/x/one#s')] })
    const { code } = await runSweep(
      { stacks: 1, names: ['pool-06'], browserDroplets: 0 },
      deps
    )
    assert.equal(code, 0)
    assert.deepEqual(
      deps.ups.map(up => up.name),
      ['pool-06']
    )
    assert.ok(
      said.some(line =>
        line.includes('--stacks 1 --names pool-06 --browser-droplets 0')
      )
    )
    // Without it, each stack takes the lowest free name: none is asked for.
    const plain = depsOf({ scenarios: [scenario('a/x/one#s')] })
    await runSweep({ stacks: 1, browserDroplets: 0 }, plain)
    assert.equal(plain.ups[0].name, undefined)
    assert.deepEqual(stackNames({}), [])
    assert.throws(
      () => stackNames({ names: ['pool-33'] }),
      /--names takes pool names \(pool-01 … pool-32\), not pool-33/
    )
    // pool-09 … pool-16 are pool names too, and K reaches thirty-two but no further.
    assert.deepEqual(stackNames({ names: ['pool-13'], stacks: 1 }), ['pool-13'])
    assert.deepEqual(stackNames({ stacks: 32 }), [])
    assert.throws(
      () => stackNames({ stacks: 33 }),
      /--stacks is at most 32, one stack per pool name, not 33/
    )
    const tooMany = depsOf({ scenarios: [scenario('a/x/one#s')] })
    assert.equal(
      (await runSweep({ stacks: 33, browserDroplets: 0 }, tooMany)).code,
      2
    )
    assert.deepEqual(tooMany.ups, [])
    assert.throws(
      () => stackNames({ names: ['pool-06', 'pool-06'], stacks: 2 }),
      /twice/
    )
    assert.throws(
      () => stackNames({ names: ['pool-06'], stacks: 2 }),
      /--names gives 1 name\(s\) for --stacks 2/
    )
    const refused = depsOf({ scenarios: [scenario('a/x/one#s')] })
    assert.equal(
      (
        await runSweep(
          { stacks: 1, names: ['nope'], browserDroplets: 0 },
          refused
        )
      ).code,
      2
    )
    assert.deepEqual(refused.ups, [])
  })

  it('releases on the hub the lease of a run stopped mid-step, granted after the runs let go, and starts no run after the signal', async () => {
    const { EventEmitter } = await import('node:events')
    const signals = new EventEmitter()
    const exits = []
    const started = []
    let midStep
    // Mason's leases, in its shape: the run's is granted only once its attach answers, after the first listing.
    const leases = fakeLeases([])
    const hub = leases.leases
    const deps = depsOf({
      scenarios: [
        scenario('a/x/one#s', { minutes: 3, surfaces: deviceSurface(ios()) }),
        scenario('a/x/two#s', { minutes: 2, surfaces: deviceSurface(ios()) }),
        scenario('a/x/three#s', { minutes: 1, surfaces: deviceSurface(ios()) })
      ],
      signals,
      exit: code => exits.push(code),
      runOne: async (options, runDeps) => {
        started.push(options.runId)
        // In the lease's attach, which the hub answers later: the run holds a release that waits on that step.
        runDeps.held.add(async () => await new Promise(() => {}))
        await new Promise(resolve => (midStep = resolve))
        return { code: 2, result: { status: 'blocked', reason: 'stopped' } }
      },
      fetchFn: leases.fetchFn
    })
    // The real release by label, over the fake's REST routes.
    delete deps.releaseLeasesByHolder
    deps.config = { ...deps.config, maxDevices: { 'ios-phone': 1 } }
    // The run's release hangs, and the grace (deps.sleep) runs out at once; the hub grants the run's lease during the stacks' teardown.
    // The scheduler polls for the one phone while the run holds it: each wait yields to the event loop.
    deps.sleep = async () => await new Promise(resolve => setImmediate(resolve))
    const stackDown = deps.stackDown
    deps.stackDown = async (ctx, id) => {
      if (hub.length === 0)
        hub.push(
          {
            id: 'l1',
            device: 'IPHONE1@node-m',
            holder: PRINCIPAL,
            label: 'e2e-run 20261126-200000-m1 x @mac'
          },
          {
            id: 'l2',
            device: 'PIXEL4@node-k',
            holder: PRINCIPAL,
            label: 'e2e-run 20261126-190000-m1 another sweep'
          }
        )
      return await stackDown(ctx, id)
    }
    const running = runSweep({ stacks: 1, browserDroplets: 0 }, deps)
    const midStepNow = () => midStep
    for (let i = 0; i < 100 && midStepNow() == null; i++)
      await new Promise(resolve => setImmediate(resolve))
    assert.deepEqual(started, ['20261126-200000-m1'])
    signals.emit('SIGINT', 'SIGINT')
    for (let i = 0; i < 100 && exits.length === 0; i++)
      await new Promise(resolve => setTimeout(resolve, 2))
    assert.deepEqual(exits, [130])
    const after = said.slice(
      said.indexOf(
        "SIGINT: the sweep stops, releasing its runs' devices and browsers, then taking down its stacks and browser droplets"
      )
    )
    assert.ok(
      after.includes(
        `the runs did not let go of what they hold within ${RUN_RELEASE_GRACE_MS / 1000} s: Mason is asked to`
      )
    )
    assert.ok(
      after.includes(
        "Mason: no lease of this sweep's runs left after the runs let go"
      )
    )
    assert.ok(
      after.includes(
        'released IPHONE1@node-m, which e2e-run 20261126-200000-m1 x @mac still held on Mason'
      )
    )
    // Another sweep's lease is left alone.
    assert.deepEqual(hub, [
      {
        id: 'l2',
        device: 'PIXEL4@node-k',
        holder: PRINCIPAL,
        label: 'e2e-run 20261126-190000-m1 another sweep'
      }
    ])
    assert.ok(
      leases.calls.every(
        call => call.authorization === 'Bearer mason-key-value-22'
      )
    )
    // The run ends; the items after it never start.
    midStep()
    await running
    assert.deepEqual(started, ['20261126-200000-m1'])
  })

  it('takes a stack still being made down from its ledger when it does not stop in time, and again once its create answers', async () => {
    const { EventEmitter } = await import('node:events')
    const signals = new EventEmitter()
    const exits = []
    let answer
    const deps = depsOf({
      scenarios: [scenario('a/x/one#s')],
      signals,
      exit: code => exits.push(code),
      // A droplet create that answers only after the sweep took the stack down: the up never sees the stop in time.
      stackUp: async (ctx, options) => {
        deps.ups.push(options)
        options.onLedger('e2e-stack-x-9')
        await new Promise(resolve => (answer = resolve))
        return handleFile('pool-09', 9)
      }
    })
    // The first grace runs out at once; the second outlasts the create.
    let graces = 0
    deps.sleep = async ms =>
      ms === STACK_STOP_GRACE_MS && graces++ > 0
        ? await new Promise(() => {})
        : undefined
    const running = runSweep({ stacks: 1, browserDroplets: 0 }, deps)
    for (let i = 0; i < 40 && deps.ups.length === 0; i++)
      await new Promise(resolve => setImmediate(resolve))
    const ledgerFile = join(
      deps.config.runsDir,
      'e2e-sweep-20261126-200000',
      'ledger.json'
    )
    // In the sweep's ledger, and its release list, before its droplet is made.
    assert.deepEqual(
      JSON.parse(readFileSync(ledgerFile, 'utf8')).resources.stacks,
      [{ role: 'stack', id: 'e2e-stack-x-9', state: 'creating' }]
    )
    signals.emit('SIGINT', 'SIGINT')
    for (let i = 0; i < 40 && deps.downs.length === 0; i++)
      await new Promise(resolve => setImmediate(resolve))
    assert.deepEqual(deps.downs, ['e2e-stack-x-9'])
    assert.ok(deps.ups[0].signal.aborted, 'the up is told to stop')
    assert.ok(
      said.includes(
        `e2e-stack-x-9 did not stop within ${STACK_STOP_GRACE_MS / 1000} s: taking down what its ledger names, then again once it stops`
      )
    )
    assert.deepEqual(exits, [])
    // The create answers: what it made goes too, and only then does the sweep exit.
    answer()
    for (let i = 0; i < 40 && exits.length === 0; i++)
      await new Promise(resolve => setImmediate(resolve))
    assert.deepEqual(exits, [130])
    assert.deepEqual(deps.downs, ['e2e-stack-x-9', 'e2e-stack-x-9'])
    await running
    assert.deepEqual(deps.downs, ['e2e-stack-x-9', 'e2e-stack-x-9'])
    const stacks = JSON.parse(readFileSync(ledgerFile, 'utf8')).resources.stacks
    assert.ok(
      stacks.every(row => row.down === true),
      JSON.stringify(stacks)
    )
  })

  it('leaves a stack whose up failed by itself to that up, which took down what it made', async () => {
    const deps = depsOf({
      scenarios: [scenario('a/x/one#s'), scenario('a/x/two#s')],
      stackUp: async (ctx, options) => {
        deps.ups.push(options)
        options.onLedger(`e2e-stack-x-${deps.ups.length}`)
        if (deps.ups.length === 2) throw new Error('the deploy failed')
        return handleFile('pool-01', 1)
      }
    })
    const { code } = await runSweep({ stacks: 2, browserDroplets: 0 }, deps)
    assert.equal(code, 0)
    assert.deepEqual(deps.downs, ['e2e-stack-x-1'])
    assert.ok(said.includes('a stack did not come up: the deploy failed'))
  })

  it('brings every stack up on a --names name, in order, the plain ones first and then one per set of services, and never on a free name', async () => {
    const speech = 'xai-speech-key-value-77'
    const anthropic = 'anthropic-dictation-key-value-99'
    const scenarios = [
      scenario('scoring/dictation/real#ball-one', {
        services: ['real-dictation'],
        secrets: ['speech']
      }),
      scenario('a/x/one#s'),
      scenario('a/x/two#s')
    ]
    const sweepWith = async options => {
      const deps = depsOf({
        scenarios,
        secrets: { ...SECRETS, speech, anthropic }
      })
      const { code } = await runSweep({ browserDroplets: 0, ...options }, deps)
      return { code, ups: deps.ups.map(row => [row.name, row.services ?? []]) }
    }
    const named = await sweepWith({
      stacks: 2,
      names: ['pool-09', 'pool-10', 'pool-11']
    })
    assert.equal(named.code, 0)
    assert.deepEqual(named.ups, [
      ['pool-09', []],
      ['pool-10', []],
      ['pool-11', ['real-dictation']]
    ])
    // Without --stacks, the plain stacks take the names the sets leave.
    assert.deepEqual(
      (await sweepWith({ names: ['pool-09', 'pool-10', 'pool-11'] })).ups,
      named.ups
    )
    assert.deepEqual((await sweepWith({ names: ['pool-12', 'pool-13'] })).ups, [
      ['pool-12', []],
      ['pool-13', ['real-dictation']]
    ])
    // Without --names, each still takes the lowest free name.
    assert.deepEqual(
      (await sweepWith({ stacks: 2 })).ups.map(([name]) => name),
      [undefined, undefined, undefined]
    )
  })

  it('blocks a --names too short for its plain stacks and its sets of services before bringing anything up, saying how many and why', async () => {
    const speech = 'xai-speech-key-value-77'
    const anthropic = 'anthropic-dictation-key-value-99'
    let dropletPass = false
    const deps = depsOf({
      scenarios: [
        scenario('scoring/dictation/real#ball-one', {
          services: ['real-dictation'],
          secrets: ['speech']
        }),
        scenario('a/x/one#s'),
        scenario('a/x/two#s')
      ],
      secrets: { ...SECRETS, speech, anthropic },
      runDropletPass: async () => {
        dropletPass = true
        return []
      }
    })
    const { code } = await runSweep(
      {
        stacks: 2,
        names: ['pool-09', 'pool-10'],
        browserDroplets: 1
      },
      deps
    )
    assert.equal(code, 2)
    assert.deepEqual(deps.ups, [])
    assert.equal(dropletPass, false)
    assert.ok(
      said.includes(
        'blocked: --names gives 2 name(s), and the sweep needs 3: 2 plain stack(s), and one for each set of services its scenarios declare (real-dictation); give 3 names, or a lower --stacks'
      ),
      said.join('\n')
    )
    const sets = [
      { services: ['real-dictation'] },
      { services: ['real-dictation', 'google-maps'] }
    ]
    assert.throws(
      () =>
        stacksNeeded({
          stacks: 1,
          names: ['pool-09', 'pool-10'],
          plainItems: 4,
          serviced: sets
        }),
      /--names gives 2 name\(s\), and the sweep needs 3: 1 plain stack\(s\), and one for each set of services its scenarios declare \(real-dictation; real-dictation and google-maps\)/
    )
    assert.deepEqual(
      stacksNeeded({
        stacks: 1,
        names: ['pool-09', 'pool-10', 'pool-11'],
        plainItems: 4,
        serviced: sets
      }),
      { plain: 1, count: 3 }
    )
    // No plain items: the sets alone; without --names, nothing blocks.
    assert.deepEqual(
      stacksNeeded({
        stacks: 2,
        names: ['pool-09'],
        plainItems: 0,
        serviced: sets.slice(0, 1)
      }),
      { plain: 0, count: 1 }
    )
    assert.deepEqual(
      stacksNeeded({ stacks: 4, plainItems: 2, serviced: sets }),
      { plain: 2, count: 4 }
    )
  })

  it("hands the pass the Mason client, and clears its key's browser machines an earlier sweep left", async () => {
    const teamApi = async (method, path) =>
      method === 'GET' && path.startsWith('/droplets?tag_name=')
        ? { droplets: [] }
        : {}
    const sweepIn = async (names, extra) => {
      let passMachines
      const deps = depsOf({
        scenarios: [scenario('account/sign-in/password#baseline-account')],
        runDropletPass: async (shares, options) => {
          passMachines = options.machines
          await options.ready
          const rows = shares.flat().map(item => ({
            key: keyOf(item),
            id: item.id,
            surface: item.surface,
            status: 'passed',
            placement: 'droplet',
            seconds: 1
          }))
          rows.forEach(options.onResult)
          return rows
        },
        // The pool's own context, with both teams' APIs, for the stacks.
        contextOf: undefined,
        api: teamApi,
        ...extra
      })
      deps.config = { ...deps.config, testTeamNames: ['pool-09'] }
      // An earlier sweep's machine, a day old, and one of a sweep still going.
      deps.mason.state.machines.set('tm-old', {
        id: 'tm-old',
        state: 'ready',
        labels: [BROWSER_TAG, 'teamstation-e2e-browser-20261125-180000'],
        createdAt: Date.parse('2026-11-25T18:00:00Z')
      })
      deps.mason.state.machines.set('tm-going', {
        id: 'tm-going',
        state: 'ready',
        labels: [BROWSER_TAG, 'teamstation-e2e-browser-20261126-190000'],
        createdAt: Date.parse('2026-11-26T19:00:00Z')
      })
      const { code } = await runSweep(
        { stacks: 1, names, browserDroplets: 1, apps: {} },
        deps
      )
      return { code, passMachines, deps }
    }
    const done = await sweepIn(['pool-09'], { testApi: teamApi })
    assert.equal(done.code, 0)
    assert.equal(done.passMachines, done.deps.machines)
    assert.deepEqual(
      done.deps.mason.live().map(machine => machine.id),
      ['tm-going']
    )
    assert.ok(
      said.includes('destroyed browser machines an earlier sweep left: tm-old')
    )
  })

  it('labels K stacks apart, and one stack with the label alone', () => {
    assert.deepEqual(stackLabels('e2e-infra-split', 1), ['e2e-infra-split'])
    assert.deepEqual(stackLabels('e2e-infra-split', 3), [
      'e2e-infra-split-s1',
      'e2e-infra-split-s2',
      'e2e-infra-split-s3'
    ])
    assert.deepEqual(stackLabels('', 2), ['s1', 's2'])
    const long = stackLabels('a-very-long-branch-label-of-thirty', 2)
    assert.deepEqual(long, [
      'a-very-long-branch-label-o-s1',
      'a-very-long-branch-label-o-s2'
    ])
    for (const label of long) assert.ok(label.length <= 30)
  })

  it("reads each stack's running services and its browser processes before it goes down", async () => {
    const calls = []
    const exec = async (file, args) => {
      calls.push([file, ...args])
      return {
        code: 0,
        stdout:
          'caddy.service\npostgresql@18-main.service\nssh.service\nteamstation.service\nteamstation-e2e-faults.service\nbrowsers=0\n',
        stderr: ''
      }
    }
    // Read on the stack's Mason machine, over its ssh.
    const remoteFor = fakeRemoteFor(exec)
    assert.deepEqual(await serverSide(remoteFor, { machine: 'tm-s' }), {
      units: [
        'caddy.service',
        'postgresql@18-main.service',
        'teamstation.service',
        'teamstation-e2e-faults.service'
      ],
      browsers: 0
    })
    assert.deepEqual(calls[0].slice(0, 3), ['ssh', 'tm-s', SERVER_SIDE])
    await assert.rejects(serverSide(remoteFor, {}), /names no machine/)
    await assert.rejects(
      serverSide(
        fakeRemoteFor(async () => ({
          code: 255,
          stdout: '',
          stderr: 'refused'
        })),
        { machine: 'tm-s' }
      ),
      /ssh answered 255: refused/
    )
    // The read has a deadline: a mason ssh that never answers is ended there, and serverSide fails, so the teardown after it still runs.
    const timed = fakeRemote({
      answer: () => ({
        code: 0,
        stdout: 'caddy.service\nbrowsers=0\n',
        stderr: ''
      })
    })
    await serverSide(timed.remoteFor, { machine: 'tm-abcdefgh23' })
    assert.deepEqual(
      timed.calls.map(call => [call.machine, call.op, call.options]),
      [['tm-abcdefgh23', 'ssh', { timeoutMs: SERVER_SIDE_TIMEOUT_MS }]]
    )
    assert.equal(SERVER_SIDE_TIMEOUT_MS, 60_000)
    const stalled = machine =>
      remote(machine, {
        homes: masonHomesOf(dir),
        mason: 'sh',
        exec: (file, args, options) => execFile('sleep', ['30'], options)
      })
    await assert.rejects(
      serverSide(stalled, { machine: 'tm-abcdefgh23' }, { timeoutMs: 200 }),
      /^Error: ssh answered 124: sleep did not finish within 200 ms: its process group was killed$/
    )
    const deps = depsOf({ scenarios: [scenario('a/x/one#s')], exec, remoteFor })
    const withMachine = deps.stackUp
    deps.stackUp = async (ctx, options) => {
      const file = await withMachine(ctx, options)
      writeFileSync(
        file,
        JSON.stringify({
          ...JSON.parse(readFileSync(file, 'utf8')),
          machine: 'tm-s'
        })
      )
      return file
    }
    const { dir: sweepDir } = await runSweep(
      { stacks: 1, browserDroplets: 0 },
      deps
    )
    const ledger = JSON.parse(
      readFileSync(join(sweepDir, 'ledger.json'), 'utf8')
    )
    assert.deepEqual(ledger.resources.stacks[0].browsers, 0)
    assert.equal(ledger.resources.droplets[0].destroyed, true)
    assert.ok(
      said.includes(
        'pool-01 ran caddy.service, postgresql@18-main.service, teamstation.service, teamstation-e2e-faults.service; browser processes: 0'
      )
    )
  })

  it('takes every stack down when the sweep throws', async () => {
    const deps = depsOf({
      scenarios: [
        scenario('a/x/one#s'),
        scenario('a/x/two#s', {
          surfaces: {
            'web-chromium': {
              devices: [],
              browser: { role: 'browser', needs: ['gpu'] }
            }
          }
        })
      ],
      runDropletPass: async () => {
        throw new Error('the image would not build')
      }
    })
    const {
      code,
      summary,
      dir: sweepDir
    } = await runSweep(
      { stacks: 2, browserDroplets: 1, benchIp: '203.0.113.9' },
      deps
    )
    assert.equal(code, 3)
    assert.deepEqual(deps.downs.sort(), ['e2e-stack-x-1', 'e2e-stack-x-2'])
    assert.equal(
      JSON.parse(readFileSync(join(sweepDir, 'ledger.json'), 'utf8')).state,
      'stopped'
    )
    assert.ok(said.includes('the sweep stopped: the image would not build'))
    assert.equal(summary.total, 2)
    assert.ok(summary.counts['not-run'] >= 1)
  })

  it('takes its browser machines down when its Mac pass throws after they are up', async () => {
    let passSignal
    let browsersUp
    const up = new Promise(resolve => (browsersUp = resolve))
    const deps = depsOf({
      scenarios: [
        scenario('a/x/one#s'),
        scenario('a/x/two#s', { surfaces: deviceSurface(ios()) })
      ],
      // The pass's machine is up and running a scenario, which ends only when the sweep stops the pass.
      runDropletPass: async (shares, options) => {
        passSignal = options.signal
        await options.machines.create({
          labels: [BROWSER_TAG, options.runTag],
          ttlMinutes: 60,
          purpose: 'x'
        })
        const [made] = await options.machines.list()
        options.ledger.resources.droplets.push({
          role: 'browser',
          name: 'e2e-browser-x-20261126-200000-01',
          id: made.id,
          labels: [BROWSER_TAG, options.runTag]
        })
        options.save()
        await options.ready
        browsersUp()
        await new Promise(resolve =>
          options.signal.addEventListener('abort', resolve)
        )
        return []
      },
      // The Mac pass's hub is misconfigured: it throws once the browser droplets are up.
      loadMasonClient: () => ({
        Mason: {
          connect: async () => {
            await up
            throw new Error('hub: expected host[:port]')
          }
        }
      })
    })
    deps.hostname = 'bench'
    deps.pid = 4242
    const { code, dir: sweepDir } = await runSweep(
      { stacks: 1, browserDroplets: 1, benchIp: '203.0.113.9' },
      deps
    )
    assert.equal(code, 3)
    assert.ok(said.includes('the sweep stopped: hub: expected host[:port]'))
    assert.equal(
      passSignal.aborted,
      true,
      'the droplet pass is told the sweep ended'
    )
    assert.equal(deps.mason.live().length, 0)
    assert.ok(
      said.includes(
        'destroyed e2e-browser-x-20261126-200000-01, as the sweep ended before its droplet pass'
      )
    )
    assert.deepEqual(deps.downs, ['e2e-stack-x-1'])
    const ledger = JSON.parse(
      readFileSync(join(sweepDir, 'ledger.json'), 'utf8')
    )
    assert.equal(ledger.state, 'stopped')
    assert.deepEqual(
      ledger.resources.droplets
        .filter(row => row.role === 'browser')
        .map(row => row.destroyed),
      [true]
    )
    // What reap reads to know whether the sweep is still going.
    assert.deepEqual(
      [ledger.stamp, ledger.host, ledger.pid, ledger.createdAt],
      ['20261126-200000', 'bench', 4242, '2026-11-26T20:00:00.000Z']
    )
  })

  it('destroys again what a create left when its droplet pass does not end in time', async () => {
    let lists = 0
    const deps = depsOf({
      scenarios: [
        scenario('a/x/one#s'),
        scenario('a/x/two#s', { surfaces: deviceSurface(ios()) })
      ],
      runDropletPass: async () => await new Promise(() => {}),
      loadMasonClient: () => ({
        Mason: {
          connect: async () =>
            Promise.reject(new Error('hub: expected host[:port]'))
        }
      })
    })
    // The create answers after the first look: the machine appears between the two listings.
    const list = deps.machines.list
    deps.machines.list = async () => {
      if (++lists === 3)
        deps.mason.state.machines.set('tm-late', {
          id: 'tm-late',
          state: 'ready',
          labels: [BROWSER_TAG, 'teamstation-e2e-browser-20261126-200000'],
          createdAt: Date.parse('2026-11-26T20:00:05Z')
        })
      return await list()
    }
    const { code } = await runSweep({ stacks: 1, browserDroplets: 1 }, deps)
    assert.equal(code, 3)
    assert.ok(
      said.includes('destroyed tm-late, left by a create that answered late'),
      said.join('\n')
    )
    assert.equal(deps.mason.live().length, 0)
  })

  it('takes down the stacks that came up when another did not, and stops when none did', async () => {
    let n = 0
    const deps = depsOf({
      scenarios: [scenario('a/x/one#s'), scenario('a/x/two#s')],
      stackUp: async () => {
        n++
        if (n === 2) throw new Error('every name of the pool (32) is held')
        return handleFile('pool-05', 5)
      }
    })
    const { code } = await runSweep({ stacks: 2, browserDroplets: 0 }, deps)
    assert.equal(code, 0, said.join('\n'))
    assert.deepEqual(deps.downs, ['e2e-stack-x-5'])
    assert.ok(
      said.includes(
        'a stack did not come up: every name of the pool (32) is held'
      )
    )
    said = []
    const none = depsOf({
      scenarios: [scenario('a/x/one#s')],
      stackUp: async () => Promise.reject(new Error('no'))
    })
    assert.equal(
      (await runSweep({ stacks: 1, browserDroplets: 0 }, none)).code,
      3
    )
    assert.ok(
      said.includes('the sweep stopped: no stack came up: no'),
      said.join('\n')
    )
  })

  it('is Blocked naming the gap, makes no browser machine and totals the gaps, when every stack failed Blocked', async () => {
    const passes = []
    const gap = new Blocked(
      "mason-gap:address-pairs: Mason's address pool holds no testing name"
    )
    const deps = depsOf({
      scenarios: [
        scenario('a/x/one#s', { secrets: ['anthropic'] }),
        scenario('a/x/two#s', { surfaces: deviceSurface(ios()) })
      ],
      stackUp: async () => Promise.reject(gap),
      fetchTestingSecrets: async () =>
        Promise.reject(
          new Blocked(
            "mason-gap:testing-secrets: Mason answered 404 for the list of the teamstation-e2e project's secrets"
          )
        ),
      // The pass as runDropletPass answers a Blocked `ready`: each item Blocked with its reason, no machine made.
      runDropletPass: async (shares, options) => {
        try {
          await options.ready
        } catch (error) {
          passes.push(error)
          for (const item of shares.flat())
            options.onResult({
              key: keyOf(item),
              id: item.id,
              surface: item.surface,
              status: 'blocked',
              reason: error.message,
              placement: 'droplet'
            })
        }
        return []
      },
      runOne: async () => assert.fail('no run starts')
    })
    const {
      code,
      summary,
      dir: sweepDir
    } = await runSweep({ stacks: 1, browserDroplets: 1 }, deps)
    assert.equal(code, 2, said.join('\n'))
    assert.equal(passes[0].name, 'Blocked')
    assert.equal(passes[0].message, `no stack came up: ${gap.message}`)
    assert.ok(
      said.includes(`blocked: no stack came up: ${gap.message}`),
      said.join('\n')
    )
    assert.deepEqual(
      summary.rows.map(row => [row.key, row.status]),
      [
        ['a/x/one#s@web-chromium', 'blocked'],
        ['a/x/two#s@ios-app', 'blocked']
      ]
    )
    assert.deepEqual(Object.keys(summary.shortfalls).sort(), [
      'mason-gap:address-pairs',
      'mason-gap:testing-secrets'
    ])
    assert.equal(summary.shortfalls['mason-gap:address-pairs'].count, 2)
    assert.deepEqual(
      summary.shortfalls['mason-gap:testing-secrets'].scenarios,
      ['a/x/one#s@web-chromium']
    )
    assert.deepEqual(
      JSON.parse(readFileSync(join(sweepDir, 'summary.json'), 'utf8'))
        .shortfalls,
      summary.shortfalls
    )
    assert.equal(deps.mason.live().length, 0)
    assert.ok(
      said.includes(
        '  mason-gap:address-pairs\t2 scenario(s)\t(issue: Mason: address-pairs)'
      ),
      said.join('\n')
    )
  })

  it('starts the droplet pass before the stacks are up, and lets it end before the sweep stops when none comes up', async () => {
    const order = []
    const deps = depsOf({
      scenarios: [scenario('a/x/one#s')],
      stackUp: async () => {
        order.push('stack up asked')
        throw new Error('no address')
      },
      runDropletPass: async (shares, options) => {
        order.push('droplets set up')
        try {
          await options.ready
        } catch (error) {
          order.push(`droplets told: ${error.message}`)
        }
        return []
      }
    })
    const { code } = await runSweep(
      { stacks: 1, browserDroplets: 1, benchIp: '203.0.113.9' },
      deps
    )
    assert.equal(code, 3)
    assert.deepEqual(order, [
      'droplets set up',
      'stack up asked',
      'droplets told: no stack came up: no address'
    ])
  })

  it('goes on without a Mason target until its Mac pass lists devices, which blocks the sweep naming it', async () => {
    const macRuns = []
    const deps = depsOf({
      scenarios: [scenario('a/x/one#s', { surfaces: deviceSurface(ios()) })],
      runOne: async options => {
        macRuns.push(options)
        return {
          code: 0,
          result: { status: 'passed', runner: { placement: 'mac' } }
        }
      }
    })
    deps.env = { HOME: dir, MASON_CONFIG: join(dir, 'none.json') }
    const { code } = await runSweep({ stacks: 1, browserDroplets: 0 }, deps)
    assert.equal(code, 2)
    assert.ok(
      said.includes(
        'no Mason target: set MASON_API_KEY (and MASON_URL), or run mason login; the Mac pass blocks once it lists devices'
      )
    )
    assert.ok(
      said.includes(
        'blocked: no Mason target: set MASON_API_KEY (and MASON_URL), or run mason login'
      )
    )
    assert.deepEqual(macRuns, [])
    // Its stack still went down.
    assert.deepEqual(deps.downs, ['e2e-stack-x-1'])
  })

  it('asks the caller for no infrastructure key, and runs nothing for an empty selection', async () => {
    // No mason, DigitalOcean or maestro-d key handed over: the Mason target stands for them, and the stack still comes up.
    const deps = depsOf({
      scenarios: [scenario('a/x/one#s')],
      secrets: { jev: 'jev-key-value-55' }
    })
    await runSweep({ stacks: 1, browserDroplets: 0 }, deps)
    assert.equal(deps.ups.length, 1)
    assert.ok(
      !said.some(line => line.startsWith('blocked: the caller supplied no'))
    )
    // An empty selection runs nothing and brings nothing up.
    const empty = depsOf({ scenarios: [] })
    const { code, summary } = await runSweep(
      { stacks: 1, browserDroplets: 0 },
      empty
    )
    assert.equal(code, 0)
    assert.equal(summary.total, 0)
    assert.deepEqual(empty.ups, [])
  })

  /** git, faked: a checkout at `branch` and `commit`, whose tracked changes are `changed` and whose origin's heads are `heads`. */
  const gitOf = ({
    branch = 'paul/e2eInfraSplit',
    commit = 'feedface0123456789feedface0123456789feed',
    changed = '',
    heads = [commit],
    calls = []
  } = {}) => {
    return async (file, args) => {
      calls.push([file, ...args].join(' '))
      const reply = stdout => ({ code: 0, stdout, stderr: '' })
      if (args.includes('status')) return reply(changed)
      if (args.includes('--abbrev-ref')) return reply(`${branch}\n`)
      if (args.includes('rev-parse')) return reply(`${commit}\n`)
      if (args.includes('ls-remote'))
        return reply(
          heads.map((sha, n) => `${sha}\trefs/heads/b${n}\n`).join('')
        )
      return reply('')
    }
  }

  it("runs this checkout's HEAD: the runner's own checkout, clean and pushed, its branch the ref", async () => {
    const calls = []
    const base = depsOf({ scenarios: [] })
    delete base.checkoutFor
    const { code } = await runSweep(
      { stacks: 1, browserDroplets: 0 },
      { ...base, exec: gitOf({ calls }) }
    )
    assert.equal(code, 0, said.join('\n'))
    assert.ok(
      said.some(line =>
        line.startsWith(
          `TeamStation paul/e2eInfraSplit at feedfac (${TEAMSTATION_ROOT})`
        )
      ),
      said.join('\n')
    )
    assert.deepEqual(calls, [
      `git -C ${TEAMSTATION_ROOT} status --porcelain --untracked-files=no`,
      `git -C ${TEAMSTATION_ROOT} rev-parse HEAD`,
      `git -C ${TEAMSTATION_ROOT} rev-parse --abbrev-ref HEAD`,
      `git -C ${TEAMSTATION_ROOT} ls-remote --heads origin`,
      // The messaging specs' chat crypto addon, built as the droplets build it.
      `${process.execPath} ${join(TEAMSTATION_ROOT, 'scripts/chatCryptoBuild.mjs')} node`
    ])
    // Nothing is fetched or installed: the sweep runs the checkout it is in.
    assert.ok(!calls.some(call => /fetch|npm/.test(call)))
  })

  it('blocks before anything is brought up when the chat crypto addon does not build', async () => {
    const base = depsOf({ scenarios: [scenario('a/x/one#s')] })
    delete base.checkoutFor
    const git = gitOf()
    const exec = async (file, args) =>
      file === process.execPath
        ? { code: 1, stdout: '', stderr: 'no cargo' }
        : await git(file, args)
    const { code } = await runSweep(
      { stacks: 1, browserDroplets: 0 },
      { ...base, exec }
    )
    assert.equal(code, 2, said.join('\n'))
    assert.ok(
      said.includes(
        'blocked: building the chat crypto addon (node scripts/chatCryptoBuild.mjs node), which the messaging specs load, failed: no cargo'
      ),
      said.join('\n')
    )
    assert.deepEqual(base.ups, [])
  })

  it('refuses --ref, a tree with uncommitted changes to tracked files and an unpushed HEAD, each with exit 2 before anything is brought up', async () => {
    const base = depsOf({ scenarios: [scenario('a/x/one#s')] })
    delete base.checkoutFor
    const refusal = async (options, exec) => {
      said = []
      const { code } = await runSweep(
        { stacks: 1, browserDroplets: 0, ...options },
        { ...base, exec }
      )
      assert.equal(code, 2, said.join('\n'))
      return said.find(line => line.startsWith('blocked: '))
    }
    assert.equal(
      await refusal({ ref: 'develop' }, gitOf()),
      `blocked: ${refRefused('develop')}`
    )
    assert.equal(
      refRefused('develop'),
      "a sweep runs this checkout's HEAD, not --ref develop: check develop out and sweep there"
    )
    assert.equal(
      await refusal(
        { checkout: '/ts' },
        gitOf({ changed: ' M e2e/core/cli.ts\nM  package.json\n' })
      ),
      'blocked: a sweep runs HEAD only, and /ts has uncommitted changes to tracked files (2): commit or stash them'
    )
    assert.equal(
      await refusal(
        { checkout: '/ts' },
        gitOf({ heads: ['0'.repeat(40), 'feedface'] })
      ),
      "blocked: no branch on origin points at HEAD feedfac: a sweep's stacks deploy only a pushed commit, so push it first"
    )
    assert.deepEqual(base.ups, [])
    // A git that fails is no refusal: the sweep stops naming it (exit 3).
    said = []
    const broken = async () => ({
      code: 128,
      stdout: '',
      stderr: 'not a git repository'
    })
    assert.equal(
      (
        await runSweep(
          { checkout: '/ts', stacks: 1, browserDroplets: 0 },
          { ...base, exec: broken }
        )
      ).code,
      3
    )
    assert.ok(said.some(line => line.includes('not a git repository')))
  })

  it('reads a real checkout: tracked changes and an unpushed HEAD refused, a clean, pushed HEAD taken, untracked files ignored', async () => {
    const git = (cwd, ...args) => {
      const ran = spawnSync(
        'git',
        [
          '-C',
          cwd,
          '-c',
          'user.name=e2e',
          '-c',
          'user.email=e2e@example.invalid',
          '-c',
          'commit.gpgsign=false',
          ...args
        ],
        { encoding: 'utf8' }
      )
      assert.equal(ran.status, 0, ran.stderr)
      return ran.stdout.trim()
    }
    const origin = join(dir, 'origin.git')
    const ts = join(dir, 'real-ts')
    mkdirSync(origin)
    mkdirSync(ts)
    git(origin, 'init', '-q', '--bare')
    git(ts, 'init', '-q', '-b', 'paul/real')
    git(ts, 'remote', 'add', 'origin', origin)
    writeFileSync(join(ts, 'a.txt'), 'one\n')
    git(ts, 'add', 'a.txt')
    git(ts, 'commit', '-q', '-m', 'one')
    await assert.rejects(
      checkoutFor({ checkout: ts }, { exec: execFile }),
      /^Blocked: no branch on origin points at HEAD /
    )
    git(ts, 'push', '-q', 'origin', 'paul/real')
    const commit = git(ts, 'rev-parse', 'HEAD')
    writeFileSync(join(ts, 'untracked.txt'), 'x\n')
    const { moved, ...taken } = await checkoutFor(
      { checkout: ts },
      { exec: execFile }
    )
    assert.deepEqual(taken, { checkout: ts, branch: 'paul/real', commit })
    // The tree the sweep started on: untracked files are no move.
    assert.equal(await moved(), undefined)
    writeFileSync(join(ts, 'a.txt'), 'two\n')
    await assert.rejects(
      checkoutFor({ checkout: ts }, { exec: execFile }),
      /^Blocked: a sweep runs HEAD only, and .* has uncommitted changes to tracked files \(1\)/
    )
    assert.equal(
      await moved(),
      `the checkout moved off ${commit.slice(0, 7)} (1 tracked file(s) changed) during the sweep: its Mac items need the tree the sweep started on`
    )
    git(ts, 'commit', '-q', '-am', 'two')
    await assert.rejects(
      checkoutFor({ checkout: ts }, { exec: execFile }),
      /^Blocked: no branch on origin points at HEAD /
    )
    assert.equal(
      await moved(),
      `the checkout moved off ${commit.slice(0, 7)} (HEAD is now ${git(ts, 'rev-parse', '--short=7', 'HEAD')}) during the sweep: its Mac items need the tree the sweep started on`
    )
  })

  /** A checkout whose package-lock.json locks `locked` and whose node_modules npm recorded as `installed` (none when undefined). */
  const installOf = (name, locked, installed) => {
    const ts = join(dir, name)
    mkdirSync(join(ts, 'node_modules'), { recursive: true })
    writeFileSync(
      join(ts, 'package-lock.json'),
      JSON.stringify({ lockfileVersion: 3, packages: locked })
    )
    if (installed != null)
      writeFileSync(
        join(ts, 'node_modules', '.package-lock.json'),
        JSON.stringify({ lockfileVersion: 3, packages: installed })
      )
    return ts
  }
  const SUCRASE = {
    version: '3.35.0',
    resolved: 'https://registry.example.test/sucrase-3.35.0.tgz',
    integrity: 'sha512-one'
  }
  const OTHER_PLATFORM = {
    version: '0.25.0',
    resolved: 'https://registry.example.test/esbuild-linux.tgz',
    integrity: 'sha512-two',
    optional: true
  }

  it("takes a root install that is HEAD's lockfile's, platform-only optional packages left out", () => {
    const locked = {
      '': { name: 'teamstation' },
      'node_modules/sucrase': SUCRASE,
      'node_modules/@esbuild/linux-x64': OTHER_PLATFORM
    }
    assert.equal(
      installMismatch(
        installOf('install-ok', locked, { 'node_modules/sucrase': SUCRASE })
      ),
      undefined
    )
    // A checkout with no lockfile installs nothing to check.
    assert.equal(installMismatch(join(dir, 'no-lock')), undefined)
    assert.equal(
      installMismatch(
        installOf('install-old', locked, {
          'node_modules/sucrase': { ...SUCRASE, version: '3.34.0' }
        })
      ),
      'node_modules/sucrase differs'
    )
    assert.equal(
      installMismatch(
        installOf(
          'install-short',
          { ...locked, 'node_modules/tsx': SUCRASE },
          { 'node_modules/sucrase': SUCRASE }
        )
      ),
      'node_modules/tsx is missing'
    )
    assert.equal(
      installMismatch(
        installOf('install-extra', locked, {
          'node_modules/sucrase': SUCRASE,
          'node_modules/left': SUCRASE
        })
      ),
      'node_modules/left differs'
    )
    assert.equal(
      installMismatch(installOf('install-none', locked, undefined)),
      'no node_modules/.package-lock.json'
    )
  })

  it("refuses, with exit 2 before anything is brought up, a root install that is not HEAD's lockfile's", async () => {
    const base = depsOf({ scenarios: [scenario('a/x/one#s')] })
    delete base.checkoutFor
    const ts = installOf(
      'install-stale',
      { '': {}, 'node_modules/sucrase': SUCRASE },
      { 'node_modules/sucrase': { ...SUCRASE, integrity: 'sha512-old' } }
    )
    const { code } = await runSweep(
      { checkout: ts, stacks: 1, browserDroplets: 0 },
      { ...base, exec: gitOf() }
    )
    assert.equal(code, 2, said.join('\n'))
    assert.ok(
      said.includes(
        'blocked: node_modules does not match package-lock.json at HEAD (node_modules/sucrase differs): run npm ci'
      ),
      said.join('\n')
    )
    assert.deepEqual(base.ups, [])
  })

  it('blocks every Mac item from the first that finds the checkout moved off the commit, saying why', async () => {
    const ran = []
    const deps = depsOf({
      scenarios: [
        scenario('a/x/one#s'),
        scenario('a/x/two#s'),
        scenario('a/x/three#s')
      ],
      placement: 'mac',
      runOne: async run => {
        ran.push(run.runId)
        return {
          code: 0,
          result: { status: 'passed', runner: { placement: 'mac' } }
        }
      }
    })
    const why =
      'the checkout moved off c0ffee0 (HEAD is now 0ddba11) during the sweep: its Mac items need the tree the sweep started on'
    // Still the commit for the first item; moved by the second, and asked no more after.
    const asked = []
    deps.checkoutFor = async () => ({
      checkout: join(dir, 'ts'),
      branch: 'paul/e2eInfraSplit',
      commit: 'c0ffee0123456789c0ffee0123456789c0ffee01',
      moved: async () => {
        asked.push(asked.length)
        return asked.length === 1 ? undefined : why
      }
    })
    const { code, summary } = await runSweep(
      { stacks: 1, browserDroplets: 0, browserSlots: 1 },
      deps
    )
    assert.equal(code, 1, said.join('\n'))
    assert.equal(ran.length, 1)
    assert.equal(asked.length, 2)
    assert.deepEqual(
      summary.rows.map(row => [row.status, row.reason ?? '']).sort(),
      [
        ['blocked', why],
        ['blocked', why],
        ['passed', '']
      ]
    )
  })

  it("hands the droplet pass the sweep's checkout, whose HEAD its droplets fetch, and no other root", async () => {
    const passes = []
    const deps = depsOf({
      scenarios: [scenario('a/x/one#s')],
      runDropletPass: async (shares, pass) => {
        passes.push(pass)
        return []
      }
    })
    await runSweep({ stacks: 1, browserDroplets: 1 }, deps)
    assert.equal(passes.length, 1)
    assert.equal(passes[0].checkout, join(dir, 'ts'))
    assert.equal(passes[0].ref, 'c0ffee0123456789c0ffee0123456789c0ffee01')
    // One root: the checkout. No other repository is sent or fetched.
    assert.deepEqual(
      Object.keys(passes[0]).filter(key => /root/i.test(key)),
      []
    )
  })

  it('prints each row on one line, the reason cut to its first, and keeps it whole in summary.json', async () => {
    const deps = depsOf({
      scenarios: [scenario('a/x/one#s')],
      // A sweep run on the Mac, whose items are labelled mac.
      placement: 'mac',
      runOne: async () => ({
        code: 3,
        result: {
          status: 'harness-error',
          reason: 'the addon is missing\nRequire stack:\n- /ts/core.ts'
        }
      })
    })
    const { dir: sweepDir } = await runSweep(
      { stacks: 1, browserDroplets: 0 },
      deps
    )
    assert.ok(
      said.includes(
        '  harness-error\ta/x/one#s@web-chromium\tmac\tthe addon is missing'
      ),
      said.join('\n')
    )
    assert.ok(!said.some(line => line.startsWith('Require stack')))
    assert.equal(
      JSON.parse(readFileSync(join(sweepDir, 'summary.json'), 'utf8')).rows[0]
        .reason,
      'the addon is missing\nRequire stack:\n- /ts/core.ts'
    )
  })

  it("brings one stack more up with real-dictation and the caller's speech and anthropic keys when a scenario declares it, and runs that scenario on it alone", async () => {
    const speech = 'xai-speech-key-value-77'
    const anthropic = 'anthropic-dictation-key-value-99'
    const scenarios = [
      scenario('scoring/dictation/real#ball-one', {
        services: ['real-dictation'],
        secrets: ['speech'],
        surfaces: {
          'web-chromium': {
            devices: [],
            browser: { role: 'browser', needs: ['video'] }
          }
        }
      }),
      scenario('a/x/one#s'),
      scenario('a/x/two#s')
    ]
    const macRuns = []
    const deps = depsOf({
      scenarios,
      secrets: { ...SECRETS, speech, anthropic },
      stackUp: async (ctx, upOptions) => {
        deps.ups.push(upOptions)
        const n = deps.ups.length
        const file = join(dir, `handle-pool-0${n}.json`)
        writeFileSync(
          file,
          JSON.stringify({
            id: `e2e-stack-x-${n}`,
            name: `pool-0${n}`,
            origin: `https://pool-0${n}.stacks.example.test`,
            droplet: { id: 100 + n },
            services:
              upOptions.services == null
                ? ['dictation-model']
                : upOptions.services
          }),
          { mode: 0o600 }
        )
        return file
      },
      runOne: async options => {
        macRuns.push(options)
        return {
          code: 0,
          result: { status: 'passed', runner: { placement: 'mac' } }
        }
      }
    })
    const { code, dir: sweepDir } = await runSweep(
      { stacks: 2, browserDroplets: 0 },
      deps
    )
    assert.equal(code, 0)
    // Two stacks for the two plain scenarios, and the last, brought up with it, on its keys alone.
    assert.deepEqual(
      deps.ups.map(row => [row.label, row.services ?? [], row.secrets ?? {}]),
      [
        ['e2e-infra-split-s1', [], {}],
        ['e2e-infra-split-s2', [], {}],
        ['e2e-infra-split-s3', ['real-dictation'], { speech, anthropic }]
      ]
    )
    const dictation = macRuns.find(run => run.scenario === 'ball-one')
    assert.equal(
      JSON.parse(readFileSync(dictation.stackHandle, 'utf8')).name,
      'pool-03'
    )
    assert.ok(
      said.includes(
        'bringing 3 pool stack(s) of c0ffee0 up, labelled e2e-infra-split, one with real-dictation'
      )
    )
    const ledger = JSON.parse(
      readFileSync(join(sweepDir, 'ledger.json'), 'utf8')
    )
    assert.deepEqual(ledger.resources.stacks.map(row => row.services).sort(), [
      ['dictation-model'],
      ['dictation-model'],
      ['real-dictation']
    ])
    for (const key of [speech, anthropic]) {
      for (const file of ['sweep.log', 'summary.json', 'ledger.json'])
        assert.equal(
          readFileSync(join(sweepDir, file), 'utf8').includes(key),
          false,
          file
        )
      assert.equal(
        said.some(line => line.includes(key)),
        false
      )
    }
  })

  it('brings every stack up with stack-builds, log-collector and viewport-probe when items declare them, making no stack for them, and one more for real-model, with them too', async () => {
    const anthropic = 'anthropic-model-key-value-66'
    const scenarios = [
      scenario('messaging/history-recovery/segments#automatic-recovery', {
        services: ['stack-builds'],
        exclusive: true
      }),
      scenario('platform/observability/web-errors#collector-cors', {
        services: ['log-collector']
      }),
      scenario('scoring/layout/side-column#ipad', {
        services: ['viewport-probe']
      }),
      scenario('account/settings/cancel-audit#date-range')
    ]
    const sweepWith = async (extra, options = {}) => {
      const deps = depsOf({
        scenarios: [...scenarios, ...extra],
        secrets: { ...SECRETS, anthropic },
        stackUp: async (ctx, upOptions) => {
          deps.ups.push(upOptions)
          const n = deps.ups.length
          const file = join(dir, `handle-pool-0${n}.json`)
          writeFileSync(
            file,
            JSON.stringify({
              id: `e2e-stack-x-${n}`,
              name: `pool-0${n}`,
              origin: `https://pool-0${n}.teamstation.app`,
              services: ['mail-capture', ...(upOptions.services ?? [])]
            }),
            { mode: 0o600 }
          )
          return file
        },
        runOne: async () => ({
          code: 0,
          result: { status: 'passed', runner: { placement: 'mac' } }
        })
      })
      const { code } = await runSweep({ browserDroplets: 0, ...options }, deps)
      return {
        code,
        ups: deps.ups.map(row => [row.services ?? [], row.secrets ?? {}])
      }
    }
    // One plain stack, brought up with all three: no stack for any.
    assert.deepEqual(await sweepWith([]), {
      code: 0,
      ups: [[['stack-builds', 'log-collector', 'viewport-probe'], {}]]
    })
    assert.ok(
      said.includes(
        'bringing 1 pool stack(s) of c0ffee0 up, labelled e2e-infra-split'
      ),
      said.join('\n')
    )
    // With real-model: one stack more, brought up with it on the caller's key and with all three.
    const model = await sweepWith(
      [
        scenario('assistant/chat/real-model#off-topic-declined-with-no-tool', {
          services: ['real-model'],
          secrets: ['anthropic']
        })
      ],
      { stacks: 2 }
    )
    assert.deepEqual(model, {
      code: 0,
      ups: [
        [['stack-builds', 'log-collector', 'viewport-probe'], {}],
        [['stack-builds', 'log-collector', 'viewport-probe'], {}],
        [
          ['real-model', 'stack-builds', 'log-collector', 'viewport-probe'],
          { anthropic }
        ]
      ]
    })
    // A full sweep's --names: the plain stacks, real-dictation's, google-maps' and real-model's; one short blocks naming the set.
    const sets = [
      { services: ['real-dictation'] },
      { services: ['google-maps'] },
      { services: ['real-model'] }
    ]
    assert.throws(
      () =>
        stacksNeeded({
          stacks: 1,
          names: ['pool-09', 'pool-10', 'pool-11'],
          plainItems: 4,
          serviced: sets
        }),
      /--names gives 3 name\(s\), and the sweep needs 4: 1 plain stack\(s\), and one for each set of services its scenarios declare \(real-dictation; google-maps; real-model\); give 4 names/
    )
    assert.deepEqual(
      stacksNeeded({
        stacks: 1,
        names: ['pool-09', 'pool-10', 'pool-11', 'pool-12'],
        plainItems: 4,
        serviced: sets
      }),
      { plain: 1, count: 4 }
    )
  })

  it('brings one plain stack up by default and one more for each set of keyed services, as before, and names --stacks 2 when an exclusive scenario would hold the others up', async () => {
    assert.equal(sweepDefaults.stacks, 1)
    const anthropic = 'anthropic-model-key-value-66'
    const speech = 'xai-speech-key-value-77'
    const plain = [
      scenario('platform/offline/cached-screens#offline-cached-screens', {
        exclusive: true
      }),
      scenario('account/settings/cancel-audit#date-range'),
      scenario('a/x/one#s')
    ]
    const serviced = [
      scenario('assistant/chat/real-model#off-topic-declined-with-no-tool', {
        services: ['real-model'],
        secrets: ['anthropic']
      }),
      scenario('scoring/dictation/real#ball-one', {
        services: ['real-dictation'],
        secrets: ['speech']
      })
    ]
    const sweepWith = async (scenarios, options = {}) => {
      said = []
      const deps = depsOf({
        scenarios,
        secrets: { ...SECRETS, speech, anthropic }
      })
      const { code } = await runSweep(
        { stacks: sweepDefaults.stacks, browserDroplets: 0, ...options },
        deps
      )
      return { code, ups: deps.ups.map(row => row.services ?? []) }
    }
    const note =
      'one stack for 3 scenarios: 1 hold it alone while they run (platform/offline/cached-screens#offline-cached-screens@web-chromium), and the rest wait; --stacks 2 runs the rest beside them'
    // One plain stack, and one each for real-model and real-dictation, on their own keys as before.
    const swept = await sweepWith([...plain, ...serviced])
    assert.equal(swept.code, 0)
    assert.deepEqual(swept.ups, [[], ['real-model'], ['real-dictation']])
    assert.ok(
      said.some(line => line.startsWith('bringing 3 pool stack(s) of ')),
      said.join('\n')
    )
    assert.ok(said.includes(note), said.join('\n'))
    // --stacks 2 still asks for more, and the note goes.
    const two = await sweepWith([...plain, ...serviced], { stacks: 2 })
    assert.deepEqual(two.ups, [[], [], ['real-model'], ['real-dictation']])
    assert.ok(!said.includes(note), said.join('\n'))
    // With no exclusive scenario on the plain stack, nothing is said.
    await sweepWith([...plain.slice(1), ...serviced])
    assert.ok(
      !said.some(line => line.startsWith('one stack for ')),
      said.join('\n')
    )
  })

  it('says a sweep with one plain stack is held up by its exclusive scenarios only when others wait for them', () => {
    const item = (id, exclusive = false) => ({
      id,
      surface: 'web-chromium',
      exclusive
    })
    const shared = [item('a/b/c#one'), item('a/b/c#two')]
    assert.equal(
      oneStackNote({ plain: 1, plainItems: [item('a/b/x#e', true)] }),
      undefined
    )
    assert.equal(oneStackNote({ plain: 1, plainItems: shared }), undefined)
    assert.equal(
      oneStackNote({
        plain: 2,
        plainItems: [item('a/b/x#e', true), ...shared]
      }),
      undefined
    )
    assert.equal(
      oneStackNote({
        plain: 1,
        plainItems: [
          ...['e1', 'e2', 'e3', 'e4', 'e5'].map(id =>
            item(`a/b/x#${id}`, true)
          ),
          ...shared
        ]
      }),
      'one stack for 7 scenarios: 5 hold it alone while they run (a/b/x#e1@web-chromium, a/b/x#e2@web-chromium, a/b/x#e3@web-chromium, and 2 more), and the rest wait; --stacks 2 runs the rest beside them'
    )
  })

  it('brings one stack more up for each set of brought-up services its scenarios declare, each on its own keys, and runs each scenario on its set', async () => {
    const speech = 'xai-speech-key-value-77'
    const anthropic = 'anthropic-dictation-key-value-99'
    const googleMaps = 'maps-web-key-value-88'
    const scenarios = [
      scenario('scoring/dictation/real#ball-one', {
        services: ['real-dictation'],
        secrets: ['speech']
      }),
      scenario('games/info/map#google', {
        services: ['google-maps'],
        secrets: ['googleMaps']
      }),
      scenario('games/info/dictated#both', {
        services: ['google-maps', 'real-dictation'],
        secrets: ['speech', 'googleMaps']
      }),
      scenario('a/x/one#s')
    ]
    const macRuns = []
    const deps = depsOf({
      scenarios,
      secrets: { ...SECRETS, speech, anthropic, googleMaps },
      stackUp: async (ctx, upOptions) => {
        deps.ups.push(upOptions)
        const n = deps.ups.length
        const file = join(dir, `handle-pool-0${n}.json`)
        writeFileSync(
          file,
          JSON.stringify({
            id: `e2e-stack-x-${n}`,
            name: `pool-0${n}`,
            origin: `https://pool-0${n}.stacks.example.test`,
            droplet: { id: 100 + n },
            services: upOptions.services ?? ['dictation-model']
          }),
          { mode: 0o600 }
        )
        return file
      },
      runOne: async options => {
        macRuns.push(options)
        return {
          code: 0,
          result: { status: 'passed', runner: { placement: 'mac' } }
        }
      }
    })
    const { code, dir: sweepDir } = await runSweep(
      { stacks: 1, browserDroplets: 0 },
      deps
    )
    assert.equal(code, 0)
    // One plain stack, then one per set, in the order of the services' table, each with only its keys.
    const ups = deps.ups.map(row => [row.services ?? [], row.secrets ?? {}])
    assert.deepEqual(ups[0], [[], {}])
    assert.deepEqual(
      ups.slice(1).sort((a, b) => a[0].join().localeCompare(b[0].join())),
      [
        [['google-maps'], { googleMaps }],
        [['real-dictation'], { speech, anthropic }],
        [['real-dictation', 'google-maps'], { speech, anthropic, googleMaps }]
      ]
    )
    const ranOn = id =>
      JSON.parse(
        readFileSync(
          macRuns.find(run => run.scenario === id).stackHandle,
          'utf8'
        )
      ).services
    assert.deepEqual(
      [ranOn('ball-one'), ranOn('google'), ranOn('both'), ranOn('s')],
      [
        ['real-dictation'],
        ['google-maps'],
        ['real-dictation', 'google-maps'],
        ['dictation-model']
      ]
    )
    assert.ok(
      said.some(
        line =>
          line.startsWith('bringing 4 pool stack(s) of c0ffee0 up') &&
          line.includes(', one with real-dictation and google-maps')
      )
    )
    for (const key of [speech, anthropic, googleMaps]) {
      for (const file of ['sweep.log', 'summary.json', 'ledger.json'])
        assert.equal(
          readFileSync(join(sweepDir, file), 'utf8').includes(key),
          false,
          file
        )
      assert.equal(
        said.some(line => line.includes(key)),
        false
      )
    }
  })

  it('brings up a stack only for the sets whose keys the caller supplied, and says which it does not', async () => {
    const speech = 'xai-speech-key-value-77'
    const scenarios = [
      scenario('scoring/dictation/real#ball-one', {
        services: ['real-dictation'],
        secrets: ['speech']
      }),
      scenario('games/info/map#google', {
        services: ['google-maps'],
        secrets: ['googleMaps']
      }),
      scenario('games/info/dictated#both', {
        services: ['real-dictation', 'google-maps'],
        secrets: ['speech', 'googleMaps']
      })
    ]
    const deps = depsOf({
      scenarios,
      secrets: {
        ...SECRETS,
        speech,
        anthropic: 'anthropic-dictation-key-value-99'
      }
    })
    await runSweep({ stacks: 1, browserDroplets: 0 }, deps)
    // A plain stack for the two the runner blocks, and one with real-dictation.
    assert.deepEqual(
      deps.ups.map(row => row.services),
      [undefined, ['real-dictation']]
    )
    assert.ok(
      said.includes(
        "no stack is brought up with google-maps: google-maps needs the caller's googleMaps secret, which was not supplied; the scenarios that declare it are blocked"
      )
    )
    assert.ok(
      said.includes(
        "no stack is brought up with real-dictation, google-maps: google-maps needs the caller's googleMaps secret, which was not supplied; the scenarios that declare it are blocked"
      )
    )
  })

  it('brings no real-dictation stack up without the speech key, saying which, and its scenarios go to the runner, which blocks naming it', async () => {
    const scenarios = [
      scenario('scoring/dictation/real#ball-one', {
        services: ['real-dictation'],
        secrets: ['speech']
      })
    ]
    const deps = depsOf({ scenarios })
    await runSweep({ stacks: 1, browserDroplets: 0 }, deps)
    assert.deepEqual(
      deps.ups.map(row => row.services),
      [undefined]
    )
    assert.ok(
      said.includes(
        "no stack is brought up with real-dictation: real-dictation needs the caller's speech secret, which was not supplied; the scenarios that declare it are blocked"
      )
    )
  })

  it('brings no real-dictation stack up without the anthropic key, though the speech key is there, saying which', async () => {
    const speech = 'xai-speech-key-value-77'
    const scenarios = [
      scenario('scoring/dictation/real#ball-one', {
        services: ['real-dictation'],
        secrets: ['speech']
      })
    ]
    const deps = depsOf({ scenarios, secrets: { ...SECRETS, speech } })
    await runSweep({ stacks: 1, browserDroplets: 0 }, deps)
    assert.deepEqual(
      deps.ups.map(row => row.services),
      [undefined]
    )
    assert.ok(
      said.includes(
        "no stack is brought up with real-dictation: real-dictation needs the caller's anthropic secret, which was not supplied; the scenarios that declare it are blocked"
      )
    )
    assert.equal(
      said.some(line => line.includes(speech)),
      false
    )
  })

  it('keeps every secret out of the log and the summary', async () => {
    const deps = depsOf({
      scenarios: [scenario('a/x/one#s')],
      runOne: async () => ({
        code: 1,
        result: { status: 'failed', reason: `saw ${SECRETS.jev}` }
      })
    })
    const { dir: sweepDir } = await runSweep(
      { stacks: 1, browserDroplets: 0 },
      deps
    )
    for (const file of ['sweep.log', 'summary.json']) {
      const text = readFileSync(join(sweepDir, file), 'utf8')
      for (const value of Object.values(SECRETS))
        assert.ok(!text.includes(value), `${file} holds a secret`)
    }
    chmodSync(sweepDir, 0o700)
  })

  it("clears a run past its ceiling's --fault on its stack with the stack's bearer token before the next item on that stack starts", async () => {
    const order = []
    const server = await faultServer({
      onCall: call => order.push(`${call.method} ${call.path} ${call.body}`)
    })
    try {
      const deps = depsOf({
        scenarios: [
          scenario('a/x/hang#hang', {
            minutes: 9,
            surfaces: deviceSurface(ios())
          }),
          scenario('a/x/next#next', {
            minutes: 1,
            surfaces: deviceSurface(ios())
          })
        ],
        stackUp: async () => {
          const file = join(dir, 'handle-pool-01.json')
          writeFileSync(
            file,
            JSON.stringify({
              id: 'e2e-stack-x-1',
              name: 'pool-01',
              origin: 'https://pool-01.stacks.example.test',
              faults: { url: server.url, token: 'fault-token-1' },
              services: []
            }),
            { mode: 0o600 }
          )
          return file
        },
        runOne: async options => {
          order.push(`start ${options.scenario}`)
          if (options.scenario === 'hang') return await new Promise(() => {})
          return {
            code: 0,
            result: { status: 'passed', runner: { placement: 'mac' } }
          }
        },
        // The hung run's ceiling (9 min, one role: 47 min) comes at once; the other's never.
        ceilingSleep: async ms =>
          ms === 47 * 60_000 ? undefined : await new Promise(() => {}),
        loadMasonClient: () => ({
          Mason: {
            connect: async () => ({
              devices: async () => [
                meshDevice('IPHONE1'),
                meshDevice('IPHONE2')
              ],
              close: async () => {}
            })
          }
        })
      })
      deps.config = { ...deps.config, stackSlots: 1 }
      deps.sleep = () => new Promise(resolve => setImmediate(resolve))
      const { code, summary } = await runSweep(
        { stacks: 1, browserDroplets: 0, fault: 'drop-socket' },
        deps
      )
      assert.deepEqual(order, [
        'start hang',
        'PUT /__e2e/fault {"fault":null}',
        'start next'
      ])
      assert.deepEqual(
        server.calls.map(call => call.authorization),
        ['Bearer fault-token-1']
      )
      assert.deepEqual(
        summary.rows.map(row => [row.key, row.status]),
        [
          ['a/x/hang#hang@ios-app', 'harness-error'],
          ['a/x/next#next@ios-app', 'passed']
        ]
      )
      assert.match(
        summary.rows[0].reason,
        /^ran past its ceiling of 47 min .*; the sweep ended it and released what it held$/
      )
      assert.equal(code, 1)
      assert.ok(
        said.includes(
          'ceiling a/x/hang#hang@ios-app: ran past 47 min; the sweep ended it and released what it held'
        )
      )
    } finally {
      await server.close()
    }
  })

  it('ends the items still pending once its one stack is retired after a run past its ceiling, lists the mesh no more, lets a run still going keep its row, and writes its summary', async () => {
    let listings = 0
    let finishB
    // The stack's fault server is down: the fault cannot be cleared, so the stack is retired.
    const down = await faultServer({ status: 500 })
    const deps = depsOf({
      stackUp: async () => {
        const file = join(dir, 'handle-pool-01.json')
        writeFileSync(
          file,
          JSON.stringify({
            id: 'e2e-stack-x-1',
            name: 'pool-01',
            origin: 'https://pool-01.stacks.example.test',
            faults: { url: down.url, token: 'fault-token-1' },
            services: []
          }),
          { mode: 0o600 }
        )
        return file
      },
      scenarios: [
        scenario('a/x/hang#hang', {
          minutes: 9,
          surfaces: deviceSurface(ios())
        }),
        scenario('a/x/going#going', {
          minutes: 8,
          surfaces: deviceSurface(ios())
        }),
        scenario('a/x/left#left', {
          minutes: 1,
          surfaces: deviceSurface(ios())
        })
      ],
      runOne: async options => {
        if (options.scenario === 'hang') return await new Promise(() => {})
        if (options.scenario === 'going')
          await new Promise(resolve => (finishB = resolve))
        return {
          code: 0,
          result: { status: 'passed', runner: { placement: 'mac' } }
        }
      },
      ceilingSleep: async ms =>
        ms === 47 * 60_000 ? undefined : await new Promise(() => {}),
      loadMasonClient: () => ({
        Mason: {
          connect: async () => ({
            devices: async () => {
              listings++
              return [
                meshDevice('IPHONE1'),
                meshDevice('IPHONE2'),
                meshDevice('IPHONE3')
              ]
            },
            close: async () => {}
          })
        }
      })
    })
    // The fault server is closed even when an assertion fails, so no open handle keeps the test process alive.
    try {
      deps.config = { ...deps.config, stackSlots: 2 }
      deps.sleep = () => new Promise(resolve => setImmediate(resolve))
      const sweeping = runSweep(
        { stacks: 1, browserDroplets: 0, fault: 'drop-socket' },
        deps
      )
      for (
        let i = 0;
        i < 500 && !said.some(line => line.startsWith('retired pool-01'));
        i++
      )
        await new Promise(resolve => setImmediate(resolve))
      for (let i = 0; i < 30; i++)
        await new Promise(resolve => setImmediate(resolve))
      const listed = listings
      for (let i = 0; i < 30; i++)
        await new Promise(resolve => setImmediate(resolve))
      assert.equal(listings, listed, 'no listing once every stack is retired')
      finishB()
      const { code, summary, dir: sweepDir } = await sweeping
      assert.deepEqual(
        summary.rows.map(row => [row.key, row.status, row.reason]),
        [
          [
            'a/x/hang#hang@ios-app',
            'harness-error',
            "ran past its ceiling of 47 min (max(10 min, 3 × the manifest's 9 min) + 1 × the 20 min device wait); the sweep ended it and released what it held; the stack's fault could not be cleared, so pool-01 takes no more items"
          ],
          ['a/x/going#going@ios-app', 'passed', undefined],
          ['a/x/left#left@ios-app', 'harness-error', ALL_RETIRED]
        ]
      )
      assert.equal(code, 1)
      assert.ok(existsSync(join(sweepDir, 'summary.json')))
      assert.ok(
        said.some(line =>
          /^ceiling a\/x\/hang#hang@ios-app: the stack's fault could not be cleared: PUT http:\/\/127\.0\.0\.1:\d+\/__e2e\/fault answered 500$/.test(
            line
          )
        )
      )
    } finally {
      await down.close()
    }
  })
})

describe('the sweep’s builds', () => {
  it('hands each lookup the runner’s state directory, as a lone run’s, so a refused run read still passes over its own variant runs', async () => {
    const lookups = []
    const obtainBuild = async lookup => {
      lookups.push(lookup)
      return { id: 7 }
    }
    const items = [
      {
        apps: ['teamstation-android'],
        roles: [{ role: 'a', needs: ['android-phone'] }]
      }
    ]
    const { builds } = sweepBuilds(items, {
      apps: { 'teamstation-android': 'app.teamstation.develop' },
      target: { origin: 'https://m' },
      env: { MASON_BUILD_API_KEY: 'build-key' },
      appBuild: {
        commit: 'a'.repeat(40),
        branches: ['paul/x'],
        refs: ['paul/x']
      },
      stateDir: '/state',
      deps: { obtainBuild }
    })
    await Promise.all([...builds.values()].map(slot => slot.promise ?? slot))
    assert.equal(lookups.length, 1)
    assert.equal(lookups[0].stateDir, '/state')
    assert.equal(lookups[0].appId, 'app.teamstation.develop')
  })
})

describe('the sweep’s variant runs', () => {
  const C = 'c'.repeat(40)
  const B = 'b'.repeat(40)
  const appBuild = { commit: C, branches: ['paul/x'], refs: ['paul/x'] }
  let checkout
  beforeEach(() => {
    checkout = mkdtempSync(join(tmpdir(), 'e2e-sweep-variants-'))
    mkdirSync(join(checkout, 'e2e'))
    writeFileSync(
      join(checkout, 'e2e', 'baselines.json'),
      JSON.stringify({ 'native-upgrade-baseline': { sha: B } })
    )
  })
  afterEach(() => rmSync(checkout, { recursive: true, force: true }))
  const phone = platform => ({ role: 'phone', needs: [`${platform}-phone`] })
  const items = [
    { scenario: 's', apps: ['teamstation-bench-ios'], roles: [phone('ios')] },
    // The spec's installs, in place of its apps: the baseline first, then the ordinary build.
    {
      scenario: 'upgrade',
      apps: ['teamstation-android'],
      installs: { upgrade: { phone: ['teamstation-baseline', 'teamstation'] } },
      roles: [phone('android')]
    },
    {
      scenario: 's',
      apps: ['button-icons-fixture-android'],
      roles: [phone('android')]
    },
    { scenario: 's', apps: ['teamstation-stack-ios'], roles: [phone('ios')] },
    {
      scenario: 's',
      apps: ['teamstation-stack-android'],
      services: ['google-maps'],
      roles: [phone('android')]
    }
  ]
  const started = (options = {}) => {
    const requests = []
    const said = []
    const rows = sweepVariants({
      items,
      appBuild,
      checkout,
      target: { origin: 'https://m' },
      env: { MASON_BUILD_API_KEY: 'build-key' },
      stateDir: '/state',
      variantRuns: new Map(),
      deps: {
        variantRun: async (request, runOptions) => {
          requests.push({
            request,
            requested: runOptions.requested,
            key: runOptions.key
          })
          return { id: `run-${requests.length}`, status: 'succeeded' }
        }
      },
      say: line => said.push(line),
      ...options
    })
    return { rows, requests, said }
  }

  it('hands each build and variant run why its commit has no branch, for a commit the checkout lacks, and a baseline none', async () => {
    const unknown = { ...appBuild, branches: [], noBranch: 'fetch it' }
    const { requests } = started({ appBuild: unknown })
    assert.deepEqual(
      requests.map(({ request }) => [request.kind, request.noBranch]),
      [
        ['teamstation-bench-ios', 'fetch it'],
        ['teamstation-baseline-android', undefined],
        ['button-icons-fixture-android', 'fetch it']
      ]
    )
    const reasons = []
    const { builds } = sweepBuilds(items, {
      apps: { 'teamstation-android': 'app.x' },
      target: { origin: 'https://m' },
      env: { MASON_BUILD_API_KEY: 'build-key' },
      appBuild: unknown,
      deps: {
        obtainBuild: async (lookup, { noBranch }) => {
          reasons.push(noBranch)
          return { id: 1 }
        }
      }
    })
    await Promise.all(builds.values())
    assert.deepEqual(reasons, ['fetch it'])
  })

  it('starts the kinds made at the commit, the baseline at its pin, and no per-stack kind, without a stack', async () => {
    const { rows, requests } = started()
    assert.deepEqual(
      rows.map(row => row.what),
      [
        'teamstation-bench-ios',
        'teamstation-baseline-android',
        'button-icons-fixture-android'
      ]
    )
    assert.deepEqual(
      requests.map(({ request }) => [
        request.kind,
        request.workflow,
        request.commit,
        request.branches,
        request.params
      ]),
      [
        [
          'teamstation-bench-ios',
          'build',
          C,
          ['paul/x'],
          { chatBench: 'true' }
        ],
        [
          'teamstation-baseline-android',
          'build',
          B,
          ['develop'],
          { seat: 'production' }
        ],
        ['button-icons-fixture-android', 'icon-fixture', C, ['paul/x'], {}]
      ]
    )
    assert.equal(requests[0].key, 'build-key')
    assert.equal((await rows[0].run).id, 'run-1')
  })

  it("starts a stack's per-stack kinds for the items it may take, at the app's commit with its host as the seat", () => {
    const plain = {
      name: 's1',
      origin: 'https://s1.example.test',
      commit: 'd'.repeat(40),
      services: ['stack-builds']
    }
    const { rows, requests } = started({ stack: plain })
    assert.deepEqual(
      rows.map(row => row.what),
      ['teamstation-stack-ios for s1']
    )
    assert.deepEqual(requests[0].request.params, { seat: 's1.example.test' })
    assert.equal(requests[0].request.commit, C)
    const maps = started({
      stack: {
        name: 's2',
        origin: 'https://s2.example.test',
        services: ['google-maps']
      }
    })
    assert.deepEqual(
      maps.rows.map(row => row.what),
      ['teamstation-stack-ios for s2', 'teamstation-stack-android for s2']
    )
    assert.equal(maps.requests[1].request.commit, C)
  })

  it("starts a per-stack item's runs on the first stack up that may take it alone, and StackSlots runs it there while that stack is live", () => {
    const crashes = {
      id: 'app-crashes',
      surface: 'native',
      scenario: 'app-crashes',
      apps: ['teamstation-stack-ios', 'teamstation-stack-android'],
      services: ['log-collector'],
      roles: [phone('ios'), phone('android')]
    }
    const homes = new Map()
    const variantRuns = new Map()
    const requests = []
    const stacks = ['s1', 's2', 's3'].map(name => ({
      name,
      origin: `https://${name}.example.test`,
      services: ['stack-builds', 'log-collector']
    }))
    const rows = stacks.flatMap(stack =>
      sweepVariants({
        items: [crashes],
        stack,
        appBuild,
        checkout,
        target: { origin: 'https://m' },
        env: { MASON_BUILD_API_KEY: 'build-key' },
        stateDir: '/state',
        variantRuns,
        homes,
        deps: {
          variantRun: async request => {
            requests.push(request)
            return { id: 'r', status: 'succeeded' }
          }
        }
      })
    )
    assert.deepEqual(
      rows.map(row => row.what),
      ['teamstation-stack-ios for s1', 'teamstation-stack-android for s1']
    )
    assert.deepEqual(
      requests.map(request => request.params.seat),
      ['s1.example.test', 's1.example.test']
    )
    assert.deepEqual([...homes], [['app-crashes@native', 's1']])
    // Placed on its home alone, waiting while it is full; any stack once it is retired.
    const slots = new StackSlots(
      stacks.map((stack, i) => ({
        name: stack.name,
        services: stack.services,
        file: `/h/${i}`
      })),
      1,
      { homes }
    )
    const other = slots.tryTake({ id: 'plain', surface: 'web', services: [] })
    assert.equal(other.stack.name, 's1')
    assert.equal(slots.tryTake(crashes), undefined)
    other.release()
    const placed = slots.tryTake(crashes)
    assert.equal(placed.stack.name, 's1')
    placed.release()
    slots.retire({ name: 's1' })
    assert.equal(slots.tryTake(crashes).stack.name, 's2')
  })

  it('says a kind whose request is Blocked and leaves it to the run, and starts nothing without a target or the build key', () => {
    rmSync(join(checkout, 'e2e', 'baselines.json'))
    const { rows, said } = started()
    assert.deepEqual(
      rows.map(row => row.what),
      ['teamstation-bench-ios', 'button-icons-fixture-android']
    )
    assert.ok(
      said.some(
        line =>
          line.startsWith(
            'variant teamstation-baseline-android: not started ('
          ) && line.endsWith('; the runs that install it block on it')
      ),
      said.join('\n')
    )
    assert.deepEqual(started({ env: {} }).rows, [])
    assert.deepEqual(started({ target: undefined }).rows, [])
  })
})

describe('a sweep’s directory', () => {
  it('is one sweep’s alone: a sweep started in the same second takes the next second’s, and a --dir is the caller’s', async () => {
    const root = mkdtempSync(join(tmpdir(), 'e2e-sweep-claim-'))
    try {
      let at = Date.parse('2026-12-03T02:04:07.100Z')
      const clock = {
        now: () => new Date(at),
        sleep: async ms => (at += ms),
        make: (name, stamp) => ({ id: name, stamp, state: 'starting' })
      }
      const runs = join(root, 'runs')
      const first = await claimSweepDir(undefined, runs, clock)
      const second = await claimSweepDir(undefined, runs, clock)
      assert.deepEqual(
        [first.dir, second.dir],
        [
          join(runs, 'e2e-sweep-20261203-020407'),
          join(runs, 'e2e-sweep-20261203-020408')
        ]
      )
      assert.equal(second.ledger.stamp, '20261203-020408')
      assert.equal(
        JSON.parse(readFileSync(join(first.dir, 'ledger.json'), 'utf8')).id,
        'e2e-sweep-20261203-020407'
      )
      // A directory with no ledger yet (a checkout made ahead) is free.
      mkdirSync(join(runs, 'e2e-sweep-20261203-020410'), { recursive: true })
      at = Date.parse('2026-12-03T02:04:10Z')
      assert.equal(
        (await claimSweepDir(undefined, runs, clock)).dir,
        join(runs, 'e2e-sweep-20261203-020410')
      )
      // The caller's --dir is used, its ledger written over.
      const own = join(root, 'mine')
      assert.equal((await claimSweepDir(own, runs, clock)).dir, own)
      assert.equal((await claimSweepDir(own, runs, clock)).dir, own)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})

/**
 * Time that moves only when the test says: `sleep` waits on it, `run()`
 * wakes each sleeper in time order, letting the work it starts settle
 * between, until nothing sleeps before `until`.
 */
const virtualTime = () => {
  let now = 0
  const timers = []
  const settle = async () => {
    for (let i = 0; i < 30; i++)
      await new Promise(resolve => setImmediate(resolve))
  }
  return {
    clock: () => now,
    sleep: ms => new Promise(resolve => timers.push({ at: now + ms, resolve })),
    settle,
    run: async (until = Infinity) => {
      for (;;) {
        await settle()
        timers.sort((a, b) => a.at - b.at)
        if (timers.length === 0 || timers[0].at > until) return
        const next = timers.shift()
        now = next.at
        next.resolve()
      }
    }
  }
}

const MINUTE = 60_000

describe('the run ceiling', () => {
  let dir
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'e2e-ceiling-'))
  })
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true })
    // A sweep's readied Mason home (fakeReadyLocalDaemon sets this process's) goes with its test.
    delete process.env.MASON_DAEMON_HOME
  })

  const phone = (role = 'app') => ios(['ios-phone'], 'never', role)
  const deviceItem = (id, minutes, roles = [phone()]) =>
    itemsOf([scenario(id, { minutes, surfaces: deviceSurface(...roles) })])[0]
  const handleAt = (name, faults) => {
    const file = join(dir, `${name}.json`)
    writeFileSync(
      file,
      JSON.stringify({
        id: `e2e-stack-${name}`,
        name,
        origin: `https://${name}.stacks.example.test`,
        ...(faults == null ? {} : { faults })
      })
    )
    return file
  }
  const base = {
    checkout: '/ts',
    apps: {},
    secrets: {},
    runDir: '/r/1',
    runId: 'm1',
    config: { deviceWaitMinutes: 20 }
  }

  it('is max(10 min, 3 × the manifest minutes), plus the device wait once per role', () => {
    assert.deepEqual(
      [1, 3, 8].map(minutes => runCeilingMs(minutes) / MINUTE),
      [10, 10, 24]
    )
    assert.equal(runCeilingMs(1, 20) / MINUTE, 30)
    assert.equal(runCeilingMs(4, 2 * 20) / MINUTE, 52)
    assert.equal(runCeilingMs(undefined) / MINUTE, 10)
    assert.equal(
      ceilingReason({ minutes: 4 }, { roles: 2, minutes: 20 }),
      "ran past its ceiling of 52 min (max(10 min, 3 × the manifest's 4 min) + 2 × the 20 min device wait); the sweep ended it and released what it held"
    )
    assert.equal(
      ceilingReason({ minutes: 1 }, {}, 'e2e-browser-01'),
      "ran past its ceiling of 10 min (max(10 min, 3 × the manifest's 1 min)) on e2e-browser-01; the sweep ended it and released what it held"
    )
  })

  it("gives a run the device wait once per role and once for its Mason browser, the settings' wait or 20 minutes", async () => {
    const asked = async (item, config) => {
      const waits = []
      await runItem(item, {
        ...base,
        config,
        stackHandle: '/h',
        ceilingSleep: ms => {
          waits.push(ms)
          return new Promise(() => {})
        },
        deps: {
          runOne: async () => ({ code: 0, result: { status: 'passed' } })
        }
      })
      return waits[0] / MINUTE
    }
    assert.equal(
      await asked(deviceItem('a/x/one#s', 1), { deviceWaitMinutes: 20 }),
      30
    )
    assert.equal(
      await asked(deviceItem('a/x/two#s', 1, [phone('a'), phone('b')]), {
        deviceWaitMinutes: 20
      }),
      50
    )
    assert.equal(
      // A browser-only row may wait for a Mason browser another holder has.
      await asked(itemsOf([scenario('a/x/web#s', { minutes: 1 })])[0], {
        deviceWaitMinutes: 20
      }),
      30
    )
    assert.equal(
      await asked(deviceItem('a/x/one#s', 1), { deviceWaitMinutes: 5 }),
      15
    )
    // A web-chromium row with no browser need still leases a Mason browser.
    assert.equal(
      await asked(
        itemsOf([
          scenario('a/x/plain#s', {
            minutes: 1,
            surfaces: { 'web-chromium': { devices: [] } }
          })
        ])[0],
        { deviceWaitMinutes: 20 }
      ),
      30
    )
    assert.equal(await asked(deviceItem('a/x/one#s', 1), {}), 30)
  })

  it('never ends a run still waiting for a busy device: its wait answers the row', async () => {
    const time = virtualTime()
    const waiting =
      'app: no free physical ios-phone within 20 min (asked: node-m)'
    // Manifest 1 min, one role: still procuring at 15 min, past the 10 min floor, blocked by its own wait.
    const one = runItem(deviceItem('a/x/one#s', 1), {
      ...base,
      stackHandle: '/h',
      clock: time.clock,
      ceilingSleep: time.sleep,
      deps: {
        runOne: async () => {
          await time.sleep(15 * MINUTE)
          return { code: 2, result: { status: 'blocked', reason: waiting } }
        }
      }
    })
    await time.run()
    assert.deepEqual(
      [(await one).status, (await one).reason, (await one).seconds],
      ['blocked', waiting, 15 * 60]
    )
    // Manifest 4 min, two roles: the second still waiting at 35 min, past the one-wait ceiling of 32, ends blocked at 40.
    const later = virtualTime()
    const two = runItem(deviceItem('a/x/two#s', 4, [phone('a'), phone('b')]), {
      ...base,
      stackHandle: '/h',
      clock: later.clock,
      ceilingSleep: later.sleep,
      deps: {
        runOne: async () => {
          await later.sleep(20 * MINUTE)
          await later.sleep(20 * MINUTE)
          return {
            code: 2,
            result: { status: 'blocked', reason: `b: ${waiting}` }
          }
        }
      }
    })
    await later.run(35 * MINUTE)
    assert.equal(later.clock(), 20 * MINUTE)
    await later.run()
    const row = await two
    assert.deepEqual(
      [row.status, row.reason, row.ceiling],
      ['blocked', `b: ${waiting}`, undefined]
    )
  })

  it('ends a run that never settles at its ceiling: a harness error, its holds released, a later rejection swallowed', async () => {
    const time = virtualTime()
    const sweepHeld = new HeldReleases()
    const said = []
    const letGo = []
    let rejectLater
    let runHeld
    const unhandled = []
    const onUnhandled = reason => unhandled.push(reason)
    process.on('unhandledRejection', onUnhandled)
    try {
      const ended = runItem(deviceItem('a/x/hang#s', 2), {
        ...base,
        stackHandle: handleAt('pool-01'),
        stackName: 'pool-01',
        clock: time.clock,
        ceilingSleep: time.sleep,
        say: line => said.push(line),
        deps: {
          run: { held: sweepHeld },
          runOne: (options, deps) => {
            // The run holds a lease, in its own registry, and is never heard from again.
            runHeld = deps.held
            deps.held.add(async () => letGo.push('lease'))
            assert.notEqual(deps.held, sweepHeld)
            return new Promise((resolve, reject) => (rejectLater = reject))
          }
        }
      })
      await time.settle()
      assert.equal(
        sweepHeld.held.size,
        1,
        "the run's registry is on the sweep's"
      )
      await time.run()
      const row = await ended
      assert.equal(time.clock(), 30 * MINUTE)
      assert.deepEqual(
        [
          row.key,
          row.status,
          row.code,
          row.ceiling,
          row.stackTainted,
          row.seconds
        ],
        ['a/x/hang#s@ios-app', 'harness-error', 3, true, undefined, 30 * 60]
      )
      assert.equal(
        row.reason,
        "ran past its ceiling of 30 min (max(10 min, 3 × the manifest's 2 min) + 1 × the 20 min device wait); the sweep ended it and released what it held"
      )
      assert.deepEqual(letGo, ['lease'])
      assert.equal(
        runHeld.abandoned.signal.aborted,
        true,
        'its stack calls are refused from now on'
      )
      assert.equal(sweepHeld.held.size, 0)
      assert.ok(
        said.includes(
          'ceiling a/x/hang#s@ios-app: ran past 30 min; the sweep ended it and released what it held'
        )
      )
      rejectLater(new Error('the abandoned run gave up at last'))
      await time.settle()
      assert.deepEqual(unhandled, [])
    } finally {
      process.off('unhandledRejection', onUnhandled)
    }
  })

  it('keeps the hub outage a run past its ceiling was still riding out on its row, so the sweep runs a shared one again', async () => {
    const time = virtualTime()
    const outage = {
      code: 'DAEMON_UNAVAILABLE',
      call: 'the hub lease',
      during: 'setup'
    }
    const ended = runItem(deviceItem('a/x/rode#s', 1), {
      ...base,
      stackHandle: handleAt('pool-01'),
      clock: time.clock,
      ceilingSleep: time.sleep,
      deps: {
        runOne: (options, deps) => {
          // A blip it recovered from at once, then a hub restart it was still riding out when its ceiling came.
          deps.held.noteOutage({
            code: 'PEER_UNAVAILABLE',
            call: 'the hub attach'
          })({ ms: 2_000 })
          deps.held.noteOutage({
            code: 'DAEMON_UNAVAILABLE',
            call: 'the hub lease'
          })
          return new Promise(() => {})
        }
      }
    })
    await time.run()
    const row = await ended
    assert.deepEqual(
      [row.status, row.ceiling, row.hubOutage],
      ['harness-error', true, outage]
    )
    assert.match(
      row.reason,
      /released what it held; it rode out the hub being away \(DAEMON_UNAVAILABLE\) during the hub lease$/
    )
    assert.equal(
      outageRetry(deviceItem('a/x/rode#s', 1), row),
      'the hub was away (DAEMON_UNAVAILABLE) during the hub lease, before the scenario began'
    )
  })

  it('names no outage for a run that rode out a short blip and hung later for its own reasons, so the sweep does not run it again', async () => {
    for (const exclusive of [false, true]) {
      const time = virtualTime()
      const item = { ...deviceItem('a/x/blip#s', 1), exclusive }
      const ended = runItem(item, {
        ...base,
        stackHandle: handleAt('pool-01'),
        clock: time.clock,
        ceilingSleep: time.sleep,
        deps: {
          runOne: (options, deps) => {
            // A blip while it connected, ridden out in seconds; then the scenario hangs on its own.
            deps.held.noteOutage({
              code: 'DAEMON_UNAVAILABLE',
              call: 'connecting to the hub node-m:7541'
            })({ ms: 4_000 })
            deps.held.enter('scenario')
            return new Promise(() => {})
          }
        }
      })
      await time.run()
      const row = await ended
      assert.deepEqual(
        [row.status, row.ceiling, row.hubOutage],
        ['harness-error', true, undefined]
      )
      assert.doesNotMatch(row.reason, /rode out/)
      assert.equal(outageRetry(item, row), undefined)
    }
  })

  it('names the phase an exclusive run was abandoned in, not the one its outage was in: one abandoned mid-scenario is not run again', async () => {
    const time = virtualTime()
    const item = { ...deviceItem('a/x/whole#s', 1), exclusive: true }
    const ended = runItem(item, {
      ...base,
      stackHandle: handleAt('pool-01'),
      clock: time.clock,
      ceilingSleep: time.sleep,
      deps: {
        runOne: (options, deps) => {
          // A five-minute ride-out during setup, long enough to explain the ceiling; then the scenario began and changed the stack.
          deps.held.noteOutage({
            code: 'DAEMON_UNAVAILABLE',
            call: 'the hub lease'
          })({ ms: 5 * MINUTE })
          deps.held.enter('scenario')
          return new Promise(() => {})
        }
      }
    })
    await time.run()
    const row = await ended
    assert.deepEqual(row.hubOutage, {
      code: 'DAEMON_UNAVAILABLE',
      call: 'the hub lease',
      during: 'scenario'
    })
    assert.equal(outageRetry(item, row), undefined)
    // A shared one abandoned the same way may run again, mid-scenario.
    assert.equal(
      outageRetry({ ...item, exclusive: false }, row),
      'the hub was away (DAEMON_UNAVAILABLE) during the hub lease, mid-scenario'
    )
  })

  it("retires the stack of a run abandoned while it restored a dump world over the stack's ssh", async () => {
    const time = virtualTime()
    const said = []
    const ended = runItem(deviceItem('a/x/restoring#s', 1), {
      ...base,
      stackHandle: handleAt('pool-01'),
      stackName: 'pool-01',
      clock: time.clock,
      ceilingSleep: time.sleep,
      say: line => said.push(line),
      deps: {
        runOne: (options, deps) => {
          // Its pg_restore hangs: abandoned, it may still write over the next item's data.
          deps.held.enter('restore')
          return new Promise(() => {})
        }
      }
    })
    await time.run()
    const row = await ended
    assert.deepEqual(
      [row.status, row.ceiling, row.stackTainted],
      ['harness-error', true, true]
    )
    assert.match(
      row.reason,
      /; it was restoring a dump world, which may still write over pool-01, so pool-01 takes no more items$/
    )
    assert.ok(
      said.includes(
        'ceiling a/x/restoring#s@ios-app: abandoned while restoring a dump world on the stack, which it may still write over'
      )
    )
  })

  it('goes on when what a run past its ceiling held is never let go of, saying so', async () => {
    const time = virtualTime()
    const said = []
    const ended = runItem(deviceItem('a/x/hang#s', 2), {
      ...base,
      stackHandle: handleAt('pool-01'),
      clock: time.clock,
      ceilingSleep: time.sleep,
      releaseSleep: time.sleep,
      say: line => said.push(line),
      deps: {
        runOne: (options, deps) => {
          // The hub stopped answering: the run hangs, and so does its lease's release.
          deps.held.add(() => new Promise(() => {}))
          return new Promise(() => {})
        }
      }
    })
    await time.run()
    const row = await ended
    assert.equal(
      time.clock(),
      32 * MINUTE,
      'the ceiling (30 min), then two minutes for the release'
    )
    assert.deepEqual([row.status, row.ceiling], ['harness-error', true])
    assert.match(
      row.reason,
      /released what it held; letting go of what it held did not finish within 120 s$/
    )
    assert.ok(
      said.includes(
        'ceiling a/x/hang#s@ios-app: letting go of what the run held did not finish within 120 s; the sweep goes on'
      )
    )
  })

  it('leaves a run under its ceiling alone, and a stopped sweep still releases a running run through its registry', async () => {
    const sweepHeld = new HeldReleases()
    const letGo = []
    let finish
    const running = runItem(deviceItem('a/x/one#s', 1), {
      ...base,
      stackHandle: '/h',
      ceilingSleep: () => new Promise(() => {}),
      deps: {
        run: { held: sweepHeld },
        runOne: async (options, deps) => {
          deps.held.add(async () => letGo.push('lease'))
          await new Promise(resolve => (finish = resolve))
          return { code: 0, result: { status: 'passed' } }
        }
      }
    })
    await new Promise(resolve => setImmediate(resolve))
    await sweepHeld.releaseAll()
    assert.deepEqual(letGo, ['lease'])
    finish()
    const row = await running
    assert.deepEqual(
      [row.status, row.reason, row.ceiling],
      ['passed', undefined, undefined]
    )
    // A run that begins once the sweep has stopped finds its own registry stopped too.
    let stopped
    await runItem(deviceItem('a/x/two#s', 1), {
      ...base,
      stackHandle: '/h',
      deps: {
        run: { held: sweepHeld },
        runOne: async (options, deps) => {
          stopped = deps.held.stopped
          return { code: 2, result: { status: 'blocked' } }
        }
      }
    })
    assert.equal(stopped, true)
  })

  it("clears the stack's fault with its bearer token, and says why when it cannot", async () => {
    const server = await faultServer()
    try {
      const said = []
      assert.equal(
        await clearStackFault({
          file: handleAt('pool-01', {
            url: server.url,
            token: 'fault-token-1'
          }),
          fault: 'drop-socket',
          say: line => said.push(line)
        }),
        undefined
      )
      assert.deepEqual(server.calls, [
        {
          method: 'PUT',
          path: '/__e2e/fault',
          authorization: 'Bearer fault-token-1',
          body: '{"fault":null}'
        }
      ])
      assert.deepEqual(said, ['cleared the fault on pool-01'])
      // No slash at the end of the url: the route is still under it.
      await clearStackFault({
        file: handleAt('pool-02', {
          url: server.url.replace(/\/$/, ''),
          token: 't'
        })
      })
      assert.equal(server.calls.at(-1).path, '/__e2e/fault')
    } finally {
      await server.close()
    }
    const down = await faultServer({ status: 503 })
    try {
      assert.match(
        await clearStackFault({
          file: handleAt('pool-03', { url: down.url, token: 't' }),
          fault: 'drop-socket'
        }),
        /^PUT http:\/\/127\.0\.0\.1:\d+\/__e2e\/fault answered 503$/
      )
      assert.match(
        await clearStackFault({
          file: handleAt('pool-03', { url: down.url, token: 't' }),
          exclusive: true
        }),
        /^PUT http:\/\/127\.0\.0\.1:\d+\/__e2e\/fault answered 503$/
      )
      // A shared item in a sweep with no --fault could set none: the failed clear is said, and the stack kept.
      const said = []
      assert.equal(
        await clearStackFault({
          file: handleAt('pool-03', { url: down.url, token: 't' }),
          say: line => said.push(line)
        }),
        undefined
      )
      assert.match(
        said[0],
        /^could not clear the fault on pool-03 \(PUT http:\/\/127\.0\.0\.1:\d+\/__e2e\/fault answered 503\); the run could set none, so the stack is kept$/
      )
    } finally {
      await down.close()
    }
    assert.match(
      await clearStackFault({
        file: handleAt('pool-04', {
          url: 'http://127.0.0.1:9/__e2e/',
          token: 't'
        }),
        fault: 'drop-socket',
        fetchFn: async () => Promise.reject(new Error('connect ECONNREFUSED'))
      }),
      /: connect ECONNREFUSED$/
    )
    // No fault server: nothing can have been set, whatever the sweep's --fault.
    assert.equal(
      await clearStackFault({ file: handleAt('pool-05') }),
      undefined
    )
    assert.equal(
      await clearStackFault({ file: handleAt('pool-06'), exclusive: true }),
      undefined
    )
    assert.match(
      await clearStackFault({ file: join(dir, 'gone.json') }),
      /^its handle could not be read: /
    )
  })

  it("resets an exclusive run's Jev and pages stand-ins after its fault, a missing stand-in being nothing to reset, and says why a reset failed", async () => {
    const server = await faultServer({
      statusOf: call => (call.path === '/__e2e/pages' ? 404 : 200)
    })
    try {
      const said = []
      assert.equal(
        await clearStackFault({
          file: handleAt('pool-01', { url: server.url, token: 't' }),
          exclusive: true,
          say: line => said.push(line)
        }),
        undefined
      )
      assert.deepEqual(
        server.calls.map(call => [call.path, call.body, call.authorization]),
        [
          ['/__e2e/fault', '{"fault":null}', 'Bearer t'],
          ['/__e2e/jev', '{}', 'Bearer t'],
          ['/__e2e/pages', '{}', 'Bearer t']
        ]
      )
      assert.deepEqual(said, [
        'cleared the fault on pool-01, and reset its Jev and pages stand-ins'
      ])
      // A run that shared its stack scripted nothing of the stack's whole: only the fault is cleared.
      server.calls.length = 0
      await clearStackFault({
        file: handleAt('pool-02', { url: server.url, token: 't' })
      })
      assert.deepEqual(
        server.calls.map(call => call.path),
        ['/__e2e/fault']
      )
    } finally {
      await server.close()
    }
    const jevDown = await faultServer({
      statusOf: call => (call.path === '/__e2e/jev' ? 500 : 200)
    })
    try {
      assert.match(
        await clearStackFault({
          file: handleAt('pool-03', { url: jevDown.url, token: 't' }),
          exclusive: true
        }),
        /^PUT http:\/\/127\.0\.0\.1:\d+\/__e2e\/jev answered 500$/
      )
    } finally {
      await jevDown.close()
    }
  })

  it('retires a stack: no item takes it, a service item falls to a live stack, waiters wake, and take throws once none is left', async () => {
    const stacks = new StackSlots(
      [
        { name: 'pool-01', services: [], file: '/h/1' },
        { name: 'pool-02', services: ['real-dictation'], file: '/h/2' }
      ],
      1
    )
    const plain = { id: 'a', services: [] }
    const dictation = { id: 'b', services: ['real-dictation'] }
    assert.equal(stacks.allRetired, false)
    const held = stacks.tryTake(plain)
    assert.equal(held.stack.name, 'pool-01')
    const waiting = stacks.take(plain)
    stacks.retire(held.stack)
    // Woken by the retirement, it takes the stack still live.
    assert.equal((await waiting).stack.name, 'pool-02')
    held.release()
    assert.equal(
      stacks.tryTake(plain),
      undefined,
      'pool-02 is busy and pool-01 retired'
    )
    stacks.retire({ name: 'pool-01' })
    assert.equal(stacks.allRetired, false, 'one live stack is left')
    stacks.stacks[1].users = 0
    stacks.retire(stacks.stacks[1])
    // The dictation item's only stack is retired: nothing is left for it.
    assert.equal(stacks.allRetired, true)
    assert.equal(stacks.tryTake(dictation), undefined)
    await assert.rejects(stacks.take(plain), new Error(ALL_RETIRED))
    // With the service stack retired and a plain stack live, a service item takes the plain one.
    const two = new StackSlots(
      [
        { name: 'pool-01', services: [], file: '/h/1' },
        { name: 'pool-02', services: ['real-dictation'], file: '/h/2' }
      ],
      1
    )
    two.retire({ name: 'pool-02' })
    assert.equal(two.tryTake(dictation).stack.name, 'pool-01')
    two.retire({ name: 'pool-09' })
  })

  it("retires a stack whose fault stayed set, before freeing the slot, while the sweep's other stack keeps taking items", async () => {
    const down = await faultServer({ status: 500 })
    try {
      const stacks = new StackSlots(
        [
          {
            name: 'pool-01',
            services: [],
            file: handleAt('pool-01', { url: down.url, token: 't' })
          },
          { name: 'pool-02', services: [], file: handleAt('pool-02') }
        ],
        1
      )
      const items = itemsOf([
        scenario('a/x/hang#s', { minutes: 9 }),
        scenario('a/x/b#s', { minutes: 3 }),
        scenario('a/x/c#s', { minutes: 2 }),
        scenario('a/x/d#s', { minutes: 1 })
      ])
      const starts = []
      const said = []
      const rows = await runMacPass(items, {
        start: async (item, { stack }) => {
          starts.push([item.id, stack.name])
          return await runItem(item, {
            ...base,
            stackHandle: stack.file,
            stackName: stack.name,
            fault: 'drop-socket',
            say: line => said.push(line),
            ceilingSleep: async ms =>
              item.id === 'a/x/hang#s'
                ? undefined
                : await new Promise(() => {}),
            deps: {
              runOne: async () =>
                item.id === 'a/x/hang#s'
                  ? await new Promise(() => {})
                  : { code: 0, result: { status: 'passed' } },
              placement: 'mac'
            }
          })
        },
        listDevices: async () => [],
        stacks,
        browserSlots: 4,
        sleep: () => new Promise(resolve => setImmediate(resolve)),
        say: line => said.push(line)
      })
      assert.deepEqual(
        starts.filter(([, name]) => name === 'pool-01'),
        [['a/x/hang#s', 'pool-01']]
      )
      assert.deepEqual(
        starts
          .filter(([, name]) => name === 'pool-02')
          .map(([id]) => id)
          .sort(),
        ['a/x/b#s', 'a/x/c#s', 'a/x/d#s']
      )
      const hung = rows.find(row => row.id === 'a/x/hang#s')
      assert.equal(hung.status, 'harness-error')
      assert.equal(hung.stackTainted, true)
      assert.match(
        hung.reason,
        /the sweep ended it and released what it held; the stack's fault could not be cleared, so pool-01 takes no more items$/
      )
      assert.deepEqual(rows.filter(row => row.status === 'passed').length, 3)
      assert.ok(
        said.includes(
          "retired pool-01: a/x/hang#s@web-chromium ran past its ceiling and the stack's fault could not be cleared; it takes no more items"
        )
      )
      assert.equal(stacks.stacks[0].users, 0, 'the slot was still freed')
    } finally {
      await down.close()
    }
  })

  it('wakes the Mac pass at once when the droplet pass retires the last stack, not after its poll', async () => {
    const stacks = new StackSlots(
      [{ name: 'pool-01', services: [], file: '/h/1' }],
      1
    )
    const held = stacks.tryTake({ id: 'droplet', services: [] })
    const items = itemsOf([scenario('a/x/left#s', { minutes: 1 })])
    let polls = 0
    const passing = runMacPass(items, {
      start: async () => ({ status: 'passed' }),
      listDevices: async () => [],
      stacks,
      browserSlots: 1,
      // The poll never ends on its own: only a wake ends the loop's wait.
      sleep: () => {
        polls++
        return new Promise(() => {})
      }
    })
    for (let i = 0; i < 10; i++)
      await new Promise(resolve => setImmediate(resolve))
    assert.equal(
      polls,
      1,
      'the item waits for the stack the droplet pass holds'
    )
    stacks.retire(held.stack)
    const rows = await passing
    assert.deepEqual(
      rows.map(row => [row.key, row.status, row.reason]),
      [['a/x/left#s@web-chromium', 'harness-error', ALL_RETIRED]]
    )
    assert.equal(
      stacks.retireListeners.size,
      0,
      'the pass let go of its listener'
    )
  })

  it("keeps a ceiling row from counting toward a device's quarantine", () => {
    const quarantine = new DeviceQuarantine()
    quarantine.record(
      {
        key: 'k',
        status: 'harness-error',
        setupFailed: { phase: 'attach', device: 'IPHONE1@node-m' }
      },
      { app: 'IPHONE1@node-m' }
    )
    quarantine.record(
      { key: 'k', status: 'harness-error', ceiling: true },
      { app: 'IPHONE1@node-m' }
    )
    assert.equal(quarantine.strikes.get('IPHONE1@node-m'), 1)
  })
})

describe("the sweep's testing secrets", () => {
  const TARGET = {
    origin: 'https://mason.test',
    key: 'mason-key-value-22',
    source: 'MASON_API_KEY'
  }
  const config = { stateDir: '/state', testingSpace: { bucket: 'b' } }
  const items = itemsOf([
    {
      id: 'a/b/c#one',
      file: 'e2e/tests/a/b/c.e2e.ts',
      secrets: ['jev'],
      services: ['real-dictation'],
      fixtures: ['mail'],
      surfaces: { 'web-chromium': { devices: [] } }
    },
    {
      id: 'a/b/d#two',
      file: 'e2e/tests/a/b/d.e2e.ts',
      surfaces: {
        'ios-app': {
          devices: [{ role: 'app', needs: ['ios-phone', 'bench-webcam'] }]
        }
      }
    }
  ])

  it('fetches the union its items need from Mason once, each only where Mason has it, and keeps what the caller handed over', async () => {
    const asked = []
    const said = []
    const secrets = await sweepSecrets(items, {
      given: { digitalocean: 'd', jev: 'jev-handed' },
      target: TARGET,
      config,
      say: line => said.push(line),
      deps: {
        fetchTestingSecrets: async options => {
          asked.push(options)
          return { testingSpace: 'a:b', speech: 's' }
        }
      }
    })
    assert.deepEqual(secrets, {
      digitalocean: 'd',
      jev: 'jev-handed',
      testingSpace: 'a:b',
      speech: 's'
    })
    assert.equal(asked.length, 1)
    assert.deepEqual(
      [
        asked[0].target,
        asked[0].names,
        [...asked[0].optional].sort(),
        asked[0].stateDir
      ],
      [
        TARGET,
        undefined,
        ['anthropic', 'gogKeyring', 'speech', 'testingSpace', 'webcam'],
        '/state'
      ]
    )
    // Every name handed over: nothing asked.
    const all = {
      testingSpace: 'a',
      jev: 'j',
      anthropic: 'n',
      speech: 's',
      gogKeyring: 'g',
      webcam: 'w'
    }
    assert.deepEqual(
      await sweepSecrets(items, {
        given: all,
        target: TARGET,
        config,
        deps: { fetchTestingSecrets: () => assert.fail('nothing to fetch') }
      }),
      all
    )
  })

  it('goes on with what the caller handed over without a target, or when Mason holds no testing secrets, and throws anything else', async () => {
    const said = []
    assert.deepEqual(
      await sweepSecrets(items, {
        given: { digitalocean: 'd' },
        noTarget: new Error('no Mason target: set MASON_API_KEY'),
        config,
        say: line => said.push(line)
      }),
      { digitalocean: 'd' }
    )
    assert.match(
      said[0],
      /^testing secrets not fetched \(.*testingSpace.*\): no Mason target/
    )
    const gap = Object.assign(
      new Error('mason-gap:testing-secrets: Mason answered 404'),
      { name: 'Blocked' }
    )
    assert.deepEqual(
      await sweepSecrets(items, {
        given: {},
        target: TARGET,
        config,
        say: line => said.push(line),
        deps: { fetchTestingSecrets: async () => Promise.reject(gap) }
      }),
      {}
    )
    assert.equal(
      said.at(-1),
      'testing secrets not fetched: mason-gap:testing-secrets: Mason answered 404; the runs that need them block'
    )
    await assert.rejects(
      sweepSecrets(items, {
        given: {},
        target: TARGET,
        config,
        deps: {
          fetchTestingSecrets: async () =>
            Promise.reject(new Error('socket hang up'))
        }
      }),
      /socket hang up/
    )
  })

  it('downloads a declared fixture once, before the runs, with the testing Space key it fetched, and hands its path to every run', async () => {
    const takes = itemsOf([
      {
        id: 'a/b/e#one',
        file: 'e2e/tests/a/b/e.e2e.ts',
        secrets: ['directorTake'],
        surfaces: { 'ios-app': { devices: [] }, 'android-app': { devices: [] } }
      },
      {
        id: 'a/b/f#two',
        file: 'e2e/tests/a/b/f.e2e.ts',
        secrets: ['directorTake'],
        surfaces: { 'ios-app': { devices: [] } }
      }
    ])
    const asked = []
    const said = []
    const fetchTestingSecrets = async options => {
      asked.push(options)
      return options.names == null
        ? { testingSpace: 'a:b' }
        : { directorTake: '/state/fixtures/director-take/take.mov' }
    }
    const secrets = await sweepSecrets(takes, {
      given: {},
      target: TARGET,
      config,
      say: line => said.push(line),
      deps: { fetchTestingSecrets }
    })
    assert.deepEqual(secrets, {
      testingSpace: 'a:b',
      directorTake: '/state/fixtures/director-take/take.mov'
    })
    // The Mason names first (the fixture never among the optional ones), then the fixture once, for every run that declares it.
    assert.equal(asked.length, 2)
    assert.deepEqual(asked[0].optional, ['testingSpace'])
    assert.deepEqual(
      [asked[1].names, asked[1].spaceKey],
      [['directorTake'], 'a:b']
    )
    // A fixture that cannot be had up front is said; the runs that declare it fetch it themselves.
    const gaps = []
    const missing = Object.assign(
      new Error(
        'the director take is not in the testing Space (fixtures/director-take/take.mov)'
      ),
      { name: 'Blocked' }
    )
    const without = await sweepSecrets(takes, {
      given: { testingSpace: 'c:d' },
      target: TARGET,
      config,
      say: line => said.push(line),
      onGap: (reason, touched) => gaps.push([reason, touched.length]),
      deps: {
        fetchTestingSecrets: async options => {
          asked.push(options)
          return Promise.reject(missing)
        }
      }
    })
    assert.deepEqual(without, { testingSpace: 'c:d' })
    assert.equal(asked.at(-1).spaceKey, 'c:d')
    assert.equal(
      said.at(-1),
      `fixture directorTake not fetched up front: ${missing.message}; the 3 run(s) that declare it fetch it themselves`
    )
    assert.deepEqual(gaps, [[missing.message, 3]])
    // Anything else is thrown.
    await assert.rejects(
      sweepSecrets(takes, {
        given: { testingSpace: 'c:d' },
        target: TARGET,
        config,
        deps: {
          fetchTestingSecrets: async () =>
            Promise.reject(new Error('disk full'))
        }
      }),
      /disk full/
    )
  })
})

describe("the sweep's dev Space", () => {
  const target = {
    origin: 'https://mason.test',
    key: 'k',
    source: 'MASON_API_KEY'
  }

  it("is --dev-space's, else the devSpace handed over, else Mason's DEV_SPACE, and none when no stack comes up", async () => {
    const given = { bucket: 'given-bucket', region: 'nyc3' }
    const fail = {
      fetchTestingSecrets: () => assert.fail('Mason is not asked')
    }
    assert.equal(
      await sweepDevSpace({ given, count: 2, target, deps: fail }),
      given
    )
    assert.equal(
      await sweepDevSpace({ count: 0, target, deps: fail }),
      undefined
    )
    const said = []
    assert.deepEqual(
      await sweepDevSpace({
        count: 1,
        secrets: { devSpace: 'handed-bucket/sfo3' },
        deps: fail,
        say: line => said.push(line)
      }),
      { bucket: 'handed-bucket', region: 'sfo3' }
    )
    assert.deepEqual(said, ["dev Space: Mason's DEV_SPACE"])
    const asked = []
    assert.deepEqual(
      await sweepDevSpace({
        count: 1,
        secrets: {},
        target,
        deps: {
          fetchTestingSecrets: async options => {
            asked.push([options.target, options.names])
            return { devSpace: 'mason-bucket/sfo3' }
          }
        }
      }),
      { bucket: 'mason-bucket', region: 'sfo3' }
    )
    assert.deepEqual(asked, [[target, ['devSpace']]])
  })

  it('blocks naming DEV_SPACE when Mason has none, or there is no Mason target to ask', async () => {
    const missing =
      "secret devSpace is not among Mason's teamstation-e2e secrets (DEV_SPACE)"
    await assert.rejects(
      sweepDevSpace({
        count: 1,
        target,
        deps: {
          fetchTestingSecrets: async () => {
            throw new Blocked(missing)
          }
        }
      }),
      error => error.name === 'Blocked' && error.message === missing
    )
    await assert.rejects(
      sweepDevSpace({
        count: 1,
        noTarget: new Blocked('no Mason target: set MASON_API_KEY')
      }),
      error =>
        error.name === 'Blocked' &&
        /needs the dev Space .* \(no Mason target: set MASON_API_KEY\)$/.test(
          error.message
        )
    )
    await assert.rejects(
      sweepDevSpace({ count: 1 }),
      error =>
        error.name === 'Blocked' && /\(no Mason target\)$/.test(error.message)
    )
  })
})
