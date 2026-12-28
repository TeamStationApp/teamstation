import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readdirSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'

import {
  BENCH_WEBCAM,
  capabilitiesOf,
  describeNeed,
  MASON_FEATURES,
  masonGap,
  matches,
  needOf,
  NETWORK_SHAPING,
  platformOf
} from './capabilities.mjs'
import {
  createFallback,
  createOptions,
  sharesOnlyConfigDevices
} from './fallback.mjs'
import {
  allMatchesExcluded,
  candidates,
  devtoolsForwards,
  excludedSet,
  hubsOf,
  isExcluded,
  isFree,
  isPhysical,
  leasedElsewhere,
  leaseDevice,
  leaseFirstFree,
  leasesByHub,
  nodeOf,
  releaseLeasesByHolder,
  renewEvery,
  webcamCropOf
} from './mesh.mjs'
import {
  callerLease,
  deviceInUse,
  fakeLeases,
  fakeMaestro,
  masonError,
  meshDevice,
  PRINCIPAL
} from './test/fakes.mjs'
import { waitForDevice } from './wait.mjs'

/** Timers that run nothing on their own: the test fires them. */
function manualTimers() {
  const timers = []
  return {
    timers,
    setInterval: (fn, ms) => {
      const timer = { fn, ms, cleared: false }
      timers.push(timer)
      return timer
    },
    clearInterval: timer => {
      timer.cleared = true
    }
  }
}

describe("TeamStation's capabilities", () => {
  it('reads the class and features at the top level, ignores other keys, and matches nothing without a class', () => {
    const device = meshDevice('A', {
      capabilities: {
        class: 'ipad',
        features: ['camera', 7],
        anything: [1, 2],
        camera: true
      }
    })
    assert.deepEqual(capabilitiesOf(device), {
      class: 'ipad',
      features: ['camera']
    })
    assert.equal(matches(device, ['ipad', 'camera']), true)
    assert.equal(matches(device, ['ipad']), true)
    assert.equal(matches(device, ['ipad', 'gpu']), false)
    assert.equal(matches(device, ['ios-phone']), false)
    assert.deepEqual(
      capabilitiesOf(
        meshDevice('N', { capabilities: { class: 'ipad', features: 'camera' } })
      ),
      { class: 'ipad', features: [] }
    )
    // Another installation's keys alone are no match, nor a blob of another shape, nor the old nested shape.
    for (const capabilities of [
      { anything: { class: 'ipad' } },
      null,
      ['ipad'],
      'ipad',
      { features: ['camera'] },
      { class: 7 },
      { teamstation: { class: 'ipad', features: ['camera'] } }
    ]) {
      const bare = { ...device, capabilities }
      assert.equal(capabilitiesOf(bare), undefined)
      assert.equal(matches(bare, ['ipad']), false)
    }
    assert.equal(matches({ id: 'x' }, ['ipad']), false)
  })

  it("reads TeamStation's benchWebcam as the feature bench-webcam", () => {
    const seen = meshDevice('W', {
      capabilities: {
        class: 'ios-phone',
        features: ['camera'],
        teamstation: { benchWebcam: true }
      }
    })
    assert.deepEqual(capabilitiesOf(seen), {
      class: 'ios-phone',
      features: ['camera', BENCH_WEBCAM]
    })
    assert.equal(matches(seen, ['ios-phone', 'bench-webcam', 'camera']), true)
    const listed = meshDevice('L', {
      capabilities: {
        class: 'ipad',
        features: ['bench-webcam'],
        teamstation: { benchWebcam: true }
      }
    })
    assert.deepEqual(capabilitiesOf(listed).features, ['bench-webcam'])
    for (const teamstation of [
      undefined,
      { benchWebcam: false },
      { benchWebcam: 'yes' },
      true,
      ['benchWebcam']
    ]) {
      const unseen = meshDevice('U', {
        capabilities: { class: 'ios-phone', features: ['camera'], teamstation }
      })
      assert.equal(matches(unseen, ['ios-phone', 'bench-webcam']), false)
      assert.equal(matches(unseen, ['ios-phone', 'camera']), true)
    }
    // TeamStation's key without a class at the top level is still no match.
    assert.equal(
      matches(
        meshDevice('X', {
          capabilities: { teamstation: { benchWebcam: true } }
        }),
        ['ios-phone', 'bench-webcam']
      ),
      false
    )
  })

  it('reads a role as one class and its features, older words included', () => {
    assert.deepEqual(needOf(['ios-phone', 'camera', 'camera']), {
      class: 'ios-phone',
      features: ['camera']
    })
    assert.deepEqual(needOf(['ios']), { class: 'ios-phone', features: [] })
    assert.deepEqual(needOf(['android', 'push']), {
      class: 'android-phone',
      features: ['push']
    })
    assert.throws(() => needOf(['camera']), /names one device class, not none/)
    assert.throws(() => needOf(['ipad', 'ios-phone']), /not ipad and ios-phone/)
    assert.equal(describeNeed(['ios-phone', 'camera']), 'ios-phone camera')
    assert.deepEqual(platformOf('ipad'), { platform: 'ios', builds: 'ios' })
    assert.deepEqual(platformOf('apple-tv'), {
      platform: 'ios',
      builds: 'tvos'
    })
    assert.deepEqual(platformOf('android-tablet'), {
      platform: 'android',
      builds: 'android'
    })
    assert.equal(platformOf('web'), undefined)
  })
})

