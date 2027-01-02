import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runInNewContext } from 'node:vm'

import { expect } from 'chai'
import { describe, it } from 'mocha'

import { APP_ISSUES, appBug } from '../../core/spec'
import type { OwnerApi } from './ownerApi'
import type { StreamingWorld } from './streamingSession'
import {
  type Look,
  type LookTile,
  type PublisherLike,
  Recorder,
  rulesClient,
  seekReached,
  type StepRecord,
  type TargetedDriver,
  type TargetedSession,
  type Verdict,
  type Watcher,
  type WatcherRole
} from './targeted'
import {
  ALIGN_AFTER_MS,
  angleEnds,
  coldJoin,
  drift,
  driftScenario,
  gapSeek,
  HOLE_MARGIN_MS,
  ownerPanel,
  panelRowScript,
  publisherOutage,
  streamCuts,
  tvCameras
} from './targetedScenarios'

/**
 * A fake targeted session on a virtual clock: sleeping moves the clock on, a
 * camera's cut leaves a hole in its footage, and each watcher plays live or
 * from where it was sought, paused or not. A watcher's `bugs` make it show
 * what a broken player would.
 */

export const T0 = Date.UTC(2026, 10, 14, 12, 0, 0)

export type Bug =
  | 'silent'
  | 'catchingUp'
  | 'stalled'
  | 'noClocks'
  | 'drift'
  | 'noPause'
  | 'noTiles'
  | 'unknownMotion'
  | 'notRecordingYet'
  /** A camera that is out or ended loses its tile, rather than saying so. */
  | 'hidesOut'
  /** Its camera shows again 8 s after the hole ends. */
  | 'slowBack'
  /** Its player bridges a hole: it never shows the camera out. */
  | 'bridges'
  /** Its live view trails the publisher by 50 s, and shows a hole only when it gets there. */
  | 'trails'

interface FakeWatcher extends Watcher {
  calls: string[]
}

export interface World {
  clock: { t: number }
  labels: string[]
  holes: Map<string, Array<[number, number]>>
  ended: Map<string, number>
  publisherCalls: string[]
  endCalls: string[]
}

export function makeWorld(labels: string[]): World {
  return {
    clock: { t: T0 },
    labels,
    holes: new Map(),
    ended: new Map(),
    publisherCalls: [],
    endCalls: []
  }
}

/** What a watcher plays: live, from a sought moment, or held paused. */
interface Playhead {
  anchor: number | null
  anchorAt: number
  paused: boolean
  frozen: number
}

function shown(head: Playhead, now: number): number {
  if (head.paused) return head.frozen
  if (head.anchor == null) return now
  return head.anchor + (now - head.anchorAt)
}

export function watcher(
  world: World,
  role: WatcherRole,
  bugs: Bug[] = [],
  extra: Partial<Watcher> = {}
): FakeWatcher & { head: Playhead; look: () => Look } {
  const head: Playhead = { anchor: null, anchorAt: 0, paused: false, frozen: 0 }
  const calls: string[] = []
  const now = (): number => world.clock.t
  const look = (): Look => {
    const t = now()
    if (bugs.includes('noTiles')) {
      return { atMs: t, tiles: null, reason: 'the player is not up' }
    }
    const trails = bugs.includes('trails')
    const at =
      shown(head, t) -
      (trails && head.anchor == null && !head.paused ? 50_000 : 0)
    const tiles = world.labels.map((angle): LookTile => {
      const endedAt = world.ended.get(angle)
      const late = bugs.includes('slowBack') ? 8000 : 0
      const out =
        !bugs.includes('bridges') &&
        (world.holes.get(angle) ?? []).some(
          ([start, end]) =>
            (at >= start && at < end + late) ||
            (!trails && t >= start && t < end + late)
        )
      if (bugs.includes('silent')) {
        return { angle, advancing: false, notice: null, wallMs: at }
      }
      if (endedAt != null && at >= endedAt) {
        return {
          angle,
          advancing: false,
          notice: bugs.includes('catchingUp')
            ? 'Camera catching up…'
            : 'Stopped recording',
          wallMs: null
        }
      }
      if (out) {
        return {
          angle,
          advancing: false,
          notice: 'Waiting for this camera…',
          wallMs: null
        }
      }
      return {
        angle,
        advancing: bugs.includes('unknownMotion')
          ? null
          : !head.paused && !bugs.includes('stalled'),
        notice: bugs.includes('notRecordingYet') ? 'Not recording yet' : null,
        wallMs: bugs.includes('noClocks')
          ? null
          : at +
            (bugs.includes('drift') && angle === 'SynthC'
              ? Math.round((t - T0) / 1000)
              : 0)
      }
    })
    return {
      atMs: t,
      tiles: bugs.includes('hidesOut')
        ? tiles.filter(tile => tile.notice == null)
        : tiles
    }
  }
  const surface: TargetedDriver = {
    name: role,
    join: async () => {
      calls.push('join')
    },
    cut: async angle => {
      calls.push(`cut ${angle}`)
    },
    scrub: async () => {},
    rapidScrub: async () => {},
    skip: async steps => {
      calls.push(`skip ${(steps ?? []).join(',')}`)
    },
    slowMotion: async () => {},
    jumpToPresent: async () => {
      calls.push('jump')
      head.anchor = null
    },
    exitAndReenter: async () => {},
    relaunch: async () => {
      calls.push('relaunch')
      head.anchor = null
      head.paused = false
    },
    probe: async () => ({ tiles: [], bar: null, foreground: true }),
    ...(bugs.includes('noPause') || role === 'ipad'
      ? {}
      : {
          togglePause: async () => {
            calls.push('pause')
            if (head.paused) {
              head.anchor = head.frozen
              head.anchorAt = now()
              head.paused = false
            } else {
              head.frozen = shown(head, now())
              head.paused = true
            }
          }
        })
  }
  return { role, surface, calls, head, look, ...extra }
}

export interface Fake {
  session: TargetedSession
  world: World
  steps: StepRecord[]
}

