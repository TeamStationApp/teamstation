import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { expect } from 'chai'
import { describe, it } from 'mocha'
import { PNG } from 'pngjs'

import type { HarnessContext } from '../../core/spec'
import type { PlaylistRow } from '../../faults/playlistRecord'
import { benchClock } from './clockReader'
import { drawnPicture } from './clockReader.test'
import {
  CUT_CAMERA,
  cutScrub,
  DELTA_CAMERAS,
  type DeltaKit,
  deltaKit,
  describeMoments,
  tvCutCamera,
  webGrid
} from './deltaScenarios'
import {
  medianMs,
  Recorder,
  type StepRecord,
  type TargetedSession,
  type Watcher
} from './targeted'

const T0 = Date.UTC(2026, 10, 14, 12, 0, 0)
const DAY = 86_400_000
const MIN = 60_000

interface Faults {
  /** How far one camera runs behind the others, by label. */
  late: Record<string, number>
  /** A camera whose picture never moves. */
  still?: string
  /** A camera whose clock cannot be read. */
  unread?: string
  /** No picture of the player: its tiles are up, and nothing says they move. */
  noPicture?: boolean
  /** The player's distance behind live. */
  behindMs: number
  /** Whether the player asks for deltas, and is answered with them. */
  asks: boolean
  whole: boolean
}

/** A grid of four on a made-up clock: what a player shows, and what was recorded of it. */
function grid(
  role: 'chrome' | 'tv',
  faults: Partial<Faults> = {}
): {
  session: TargetedSession
  kit: DeltaKit
  steps: () => StepRecord[]
  actions: string[]
  files: Map<string, string>
  pictures: string[]
} {
  const as: Faults = {
    late: {},
    behindMs: 45_000,
    asks: true,
    whole: false,
    ...faults
  }
  let now = T0 + MIN
  /** Where the view is behind live beyond the player's own delay. */
  let back = 0
  const actions: string[] = []
  const files = new Map<string, string>()
  const pictures: string[] = []
  const shown = (label: string): number =>
    Math.max(T0, now - as.behindMs - back) - (as.late[label] ?? 0)
  const tiles = (): Array<{
    angle: string
    advancing: boolean | null
    notice: null
  }> =>
    DELTA_CAMERAS.map(angle => ({
      angle,
      advancing: as.noPicture === true ? null : angle !== as.still,
      notice: null
    }))
  const surface = {
    name: role,
    probe: async () => {
      now += 2000
      return {
        tiles: tiles(),
        bar: 1 - (back + as.behindMs) / (now - T0),
        foreground: true
      }
    },
    readClocks: async () =>
      DELTA_CAMERAS.map(angle => ({
        angle,
        reading:
          angle === as.unread
            ? null
            : { msOfDay: shown(angle) % DAY, label: angle, confidence: 1 }
      })),
    scrub: async (fraction: number) => {
      actions.push(`scrub ${fraction}`)
      back = (now - T0) * (1 - fraction)
    },
    exitAndReenter: async () => {
      actions.push('reopen')
      now += 10_000
      back = 0
    },
    jumpToPresent: async () => {
      actions.push('jump')
      back = 0
    }
  }
  const watcher = {
    role,
    surface,
    ...(role === 'chrome'
      ? {
          evaluate: async () => '1000000',
          screenshot: async () => new Uint8Array([1])
        }
      : {
          tv: {
            dump: async () =>
              [
                "Other, 0x1, {{0.0, 0.0}, {640.0, 360.0}}, identifier: 'tv-player'",
                ...DELTA_CAMERAS.map(
                  (angle, n) =>
                    `Button, 0x${n + 2}, {{${(n % 2) * 320}, ${Math.floor(n / 2) * 180}}, {320, 180}}, identifier: 'tv-angle-${n}', label: 'Camera ${angle}'`
                )
              ].join('\n'),
            picture: async () => {
              if (as.noPicture === true) throw new Error('no picture')
              const picture = new PNG({ width: 640, height: 360 })
              DELTA_CAMERAS.forEach((angle, n) => {
                if (angle === as.unread) return
                // The flash at each ten seconds hides nothing of the clock.
                const drawn = drawnPicture(angle.toUpperCase(), 4, shown(angle))
                for (let y = 0; y < 180; y++)
                  picture.data.set(
                    drawn.data.slice(y * 1280, (y + 1) * 1280),
                    ((y + Math.floor(n / 2) * 180) * 640 + (n % 2) * 320) * 4
                  )
              })
              return PNG.sync.write(picture)
            }
          }
        })
  } as unknown as Watcher
  const dir = mkdtempSync(join(tmpdir(), 'delta-scenarios-'))
  const record = new Recorder(
    join(dir, 'targeted.jsonl'),
    name => name,
    () => now
  )
  const session = {
    world: {
      world: {
        streams: DELTA_CAMERAS.map(label => ({ label, videoId: `v-${label}` }))
      }
    },
    watchers: [watcher],
    publishers: new Map([
      [
        CUT_CAMERA,
        {
          cut: async (seconds: number) => {
            actions.push(`cut ${seconds}`)
            now += seconds * 1000
          }
        }
      ]
    ]),
    record,
    takeStartMs: T0,
    clockBase: () => benchClock(),
    look: async () => {
      const probe = await surface.probe()
      return {
        atMs: now,
        tiles: probe.tiles.map(tile => ({
          ...tile,
          wallMs: shown(tile.angle)
        }))
      }
    },
    seekTo: async (_watcher: Watcher, targetMs: number) => {
      actions.push(`seek ${targetMs - T0}`)
      back = now - as.behindMs - targetMs
      return { landed: targetMs, reached: true }
    },
    sleep: async (ms: number) => {
      now += ms
    },
    now: () => now,
    writeArtifact: (name: string, text: string) => {
      files.set(name, text)
    }
  } as unknown as TargetedSession
  const kit: DeltaKit = {
    rows: async sinceMs =>
      DELTA_CAMERAS.flatMap(label =>
        Array.from(
          { length: Math.floor((now - sinceMs - MIN) / 4000) },
          (_, n): PlaylistRow => {
            const full = as.whole || !as.asks || n < 35
            return {
              at: T0 + MIN + n * 4000,
              video: `v-${label}`,
              player: role === 'tv' ? 'applecoremedia' : 'chrome',
              asked: as.asks,
              form: full ? 'full' : 'dated',
              skipped: full ? 0 : n - 30,
              listed: full ? n : 30,
              bytes: full ? n * 300 : 9000
            }
          }
        )
      ),
    newestMs: async () => now,
    film: async (_watcher, name, action) => {
      actions.push(`film ${name}`)
      await action()
    },
    keepPicture: name => {
      pictures.push(name)
    }
  }
  return { session, kit, steps: () => record.steps, actions, files, pictures }
}