describe("Mason's features and the Mason gap", () => {
  const role = (needs, name = 'app') => ({
    role: name,
    needs,
    simulator: 'never'
  })
  const shaped = role(['ios-phone', 'network-shaping'])

  it("reads network-shaping from the listing's trafficShaping, true alone, and appearance from the configured features", () => {
    assert.deepEqual(MASON_FEATURES, [
      'network-shaping',
      'appearance',
      'tv-picture',
      'memory-profiling'
    ])
    assert.deepEqual(
      capabilitiesOf(
        meshDevice('S', { features: ['gpu'], trafficShaping: true })
      ),
      { class: 'ios-phone', features: ['gpu', NETWORK_SHAPING] }
    )
    for (const trafficShaping of [false, undefined, 'true'])
      assert.deepEqual(
        capabilitiesOf({
          ...meshDevice('U', { features: ['gpu'] }),
          trafficShaping
        }).features,
        ['gpu']
      )
    // Listed in features as well as by the listing: once.
    assert.deepEqual(
      capabilitiesOf(
        meshDevice('B', { features: ['network-shaping'], trafficShaping: true })
      ).features,
      ['network-shaping']
    )
    // Listed in features alone, on a phone no shaper serves: it is not shapeable.
    assert.deepEqual(
      capabilitiesOf(meshDevice('C', { features: ['gpu', 'network-shaping'] }))
        .features,
      ['gpu']
    )
    assert.equal(
      matches(meshDevice('C', { features: ['network-shaping'] }), [
        'ios-phone',
        'network-shaping'
      ]),
      false
    )
    assert.equal(
      matches(meshDevice('A', { features: ['appearance'] }), [
        'ios-phone',
        'appearance'
      ]),
      true
    )
    assert.equal(
      matches(meshDevice('A', { trafficShaping: true }), [
        'ios-phone',
        'appearance'
      ]),
      false
    )
  })

  it('names the mason-gap when every phone of the class lacks the feature, and none when one has it or none is of the class', () => {
    const plain = [
      meshDevice('IPHONE1'),
      meshDevice('IPHONE2', { hub: 'node-k' })
    ]
    assert.equal(
      masonGap([shaped], plain, 'node-m, node-k'),
      'mason-gap:network-shaping: no physical ios-phone on the mesh has network-shaping (asked: node-m, node-k)'
    )
    assert.equal(
      masonGap(
        [shaped],
        [...plain, meshDevice('SHAPED', { trafficShaping: true })],
        'node-m'
      ),
      undefined
    )
    // No phone of the class at all: the ordinary reason applies.
    assert.equal(
      masonGap(
        [shaped],
        [meshDevice('PIXEL1', { cls: 'android-phone', trafficShaping: true })],
        'node-m'
      ),
      undefined
    )
    assert.equal(
      masonGap([role(['ios-phone', 'appearance'])], plain, 'node-m'),
      'mason-gap:appearance: no physical ios-phone on the mesh has appearance (asked: node-m)'
    )
    assert.equal(
      masonGap(
        [role(['ios-phone', 'appearance'])],
        [meshDevice('DARK', { features: ['appearance'] })],
        'node-m'
      ),
      undefined
    )
    // A role needing no Mason feature is no gap, whatever the mesh.
    assert.equal(
      masonGap([role(['ios-phone', 'camera'])], plain, 'node-m'),
      undefined
    )
    // Its other needs stay in what it names, and `also` is added.
    assert.equal(
      masonGap(
        [role(['android-phone', 'gpu', 'network-shaping'])],
        [meshDevice('PIXEL1', { cls: 'android-phone', features: ['gpu'] })],
        'node-m',
        () => ', and no simulator slots'
      ),
      'mason-gap:network-shaping: no physical android-phone gpu on the mesh has network-shaping (asked: node-m), and no simulator slots'
    )
  })

  it('counts the roles of a class that need the same Mason features together for a mason-gap, and names the feature the class is short of', () => {
    const two = [
      role(['ios-phone', 'gpu', 'network-shaping'], 'a'),
      role(['ios-phone', 'gpu', 'network-shaping'], 'b')
    ]
    const shapeable = meshDevice('S1', {
      features: ['gpu'],
      trafficShaping: true
    })
    assert.equal(
      masonGap(
        two,
        [shapeable, meshDevice('G2', { features: ['gpu'] })],
        'node-m'
      ),
      'mason-gap:network-shaping: needs 2 physical ios-phone gpu at once; the mesh has 1 with network-shaping (asked: node-m)'
    )
    assert.equal(
      masonGap(
        two,
        [
          shapeable,
          meshDevice('S2', { features: ['gpu'], trafficShaping: true })
        ],
        'node-m'
      ),
      undefined
    )
    // One shapeable gpu iPhone alone: the class itself is short, so the ordinary `needs 2 physical …` reason applies.
    assert.equal(masonGap(two, [shapeable], 'node-m'), undefined)
    // Both features: the one the class lacks is named.
    const both = role(['ios-phone', 'network-shaping', 'appearance'])
    assert.equal(
      masonGap(
        [both],
        [
          meshDevice('D', { features: ['appearance'] }),
          meshDevice('E', { features: ['appearance'] })
        ],
        'node-m'
      ),
      'mason-gap:network-shaping: no physical ios-phone on the mesh has network-shaping and appearance (asked: node-m)'
    )
    assert.equal(
      masonGap([both], [meshDevice('S', { trafficShaping: true })], 'node-m'),
      'mason-gap:appearance: no physical ios-phone on the mesh has network-shaping and appearance (asked: node-m)'
    )
    // Roles that differ in another feature still compete for the shaped phones: one shaped phone for two is the gap.
    const shapedCamera = role(['ios-phone', 'network-shaping', 'camera'], 'b')
    const oneShaped = [
      meshDevice('SC', { features: ['camera'], trafficShaping: true }),
      meshDevice('C2', { features: ['camera'] })
    ]
    assert.equal(
      masonGap([shaped, shapedCamera], oneShaped, 'node-m'),
      'mason-gap:network-shaping: needs 2 physical ios-phone at once; the mesh has 1 with network-shaping (asked: node-m)'
    )
    assert.equal(
      masonGap(
        [shaped, shapedCamera],
        [...oneShaped, meshDevice('S3', { trafficShaping: true })],
        'node-m'
      ),
      undefined
    )
    // Each lacking on a different phone: neither alone is short of the phones, so the role's first is named.
    assert.equal(
      masonGap(
        [both, { ...both, role: 'b' }],
        [
          meshDevice('S', { trafficShaping: true }),
          meshDevice('D', { features: ['appearance'] }),
          meshDevice('SD', { features: ['appearance'], trafficShaping: true })
        ],
        'node-m'
      ),
      'mason-gap:network-shaping: needs 2 physical ios-phone at once; the mesh has 1 with network-shaping and appearance (asked: node-m)'
    )
  })
})