export function session(
  world: World,
  watchers: Array<ReturnType<typeof watcher>>,
  options: {
    noClocksOnSeek?: boolean
    /** Every seek stays where the bar was, as a touch on a hidden scrub line does. */
    seekMissed?: boolean
    /** Every seek lands this far from its target, as a coarse scrub bar does. */
    seekOffsetMs?: number
  } = {}
): Fake {
  const dir = mkdtempSync(join(tmpdir(), 'targeted-scenarios-'))
  const now = (): number => world.clock.t
  const sleep = async (ms: number): Promise<void> => {
    world.clock.t += ms
  }
  const publishers = new Map<string, PublisherLike>()
  for (const label of world.labels) {
    const publisher = {
      start: async () => {
        world.publisherCalls.push(`start ${label}`)
      },
      stop: async () => {
        world.publisherCalls.push(`stop ${label}`)
        world.ended.set(label, now())
      },
      // The hole ends on the event loop's next turn: the scenario's own work
      // meanwhile (its sleeps and looks on this clock) is all done by then.
      clockBase: () => undefined,
      cut: async (seconds: number): Promise<void> => {
        const start = now()
        const end = start + seconds * 1000
        world.publisherCalls.push(`cut ${label} ${seconds}`)
        world.holes.set(label, [
          ...(world.holes.get(label) ?? []),
          [start, end]
        ])
        await new Promise(resolve => setImmediate(resolve))
        world.clock.t = Math.max(world.clock.t, end)
      }
    }
    publishers.set(label, publisher)
  }
  const record = new Recorder(join(dir, 'targeted.jsonl'), name => name, now)
  const owner: OwnerApi = {
    endCamera: async (gameId, streamId) => {
      world.endCalls.push(`${gameId} ${streamId}`)
    }
  }
  const byWatcher = new Map<Watcher, ReturnType<typeof watcher>>(
    watchers.map(w => [w, w])
  )
  const fake: TargetedSession = {
    writeArtifact: () => undefined,
    world: {
      world: { gameId: 'g1', streams: [] },
      links: { web: 'https://app.example.test/games/g1?tab=watch' }
    } as unknown as StreamingWorld,
    watchers,
    publishers,
    owner,
    record,
    takeStartMs: T0,
    clockBase: () => undefined,
    streamId: label => `id-${label}`,
    look: async w => byWatcher.get(w)!.look(),
    seekTo: async (w, targetMs, within) => {
      const head = byWatcher.get(w)!.head
      if (options.seekMissed === true) {
        return { landed: shown(head, now()), reached: false }
      }
      const landed = Math.min(
        Math.max(targetMs + (options.seekOffsetMs ?? 0), T0),
        now()
      )
      head.anchor = landed
      head.anchorAt = now()
      if (head.paused) head.frozen = landed
      const read = options.noClocksOnSeek === true ? null : landed
      return {
        landed: read,
        reached: read != null && seekReached(read, targetMs, within)
      }
    },
    sleep,
    now
  }
  return { session: fake, world, steps: record.steps }
}

export function verdictsOf(
  steps: StepRecord[]
): Array<[string, string, Verdict]> {
  return steps.map(step => [step.surface, step.step, step.verdict])
}

export const THREE = ['SynthA', 'SynthB', 'SynthC']

describe('the gap-seek scenario', function () {
  it('pauses into the hole, plays on, and finds nothing before the take', async function () {
    const world = makeWorld(THREE)
    const chrome = watcher(world, 'chrome')
    const fake = session(world, [chrome])
    await gapSeek.run(fake.session)
    expect(verdictsOf(fake.steps)).deep.equals([
      ['chrome', 'gap-seek-paused-in-hole', 'passed'],
      ['chrome', 'gap-seek-resumed', 'passed'],
      ['chrome', 'gap-seek-before-take', 'passed']
    ])
    expect(world.publisherCalls).deep.equals(['cut SynthB 20'])
    expect(chrome.calls).deep.equals(['pause', 'pause', 'jump'])
    expect(fake.steps[0].observed).contains('"Waiting for this camera…"')
  })

  it('blocks a watcher that cannot pause and fails one that shows no hole', async function () {
    const world = makeWorld(THREE)
    const fake = session(world, [
      watcher(world, 'ipad'),
      watcher(world, 'iphone', ['silent']),
      watcher(world, 'android', ['notRecordingYet'])
    ])
    await gapSeek.run(fake.session)
    expect(verdictsOf(fake.steps)).deep.equals([
      ['ipad', 'gap-seek-paused', 'blocked'],
      ['iphone', 'gap-seek-paused-in-hole', 'failed'],
      ['iphone', 'gap-seek-resumed', 'failed'],
      ['iphone', 'gap-seek-before-take', 'passed'],
      ['android', 'gap-seek-paused-in-hole', 'passed'],
      ['android', 'gap-seek-resumed', 'passed'],
      ['android', 'gap-seek-before-take', 'failed']
    ])
  })

  it('judges a seek that landed well inside the hole, seconds off its middle', async function () {
    const world = makeWorld(THREE)
    // 4.5 s before the 20 s hole's middle: inside it, as the bench's first try lands.
    const fake = session(world, [watcher(world, 'iphone')], {
      seekOffsetMs: -4500
    })
    await gapSeek.run(fake.session)
    expect(verdictsOf(fake.steps)[0]).deep.equals([
      'iphone',
      'gap-seek-paused-in-hole',
      'passed'
    ])
    expect(fake.steps[0].observed).contains('"Waiting for this camera…"')
  })

  it('blocks the look when the seek landed past the hole, or within its margin of an edge', async function () {
    for (const offset of [12_000, HOLE_MARGIN_MS - 10_000 - 500]) {
      const world = makeWorld(THREE)
      const fake = session(world, [watcher(world, 'iphone')], {
        seekOffsetMs: offset
      })
      await gapSeek.run(fake.session)
      expect(verdictsOf(fake.steps)[0]).deep.equals([
        'iphone',
        'gap-seek-paused-in-hole',
        'blocked'
      ])
      expect(fake.steps[0].observed).match(/^the seek did not reach the hole: /)
    }
  })

  it('blocks the look in the hole when the seek landed unread', async function () {
    const world = makeWorld(THREE)
    const fake = session(world, [watcher(world, 'chrome')], {
      noClocksOnSeek: true
    })
    await gapSeek.run(fake.session)
    expect(fake.steps[0].observed).match(
      /^the seek did not reach the hole: landed unread;/
    )
    expect(fake.steps[0].verdict).equals('blocked')
  })

  it('blocks the look in the hole, never fails it, when the seek stayed where the bar was', async function () {
    const world = makeWorld(THREE)
    const fake = session(world, [watcher(world, 'iphone')], {
      seekMissed: true
    })
    await gapSeek.run(fake.session)
    expect(verdictsOf(fake.steps)[0]).deep.equals([
      'iphone',
      'gap-seek-paused-in-hole',
      'blocked'
    ])
    expect(fake.steps[0].observed).match(
      /^the seek did not reach the hole: landed \d\d:\d\d:\d\d\.\d{3};/
    )
  })

  it('blocks a look whose clocks could not be read, and fails one without the hole', async function () {
    const world = makeWorld(THREE)
    const fake = session(world, [
      watcher(world, 'chrome', ['noClocks']),
      watcher(world, 'iphone', ['hidesOut'])
    ])
    await gapSeek.run(fake.session)
    expect(verdictsOf(fake.steps)).deep.equals([
      ['chrome', 'gap-seek-paused-in-hole', 'blocked'],
      ['chrome', 'gap-seek-resumed', 'passed'],
      ['chrome', 'gap-seek-before-take', 'blocked'],
      ['iphone', 'gap-seek-paused-in-hole', 'failed'],
      ['iphone', 'gap-seek-resumed', 'passed'],
      ['iphone', 'gap-seek-before-take', 'passed']
    ])
    expect(fake.steps[0].observed).match(/^no tile clock read; /)
    expect(fake.steps[3].observed).match(/^no SynthB tile; /)
  })
})