/** The steps that did not pass, as `<step> <verdict>`, each once. */
function troubles(steps: StepRecord[]): string[] {
  return [
    ...new Set(
      steps
        .filter(step => step.verdict !== 'passed')
        .map(step => `${step.step} ${step.verdict}`)
    )
  ]
}

describe('the delta playlist scenarios', function () {
  it('watches Chrome’s grid live, at the start and live again', async function () {
    const g = grid('chrome')
    await webGrid(g.session, g.kit)
    expect(troubles(g.steps())).deep.equals([])
    expect(g.actions).deep.equals([
      'film web-grid-scrub-to-start',
      'scrub 0',
      'jump'
    ])
    expect(g.pictures).deep.equals(['web-grid-live'])
    const log = g.files.get('web-grid-deltas.log')!
    expect(log).contains('page heap (coarse) 1000000 bytes')
    expect(log).contains('SynthD chrome asked dated')
    expect(
      g
        .steps()
        .filter(step => step.step.startsWith('deltas-'))
        .map(step => step.step)
    ).deep.equals(DELTA_CAMERAS.map(label => `deltas-${label}`))
  })

  it('fails tiles out of step, a still picture, a wrong delay and whole answers', async function () {
    const late = grid('chrome', { late: { SynthC: 1500 } })
    await webGrid(late.session, late.kit)
    expect(troubles(late.steps())).deep.equals([
      'live-in-step failed',
      'start-in-step failed',
      'live-again-in-step failed'
    ])
    const poor = grid('chrome', {
      still: 'SynthA',
      behindMs: 61_000,
      whole: true
    })
    await webGrid(poor.session, poor.kit)
    expect(troubles(poor.steps())).deep.equals([
      'live-moving failed',
      'live-behind failed',
      'start-moving failed',
      'start-plays-on failed',
      'live-again-moving failed',
      'live-again-behind failed',
      ...DELTA_CAMERAS.map(label => `deltas-${label} failed`)
    ])
  })

  it('blocks what it could not read', async function () {
    const g = grid('chrome', { unread: 'SynthD' })
    await webGrid(g.session, g.kit)
    expect(troubles(g.steps())).deep.equals([
      'live-in-step blocked',
      'live-behind blocked',
      'start-in-step blocked',
      'live-again-in-step blocked',
      'live-again-behind blocked'
    ])
  })

  it('scrubs Chrome across a cut older than the boundary', async function () {
    const g = grid('chrome')
    await cutScrub(g.session, g.kit)
    expect(troubles(g.steps())).deep.equals([])
    expect(g.actions[0]).equals('cut 45')
    expect(g.actions[1]).matches(/^seek \d+$/)
    expect(g.actions[2]).equals('jump')
    expect(g.steps().map(step => step.step)).includes('after-return-in-step')
    expect(g.files.get('cut-camera-deltas.log')).contains('SynthB was cut from')
    const still = grid('chrome', { still: 'SynthA' })
    await cutScrub(still.session, still.kit)
    expect(troubles(still.steps())).includes('others-play-on failed')
  })

  it('steps the TV back over a cut and forward, passing one that never asks', async function () {
    this.timeout(60_000)
    const g = grid('tv')
    await tvCutCamera(g.session, g.kit)
    expect(troubles(g.steps())).deep.equals([])
    expect(g.actions[0]).equals('cut 45')
    expect(g.actions.slice(1)).deep.equals(['reopen'])
    expect(g.pictures).deep.equals(['tv-live-grid', 'tv-rejoined'])
    expect(g.files.get('tv-deltas.log')).contains('applecoremedia asked')
    const never = grid('tv', { asks: false })
    await tvCutCamera(never.session, never.kit)
    expect(troubles(never.steps())).deep.equals([])
    expect(never.files.get('tv-deltas.log')).contains('no delta was asked for')
    const out = grid('tv', { late: { [CUT_CAMERA]: 45_000 }, whole: true })
    await tvCutCamera(out.session, out.kit)
    expect(troubles(out.steps())).includes('past-boundary-in-step failed')
    expect(troubles(out.steps())).includes('deltas-SynthA failed')
  })

  it('blocks the steps that need a picture of the TV, and still judges its record', async function () {
    const g = grid('tv', { noPicture: true })
    await tvCutCamera(g.session, g.kit)
    expect(troubles(g.steps())).deep.equals([
      'before-in-step blocked',
      'others-play-on blocked',
      'past-boundary-in-step blocked',
      'rejoined-in-step blocked',
      'rejoined-a-minute-on-in-step blocked'
    ])
    expect(g.pictures).deep.equals([])
    expect(g.files.get('tv-deltas.log')).contains('applecoremedia asked')
  })

  it('leaves a watcher that never joined to its join step', async function () {
    const g = grid('chrome')
    g.session.watchers.length = 0
    await webGrid(g.session, g.kit)
    expect(g.steps()).deep.equals([])
  })

  it('names the moments it read', function () {
    expect(describeMoments(new Map())).equals('no tile clock read')
    expect(describeMoments(new Map([['SynthA', T0]]))).equals(
      'SynthA 12:00:00.000'
    )
    expect(medianMs([T0])).equals(T0)
  })
})