describe('a recorded Mason 2.1.0 listing', () => {
  // `GET https://mason.example.test/api/v2/test-devices/devices`, read-only:
  // device ids, serials and addresses made up.
  const { devices } = JSON.parse(
    readFileSync(new URL('./test/masonDevices.json', import.meta.url), 'utf8')
  )

  it('qualifies every id with its node, which nodeOf reads', () => {
    assert.ok(devices.length > 0)
    for (const device of devices) {
      assert.match(device.id, /^[^@\s]+@[^@\s]+$/)
      assert.equal(nodeOf(device), device.id.split('@')[1])
      assert.equal(`${device.localId}@${nodeOf(device)}`, device.id)
    }
    assert.ok(devices.every(device => isPhysical(device) && isFree(device)))
  })

  it('matches no role while Mason lists no capabilities for its devices', () => {
    assert.ok(devices.every(device => capabilitiesOf(device) == null))
    for (const needs of [['ios-phone'], ['android-phone']])
      assert.deepEqual(candidates(devices, needs), [])
  })
})

describe('the mesh', () => {
  it('chooses physical devices first, skips held ones, and gives ties to the less-leased hub', () => {
    const devices = [
      meshDevice('SIM', { kind: 'simulator' }),
      meshDevice('HELD', { lease: { id: 'l' } }),
      meshDevice('BUSY'),
      meshDevice('NODEM1', { hub: 'node-m' }),
      meshDevice('NODEK1', { hub: 'node-k' }),
      meshDevice('NODEMIPAD', {
        hub: 'node-m',
        cls: 'ipad',
        lease: { id: 'l2' }
      }),
      meshDevice('CLOUD', { hub: 'node-k', location: 'cloud' })
    ]
    devices[2].busy = true
    // node-m has two leases, node-k none: node-k's phone first.
    assert.deepEqual(
      candidates(devices, ['ios-phone']).map(row => row.id),
      ['NODEK1@node-k', 'NODEM1@node-m']
    )
    assert.deepEqual(
      [...leasesByHub(devices)],
      [
        ['node-m', 2],
        ['node-k', 0]
      ]
    )
    assert.deepEqual(
      candidates(devices, ['ios-phone'], { allowCloud: true }).map(
        row => row.id
      ),
      ['CLOUD@node-k', 'NODEK1@node-k', 'NODEM1@node-m']
    )
    // A device another role of the run took is not offered again.
    assert.deepEqual(
      candidates(devices, ['ios-phone'], {
        taken: new Set(['NODEK1@node-k'])
      }).map(row => row.id),
      ['NODEM1@node-m']
    )
    assert.equal(isPhysical(meshDevice('TV', { kind: 'tv' })), true)
    assert.equal(isPhysical(devices[0]), false)
    assert.equal(isFree({ ready: false }), false)
    assert.equal(nodeOf({ id: 'X@node-k' }), 'node-k')
    assert.equal(nodeOf({ id: 'X@node-k', hub: 'node-m' }), 'node-k')
    assert.equal(nodeOf({ id: 'X', hub: 'node-b' }), 'node-b')
    assert.equal(nodeOf({ id: 'X' }), 'local')
  })

  it('offers a bench-webcam role only the devices Mason lists a webcam crop for, while any is free', () => {
    const crop = { x: 0, y: 0, w: 10, h: 20 }
    const bare = id => meshDevice(id, { features: ['bench-webcam'] })
    const cropped = id => ({
      ...meshDevice(id),
      capabilities: {
        class: 'ios-phone',
        features: ['bench-webcam'],
        webcamCrop: crop
      }
    })
    const devices = [bare('A1'), cropped('B1'), cropped('C1'), bare('D1')]
    assert.deepEqual(
      candidates(devices, ['ios-phone', BENCH_WEBCAM]).map(row => row.id),
      ['B1@node-m', 'C1@node-m']
    )
    // Taken, the cropped ones leave the crop-less ones, which the run that leases one is Blocked on.
    assert.deepEqual(
      candidates(devices, ['ios-phone', BENCH_WEBCAM], {
        taken: new Set(['B1@node-m', 'C1@node-m'])
      }).map(row => row.id),
      ['A1@node-m', 'D1@node-m']
    )
    // A role without the webcam takes every match, crop or none.
    assert.deepEqual(
      candidates(devices, ['ios-phone']).map(row => row.id),
      ['A1@node-m', 'B1@node-m', 'C1@node-m', 'D1@node-m']
    )
    assert.deepEqual(webcamCropOf({ webcamCrop: crop }), crop)
    for (const device of [
      undefined,
      {},
      { webcamCrop: [1] },
      { capabilities: { webcamCrop: 'x' } }
    ])
      assert.equal(webcamCropOf(device), undefined)
  })

  it('never lists or leases an excluded device, and knows a need whose every match is excluded', async () => {
    const devices = [
      meshDevice('NODEK1', { hub: 'node-k' }),
      meshDevice('NODEM1'),
      {
        ...meshDevice('NODEB1', { hub: 'node-b' }),
        id: 'NODEB1',
        localId: 'NODEB1'
      },
      meshDevice('PIXEL1', {
        hub: 'node-k',
        cls: 'android-phone',
        lease: { id: 'l' }
      })
    ]
    // The settings' list and the command line's, as one set.
    const excluded = excludedSet(
      ['NODEK1@node-k'],
      ['NODEB1@node-b', 'NODEK1@node-k'],
      undefined
    )
    assert.deepEqual([...excluded], ['NODEK1@node-k', 'NODEB1@node-b'])
    assert.deepEqual(
      [
        isExcluded(devices[0], excluded),
        isExcluded(devices[1], excluded),
        isExcluded(devices[2], excluded),
        isExcluded(devices[0], new Set()),
        isExcluded(devices[0], undefined)
      ],
      [true, false, true, false, false]
    )
    assert.deepEqual(
      candidates(devices, ['ios-phone'], { excluded }).map(row => row.id),
      ['NODEM1@node-m']
    )
    const maestro = fakeMaestro({ devices })
    const leased = await leaseFirstFree(maestro, devices.slice(0, 2), {
      ttlSec: 60,
      holder: 'h',
      timers: manualTimers(),
      excluded
    })
    assert.equal(leased.device.id, 'NODEM1@node-m')
    assert.deepEqual(
      maestro.calls.filter(call => call[0] === 'lease').map(call => call[1]),
      ['NODEM1@node-m']
    )
    assert.equal(
      await leaseFirstFree(maestro, devices.slice(0, 1), {
        ttlSec: 60,
        excluded
      }),
      undefined
    )
    // Every matching Pixel (held or not) excluded: named; a match left, none at all, or no exclusions: undefined.
    assert.deepEqual(
      allMatchesExcluded(
        devices,
        ['android-phone'],
        excludedSet(['PIXEL1@node-k'])
      ),
      ['PIXEL1@node-k']
    )
    assert.equal(
      allMatchesExcluded(devices, ['ios-phone'], excluded),
      undefined
    )
    assert.equal(allMatchesExcluded(devices, ['ipad'], excluded), undefined)
    assert.equal(
      allMatchesExcluded(devices, ['android-phone'], new Set()),
      undefined
    )
  })

  it('passes over a device another holder leased after the listing, answers undefined when every one was, and throws any other failure', async () => {
    const devices = [meshDevice('IPHONE1'), meshDevice('IPHONE2')]
    const said = []
    const maestro = fakeMaestro({ devices, raced: ['IPHONE1@node-m'] })
    const leased = await leaseFirstFree(
      maestro,
      candidates(devices, ['ios-phone']),
      {
        ttlSec: 60,
        holder: 'h',
        say: line => said.push(line),
        role: 'coach',
        timers: manualTimers()
      }
    )
    assert.equal(leased.device.id, 'IPHONE2@node-m')
    assert.deepEqual(said, [
      'coach: IPHONE1@node-m was leased by another holder after the listing (DEVICE_IN_USE); trying the next free match'
    ])
    const none = fakeMaestro({
      devices: [meshDevice('IPHONE1')],
      raced: ['IPHONE1@node-m']
    })
    assert.equal(
      await leaseFirstFree(none, [meshDevice('IPHONE1')], { ttlSec: 60 }),
      undefined
    )
    const down = fakeMaestro({ devices: [meshDevice('IPHONE1')] })
    down.lease = async () => {
      throw Object.assign(new Error('no route (PEER_UNAVAILABLE)'), {
        code: 'PEER_UNAVAILABLE'
      })
    }
    await assert.rejects(
      leaseFirstFree(down, [meshDevice('IPHONE1')], { ttlSec: 60 }),
      /PEER_UNAVAILABLE/
    )
    assert.deepEqual(
      [
        leasedElsewhere(deviceInUse('X')),
        leasedElsewhere(new Error('device X is in use')),
        leasedElsewhere(undefined)
      ],
      [true, false, false]
    )
  })

  it('names the hub asked and its linked peers', async () => {
    assert.deepEqual(
      await hubsOf(fakeMaestro({ hub: 'node-m', peers: ['node-k'] })),
      ['node-m', 'node-k']
    )
    const broken = { hubStatus: async () => Promise.reject(new Error('no')) }
    assert.deepEqual(
      await hubsOf(broken, [
        meshDevice('A', { hub: 'h1' }),
        meshDevice('B', { hub: 'h1' })
      ]),
      ['h1']
    )
  })

  it('renews a lease at two thirds of its window, and stops at release', async () => {
    const maestro = fakeMaestro({ devices: [meshDevice('P1')] })
    const timers = manualTimers()
    const leased = await leaseDevice(
      maestro,
      { id: 'P1@node-m' },
      { ttlSec: 3600, holder: 'h', timers }
    )
    assert.equal(timers.timers.length, 1)
    assert.equal(timers.timers[0].ms, 2_400_000)
    timers.timers[0].fn()
    timers.timers[0].fn()
    await new Promise(resolve => setImmediate(resolve))
    assert.deepEqual(
      maestro.calls.filter(call => call[0] === 'renew'),
      [
        ['renew', 'P1@node-m', 3600],
        ['renew', 'P1@node-m', 3600]
      ]
    )
    await leased.release()
    assert.equal(timers.timers[0].cleared, true)
    assert.deepEqual(maestro.calls.at(-1), ['release', 'P1@node-m'])
    assert.deepEqual(maestro.calls[0], ['lease', 'P1@node-m', 3600])
    // A failed renew is not the run's failure.
    const failing = renewEvery(
      { renew: async () => Promise.reject(new Error('gone')) },
      3,
      timers
    )
    timers.timers.at(-1).fn()
    failing.stop()
  })
})