describe('the angle-ends scenario', function () {
  it('shows the ended camera ended, then seeks the finished game', async function () {
    const world = makeWorld(THREE)
    const chrome = watcher(world, 'chrome')
    const fake = session(world, [chrome])
    await angleEnds.run(fake.session)
    expect(verdictsOf(fake.steps)).deep.equals([
      ['chrome', 'angle-ends', 'passed'],
      ['chrome', 'finished-game-seek', 'passed']
    ])
    expect(world.endCalls).deep.equals([
      'g1 id-SynthC',
      'g1 id-SynthA',
      'g1 id-SynthB'
    ])
    expect(chrome.calls).deep.equals(['relaunch'])
    expect(fake.steps[1].observed).match(/^landed 0 s from the middle;/)
  })

  it('fails a watcher that says catching up, and blocks the seek it never read', async function () {
    const world = makeWorld(THREE)
    const fake = session(world, [watcher(world, 'iphone', ['catchingUp'])], {
      noClocksOnSeek: true
    })
    await angleEnds.run(fake.session)
    expect(verdictsOf(fake.steps)).deep.equals([
      ['iphone', 'angle-ends', 'failed'],
      ['iphone', 'finished-game-seek', 'blocked']
    ])
    expect(fake.steps[0].observed).match(/^said catching up; /)
    expect(fake.steps[1].observed).match(
      /^the seek did not reach the middle: landed unread;/
    )
  })

  it('judges the ended camera once a watcher whose view trails by 50 s gets past the end', async function () {
    const world = makeWorld(THREE)
    const fake = session(world, [watcher(world, 'iphone', ['trails'])])
    await angleEnds.run(fake.session)
    expect(
      fake.steps.filter(step => step.step === 'angle-ends').map(s => s.verdict)
    ).deep.equals(['passed'])
  })

  it('fails a watcher whose ended camera is simply gone, and one with no player', async function () {
    const world = makeWorld(THREE)
    const fake = session(world, [
      watcher(world, 'iphone', ['hidesOut']),
      watcher(world, 'android', ['noTiles'])
    ])
    await angleEnds.run(fake.session)
    expect(
      fake.steps.filter(step => step.step === 'angle-ends').map(s => s.verdict)
    ).deep.equals(['failed', 'failed'])
  })
})

describe('the publisher-outage scenario', function () {
  it('says the camera is out, then has it rejoin live and rewound', async function () {
    const world = makeWorld(THREE)
    const fake = session(world, [watcher(world, 'chrome')])
    await publisherOutage.run(fake.session)
    expect(verdictsOf(fake.steps)).deep.equals([
      ['chrome', 'publisher-outage-live-during', 'passed'],
      ['chrome', 'publisher-outage-live-after', 'passed'],
      ['chrome', 'publisher-outage-rewound-during', 'passed'],
      ['chrome', 'publisher-outage-rewound-after', 'passed']
    ])
    expect(world.publisherCalls).deep.equals(['cut SynthA 45', 'cut SynthA 45'])
  })

  it('blocks the rewound rejoin of a watcher whose rewind never got there', async function () {
    const world = makeWorld(THREE)
    const fake = session(world, [watcher(world, 'chrome')], {
      seekMissed: true
    })
    await publisherOutage.run(fake.session)
    expect(verdictsOf(fake.steps)).deep.equals([
      ['chrome', 'publisher-outage-live-during', 'passed'],
      ['chrome', 'publisher-outage-live-after', 'passed'],
      ['chrome', 'publisher-outage-rewound-during', 'passed'],
      ['chrome', 'publisher-outage-rewound-after', 'blocked']
    ])
    expect(fake.steps[3].observed).equals(
      'the seek did not reach a minute behind the live view'
    )
  })

  it('judges a watcher whose live view trails by 50 s when its view reaches the cut', async function () {
    const world = makeWorld(THREE)
    const fake = session(world, [watcher(world, 'iphone', ['trails'])])
    await publisherOutage.run(fake.session)
    expect(verdictsOf(fake.steps)).deep.equals([
      ['iphone', 'publisher-outage-live-during', 'passed'],
      ['iphone', 'publisher-outage-live-after', 'passed'],
      ['iphone', 'publisher-outage-rewound-during', 'passed'],
      ['iphone', 'publisher-outage-rewound-after', 'passed']
    ])
  })

  it('judges each watcher when its own view reaches the cut, whatever the others trail', async function () {
    const world = makeWorld(THREE)
    const fake = session(world, [
      watcher(world, 'iphone', ['trails']),
      watcher(world, 'chrome')
    ])
    await publisherOutage.run(fake.session)
    expect(
      verdictsOf(fake.steps).filter(([, step]) => step.endsWith('-during'))
    ).deep.equals([
      ['iphone', 'publisher-outage-live-during', 'passed'],
      ['chrome', 'publisher-outage-live-during', 'passed'],
      ['iphone', 'publisher-outage-rewound-during', 'passed'],
      ['chrome', 'publisher-outage-rewound-during', 'passed']
    ])
  })

  it('fails a watcher whose camera that is out is simply gone', async function () {
    const world = makeWorld(THREE)
    const fake = session(world, [watcher(world, 'chrome', ['hidesOut'])])
    await publisherOutage.run(fake.session)
    expect(
      fake.steps
        .filter(step => step.step.endsWith('-during'))
        .map(step => step.verdict)
    ).deep.equals(['failed', 'failed'])
  })

  it('keeps a cut that fails at once for its await, never unheard meanwhile', async function () {
    const world = makeWorld(THREE)
    const fake = session(world, [watcher(world, 'chrome')])
    fake.session.publishers.get('SynthA')!.cut = async () => {
      throw new Error('the synthetic publisher is not running')
    }
    // Real turns of the event loop while the scenario sleeps, so a rejection
    // nobody holds would be reported.
    fake.session.sleep = async ms => {
      world.clock.t += ms
      await new Promise(resolve => setImmediate(resolve))
    }
    const unheard: unknown[] = []
    const listener = (reason: unknown): void => {
      unheard.push(reason)
    }
    const others = process.listeners('unhandledRejection')
    process.removeAllListeners('unhandledRejection')
    process.on('unhandledRejection', listener)
    try {
      const error = await publisherOutage.run(fake.session).then(
        () => null,
        (e: unknown) => e as Error
      )
      expect(error?.message).equals('the synthetic publisher is not running')
      await new Promise(resolve => setImmediate(resolve))
      expect(unheard).deep.equals([])
    } finally {
      process.removeListener('unhandledRejection', listener)
      for (const other of others) process.on('unhandledRejection', other)
    }
  })

  it('fails a watcher that freezes silently', async function () {
    const world = makeWorld(THREE)
    const fake = session(world, [watcher(world, 'android', ['silent'])])
    await publisherOutage.run(fake.session)
    expect(fake.steps.map(step => step.verdict)).deep.equals([
      'failed',
      'failed',
      'failed',
      'failed'
    ])
  })
})

