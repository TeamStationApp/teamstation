import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { excludedSet } from './mesh.mjs'
import {
  BROWSER_GAP,
  browserCandidates,
  browserDown,
  browserGap,
  browserPool,
  buildOf,
  featuresFor,
  featureText,
  GOLDEN_CHROMIUM_BUILD,
  goldenNeed,
  isBrowser,
  takesGpuBrowser
} from './meshBrowsers.mjs'
import { fakeMaestro, meshBrowser, meshDevice } from './test/fakes.mjs'

/** A Chromium build other than the pinned one, and a model of the pinned one, as the mesh lists them. */
const OTHER = String(Number(GOLDEN_CHROMIUM_BUILD) + 1)
const PINNED_MODEL = `Chrome/${GOLDEN_CHROMIUM_BUILD}.0.8127.0`

/** Timers that never fire: a lease's renewal is not this test's. */
const timers = {
  setInterval: () => 1,
  clearInterval: () => undefined
}

describe('mesh browsers', () => {
  it('asks for gpu, videoDecode and hevc by what the need names, and nothing for a generic need', () => {
    assert.deepEqual(featuresFor(undefined), [])
    assert.deepEqual(featuresFor({ role: 'browser', needs: [] }), [])
    assert.deepEqual(featuresFor({ role: 'browser', needs: ['gpu'] }), ['gpu'])
    assert.deepEqual(featuresFor({ role: 'browser', needs: ['video'] }), [
      'videoDecode'
    ])
    assert.deepEqual(
      featuresFor({ role: 'browser', needs: ['video', 'hevc', 'gpu'] }),
      ['gpu', 'hevc', 'videoDecode']
    )
    assert.deepEqual(
      featuresFor({ role: 'browser', needs: [], codecs: ['h264', 'aac'] }),
      ['videoDecode']
    )
    assert.deepEqual(
      featuresFor({ role: 'browser', needs: [], codecs: ['hevc'] }),
      ['hevc', 'videoDecode']
    )
    assert.equal(featureText([]), 'generic')
    assert.equal(featureText(['gpu', 'hevc']), 'gpu+hevc')
  })

  it('offers only free browsers with every feature, never a GPU one for a generic need, the fewest extra first, then the quieter node, then the id', () => {
    const devices = [
      meshDevice('IPHONE1'),
      meshBrowser('browser-gpu-1', { features: ['gpu'] }),
      // As Mason's hubs: every decoding browser carries gpu too.
      meshBrowser('browser-video-1', { features: ['gpu', 'videoDecode'] }),
      meshBrowser('browser-generic-2', { hub: 'node-k' }),
      meshBrowser('browser-generic-1'),
      meshBrowser('browser-generic-3', { lease: { id: 'theirs' } }),
      meshDevice('IPHONE2', { lease: { id: 'busy' } }),
      { ...meshBrowser('browser-generic-4'), ready: false }
    ]
    assert.equal(isBrowser(devices[0]), false)
    assert.equal(isBrowser(devices[1]), true)
    // node-m holds one lease (IPHONE2), node-k none: generic-2 first among the generic ones.
    assert.deepEqual(
      browserCandidates(devices, []).map(device => device.id),
      ['browser-generic-2@node-k', 'browser-generic-1@node-m']
    )
    assert.deepEqual(
      browserCandidates(devices, ['gpu']).map(device => device.id),
      ['browser-gpu-1@node-m', 'browser-video-1@node-m']
    )
    assert.deepEqual(
      browserCandidates(devices, ['videoDecode']).map(device => device.id),
      ['browser-video-1@node-m']
    )
    assert.deepEqual(browserCandidates(devices, ['hevc']), [])
    // A decoding browser without gpu serves no video need; the same browser with gpu does.
    const video = featuresFor({ role: 'browser', needs: ['video'] })
    assert.deepEqual(
      browserCandidates(
        [meshBrowser('browser-video-2', { features: ['videoDecode'] })],
        video
      ),
      []
    )
    assert.deepEqual(
      browserCandidates(
        [meshBrowser('browser-video-2', { features: ['gpu', 'videoDecode'] })],
        video
      ).map(device => device.id),
      ['browser-video-2@node-m']
    )
    // With the plain browsers taken or excluded, a generic need still never gets the GPU one.
    assert.deepEqual(
      browserCandidates(devices, [], {
        taken: new Set(['browser-generic-2@node-k']),
        excluded: excludedSet(['browser-generic-1@node-m'])
      }),
      []
    )
    assert.equal(
      browserGap([meshBrowser('browser-gpu-1', { features: ['gpu'] })], {
        role: 'browser',
        needs: []
      }),
      'runner:needs-mason-browser:generic: no free Mason browser carries generic (the mesh lists browser-gpu-1@node-m [gpu])'
    )
  })

  it('leases the first browser on open, hands it to the first lease, leases the next one after, and releases each once', async () => {
    const maestro = fakeMaestro({
      devices: [
        meshBrowser('browser-generic-1'),
        meshBrowser('browser-generic-2')
      ]
    })
    const said = []
    const pool = browserPool(
      maestro,
      { role: 'browser', needs: [] },
      {
        ttlSec: 600,
        holder: 'e2e-run r1',
        timers,
        say: line => said.push(line)
      }
    )
    assert.deepEqual(pool.features, [])
    const first = await pool.open()
    assert.deepEqual(
      {
        id: first.id,
        version: first.version,
        features: first.features,
        holder: first.holder
      },
      {
        id: 'browser-generic-1@node-m',
        version: 'Chrome/158.0.8127.0',
        features: [],
        holder: first.holder
      }
    )
    assert.ok(first.holder != null)
    assert.equal(await pool.lease(), first)
    const second = await pool.lease()
    assert.equal(second.id, 'browser-generic-2@node-m')
    await second.release()
    await second.release()
    await pool.close()
    await pool.close()
    assert.deepEqual(
      maestro.calls.filter(call => ['lease', 'release'].includes(call[0])),
      [
        ['lease', 'browser-generic-1@node-m', 600],
        ['lease', 'browser-generic-2@node-m', 600],
        ['release', 'browser-generic-2@node-m'],
        ['release', 'browser-generic-1@node-m']
      ]
    )
    assert.deepEqual(said, [
      'browser: generic browser-generic-1@node-m leased',
      'browser: generic browser-generic-2@node-m leased',
      'released browser-generic-2@node-m',
      'released browser-generic-1@node-m'
    ])
  })

  it('answers no gap while a browser carries the need, free or held, else the Blocked reason naming the mesh', () => {
    const listed = [
      meshBrowser('browser-generic-1'),
      meshBrowser('browser-gpu-1', {
        features: ['gpu'],
        lease: { holder: 'x' }
      })
    ]
    assert.equal(browserGap(listed, { role: 'browser', needs: [] }), undefined)
    // A GPU browser another holder has is waited for, not a gap.
    assert.equal(
      browserGap(listed, { role: 'browser', needs: ['gpu'] }),
      undefined
    )
    assert.equal(
      browserGap([meshBrowser('browser-generic-1')], {
        role: 'browser',
        needs: ['gpu']
      }),
      'runner:needs-mason-browser:gpu: no free Mason browser carries gpu (the mesh lists browser-generic-1@node-m)'
    )
    assert.equal(
      browserGap(
        listed,
        { role: 'browser', needs: [] },
        {
          excluded: excludedSet([
            'browser-generic-1@node-m',
            'browser-gpu-1@node-m'
          ])
        }
      ),
      'runner:needs-mason-browser:generic: no free Mason browser carries generic (the mesh lists browser-generic-1@node-m, browser-gpu-1@node-m [gpu] (held); excluded: browser-generic-1@node-m, browser-gpu-1@node-m)'
    )
  })

  it('answers browserDown only when every carrier is listed not ready or not available, naming each state; a free, held or in-use one is no block', () => {
    const generic = { role: 'browser', needs: [] }
    const down = [
      { ...meshBrowser('browser-generic-1'), ready: false },
      { ...meshBrowser('browser-generic-2'), available: false }
    ]
    assert.equal(
      browserDown(down, generic),
      'runner:needs-mason-browser:generic: every Mason browser that carries generic is listed not ready or not available (browser-generic-1@node-m (not ready), browser-generic-2@node-m (not available))'
    )
    for (const [why, other] of [
      ['free', meshBrowser('browser-generic-3')],
      ['held', meshBrowser('browser-generic-3', { lease: { id: 'theirs' } })],
      ['busy', { ...meshBrowser('browser-generic-3'), busy: true }],
      ['attached', { ...meshBrowser('browser-generic-3'), attached: true }]
    ])
      assert.equal(browserDown([...down, other], generic), undefined, why)
    // A node down under a lease, busy or attached is down, not held or in use.
    for (const [why, other] of [
      ['held', meshBrowser('browser-generic-3', { lease: { id: 'theirs' } })],
      ['busy', { ...meshBrowser('browser-generic-3'), busy: true }],
      ['attached', { ...meshBrowser('browser-generic-3'), attached: true }]
    ])
      assert.equal(
        browserDown([...down, { ...other, ready: false }], generic),
        'runner:needs-mason-browser:generic: every Mason browser that carries generic is listed not ready or not available (browser-generic-1@node-m (not ready), browser-generic-2@node-m (not available), browser-generic-3@node-m (not ready))',
        why
      )
    // A leased browser listed not available (as Mason lists a lease) is held, never down.
    assert.equal(
      browserDown(
        [
          ...down,
          {
            ...meshBrowser('browser-generic-3', { lease: { id: 'theirs' } }),
            available: false
          }
        ],
        generic
      ),
      undefined
    )
    // No carrier at all is browserGap's to say, and a GPU browser down never blocks a generic need.
    assert.equal(browserDown([], generic), undefined)
    assert.equal(
      browserDown(
        [
          {
            ...meshBrowser('browser-gpu-1', { features: ['gpu'] }),
            ready: false
          }
        ],
        generic
      ),
      undefined
    )
    // The gap's reason names each non-free browser's state, not "held" for all.
    assert.equal(
      browserGap(down, { role: 'browser', needs: ['gpu'] }),
      'runner:needs-mason-browser:gpu: no free Mason browser carries gpu (the mesh lists browser-generic-1@node-m (not ready), browser-generic-2@node-m (not available))'
    )
  })

  it('leases a browser again once its session released it, when it is the only one that matches', async () => {
    const maestro = fakeMaestro({ devices: [meshBrowser('browser-generic-1')] })
    const pool = browserPool(
      maestro,
      { role: 'browser', needs: [] },
      { ttlSec: 600, holder: 'e2e-run r1', timers, say: () => {} }
    )
    const first = await pool.lease()
    await first.release()
    const again = await pool.lease()
    assert.equal(again.id, 'browser-generic-1@node-m')
    await pool.close()
    assert.deepEqual(
      maestro.calls.filter(call => ['lease', 'release'].includes(call[0])),
      [
        ['lease', 'browser-generic-1@node-m', 600],
        ['release', 'browser-generic-1@node-m'],
        ['lease', 'browser-generic-1@node-m', 600],
        ['release', 'browser-generic-1@node-m']
      ]
    )
  })

  it('waits for a browser another holder has, and leases it once it is free', async () => {
    const busy = meshBrowser('browser-gpu-1', {
      features: ['gpu'],
      lease: { holder: 'another-lane' }
    })
    const maestro = fakeMaestro({ devices: [busy] })
    let now = 0
    const slept = []
    const said = []
    const pool = browserPool(
      maestro,
      { role: 'browser', needs: ['gpu'] },
      {
        ttlSec: 600,
        holder: 'e2e-run r1',
        timers,
        waitMinutes: 20,
        clock: () => now,
        sleep: async ms => {
          slept.push(ms)
          now += ms
          // The other holder lets go after one poll.
          delete busy.lease
          busy.available = true
        },
        say: line => said.push(line)
      }
    )
    const leased = await pool.open()
    assert.equal(leased.id, 'browser-gpu-1@node-m')
    assert.deepEqual(leased.features, ['gpu'])
    assert.deepEqual(slept, [15_000])
    assert.ok(
      said.includes(
        'no free Mason browser carries gpu yet; waiting up to 20 min'
      )
    )
    await pool.close()
  })

  it('stops waiting at the deadline, Blocked naming the mesh', async () => {
    const maestro = fakeMaestro({
      devices: [
        meshBrowser('browser-generic-1', { lease: { holder: 'another-lane' } })
      ]
    })
    let now = 0
    const pool = browserPool(
      maestro,
      { role: 'browser', needs: [] },
      {
        ttlSec: 600,
        timers,
        waitMinutes: 1,
        clock: () => now,
        sleep: async ms => {
          now += ms
        }
      }
    )
    await assert.rejects(pool.open(), {
      name: 'Blocked',
      message:
        'runner:needs-mason-browser:generic: no free Mason browser carries generic (the mesh lists browser-generic-1@node-m (held))'
    })
  })

  it('leases nothing once closed, and gives back a lease granted while it closed', async () => {
    const maestro = fakeMaestro({ devices: [meshBrowser('browser-generic-1')] })
    const closedFirst = browserPool(
      maestro,
      { role: 'browser', needs: [] },
      { ttlSec: 600, timers }
    )
    await closedFirst.close()
    await assert.rejects(closedFirst.open(), {
      name: 'Blocked',
      message:
        'runner:needs-mason-browser:generic: the run let its browsers go before this one was leased'
    })
    assert.ok(!maestro.calls.some(call => call[0] === 'lease'))
    // A close that lands while the lease is being granted.
    const racing = fakeMaestro({ devices: [meshBrowser('browser-generic-1')] })
    const closing = {}
    const lease = racing.lease
    racing.lease = async options => {
      const granted = await lease(options)
      await closing.pool.close()
      return granted
    }
    const pool = browserPool(
      racing,
      { role: 'browser', needs: [] },
      { ttlSec: 600, timers }
    )
    closing.pool = pool
    await assert.rejects(pool.open(), {
      name: 'Blocked',
      message:
        'runner:needs-mason-browser:generic: the run let its browsers go while browser-generic-1@node-m was being leased'
    })
    assert.deepEqual(
      racing.calls.filter(call => ['lease', 'release'].includes(call[0])),
      [
        ['lease', 'browser-generic-1@node-m', 600],
        ['release', 'browser-generic-1@node-m']
      ]
    )
  })

  it('passes over a browser another holder leased since the listing, and is Blocked naming the mesh when none is left', async () => {
    const maestro = fakeMaestro({
      devices: [
        meshBrowser('browser-gpu-1', { features: ['gpu'] }),
        meshBrowser('browser-gpu-2', { features: ['gpu'] }),
        meshBrowser('browser-generic-1')
      ],
      raced: ['browser-gpu-1@node-m']
    })
    const pool = browserPool(
      maestro,
      { role: 'browser', needs: ['gpu'] },
      { ttlSec: 60, timers, excluded: excludedSet(['x@node-z']) }
    )
    assert.equal((await pool.open()).id, 'browser-gpu-2@node-m')
    await assert.rejects(
      pool.lease().then(() => pool.lease()),
      error => {
        assert.equal(error.name, 'Blocked')
        assert.equal(
          error.message,
          `${BROWSER_GAP}:gpu: no free Mason browser carries gpu (the mesh lists browser-gpu-1@node-m [gpu] (held), browser-gpu-2@node-m [gpu] (held), browser-generic-1@node-m; excluded: x@node-z)`
        )
        return true
      }
    )
    const empty = browserPool(fakeMaestro({ devices: [] }), undefined, {
      timers
    })
    await assert.rejects(
      empty.open(),
      new RegExp(
        `: ${BROWSER_GAP}:generic: no free Mason browser carries generic \\(the mesh lists no browser\\)$`
      )
    )
  })

  it('goes on past a release that fails, releasing the rest, and names the one that failed', async () => {
    const maestro = fakeMaestro({
      devices: [
        meshBrowser('browser-generic-1'),
        meshBrowser('browser-generic-2')
      ],
      failures: { release: ['the hub did not answer'] }
    })
    const pool = browserPool(
      maestro,
      { role: 'browser', needs: [] },
      { timers }
    )
    await pool.open()
    await pool.lease()
    await pool.lease()
    await assert.rejects(
      pool.close(),
      /: browser release failed: browser-generic-1@node-m: the hub did not answer$/
    )
    assert.deepEqual(
      maestro.calls.filter(call => call[0] === 'release').map(call => call[1]),
      ['browser-generic-1@node-m', 'browser-generic-2@node-m']
    )
  })

  it('U1 prefer: leases the preferred free browser on open even when the ranking puts another first', async () => {
    const maestro = fakeMaestro({
      devices: [
        meshBrowser('browser-generic-1'),
        meshBrowser('browser-generic-2'),
        meshBrowser('browser-generic-3')
      ]
    })
    const said = []
    const pool = browserPool(
      maestro,
      { role: 'browser', needs: [] },
      {
        ttlSec: 60,
        timers,
        prefer: 'browser-generic-3@node-m',
        say: line => said.push(line)
      }
    )
    assert.equal((await pool.open()).id, 'browser-generic-3@node-m')
    // The preference adds no listing and no lease call: one of each, as without it.
    assert.deepEqual(
      maestro.calls.filter(call => ['devices', 'lease'].includes(call[0])),
      [['devices'], ['lease', 'browser-generic-3@node-m', 60]]
    )
    assert.deepEqual(said, ['browser: generic browser-generic-3@node-m leased'])
    await pool.close()
  })

  it('U2 prefer: never tries a preferred browser that is leased, unready, excluded or of the wrong features, and leases the best other', async () => {
    const cases = [
      [
        'leased',
        meshBrowser('browser-generic-9', { lease: { id: 'theirs' } }),
        {}
      ],
      ['unready', { ...meshBrowser('browser-generic-9'), ready: false }, {}],
      [
        'excluded',
        meshBrowser('browser-generic-9'),
        { excluded: excludedSet(['browser-generic-9@node-m']) }
      ],
      [
        'wrong features',
        meshBrowser('browser-generic-9', { features: ['gpu'] }),
        {}
      ]
    ]
    for (const [why, preferred, extra] of cases) {
      const maestro = fakeMaestro({
        devices: [
          preferred,
          meshBrowser('browser-generic-2'),
          meshBrowser('browser-generic-1')
        ]
      })
      const said = []
      const pool = browserPool(
        maestro,
        { role: 'browser', needs: [] },
        {
          ttlSec: 60,
          timers,
          prefer: 'browser-generic-9@node-m',
          say: line => said.push(line),
          ...extra
        }
      )
      assert.equal(
        (await pool.open()).id,
        'browser-generic-1@node-m',
        `preferred ${why}`
      )
      assert.deepEqual(
        maestro.calls.filter(call => call[0] === 'lease').map(call => call[1]),
        ['browser-generic-1@node-m'],
        `preferred ${why}`
      )
      assert.deepEqual(
        said,
        [
          'browser: preferred browser-generic-9@node-m is not free; taking the best other',
          'browser: generic browser-generic-1@node-m leased'
        ],
        `preferred ${why}`
      )
      await pool.close()
    }
  })

  it('U2 prefer: passes on to the next free browser when the preferred one is leased elsewhere since the listing (DEVICE_IN_USE)', async () => {
    const maestro = fakeMaestro({
      devices: [
        meshBrowser('browser-generic-1'),
        meshBrowser('browser-generic-2'),
        meshBrowser('browser-generic-3')
      ],
      raced: ['browser-generic-3@node-m']
    })
    const said = []
    const pool = browserPool(
      maestro,
      { role: 'browser', needs: [] },
      {
        ttlSec: 60,
        timers,
        prefer: 'browser-generic-3@node-m',
        say: line => said.push(line)
      }
    )
    assert.equal((await pool.open()).id, 'browser-generic-1@node-m')
    assert.deepEqual(
      maestro.calls.filter(call => call[0] === 'lease').map(call => call[1]),
      ['browser-generic-3@node-m', 'browser-generic-1@node-m']
    )
    assert.match(
      said[0],
      /browser-generic-3@node-m was leased by another holder after the listing \(DEVICE_IN_USE\)/
    )
    await pool.close()
  })

  it('U2c claim: no lease takes a browser the sweep claimed for another row: it waits, naming the claim, and takes the browser once the claim drops', async () => {
    const maestro = fakeMaestro({
      devices: [
        meshBrowser('browser-generic-1'),
        meshBrowser('browser-generic-2', { lease: { id: 'theirs' } })
      ]
    })
    const said = []
    let clock = 0
    const pool = browserPool(
      maestro,
      { role: 'browser', needs: [] },
      {
        ttlSec: 60,
        timers,
        prefer: 'browser-generic-2@node-m',
        claimedElsewhere: () => ['browser-generic-1@node-m'],
        waitMinutes: 1,
        pollMs: 30_000,
        clock: () => clock,
        sleep: async ms => {
          clock += ms
        },
        say: line => said.push(line)
      }
    )
    // Its preferred browser is another holder's and the only free one is claimed: it waits out its minute, then is Blocked naming the claim.
    await assert.rejects(pool.open(), {
      name: 'Blocked',
      message:
        /; browser-generic-1@node-m free but claimed by other rows of this sweep$/
    })
    assert.ok(
      said.includes(
        'no free Mason browser carries generic yet; browser-generic-1@node-m free but claimed by other rows of this sweep; waiting up to 1 min'
      ),
      said.join('\n')
    )
    assert.deepEqual(
      maestro.calls.filter(call => call[0] === 'lease'),
      []
    )
    assert.ok(
      said.includes(
        'browser: preferred browser-generic-2@node-m is not free; taking the best other'
      ),
      said.join('\n')
    )
    await pool.close()

    // A later lease passes over a claimed browser too, and takes it once its claim drops (read afresh on each lease).
    const claims = ['browser-generic-1@node-m']
    const later = browserPool(
      fakeMaestro({
        devices: [
          meshBrowser('browser-generic-1'),
          meshBrowser('browser-generic-3')
        ]
      }),
      { role: 'browser', needs: [] },
      {
        ttlSec: 60,
        timers,
        claimedElsewhere: () => claims
      }
    )
    assert.equal((await later.open()).id, 'browser-generic-3@node-m')
    // The first lease() answers the browser open() took; the next one leases.
    assert.equal((await later.lease()).id, 'browser-generic-3@node-m')
    await assert.rejects(later.lease(), { name: 'Blocked' })
    claims.length = 0
    assert.equal((await later.lease()).id, 'browser-generic-1@node-m')
    await later.close()
  })

  it('U3 prefer: applies to the first lease only; the second lease takes the usual ranking', async () => {
    const maestro = fakeMaestro({
      devices: [
        meshBrowser('browser-generic-1'),
        meshBrowser('browser-generic-2'),
        meshBrowser('browser-generic-3')
      ]
    })
    const pool = browserPool(
      maestro,
      { role: 'browser', needs: [] },
      { ttlSec: 60, timers, prefer: 'browser-generic-3@node-m' }
    )
    assert.equal((await pool.open()).id, 'browser-generic-3@node-m')
    assert.equal((await pool.lease()).id, 'browser-generic-3@node-m')
    const second = await pool.lease()
    assert.equal(second.id, 'browser-generic-1@node-m')
    await second.release()
    // With generic-3 still held and generic-1 free again, the third lease ranks as usual too.
    assert.equal((await pool.lease()).id, 'browser-generic-1@node-m')
    await pool.close()
  })
  it('G2 golden build: reads a browser build from its model, and a golden need holds the need to the pinned build', () => {
    assert.equal(
      buildOf(meshBrowser('b', { model: `Chrome/${OTHER}.0.8200.12` })),
      OTHER
    )
    assert.equal(buildOf(meshBrowser('b', { model: '' })), undefined)
    assert.equal(buildOf({}), undefined)
    assert.deepEqual(goldenNeed(undefined), {
      role: 'browser',
      needs: [],
      build: GOLDEN_CHROMIUM_BUILD
    })
    assert.deepEqual(goldenNeed({ role: 'browser', needs: ['gpu'] }), {
      role: 'browser',
      needs: ['gpu'],
      build: GOLDEN_CHROMIUM_BUILD
    })
    // The features a golden need asks for are the need's own.
    assert.deepEqual(
      featuresFor(goldenNeed({ role: 'browser', needs: ['gpu'] })),
      ['gpu']
    )
  })

  it('G3 golden build: offers and answers no gap only for browsers of the build, and names each build when none serves', () => {
    const other = { model: `Chrome/${OTHER}.0.8200.0` }
    const devices = [
      meshBrowser('browser-generic-1', other),
      meshBrowser('browser-generic-2', { model: PINNED_MODEL }),
      meshBrowser('browser-gpu-1', { ...other, features: ['gpu'] })
    ]
    // Without a build, both builds are candidates; with one, only that build.
    assert.deepEqual(
      browserCandidates(devices, []).map(device => device.id),
      ['browser-generic-1@node-m', 'browser-generic-2@node-m']
    )
    assert.deepEqual(
      browserCandidates(devices, [], { build: GOLDEN_CHROMIUM_BUILD }).map(
        device => device.id
      ),
      ['browser-generic-2@node-m']
    )
    assert.deepEqual(
      browserCandidates(devices, [], { build: '160' }).map(device => device.id),
      []
    )
    assert.equal(browserGap(devices, goldenNeed(undefined)), undefined)
    // The GPU browser runs the other build: a golden GPU row has no browser, and the reason names every build.
    assert.equal(
      browserGap(devices, goldenNeed({ role: 'browser', needs: ['gpu'] })),
      `runner:needs-mason-browser:gpu@chromium-${GOLDEN_CHROMIUM_BUILD}: no free Mason browser carries gpu on Chromium ${GOLDEN_CHROMIUM_BUILD} (a golden row runs only on GOLDEN_CHROMIUM_BUILD) (the mesh lists browser-generic-1@node-m chromium-${OTHER}, browser-generic-2@node-m chromium-${GOLDEN_CHROMIUM_BUILD}, browser-gpu-1@node-m chromium-${OTHER} [gpu])`
    )
    // A non-golden GPU row still has one.
    assert.equal(
      browserGap(devices, { role: 'browser', needs: ['gpu'] }),
      undefined
    )
  })

  it('G8 golden build: a plain row ranks another build ahead of the pinned one and takes the pinned one only when nothing else is free; a golden row still takes the pinned build', () => {
    const pinnedFirst = [
      meshBrowser('browser-generic-1', { model: PINNED_MODEL }),
      meshBrowser('browser-generic-2', { model: `Chrome/${OTHER}.0.8200.0` })
    ]
    // The pinned browser sorts first by id; a plain row still gets the other build.
    assert.deepEqual(
      browserCandidates(pinnedFirst, []).map(device => device.id),
      ['browser-generic-2@node-m', 'browser-generic-1@node-m']
    )
    assert.deepEqual(
      browserCandidates(pinnedFirst, [], { build: GOLDEN_CHROMIUM_BUILD }).map(
        device => device.id
      ),
      ['browser-generic-1@node-m']
    )
    // With only the pinned build free, a plain row takes it.
    assert.deepEqual(
      browserCandidates(pinnedFirst, [], {
        taken: new Set(['browser-generic-2@node-m'])
      }).map(device => device.id),
      ['browser-generic-1@node-m']
    )
    // Fewer extra features still ranks first: a plain GPU row's pinned plain-GPU browser beats another build's GPU browser with more features.
    const gpu = [
      meshBrowser('browser-gpu-1', {
        model: `Chrome/${OTHER}.0.8200.0`,
        features: ['gpu', 'videoDecode']
      }),
      meshBrowser('browser-gpu-2', { model: PINNED_MODEL, features: ['gpu'] })
    ]
    assert.deepEqual(
      browserCandidates(gpu, ['gpu']).map(device => device.id),
      ['browser-gpu-2@node-m', 'browser-gpu-1@node-m']
    )
  })

  it('G4 golden build: waits for a held browser of the build while another build is free, and leases the build once it frees', async () => {
    const pinned = meshBrowser('browser-generic-2', {
      model: PINNED_MODEL,
      lease: { holder: 'another-lane' }
    })
    const maestro = fakeMaestro({
      devices: [
        meshBrowser('browser-generic-1', { model: `Chrome/${OTHER}.0.8200.0` }),
        pinned
      ]
    })
    let now = 0
    const slept = []
    const said = []
    const pool = browserPool(maestro, goldenNeed(undefined), {
      ttlSec: 600,
      holder: 'e2e-run r1',
      timers,
      waitMinutes: 20,
      clock: () => now,
      sleep: async ms => {
        slept.push(ms)
        now += ms
        delete pinned.lease
        pinned.available = true
      },
      say: line => said.push(line)
    })
    const leased = await pool.open()
    assert.equal(leased.id, 'browser-generic-2@node-m')
    assert.equal(leased.version, PINNED_MODEL)
    assert.deepEqual(slept, [15_000])
    assert.ok(
      said.includes(
        `no free Mason browser carries generic@chromium-${GOLDEN_CHROMIUM_BUILD} yet; waiting up to 20 min`
      ),
      said.join('\n')
    )
    // The free browser of the other build was never asked for.
    assert.deepEqual(
      maestro.calls.filter(call => call[0] === 'lease'),
      [['lease', 'browser-generic-2@node-m', 600]]
    )
    await pool.close()
  })

  it('G5 golden build: stops waiting at the deadline, Blocked naming the build and the wait, never leasing the other build', async () => {
    const maestro = fakeMaestro({
      devices: [
        meshBrowser('browser-generic-1', { model: `Chrome/${OTHER}.0.8200.0` }),
        meshBrowser('browser-generic-2', {
          model: PINNED_MODEL,
          lease: { holder: 'another-lane' }
        })
      ]
    })
    let now = 0
    const pool = browserPool(maestro, goldenNeed(undefined), {
      ttlSec: 600,
      timers,
      waitMinutes: 1,
      clock: () => now,
      sleep: async ms => {
        now += ms
      }
    })
    await assert.rejects(pool.open(), {
      name: 'Blocked',
      message: `runner:needs-mason-browser:generic@chromium-${GOLDEN_CHROMIUM_BUILD}: no free Mason browser carries generic on Chromium ${GOLDEN_CHROMIUM_BUILD} (a golden row runs only on GOLDEN_CHROMIUM_BUILD) (the mesh lists browser-generic-1@node-m chromium-${OTHER}, browser-generic-2@node-m chromium-${GOLDEN_CHROMIUM_BUILD} (held)); waited 1 min for one, and took no other build`
    })
    assert.ok(!maestro.calls.some(call => call[0] === 'lease'))
  })

  describe('for a row that reads its memory', () => {
    const MEMORY = { role: 'browser', needs: ['video', 'devtools'] }
    const VIDEO = ['gpu', 'videoDecode']
    const forwardable = (id, extra) =>
      meshBrowser(id, {
        features: VIDEO,
        forwardTargets: ['devtools'],
        ...extra
      })

    /** devtoolsForwards, recording each step beside the client's calls. */
    const fakeForwards = (calls, { openError, closeError } = {}) => ({
      lease: async (client, device, options) => {
        calls.push(['lease to forward', device.id])
        return await client.lease({ device: device.id, ...options })
      },
      open: async (device, lease) => {
        calls.push(['forward', device, lease])
        if (openError != null) throw openError
        return {
          address: '127.0.0.1:41000',
          close: async () => {
            calls.push(['forward removed', device])
            if (closeError != null) throw closeError
          }
        }
      }
    })
    const steps = maestro =>
      maestro.calls.filter(call => call[0] !== 'devices').map(call => call[0])
    const poolOf = (maestro, need, options) =>
      browserPool(maestro, need, {
        ttlSec: 600,
        holder: 'e2e-run r1',
        timers,
        ...options
      })

    it('U15 leases a browser Mason forwards DevTools to, hands on the address, and removes the forward before the lease', async () => {
      const maestro = fakeMaestro({
        devices: [
          meshBrowser('browser-video-1', { features: VIDEO }),
          forwardable('browser-video-2')
        ]
      })
      const pool = poolOf(maestro, MEMORY, {
        forwards: fakeForwards(maestro.calls)
      })
      const browser = await pool.open()
      assert.equal(browser.id, 'browser-video-2@node-m')
      assert.equal(browser.devtools, '127.0.0.1:41000')
      await pool.close()
      assert.deepEqual(steps(maestro), [
        'lease to forward',
        'lease',
        'forward',
        'forward removed',
        'release'
      ])
    })

    it('U15 forwards nothing for a row that does not read memory', async () => {
      const maestro = fakeMaestro({ devices: [forwardable('browser-video-1')] })
      const pool = poolOf(
        maestro,
        { role: 'browser', needs: ['video'] },
        { forwards: fakeForwards(maestro.calls) }
      )
      assert.equal('devtools' in (await pool.open()), false)
      await pool.close()
      assert.deepEqual(steps(maestro), ['lease', 'release'])
    })

    it('U15 releases the browser when the forward is refused, and when it will not go', async () => {
      const refusal = new Error('refused')
      const refused = fakeMaestro({ devices: [forwardable('browser-video-1')] })
      await assert.rejects(
        poolOf(refused, MEMORY, {
          forwards: fakeForwards(refused.calls, { openError: refusal })
        }).open(),
        refusal
      )
      assert.equal(steps(refused).at(-1), 'release')

      const said = []
      const stuck = fakeMaestro({ devices: [forwardable('browser-video-1')] })
      const pool = poolOf(stuck, MEMORY, {
        say: line => said.push(line),
        forwards: fakeForwards(stuck.calls, {
          closeError: new Error('not removed')
        })
      })
      await pool.open()
      await pool.close()
      assert.deepEqual(steps(stuck).slice(-2), ['forward removed', 'release'])
      assert.ok(said.includes('not removed'))
    })

    it('U16 is a memory gap where Mason lists no DevTools forward, and the usual one where no browser plays video', () => {
      assert.deepEqual(featuresFor(MEMORY), ['devtools', 'videoDecode'])
      assert.equal(
        browserGap([forwardable('browser-video-1')], MEMORY),
        undefined
      )
      assert.equal(
        browserGap(
          [meshBrowser('browser-video-1', { features: VIDEO })],
          MEMORY
        ),
        'mason-gap:browser-memory: Mason lists no DevTools forward to a browser that carries videoDecode, so its memory cannot be read'
      )
      assert.match(
        browserGap([meshBrowser('browser-generic-1')], MEMORY),
        /^runner:needs-mason-browser:devtools\+videoDecode: /
      )
      // Reaching a page's DevTools asks for no GPU.
      assert.equal(takesGpuBrowser(['devtools']), false)
      assert.equal(takesGpuBrowser(['devtools', 'videoDecode']), true)
    })
  })
})