describe('waiting for a device', () => {
  it('waits, then blocks with the capability set and the hubs asked', async () => {
    let now = 0
    let asked = 0
    const said = []
    const waiting = waitForDevice(
      async () => {
        asked++
        return undefined
      },
      ['ios-phone', 'camera'],
      {
        minutes: 1,
        pollMs: 15_000,
        clock: () => now,
        sleep: async ms => (now += ms),
        hubs: async () => ['node-m', 'node-k'],
        say: line => said.push(line)
      }
    )
    await assert.rejects(waiting, error => {
      assert.equal(error.name, 'Blocked')
      assert.equal(
        error.message,
        'no free physical ios-phone camera (asked: node-m, node-k)'
      )
      return true
    })
    assert.equal(asked, 5)
    assert.deepEqual(said, [
      'no free physical ios-phone camera yet; waiting up to 1 min'
    ])
  })

  it('answers the device that comes free while it waits', async () => {
    let asked = 0
    const found = await waitForDevice(
      async () => (++asked === 3 ? { id: 'P' } : undefined),
      ['ipad'],
      { minutes: 5, clock: () => 0, sleep: async () => {} }
    )
    assert.deepEqual(found, { id: 'P' })
  })
})

describe('the simulator fallback', () => {
  const catalog = {
    ios: {
      runtimes: [{ id: 'r', available: true }],
      deviceTypes: [
        { name: 'iPhone 16', productFamily: 'iPhone' },
        { name: 'iPad Pro 13-inch (M5)', productFamily: 'iPad' }
      ]
    },
    android: {
      images: [{ id: 'img', installed: true }],
      profiles: ['pixel_8', 'pixel_tablet']
    }
  }

  it('passes --type for an iOS class and --profile for an Android class', () => {
    assert.deepEqual(
      createOptions('ipad', catalog, { name: 'e2e-r-tablet', hub: 'node-k' }),
      {
        platform: 'ios',
        name: 'e2e-r-tablet',
        type: 'iPad Pro 13-inch (M5)',
        hub: 'node-k',
        boot: true
      }
    )
    // A type the catalog lacks: the newest of its family there.
    assert.equal(
      createOptions('ios-phone', catalog, { name: 'n', hub: 'h' }).type,
      'iPhone 16'
    )
    assert.deepEqual(
      createOptions('android-phone', catalog, { name: 'n', hub: 'h' }),
      {
        platform: 'android',
        name: 'n',
        profile: 'pixel_8',
        hub: 'h',
        boot: true
      }
    )
    assert.equal(
      createOptions('apple-tv', catalog, { name: 'n', hub: 'h' }),
      undefined
    )
    assert.equal(
      createOptions(
        'android-phone',
        { android: { images: [], profiles: ['pixel_8'] } },
        { name: 'n', hub: 'h' }
      ),
      undefined
    )
    assert.equal(
      createOptions(
        'ipad',
        {
          ios: {
            runtimes: [{ available: false }],
            deviceTypes: catalog.ios.deviceTypes
          }
        },
        { name: 'n', hub: 'h' }
      ),
      undefined
    )
    assert.equal(createOptions('ipad', {}, { name: 'n', hub: 'h' }), undefined)
  })

  it('makes one on the first hub that can, leases it, and deletes it at release even after a throw', async () => {
    const maestro = fakeMaestro({
      catalog: { 'node-m': {}, 'node-k': catalog },
      createdId: 'NEWSIM@node-k'
    })
    maestro.catalog = async ({ hub }) => {
      maestro.calls.push(['catalog', hub])
      if (hub === 'broken') throw new Error('down')
      return { 'node-m': {}, 'node-k': catalog }[hub]
    }
    const said = []
    const made = await createFallback(maestro, {
      role: 'tablet',
      needs: ['ipad'],
      run: '20261126-1',
      hubs: ['broken', 'node-m', 'node-k'],
      ttlSec: 600,
      holder: 'h',
      say: line => said.push(line),
      timers: manualTimers()
    })
    assert.equal(made.created, true)
    assert.equal(made.device.id, 'NEWSIM@node-k')
    assert.deepEqual(
      maestro.calls.find(call => call[0] === 'createDevice')[1],
      {
        platform: 'ios',
        name: 'e2e-20261126-1-tablet',
        type: 'iPad Pro 13-inch (M5)',
        hub: 'node-k',
        boot: true
      }
    )
    assert.ok(
      said.includes(
        "device create --platform ios --name e2e-20261126-1-tablet --type 'iPad Pro 13-inch (M5)' --hub node-k"
      )
    )
    maestro.release = undefined
    // The release itself fails: the simulator is deleted all the same.
    const handle = made.handle
    handle.release = async () => Promise.reject(new Error('hub went away'))
    await assert.rejects(made.release(), /hub went away/)
    assert.deepEqual(maestro.calls.at(-1), ['deleteDevice', 'NEWSIM@node-k'])
  })

  it('deletes what it made when the lease fails, and blocks when no hub can make one', async () => {
    const maestro = fakeMaestro({
      catalog: { 'node-k': catalog },
      createdId: 'S@node-k'
    })
    maestro.lease = async () => Promise.reject(new Error('lease refused'))
    await assert.rejects(
      createFallback(maestro, {
        role: 'r',
        needs: ['android-phone'],
        run: 'x',
        hubs: ['node-k'],
        ttlSec: 60
      }),
      /lease refused/
    )
    assert.deepEqual(maestro.calls.at(-1), ['deleteDevice', 'S@node-k'])
    await assert.rejects(
      createFallback(fakeMaestro(), {
        role: 'r',
        needs: ['apple-tv'],
        run: 'x',
        hubs: ['node-m', 'node-k'],
        ttlSec: 60
      }),
      /no free physical apple-tv, and no hub can make a simulator for it \(asked: node-m, node-k\)/
    )
  })

  it('passes over a hub that shares only its config.json devices, and blocks when no other hub can make one', async () => {
    const refusing = () => {
      const maestro = fakeMaestro({
        catalog: { 'node-m': catalog, 'node-k': catalog },
        createdId: 'S@node-k'
      })
      const create = maestro.createDevice
      maestro.createDevice = async options => {
        if (options.hub !== 'node-m') return await create(options)
        maestro.calls.push(['createDevice', options])
        throw new Error(
          'this hub shares only config.json <devices>; it does not create simulators'
        )
      }
      return maestro
    }
    const said = []
    const next = refusing()
    const made = await createFallback(next, {
      role: 'app',
      needs: ['ios-phone'],
      run: 'x',
      hubs: ['node-m', 'node-k'],
      ttlSec: 60,
      say: line => said.push(line),
      timers: manualTimers()
    })
    assert.equal(made.device.id, 'S@node-k')
    assert.ok(
      said.includes(
        'node-m makes no simulators for this run: this hub shares only config.json <devices>; it does not create simulators'
      )
    )
    const only = refusing()
    const error = await createFallback(only, {
      role: 'app',
      needs: ['ios-phone'],
      run: 'x',
      hubs: ['node-m'],
      ttlSec: 60
    }).catch(caught => caught)
    assert.equal(error.name, 'Blocked')
    assert.equal(
      error.message,
      'no free physical ios-phone, and no hub can make a simulator for it (asked: node-m; node-m refused to make one (it shares only config.json devices, or none))'
    )
    assert.ok(
      !only.calls.some(call => call[0] === 'deleteDevice'),
      'nothing was made, so nothing is deleted'
    )
    // A hub that shares nothing answers FORBIDDEN: no device there either, so Blocked, never a harness error (R2).
    for (const refusal of [
      Object.assign(
        new Error(
          'this hub shares only nothing; a remote caller cannot create "e2e-x-app" (FORBIDDEN)'
        ),
        { name: 'MasonError', code: 'FORBIDDEN' }
      ),
      Object.assign(
        new Error('a remote caller cannot create "e2e-x-app" (FORBIDDEN)'),
        { name: 'MasonError', code: 'FORBIDDEN' }
      )
    ]) {
      const shares = fakeMaestro({
        catalog: { 'node-m': catalog, 'node-k': catalog }
      })
      shares.createDevice = async () => Promise.reject(refusal)
      const nothing = await createFallback(shares, {
        role: 'app',
        needs: ['ios-phone'],
        run: 'x',
        hubs: ['node-m', 'node-k'],
        ttlSec: 60
      }).catch(caught => caught)
      assert.equal(nothing.name, 'Blocked')
      assert.equal(
        nothing.message,
        'no free physical ios-phone, and no hub can make a simulator for it (asked: node-m, node-k; node-m, node-k refused to make one (they share only config.json devices, or none))'
      )
    }
    assert.equal(
      sharesOnlyConfigDevices(
        Object.assign(new Error('bad key (FORBIDDEN)'), { code: 'FORBIDDEN' })
      ),
      false
    )
    assert.equal(sharesOnlyConfigDevices('this hub shares only nothing'), true)
    // Any other create failure is still thrown as it was.
    const broken = fakeMaestro({ catalog: { 'node-m': catalog } })
    broken.createDevice = async () => Promise.reject(new Error('disk full'))
    await assert.rejects(
      createFallback(broken, {
        role: 'app',
        needs: ['ios-phone'],
        run: 'x',
        hubs: ['node-m'],
        ttlSec: 60
      }),
      /disk full/
    )
  })
})