describe('the drift scenario', function () {
  it('passes tiles that stay together, fails ones that drift, blocks unread clocks', async function () {
    const world = makeWorld(THREE)
    const fake = session(world, [
      watcher(world, 'chrome'),
      watcher(world, 'iphone', ['drift']),
      watcher(world, 'android', ['noClocks'])
    ])
    await drift.run(fake.session)
    expect(verdictsOf(fake.steps)).deep.equals([
      ['chrome', 'drift', 'passed'],
      ['iphone', 'drift', 'failed'],
      ['android', 'drift', 'blocked']
    ])
    expect(world.clock.t - T0).equals(32 * 60_000)
    expect(fake.steps[2].observed).equals('read 0 of 31')
    expect(fake.steps[1].observed).match(/worst \d+, growth \d+$/)
  })

  it("judges a watcher with an allowance against its own limit, and warns that it is not the spec's", async function () {
    const world = makeWorld(THREE)
    const fake = session(world, [
      watcher(world, 'ipad', ['drift']),
      watcher(world, 'iphone', ['drift'])
    ])
    const warnings: string[] = []
    await driftScenario(
      { ipad: { bug: appBug(635, 'iPad tiles drift'), allowedMs: 5000 } },
      line => warnings.push(line)
    ).run(fake.session)
    expect(verdictsOf(fake.steps)).deep.equals([
      ['ipad', 'drift', 'passed'],
      ['iphone', 'drift', 'failed']
    ])
    expect(fake.steps[0].expected).match(
      /within 5000 ms .* app bug #635 until it is fixed; the spec's limit is 500 ms/
    )
    expect(fake.steps[1].expected).match(
      /^every minute the tiles are within 500 ms/
    )
    expect(warnings).deep.equals([
      `WARNING allowance: drift on ipad — app bug #635 (${APP_ISSUES}635): 5000 ms allowed until #635 is fixed; the spec's limit is 500 ms`
    ])
  })
})

describe('the cold-join scenario', function () {
  it('relaunches five times and wants every tile moving each time', async function () {
    const world = makeWorld(THREE)
    const good = watcher(world, 'chrome')
    const fake = session(world, [
      good,
      watcher(world, 'iphone', ['stalled']),
      watcher(world, 'android', ['noTiles']),
      watcher(world, 'ipad', ['unknownMotion'])
    ])
    await coldJoin.run(fake.session)
    const by = (role: string): Verdict[] =>
      fake.steps.filter(step => step.surface === role).map(step => step.verdict)
    expect(by('chrome')).deep.equals(Array(5).fill('passed'))
    expect(by('iphone')).deep.equals(Array(5).fill('failed'))
    expect(by('android')).deep.equals(Array(5).fill('failed'))
    expect(by('ipad')).deep.equals(Array(5).fill('failed'))
    expect(good.calls).deep.equals(Array(5).fill('relaunch'))
    const observed = (role: string): string =>
      fake.steps.find(step => step.surface === role)!.observed
    expect(observed('android')).equals('no tiles (the player is not up)')
    expect(observed('iphone')).contains('SynthA: still @')
    expect(observed('ipad')).contains('SynthA: ? @')
  })
})

describe("the owner's camera panel scenario", function () {
  /**
   * The stack's fault control as the rules routes answer it, over a fake
   * `control.call`: it records each call with the clock, and a hold claims
   * `reads` of the panel's requests; with `dropped`, the release settles
   * none, as when the held read's client closed before it.
   */
  function faultControl(
    world: World,
    options: { reads?: number; failOn?: string; dropped?: boolean } = {}
  ): {
    calls: Array<[string, string, unknown]>
    at: Map<string, number>
    control: {
      call: (method: string, route: string, body?: unknown) => Promise<any>
    }
  } {
    const calls: Array<[string, string, unknown]> = []
    const at = new Map<string, number>()
    let matched = 0
    return {
      calls,
      at,
      control: {
        call: async (method, route, body) => {
          calls.push([method, route, body])
          at.set(`${method} ${route}`, world.clock.t)
          if (options.failOn === `${method} ${route}`)
            throw new Error(
              `the stack's control answered ${method} ${route} with 502`
            )
          if (method === 'PUT') {
            matched = Math.min(1, options.reads ?? 2)
            return {
              rule: { ...(body as object), id: 'r4', matched: 0, held: 0 }
            }
          }
          if (method === 'POST')
            return { settled: options.dropped === true ? 0 : matched }
          if (method === 'GET')
            return { rules: [{ id: 'r4', matched, held: 0 }] }
          return { cleared: ['r4'], settled: 0 }
        }
      }
    }
  }

  function chrome(
    world: World,
    row: () => string | null
  ): {
    watcher: ReturnType<typeof watcher>
    opened: string[]
  } {
    const opened: string[] = []
    const w = watcher(world, 'chrome', [], {
      evaluate: async script => {
        expect(script).equals(panelRowScript('SynthC'))
        return row()
      },
      open: async link => {
        opened.push(link)
      }
    })
    return { watcher: w, opened }
  }

  const endedRow = (world: World) => () =>
    world.ended.has('SynthC') ? 'SynthC · Ended' : 'SynthC · Live'

  it("U13 holds the panel's read in the fault proxy, ends a camera, releases and clears the rule, and sees the panel catch up", async function () {
    const world = makeWorld(THREE)
    const { watcher: w, opened } = chrome(world, endedRow(world))
    const fake = session(world, [w])
    const faults = faultControl(world)
    fake.session.rules = rulesClient(faults.control)
    await ownerPanel.run(fake.session)
    expect(verdictsOf(fake.steps)).deep.equals([
      ['chrome', 'owner-panel-unanswered-read', 'passed']
    ])
    expect(opened).deep.equals(['https://app.example.test/games/g1?tab=watch'])
    // The rule itself is the body, and the scenario uses the id the control answered.
    expect(faults.calls).deep.equals([
      [
        'PUT',
        'rules',
        {
          class: 'live-streams',
          action: 'hold-then-release',
          conversation: 'g1',
          times: 1,
          holdMs: 180_000
        }
      ],
      ['POST', 'rules/r4/release', undefined],
      ['GET', 'rules', undefined],
      ['DELETE', 'rules/r4', undefined]
    ])
    // Installed 10 s after the panel opened; released about 90 s later, once SynthC ended.
    expect(faults.at.get('PUT rules')).equals(T0 + 10_000)
    expect(faults.at.get('POST rules/r4/release')).equals(T0 + 100_000)
    expect(world.publisherCalls).deep.equals(['stop SynthC'])
    expect(world.ended.get('SynthC')).equals(T0 + 25_000)
    expect(world.endCalls).deep.equals(['g1 id-SynthC'])
  })

  it('U13 clears the rule when a step between the hold and its release throws', async function () {
    const world = makeWorld(THREE)
    const { watcher: w } = chrome(world, endedRow(world))
    const fake = session(world, [w])
    const faults = faultControl(world)
    fake.session.rules = rulesClient(faults.control)
    fake.session.owner = {
      endCamera: async () => {
        throw new Error('the API refused the end')
      }
    }
    const error = await ownerPanel.run(fake.session).then(
      () => undefined,
      (failure: unknown) => failure as Error
    )
    expect(error?.message).equals('the API refused the end')
    expect(
      faults.calls.map(([method, route]) => `${method} ${route}`)
    ).deep.equals(['PUT rules', 'DELETE rules/r4'])
    expect(fake.steps).deep.equals([])
  })

  it('U13 clears the rule when its release fails', async function () {
    const world = makeWorld(THREE)
    const { watcher: w } = chrome(world, endedRow(world))
    const fake = session(world, [w])
    const faults = faultControl(world, { failOn: 'POST rules/r4/release' })
    fake.session.rules = rulesClient(faults.control)
    const error = await ownerPanel.run(fake.session).then(
      () => undefined,
      (failure: unknown) => failure as Error
    )
    expect(error?.message).match(/POST rules\/r4\/release with 502/)
    expect(faults.calls.at(-1)?.slice(0, 2)).deep.equals(['DELETE', 'rules/r4'])
  })

  it('U14 fails with "no read was held" when the rule matched nothing, and when the panel never says ended', async function () {
    const world = makeWorld(THREE)
    const { watcher: w } = chrome(world, endedRow(world))
    const fake = session(world, [w])
    fake.session.rules = rulesClient(faultControl(world, { reads: 0 }).control)
    await ownerPanel.run(fake.session)
    expect(fake.steps[0].verdict).equals('failed')
    expect(fake.steps[0].observed).equals(
      'no read was held; row: "SynthC · Ended"'
    )

    const still = makeWorld(THREE)
    const { watcher: stuck } = chrome(still, () => null)
    const held = session(still, [stuck])
    held.session.rules = rulesClient(faultControl(still).control)
    await ownerPanel.run(held.session)
    expect(held.steps[0].verdict).equals('failed')
    expect(held.steps[0].observed).equals('row: null')
  })

  it('U14 fails when the held read was dropped before its release, though the panel says ended', async function () {
    const world = makeWorld(THREE)
    const { watcher: w } = chrome(world, endedRow(world))
    const fake = session(world, [w])
    fake.session.rules = rulesClient(
      faultControl(world, { dropped: true }).control
    )
    await ownerPanel.run(fake.session)
    expect(fake.steps[0].verdict).equals('failed')
    expect(fake.steps[0].observed).equals(
      'the held read was dropped or timed out before its release; row: "SynthC · Ended"'
    )
  })

  it('U14 blocks without a fault server, and without a page to read', async function () {
    const world = makeWorld(THREE)
    const fake = session(world, [chrome(world, () => null).watcher])
    await ownerPanel.run(fake.session)
    expect(verdictsOf(fake.steps)).deep.equals([
      ['chrome', 'owner-panel', 'blocked']
    ])
    expect(fake.steps[0].observed).equals('no fault server')

    const bare = session(world, [watcher(world, 'chrome')])
    bare.session.rules = rulesClient(faultControl(world).control)
    await ownerPanel.run(bare.session)
    expect(bare.steps[0]).includes({
      step: 'owner-panel',
      verdict: 'blocked',
      observed: 'no page to read'
    })
  })

  it("finds the shortest row that names the camera in Chrome's page", function () {
    const run = (texts: string[]): unknown =>
      runInNewContext(panelRowScript('SynthC'), {
        document: {
          querySelectorAll: () => texts.map(innerText => ({ innerText }))
        }
      })
    expect(
      run([
        'SynthA · Live',
        'Cameras SynthC · Ended and more',
        'SynthC · Ended'
      ])
    ).equals('SynthC · Ended')
    expect(run(['SynthA · Live', 'x'.repeat(300) + 'SynthC'])).equals(null)
  })

  it('reads the panel row, not the bare label or the angle chip, when the row has a stream status line', function () {
    const run = (texts: string[]): unknown =>
      runInNewContext(panelRowScript('SynthC'), {
        document: {
          querySelectorAll: () => texts.map(innerText => ({ innerText }))
        }
      })
    const row =
      'SynthC\nUsing RTMP URL\nEnded\nDelete\n0:01\nStream status\nthe stream was ended'
    expect(
      run(['SynthC', 'SynthA\nSynthB\nSynthC\nAll angles', 'SynthC', row])
    ).equals(row)
  })
})