describe('the delta scenarios’ kit', function () {
  it('reads the record, the newest footage and the screen on a stack', async function () {
    const dir = mkdtempSync(join(tmpdir(), 'delta-kit-'))
    const calls: string[] = []
    const ctx = {
      runDir: dir,
      artifact: (name: string) => join(dir, name),
      stack: {
        control: {
          call: async (method: string, route: string) => {
            calls.push(`${method} ${route}`)
            return { playlists: [] }
          }
        }
      }
    } as unknown as HarnessContext
    let url: string | undefined = 'https://stack.example.test/index.m3u8?t=x'
    const kit = deltaKit(ctx, (async (asked: string) => {
      calls.push(String(asked))
      return String(asked).endsWith('/playback')
        ? new Response(JSON.stringify({ url }))
        : new Response(
            `#EXTM3U\n#EXT-X-PROGRAM-DATE-TIME:${new Date(T0).toISOString()}\n#EXTINF:4.0,\na.m4s\n`
          )
    }) as unknown as typeof fetch)
    const session = {
      world: {
        handle: { api: 'https://stack.example.test/api/v1' },
        ownerToken: 'o'
      }
    } as unknown as TargetedSession
    expect(await kit.rows(T0)).deep.equals([])
    expect(await kit.newestMs(session, 'v1')).equals(T0 + 4000)
    expect(calls).deep.equals([
      `GET playlists?since=${T0}`,
      'https://stack.example.test/api/v1/videos/v1/playback',
      'https://stack.example.test/index.m3u8?t=x'
    ])
    url = undefined
    expect(await kit.newestMs(session, 'v1')).equals(null)
    kit.keepPicture('shot', new Uint8Array([7]))
    expect([...readFileSync(join(dir, 'shot.png'))]).deep.equals([7])
    let filmed = false
    await kit.film(
      {
        device: {
          startRecording: async () => ({}),
          stopRecording: async () => ({}),
          artifact: async () => new Uint8Array([8])
        }
      } as unknown as Watcher,
      'film',
      async () => {
        filmed = true
      }
    )
    expect(filmed).equals(true)
    expect([...readFileSync(join(dir, 'film.mp4'))]).deep.equals([8])
  })
})