describe('releasing leases by label on the Mason target', () => {
  const target = { origin: 'https://mason.test', key: 'mason-key-value-22' }
  // Mason's shape: the key's principal holds the lease, and the runner's holder text is its label (at most 64 characters).
  const leases = () => [
    {
      id: 'l1',
      device: 'IPHONE1@node-m',
      holder: PRINCIPAL,
      label: 'e2e-run 20261130-160346-m82 lane-a @node-m'
    },
    {
      id: 'l2',
      device: 'PIXEL1@node-k',
      holder: PRINCIPAL,
      label:
        'e2e-run 20261130-160346-m85 a label long enough to be cut at sixty-f'
    },
    {
      id: 'l3',
      device: 'IPHONE2@node-m',
      holder: 'key:someone-else',
      label: 'e2e-run 20261130-160346-m86 another principal'
    },
    {
      id: 'l4',
      device: 'IPAD1@node-m',
      holder: 'e2e-run 20261130-160346-m87',
      label: 'paul@node-m'
    },
    {
      id: 'l5',
      device: 'TV1@node-m',
      holder: PRINCIPAL,
      label: 'e2e-run 20261130-155956-m3 another sweep'
    }
  ]

  it("releases this run's labelled leases under its principal, and nobody else's, by GET then DELETE with the key", async () => {
    const fake = fakeLeases(leases(), { answers: { l2: 410 } })
    const { released, refused } = await releaseLeasesByHolder({
      target,
      prefix: 'e2e-run 20261130-160346-m',
      principal: PRINCIPAL,
      fetchFn: fake.fetchFn
    })
    assert.deepEqual(
      released.map(row => row.device),
      ['IPHONE1@node-m', 'PIXEL1@node-k']
    )
    assert.deepEqual(refused, [])
    assert.deepEqual(
      fake.calls.map(
        call => `${call.method} ${call.path} ${call.authorization}`
      ),
      [
        'GET /api/v2/test-devices/leases Bearer mason-key-value-22',
        'DELETE /api/v2/test-devices/leases/l1 Bearer mason-key-value-22',
        'DELETE /api/v2/test-devices/leases/l2 Bearer mason-key-value-22'
      ]
    )
    // Another principal's, a lease whose holder (not label) has the prefix, and another run's stay.
    assert.deepEqual(
      fake.leases.map(lease => lease.id),
      ['l2', 'l3', 'l4', 'l5']
    )
  })

  it('never deletes a lease in `keep`, whatever its label', async () => {
    const fake = fakeLeases(leases())
    const { released, refused } = await releaseLeasesByHolder({
      target,
      prefix: 'e2e-run 20261130-160346-m',
      principal: PRINCIPAL,
      keep: new Set(['l1']),
      fetchFn: fake.fetchFn
    })
    assert.deepEqual(
      released.map(row => row.device),
      ['PIXEL1@node-k']
    )
    assert.deepEqual(refused, [])
    assert.deepEqual(
      fake.calls
        .filter(call => call.method === 'DELETE')
        .map(call => call.path),
      ['/api/v2/test-devices/leases/l2']
    )
  })

  it('matches on the label prefix alone with no principal recorded, reporting a refusal and counting 404 as released', async () => {
    const fake = fakeLeases(leases(), { answers: { l1: 404, l2: 500 } })
    const { released, refused } = await releaseLeasesByHolder({
      target,
      prefix: 'e2e-run 20261130-160346-m',
      fetchFn: fake.fetchFn
    })
    assert.deepEqual(released, [
      {
        device: 'IPHONE1@node-m',
        label: 'e2e-run 20261130-160346-m82 lane-a @node-m'
      }
    ])
    assert.deepEqual(
      refused.map(row => [row.device, row.status]),
      [
        ['PIXEL1@node-k', 500],
        ['IPHONE2@node-m', 403]
      ]
    )
  })

  it('says so when Mason will not list its leases', async () => {
    const fetchFn = async () => new Response('no', { status: 401 })
    await assert.rejects(
      releaseLeasesByHolder({
        target: { origin: 'https://mason.test/', key: 'k' },
        prefix: 'e2e-run x-m',
        fetchFn
      }),
      /Mason answered GET \/api\/v2\/test-devices\/leases with 401/
    )
  })
})