describe('the TV scenario', function () {
  const FOUR = ['SynthA', 'SynthB', 'SynthC', 'SynthD']

  function tv(
    world: World,
    dumps: () => string
  ): { watcher: ReturnType<typeof watcher>; control: string[] } {
    const control: string[] = []
    const w = watcher(world, 'tv', [], {
      tv: {
        coldLaunch: async () => {
          control.push('launch')
        },
        dump: async () => dumps(),
        approve: async () => {
          control.push('approve')
          return true
        }
      }
    })
    return { watcher: w, control }
  }

  it('starts cold, offers four cameras, skips, rides an outage and an ending', async function () {
    const world = makeWorld(FOUR)
    const { watcher: w, control } = tv(world, () => 'Sign in: ABCD-EFGH')
    const fake = session(world, [w])
    await tvCameras.run(fake.session)
    expect(verdictsOf(fake.steps)).deep.equals([
      ['tv', 'tv-cold-start', 'passed'],
      ['tv', 'tv-cameras-offered', 'passed'],
      ['tv', 'tv-skip-inside', 'passed'],
      ['tv', 'tv-publisher-outage', 'passed'],
      ['tv', 'tv-camera-ended', 'passed']
    ])
    expect(fake.steps[0].observed).equals('it shows its sign-in code')
    expect(control).deep.equals(['launch', 'approve'])
    expect(w.calls).deep.equals(['join', 'cut SynthC', 'skip 10,-10,-10'])
    expect(world.endCalls).deep.equals(['g1 id-SynthD'])
  })

  it('names its home as a start', async function () {
    const world = makeWorld(FOUR)
    const fake = session(world, [tv(world, () => 'tv-page-home').watcher])
    await tvCameras.run(fake.session)
    expect(fake.steps[0].observed).equals('it shows its home')
  })

  it('blocks the rest when the TV hangs on Connecting or shows something else', async function () {
    for (const [dump, shows] of [
      ['Connecting…', '"Connecting…"'],
      ['Loading', 'something else']
    ]) {
      const world = makeWorld(FOUR)
      const { watcher: w, control } = tv(world, () => dump)
      const fake = session(world, [w])
      await tvCameras.run(fake.session)
      expect(verdictsOf(fake.steps)).deep.equals([
        ['tv', 'tv-cold-start', 'failed'],
        ['tv', 'tv-cameras', 'blocked']
      ])
      expect(fake.steps[0].observed).equals(`it shows ${shows}`)
      expect(control).deep.equals(['launch'])
    }
  })

  it('fails a TV whose player shows no tiles', async function () {
    const world = makeWorld(['SynthA', 'SynthB', 'SynthD'])
    const fake = session(world, [
      watcher(world, 'tv', ['noTiles'], {
        tv: {
          coldLaunch: async () => {},
          dump: async () => 'Welcome',
          approve: async () => false
        }
      })
    ])
    await tvCameras.run(fake.session)
    expect(verdictsOf(fake.steps)).deep.equals([
      ['tv', 'tv-cold-start', 'passed'],
      ['tv', 'tv-cameras-offered', 'failed'],
      ['tv', 'tv-skip-inside', 'failed'],
      ['tv', 'tv-publisher-outage', 'failed'],
      ['tv', 'tv-camera-ended', 'failed']
    ])
  })

  it('blocks the skips of a TV whose clocks cannot be read', async function () {
    const world = makeWorld(['SynthA', 'SynthB', 'SynthC', 'SynthD'])
    const fake = session(world, [
      watcher(world, 'tv', ['noClocks'], {
        tv: {
          coldLaunch: async () => {},
          dump: async () => 'Welcome',
          approve: async () => false
        }
      })
    ])
    await tvCameras.run(fake.session)
    expect(
      fake.steps.find(step => step.step === 'tv-skip-inside')?.verdict
    ).equals('blocked')
  })
})

describe('the stream-cuts scenario', function () {
  const FOUR = ['SynthA', 'SynthB', 'SynthC', 'SynthD']

  it('cuts SynthA for 4 to 64 s in turn, and passes watchers that are back at once', async function () {
    const world = makeWorld(FOUR)
    const fake = session(world, [
      watcher(world, 'chrome'),
      watcher(world, 'iphone')
    ])
    await streamCuts(4).run(fake.session)
    expect(world.publisherCalls.slice(0, 5)).deep.equals([
      'cut SynthA 4',
      'cut SynthA 8',
      'cut SynthA 16',
      'cut SynthA 32',
      'cut SynthA 64'
    ])
    expect(new Set(fake.steps.map(step => step.verdict))).deep.equals(
      new Set(['passed'])
    )
    expect(fake.steps.length).equals(4 * world.publisherCalls.length)
    expect(fake.steps.map(step => step.step).slice(0, 4)).deep.equals([
      'cut-4s-1',
      'cut-4s-1',
      'aligned-after-cut-4s-1',
      'aligned-after-cut-4s-1'
    ])
    expect(fake.steps[0].observed).includes(
      'back before the other angles reached'
    )
  })

  it('cuts only the lengths and watches only the watchers a scenario names', async function () {
    const world = makeWorld(FOUR)
    const fake = session(world, [watcher(world, 'chrome')])
    const scenario = streamCuts(4, {
      ladder: [64],
      watchers: ['chrome', 'safari']
    })
    expect(scenario.setup.watchers).deep.equals(['chrome', 'safari'])
    expect(streamCuts(1).setup.watchers).deep.equals([
      'iphone',
      'android',
      'chrome',
      'tv',
      'safari'
    ])
    await scenario.run(fake.session)
    expect(world.publisherCalls.length).greaterThan(1)
    expect(new Set(world.publisherCalls)).deep.equals(
      new Set(['cut SynthA 64'])
    )
    expect(fake.steps[0].step).equals('cut-64s-1')
  })

  it('fails a watcher that never shows the camera again, and names what it showed', async function () {
    const world = makeWorld(FOUR)
    const fake = session(world, [
      watcher(world, 'chrome'),
      watcher(world, 'android', ['stalled'])
    ])
    await streamCuts(1).run(fake.session)
    expect(verdictsOf(fake.steps).slice(0, 2)).deep.equals([
      ['chrome', 'cut-4s-1', 'passed'],
      ['android', 'cut-4s-1', 'failed']
    ])
    expect(fake.steps[1].observed).includes('SynthA not back after 90 s')
  })

  it('passes a watcher with no clock that plays through the hole', async function () {
    const world = makeWorld(FOUR)
    const fake = session(world, [watcher(world, 'tv', ['noClocks', 'bridges'])])
    await streamCuts(0.1).run(fake.session)
    expect(verdictsOf(fake.steps)).deep.equals([['tv', 'cut-4s-1', 'passed']])
    expect(fake.steps[0].observed).includes('no stall seen')
  })

  it('times a watcher with no clock from its stall at the hole', async function () {
    const world = makeWorld(FOUR)
    const tv = watcher(world, 'tv', ['noClocks'])
    tv.head.anchor = T0 - 10_000
    tv.head.anchorAt = T0
    const fake = session(world, [tv])
    await streamCuts(0.1).run(fake.session)
    expect(verdictsOf(fake.steps)).deep.equals([['tv', 'cut-4s-1', 'passed']])
    expect(fake.steps[0].observed).includes(
      'stalled at the hole and moved again'
    )
  })

  it('takes neither one still look nor a missing tile for a stall', async function () {
    const world = makeWorld(FOUR)
    const fake = session(world, [watcher(world, 'tv', ['noClocks', 'bridges'])])
    const look = fake.session.look
    let looks = 0
    fake.session.look = async w => {
      const seen = await look(w)
      if (world.publisherCalls.length === 0) return seen
      looks += 1
      // A missed motion read, and later a look with the tile gone.
      if (looks === 2) {
        return {
          ...seen,
          tiles: (seen.tiles ?? []).map(t =>
            t.angle === 'SynthA' ? { ...t, advancing: false } : t
          )
        }
      }
      if (looks === 5) {
        return {
          ...seen,
          tiles: (seen.tiles ?? []).filter(t => t.angle !== 'SynthA')
        }
      }
      return seen
    }
    await streamCuts(0.1).run(fake.session)
    expect(verdictsOf(fake.steps)).deep.equals([['tv', 'cut-4s-1', 'passed']])
    expect(fake.steps[0].observed).includes('no stall seen')
  })

  it('times a watcher with no clock from a stall that began during the cut', async function () {
    const world = makeWorld(FOUR)
    // Live, it stalls as the cut starts, and shows the camera 8 s after the
    // 4 s cut ends: 8 s late. Timed from the return, it looked 4 s late.
    const fake = session(world, [
      watcher(world, 'tv', ['noClocks', 'slowBack'])
    ])
    await streamCuts(0.1).run(fake.session)
    expect(verdictsOf(fake.steps)).deep.equals([['tv', 'cut-4s-1', 'failed']])
    expect(fake.steps[0].observed).match(/moved again [6-9]\.\d s after/)
  })

  it('fails a watcher with no clock that stalls and never moves again', async function () {
    const world = makeWorld(FOUR)
    const fake = session(world, [watcher(world, 'tv', ['noClocks', 'stalled'])])
    await streamCuts(0.1).run(fake.session)
    expect(verdictsOf(fake.steps)).deep.equals([['tv', 'cut-4s-1', 'failed']])
    expect(fake.steps[0].observed).includes('stalled and not back after 94 s')
  })

  it('fails a watcher whose camera comes back out of step with the rest', async function () {
    const world = makeWorld(FOUR)
    const fake = session(world, [watcher(world, 'chrome')])
    const look = fake.session.look
    // SynthA skips its hole and runs 4.4 s ahead of the others once back.
    fake.session.look = async w => {
      const seen = await look(w)
      return world.publisherCalls.length === 0
        ? seen
        : {
            ...seen,
            tiles: (seen.tiles ?? []).map(t =>
              t.angle === 'SynthA' && t.wallMs != null
                ? { ...t, wallMs: t.wallMs + 4400 }
                : t
            )
          }
    }
    await streamCuts(0.1).run(fake.session)
    expect(verdictsOf(fake.steps)).deep.equals([
      ['chrome', 'cut-4s-1', 'passed'],
      ['chrome', 'aligned-after-cut-4s-1', 'failed']
    ])
    expect(fake.steps[1].observed).includes('spread 4400 ms')
  })

  it('fails a watcher with an angle left still after the cut, though the rest line up', async function () {
    const world = makeWorld(FOUR)
    const fake = session(world, [watcher(world, 'iphone')])
    const look = fake.session.look
    fake.session.look = async w => {
      const seen = await look(w)
      return world.publisherCalls.length === 0
        ? seen
        : {
            ...seen,
            tiles: (seen.tiles ?? []).map(t =>
              t.angle === 'SynthA'
                ? { ...t, advancing: false, wallMs: null }
                : t
            )
          }
    }
    await streamCuts(0.1).run(fake.session)
    console.log(
      JSON.stringify(
        fake.steps.map(s => [s.step, s.verdict, s.observed]),
        null,
        1
      ),
      JSON.stringify(world.holes.get('SynthA'))
    )
    const aligned = fake.steps.find(s => s.step.startsWith('aligned-'))!
    expect(aligned.verdict).equals('failed')
    expect(aligned.observed).includes('SynthA still')
  })

  it('judges a grid that fell further behind during the cut once its own picture reaches the return', async function () {
    const world = makeWorld(FOUR)
    const fake = session(world, [watcher(world, 'chrome')])
    const look = fake.session.look
    // Once the cut starts the grid is 20 s further behind. SynthA shows its
    // first picture after the hole as the stream returns, then waits, still,
    // while the grid's moment is inside its hole.
    fake.session.look = async w => {
      const seen = await look(w)
      if (world.publisherCalls.length === 0) return seen
      const behind = seen.atMs - 20_000
      const end = world.holes.get('SynthA')![0][1]
      return {
        ...seen,
        tiles: (seen.tiles ?? []).map(t => {
          if (t.angle !== 'SynthA' || behind >= end) {
            return { ...t, advancing: true, notice: null, wallMs: behind }
          }
          return behind < end - 18_000
            ? { ...t, advancing: true, notice: null, wallMs: end }
            : { ...t, advancing: false, notice: null, wallMs: null }
        })
      }
    }
    await streamCuts(0.1).run(fake.session)
    const aligned = fake.steps.find(s => s.step.startsWith('aligned-'))
    expect(aligned?.verdict).equals('passed')
  })

  it('finishes a whole ladder, the 64 s cut included, however long its rounds take', async function () {
    const world = makeWorld(FOUR)
    const fake = session(world, [watcher(world, 'chrome')])
    await streamCuts(0.1, { fullLadders: 1 }).run(fake.session)
    expect(world.publisherCalls).deep.equals([
      'cut SynthA 4',
      'cut SynthA 8',
      'cut SynthA 16',
      'cut SynthA 32',
      'cut SynthA 64'
    ])
  })

  it('does not count a single picture back while its clock cannot be read', async function () {
    const world = makeWorld(FOUR)
    const fake = session(world, [watcher(world, 'chrome')])
    const look = fake.session.look
    let firstAfter: number | null = null
    // Safari's one picture: for 20 s after the cut it reloads, "moving" with
    // no clock to read, then plays.
    fake.session.look = async w => {
      const seen = await look(w)
      // 10 s behind live: a 4 s cut is inside its cushion, held to 5 s.
      const tiles = (seen.tiles ?? [])
        .filter(t => t.angle === 'SynthA')
        .map(t => ({
          ...t,
          wallMs: t.wallMs == null ? null : t.wallMs - 10_000
        }))
      if (world.publisherCalls.length === 0) return { ...seen, tiles }
      firstAfter ??= seen.atMs
      return {
        ...seen,
        tiles:
          seen.atMs < firstAfter + 20_000
            ? tiles.map(t => ({ ...t, advancing: true, wallMs: null }))
            : tiles
      }
    }
    await streamCuts(0.1).run(fake.session)
    expect(fake.steps[0].verdict).equals('failed')
    expect(fake.steps[0].observed).includes('SynthA back 1')
  })

  it('looks again at an angle still on one look before failing its alignment', async function () {
    const world = makeWorld(FOUR)
    const fake = session(world, [watcher(world, 'iphone')])
    const look = fake.session.look
    let flagged = false
    fake.session.look = async w => {
      const seen = await look(w)
      const end = world.holes.get('SynthA')?.[0][1]
      // SynthB reads still once, on the first look 10 s after the return.
      if (!flagged && end != null && seen.atMs >= end + ALIGN_AFTER_MS) {
        flagged = true
        return {
          ...seen,
          tiles: (seen.tiles ?? []).map(t =>
            t.angle === 'SynthB' ? { ...t, advancing: false } : t
          )
        }
      }
      return seen
    }
    await streamCuts(0.1).run(fake.session)
    expect(flagged).equals(true)
    const aligned = fake.steps.find(s => s.step.startsWith('aligned-'))!
    expect(aligned.verdict).equals('passed')
  })

  it('asks a single picture only to come back once a cut outlasts its cushion', async function () {
    const world = makeWorld(FOUR)
    const fake = session(world, [watcher(world, 'chrome')])
    const look = fake.session.look
    let firstAfter: number | null = null
    // One picture, 2 s behind live before a 4 s cut: back 12 s after.
    fake.session.look = async w => {
      const seen = await look(w)
      const tiles = (seen.tiles ?? [])
        .filter(t => t.angle === 'SynthA')
        .map(t => ({ ...t, wallMs: t.wallMs == null ? null : t.wallMs - 2000 }))
      if (world.publisherCalls.length === 0) return { ...seen, tiles }
      firstAfter ??= seen.atMs
      return {
        ...seen,
        tiles:
          seen.atMs < firstAfter + 12_000
            ? tiles.map(t => ({ ...t, advancing: false, wallMs: null }))
            : tiles
      }
    }
    await streamCuts(0.1).run(fake.session)
    expect(fake.steps[0].verdict).equals('passed')
    expect(fake.steps[0].observed).includes('cushion used up')
  })

  it('takes off the delay a single picture ran behind before the cut', async function () {
    const world = makeWorld(FOUR)
    const behind = watcher(world, 'chrome')
    behind.head.anchor = T0 - 3000
    behind.head.anchorAt = T0
    const fake = session(world, [behind])
    // Safari's one picture: SynthA alone.
    const look = fake.session.look
    fake.session.look = async w => {
      const seen = await look(w)
      return {
        ...seen,
        tiles: (seen.tiles ?? []).filter(t => t.angle === 'SynthA')
      }
    }
    await streamCuts(0.1).run(fake.session)
    expect(fake.steps.map(step => step.verdict)).deep.equals(['passed'])
    expect(fake.steps[0].observed).includes('beyond the 3.0 s it ran behind')
  })

  for (const [pastMs, verdict] of [
    [8000, 'failed'],
    [4000, 'passed']
  ] as const)
    it(`judges a grid by its other angles: SynthA missing while they get ${pastMs / 1000} s past the return is ${verdict}`, async function () {
      const world = makeWorld(FOUR)
      const fake = session(world, [watcher(world, 'iphone')])
      const look = fake.session.look
      fake.session.look = async w => {
        const seen = await look(w)
        if (world.publisherCalls.length === 0) return seen
        const end = world.holes.get('SynthA')![0][1]
        const shownBack = seen.atMs >= end + pastMs
        return {
          ...seen,
          tiles: (seen.tiles ?? []).map(t =>
            t.angle !== 'SynthA' || shownBack
              ? t
              : { ...t, advancing: false, wallMs: null }
          )
        }
      }
      await streamCuts(0.1).run(fake.session)
      const cut = fake.steps.find(s => s.step === 'cut-4s-1')!
      expect(cut.verdict).equals(verdict)
      expect(cut.observed).includes("past the stream's return without it")
    })
})