describe('the hub calls on the Mason client', () => {
  it('keeps DEVICE_IN_USE, PEER_UNAVAILABLE, BUSY and DEVICE_NOT_FOUND as the codes it reads', async () => {
    assert.equal(leasedElsewhere(deviceInUse('X@node-m')), true)
    assert.equal(leasedElsewhere(masonError('BUSY', 'busy', 409)), false)
    assert.equal(
      leasedElsewhere(masonError('DEVICE_NOT_FOUND', 'no such device', 404)),
      false
    )
    const maestro = fakeMaestro({ devices: [meshDevice('IPHONE1')] })
    maestro.lease = async () => {
      throw masonError('DEVICE_NOT_FOUND', 'no such device', 404)
    }
    await assert.rejects(
      leaseFirstFree(maestro, [meshDevice('IPHONE1')], {
        ttlSec: 60,
        holder: 'h'
      }),
      error => error.code === 'DEVICE_NOT_FOUND'
    )
  })

  it("takes a lease with the runner's holder text, which Mason keeps as the lease's label under the key's principal", async () => {
    const maestro = fakeMaestro({ devices: [meshDevice('IPHONE1')] })
    const leased = await leaseDevice(
      maestro,
      { id: 'IPHONE1@node-m' },
      {
        ttlSec: 300,
        holder: 'e2e-run probe lane-a @node-m',
        timers: manualTimers()
      }
    )
    assert.deepEqual(leased.handle.lease, {
      id: 'lease-IPHONE1@node-m',
      device: 'IPHONE1@node-m',
      holder: PRINCIPAL,
      label: 'e2e-run probe lane-a @node-m'
    })
    await leased.release()
  })
})