describe('the stream-cuts scenario on a TV read from its capture card', function () {
  const FOUR = ['SynthA', 'SynthB', 'SynthC', 'SynthD']
  const GAP =
    'tv: no picture: setup-gap:tv-picture: the capture card gave no picture of the TV: the connection was refused'

  /**
   * One cut of `seconds`, watched by a TV `delayMs` behind live whose every
   * angle stands still while SynthA's buffer is empty: from the hole's start
   * until `lateMs` past the moment the return is due there (never, for
   * null). `gaps` are the times without a picture, and `before` whether the
   * look just before the cut had one.
   */
  async function oneCut(model: {
    role?: WatcherRole
    seconds?: number
    delayMs?: number
    lateMs: number | null
    /** In ms from the moment the return is due. */
    gaps?: Array<[number, number]>
    before?: boolean
    /** The stall ends this long before the return is due, and the others play on to it. */
    freezeEndsMs?: number
  }): Promise<{
    steps: StepRecord[]
    cut: StepRecord
    aligned: StepRecord | undefined
    looksAfterCut: number
  }> {
    const { role = 'tv', seconds = 4, delayMs = 10_000, gaps = [] } = model
    const world = makeWorld(FOUR)
    const fake = session(world, [watcher(world, role)])
    let looks = 0
    let looksAfterCut = 0
    fake.session.look = async () => {
      const atMs = world.clock.t
      if (fake.steps.length > 0) looksAfterCut++
      const look = (
        tiles: (angle: string) => { advancing: boolean; wallMs: number }
      ): Look => ({
        atMs,
        tiles: FOUR.map(angle => ({ angle, notice: null, ...tiles(angle) }))
      })
      const unseen: Look = {
        atMs,
        tiles: FOUR.map(angle => ({
          angle,
          advancing: null,
          notice: null,
          wallMs: null
        })),
        reason: GAP
      }
      const hole = world.holes.get('SynthA')?.[0]
      if (hole == null) {
        return model.before === false && looks++ === 0
          ? unseen
          : look(() => ({ advancing: true, wallMs: atMs - delayMs }))
      }
      const [start, end] = hole
      const due = end + delayMs
      if (gaps.some(([from, to]) => atMs >= due + from && atMs < due + to)) {
        return unseen
      }
      const reached = start + delayMs
      if (atMs < reached)
        return look(() => ({ advancing: true, wallMs: atMs - delayMs }))
      const back = model.lateMs == null ? Infinity : due + model.lateMs
      if (atMs >= back)
        return look(() => ({ advancing: true, wallMs: end + atMs - back }))
      const goesOn = due - (model.freezeEndsMs ?? -Infinity)
      if (atMs >= goesOn) {
        // The others play on from the hole's start to the return.
        const wallMs = end - (due - atMs)
        return look(angle =>
          angle === 'SynthA'
            ? { advancing: false, wallMs: start }
            : { advancing: true, wallMs }
        )
      }
      return look(() => ({ advancing: false, wallMs: start }))
    }
    await streamCuts(0.05, { ladder: [seconds] }).run(fake.session)
    const first = fake.steps.find(step => step.step.startsWith('cut-'))!
    return {
      steps: fake.steps,
      cut: first,
      aligned: fake.steps.find(step => step.step.startsWith('aligned-')),
      looksAfterCut
    }
  }

  // A cut the TV's own delay covers, and one that outlasts it.
  for (const seconds of [4, 32]) {
    it(`times a TV that stood still whole by the wall clock, after a ${seconds} s cut`, async function () {
      for (const [lateMs, verdict] of [
        [0, 'passed'],
        [3000, 'passed'],
        [20_000, 'failed'],
        [60_000, 'failed'],
        [null, 'failed']
      ] as const) {
        const { cut } = await oneCut({ seconds, lateMs })
        expect(cut.verdict, `${lateMs} ms late: ${cut.observed}`).equals(
          verdict
        )
        if (verdict === 'failed')
          expect(cut.observed).includes('every angle stood still until')
      }
    })
  }

  it('passes a freeze that ends in time, after which the others play on to the return', async function () {
    const { cut, aligned } = await oneCut({
      seconds: 32,
      lateMs: 0,
      freezeEndsMs: 8000
    })
    expect(cut.verdict, cut.observed).equals('passed')
    expect(aligned?.verdict).equals('passed')
  })

  it('keeps the verdict a phone gets for the same looks', async function () {
    const { cut } = await oneCut({ role: 'iphone', lateMs: 20_000 })
    expect(cut.verdict).equals('passed')
    expect(cut.observed).equals(
      "SynthA back before the other angles reached the stream's return"
    )
  })

  it('judges the cut when the pictures around a gap still prove it', async function () {
    // Back by the first look after the gap, and in time.
    const early = await oneCut({ lateMs: 0, gaps: [[-3000, 2000]] })
    expect(early.cut.verdict, early.cut.observed).equals('passed')
    // Seen still, past the time allowed, before the gap.
    const late = await oneCut({ lateMs: 12_000, gaps: [[8000, 15_000]] })
    expect(late.cut.verdict).equals('failed')
    // A gap, and then still to the end.
    const never = await oneCut({ lateMs: null, gaps: [[-3000, 2000]] })
    expect(never.cut.verdict).equals('failed')
  })

  it('blocks a cut whose recovery a gap hid, and takes one alignment look and no more', async function () {
    for (const model of [
      // Back in time or not: the gap ended too late to say.
      { lateMs: 0, gaps: [[-2000, 9000]] as Array<[number, number]> },
      // Overdue by the wall clock, with the others still at the return.
      { lateMs: 7000, gaps: [[-2000, 9000]] as Array<[number, number]> },
      // The card gone for good.
      { lateMs: 0, gaps: [[-2000, Infinity]] as Array<[number, number]> }
    ]) {
      const { cut, aligned, looksAfterCut } = await oneCut(model)
      expect(cut.verdict, cut.observed).equals('blocked')
      expect(cut.observed).match(
        /^looks without a picture hid the recovery: .*setup-gap:tv-picture/
      )
      expect(looksAfterCut).equals(1)
      if (model.gaps[0][1] === Infinity) {
        expect(aligned?.verdict).equals('blocked')
        expect(aligned?.observed).match(
          /^no look could tell: .*setup-gap:tv-picture/
        )
      } else expect(aligned?.verdict).equals('passed')
    }
  })

  it('takes the alignment again while the card gives no picture, and blocks it when none comes', async function () {
    const short = await oneCut({ lateMs: 0, gaps: [[5000, 14_000]] })
    expect(short.cut.verdict).equals('passed')
    expect(short.aligned?.verdict).equals('passed')
    expect(short.looksAfterCut).greaterThan(1)
    const gone = await oneCut({ lateMs: 0, gaps: [[5000, Infinity]] })
    expect(gone.cut.verdict).equals('passed')
    expect(gone.aligned?.verdict).equals('blocked')
  })

  it('times a TV with no picture just before the cut from its stall, and blocks what a gap hid of it', async function () {
    for (const [lateMs, gaps, verdict] of [
      [0, [], 'passed'],
      [20_000, [], 'failed'],
      [null, [], 'failed'],
      // A gap that may hide the stall, its start or its end.
      [0, [[-1000, 3000]], 'blocked'],
      [0, [[20_000, 24_000]], 'passed'],
      [20_000, [[18_000, 22_000]], 'blocked'],
      // A stall seen, and still there in the last look.
      [null, [[5000, 9000]], 'failed'],
      [null, [[5000, Infinity]], 'blocked']
    ] as Array<[number | null, Array<[number, number]>, Verdict]>) {
      const { cut } = await oneCut({ seconds: 16, before: false, lateMs, gaps })
      const named = `${lateMs} ms late, gaps ${JSON.stringify(gaps)}: ${cut.observed}`
      expect(cut.verdict, named).equals(verdict)
      if (verdict === 'blocked')
        expect(cut.observed).includes('setup-gap:tv-picture')
    }
  })
})