describe("a leased browser's DevTools forward", () => {
  const BROWSER = 'browser-video-1@node-m'
  const FORWARD = {
    forward: 'fw-1',
    direction: 'toDevice',
    target: 'devtools',
    localAddress: '127.0.0.1:41000',
    label: 'devtools'
  }
  const ok = answer => ({
    code: 0,
    stdout: typeof answer === 'string' ? answer : JSON.stringify(answer),
    stderr: ''
  })

  /** The forwards over a stub `mason`, whose `answers` are by subcommand, and a stub of Mason's lease route. */
  const forwardsOf = ({ answers = {}, fetchFn, ...rest } = {}) => {
    const calls = []
    const scratch = mkdtempSync(join(tmpdir(), 'mesh-forward-'))
    return {
      calls,
      scratch,
      forwards: devtoolsForwards({
        target: { origin: 'https://mason.test', key: 'k-1' },
        homes: {
          daemon: '/run/mason/daemon',
          config: '/run/mason/config.json',
          cli: '/run/mason/home'
        },
        installed: async () => ({ bin: '/opt/mason' }),
        exec: async (file, args, options) => {
          calls.push({ file, args, env: options.env, limit: options.timeoutMs })
          return answers[args[1]] ?? ok({})
        },
        fetchFn,
        scratch,
        ownerPid: 77,
        sleep: async () => {},
        ...rest
      })
    }
  }
  const answer = (status, body) =>
    new Response(JSON.stringify(body), { status })

  it("U15 adds the forward for this process on the run's target alone, answers its address, and removes it", async () => {
    const { forwards, calls, scratch } = forwardsOf({
      answers: { add: ok(FORWARD) }
    })
    const forward = await forwards.open(BROWSER, 'lease-1')
    assert.equal(forward.address, '127.0.0.1:41000')
    const [add] = calls
    assert.deepEqual(
      [add.file, ...add.args],
      [
        '/opt/mason',
        'forward',
        'add',
        '--device',
        BROWSER,
        '--lease',
        'lease-1',
        '--to-device',
        'devtools',
        '--owner-pid',
        '77',
        '--label',
        'devtools',
        '--json'
      ]
    )
    // The key is handed in the environment, never on the command line.
    assert.ok(!add.args.join(' ').includes('k-1'))
    const [home] = readdirSync(scratch)
    assert.deepEqual(add.env, {
      MASON_DAEMON_HOME: '/run/mason/daemon',
      MASON_CONFIG: '/run/mason/config.json',
      HOME: join(scratch, home),
      MASON_TARGET: '',
      MASON_PIN: '',
      MASON_URL: 'https://mason.test',
      MASON_API_KEY: 'k-1'
    })
    assert.ok(add.limit > 0)
    await forward.close()
    assert.deepEqual(calls[1].args, ['forward', 'rm', 'fw-1', '--json'])
    // The same broker's: it is found under the same HOME, which then goes.
    assert.equal(calls[1].env.HOME, add.env.HOME)
    assert.equal(existsSync(add.env.HOME), false)
  })

  it('fails the removal Mason refuses, with its words', async () => {
    const { forwards } = forwardsOf({
      answers: {
        add: ok(FORWARD),
        rm: { code: 1, stdout: '', stderr: 'Error: the broker is gone\n' }
      }
    })
    const forward = await forwards.open(BROWSER, 'lease-1')
    await assert.rejects(forward.close(), {
      message: `the DevTools forward of ${BROWSER} was not removed: Error: the broker is gone`
    })
  })

  it('U16 is Blocked with the reason when Mason refuses the forward, or answers with another kind of one, which it removes', async () => {
    const refusal =
      'Error: a devtools forward needs testDevices.shell (FORBIDDEN)'
    const refused = forwardsOf({
      answers: { add: { code: 1, stdout: '', stderr: refusal } }
    })
    await assert.rejects(refused.forwards.open(BROWSER, 'lease-1'), {
      name: 'Blocked',
      message: `mason-gap:browser-memory: Mason made no DevTools forward to ${BROWSER}: ${refusal}`
    })
    assert.deepEqual(readdirSync(refused.scratch), [])
    const silent = forwardsOf({
      answers: { add: { code: 3, stdout: '', stderr: '' } }
    })
    await assert.rejects(silent.forwards.open(BROWSER, 'l'), /: exit 3$/)
    const older = forwardsOf({
      answers: {
        add: ok({ forward: 'fw-2', deviceHost: '127.0.0.1', devicePort: 41001 })
      }
    })
    await assert.rejects(older.forwards.open(BROWSER, 'l'), { name: 'Blocked' })
    assert.deepEqual(older.calls[1].args, ['forward', 'rm', 'fw-2', '--json'])
    assert.deepEqual(readdirSync(older.scratch), [])
    // A forward that will not go is said, and the refusal still stands.
    const lines = []
    const stuck = forwardsOf({
      say: line => lines.push(line),
      answers: {
        add: ok({ forward: 'fw-3' }),
        rm: { code: 1, stdout: '', stderr: 'no' }
      }
    })
    await assert.rejects(stuck.forwards.open(BROWSER, 'l'), { name: 'Blocked' })
    assert.deepEqual(lines, [
      `the DevTools forward of ${BROWSER} was not removed: no`
    ])
    const garbled = forwardsOf({ answers: { add: ok('not json') } })
    await assert.rejects(garbled.forwards.open(BROWSER, 'l'), /not json$/)
  })

  it('U16 answers the gap of a mason that cannot forward toward a device, and none for one that can', async () => {
    const older = forwardsOf({
      answers: { '--help': ok('mason forward add --local 127.0.0.1:<port>') }
    })
    assert.match(
      await older.forwards.gap(),
      /^mason-gap:browser-memory: the mason installed on this machine cannot forward toward a device/
    )
    const newer = forwardsOf({
      answers: { '--help': ok('mason forward add --to-device <target>') }
    })
    assert.equal(await newer.forwards.gap(), undefined)
  })

  it('U15 leases a browser with portForward required, then takes the lease by its id', async () => {
    const requests = []
    const leases = []
    const maestro = fakeMaestro({
      devices: [meshDevice('browser-video-1')],
      leases
    })
    const { forwards } = forwardsOf({
      fetchFn: async (url, request) => {
        requests.push({ url, ...request })
        // Away once: the same request, by its id, is sent again.
        if (requests.length === 1) throw new TypeError('fetch failed')
        leases.push(callerLease('lease-9', BROWSER))
        return answer(200, { ok: true, lease: { id: 'lease-9' } })
      }
    })
    const leased = await leaseDevice(
      maestro,
      { id: BROWSER },
      { ttlSec: 600, holder: 'e2e-run r1', timers: manualTimers(), forwards }
    )
    assert.equal(leased.handle.lease.id, 'lease-9')
    assert.equal(requests.length, 2)
    const [first, second] = requests
    assert.equal(first.url, 'https://mason.test/api/v2/test-devices/leases')
    assert.equal(first.method, 'POST')
    assert.equal(first.headers.authorization, 'Bearer k-1')
    assert.equal(
      first.headers['x-maestro-request-id'],
      second.headers['x-maestro-request-id']
    )
    assert.deepEqual(JSON.parse(second.body), {
      device: BROWSER,
      ttlSec: 600,
      holder: 'e2e-run r1',
      require: ['portForward']
    })
    assert.deepEqual(
      maestro.calls.filter(call => ['lease', 'claim'].includes(call[0])),
      [['claim', 'lease-9', { attach: false }]]
    )
    await leased.release()
    assert.deepEqual(maestro.calls.at(-1), ['release', BROWSER])
  })

  it('U16 is Blocked when Mason will not lease the browser to forward, tries the next when another holder has it, and passes other failures on', async () => {
    const leaseWith = async (status, body) =>
      await leaseFirstFree(fakeMaestro(), [{ id: BROWSER }], {
        ttlSec: 60,
        holder: 'h',
        forwards: forwardsOf({ fetchFn: async () => answer(status, body) })
          .forwards
      })
    await assert.rejects(
      leaseWith(501, {
        error: {
          code: 'CAPABILITY_UNAVAILABLE',
          message: `${BROWSER}'s node runs a Mason without port forwarding`
        }
      }),
      {
        name: 'Blocked',
        message: `mason-gap:browser-memory: leasing ${BROWSER} to forward: ${BROWSER}'s node runs a Mason without port forwarding (CAPABILITY_UNAVAILABLE)`
      }
    )
    assert.equal(
      await leaseWith(409, { error: { code: 'DEVICE_IN_USE', message: 'x' } }),
      undefined
    )
    await assert.rejects(leaseWith(500, 'oops'), { code: 'HTTP_500' })
  })

  it('gives back a lease the client could not take', async () => {
    const requests = []
    const { forwards } = forwardsOf({
      fetchFn: async (url, { method }) => {
        requests.push([method, url])
        return answer(200, { lease: { id: 'lease-9' } })
      }
    })
    await assert.rejects(
      forwards.lease(
        fakeMaestro(),
        { id: BROWSER },
        { ttlSec: 1, holder: 'h' }
      ),
      { code: 'LEASE_EXPIRED' }
    )
    assert.deepEqual(requests.at(-1), [
      'DELETE',
      'https://mason.test/api/v2/test-devices/leases/lease-9'
    ])
  })
})
