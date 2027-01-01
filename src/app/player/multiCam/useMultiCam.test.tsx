import { mock } from 'node:test'

import { expect } from 'chai'
import { afterEach, beforeEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import type { OnLoadData, VideoRef } from 'react-native-video'

import {
  asVideoSummary,
  TeamStationClient,
  type VideoSummary
} from '../../../common/api'
import type { WallAnchor } from '../../../common/wallTimeline'
import { onSteadyClock, steadily } from '../../../test/steadyClock'
import { ThemeProvider } from '../../theme/ThemeContext'
import { LIVE_DELAY_SEC } from '../liveDelay'
import { NativeVideoHandle } from '../nativeVideoHandle'
import { setTracing } from '../playerTrace'
import { endLanding, setLander, startLanding } from '../seekLanding'
import { SLOW_RATE } from '../slowMotion'
import type { VideoEventName } from '../videoHandle'
import type { AngleVideo } from '../wallClock'
import {
  fromAnchors,
  fromFragments,
  MAPPING_WAIT_MS,
  type WallMapping
} from '../wallMapping'
import {
  JOIN_LEAD_SEC,
  JOIN_RESEND_MS,
  LANDING_LATE_SEC,
  LANDING_MS,
  LIVE_OPEN_WAIT_MS,
  NUDGE_MAX_SEC,
  nudgeRate,
  SEEK_GRACE_MS,
  SEEKABLE_SLACK_SEC,
  WATCHDOG_MS
} from './align'
import {
  HOLD_LIMIT_MS,
  LEAVE_OUT_MS,
  REFILL_STRETCH_MAX,
  TILE_BUFFER
} from './buffering'
import { tileRects } from './layout'
import {
  acrossHole,
  DRY_CHECK_MS,
  type MultiCam,
  type MultiCamOptions,
  type MultiCamProps,
  REFILL_SLACK_MS,
  type TileHandle,
  useAutoHide,
  useMultiCam
} from './useMultiCam'

/** A tile that does what it is told and remembers it. */
class FakeTile implements TileHandle {
  currentTime = 0
  duration = 600
  paused = true
  muted = false
  volume = 1
  playbackRate = 1
  readyState = 4
  videoWidth = 1920
  videoHeight = 1080
  ended = false
  /** Left unset, the tile does not say how much it holds, as on a phone. */
  buffered?: TileHandle['buffered']
  seekable?: TileHandle['seekable']
  seeking?: boolean
  networkState?: number
  /** Left unset, as on a phone; a playlist when Safari's own HLS plays it. */
  src?: string
  /**
   * Left unset, as for a browser tile; an Android tile's refill after it ran
   * dry (`refillSec`).
   */
  refillSec?: number
  /** How many times the grid has paused it. */
  pauses = 0
  /** How many times the grid has played it, and when it last did. */
  plays = 0
  playedAt: number | null = null
  async play(): Promise<void> {
    this.paused = false
    this.plays += 1
    this.playedAt = Date.now()
  }

  pause(): void {
    this.paused = true
    this.pauses += 1
  }

  /** What is listening, by event. */
  listeners = new Map<VideoEventName, Set<() => void>>()
  addEventListener(type: VideoEventName, listener: () => void): void {
    const held = this.listeners.get(type) ?? new Set()
    held.add(listener)
    this.listeners.set(type, held)
  }

  removeEventListener(type: VideoEventName, listener: () => void): void {
    this.listeners.get(type)?.delete(listener)
  }

  /** Tells every listener `type` happened. */
  emit(type: VideoEventName): void {
    for (const listener of [...(this.listeners.get(type) ?? [])]) listener()
  }
}

const T0 = Date.parse('2026-09-27T22:30:00Z')

function video(id: string, startOffsetSec: number): VideoSummary {
  return asVideoSummary({
    id,
    kind: 'game',
    title: id,
    status: 'ready',
    storage: 'spaces',
    startAt: new Date(T0 + startOffsetSec * 1000).toISOString(),
    durationSec: 600,
    width: 1920,
    height: 1080,
    codecs: null
  })
}

const WIDTH = 400
const HEIGHT = 800

let root: Root | undefined
let host: HTMLElement | undefined

afterEach(async function () {
  await act(async () => {
    root?.unmount()
  })
  root = undefined
  host?.remove()
  host = undefined
})

// The suites that wait run on the steady clock, each test held to its own
// timeout by it. The hook and the fake players read the time as they go, so
// both keep it by that clock. `scrubSeeks` alone spaces a drag's seeks by the
// machine's: a test of a drag that seeks twice belongs in `scrubSeeks.test.ts`.

describe('playback control visibility deadline', function () {
  it('hides at two seconds and refreshes the whole interval on interaction', async function () {
    mock.timers.enable({ apis: ['setTimeout'] })
    let controls: ReturnType<typeof useAutoHide>
    function Controls(): null {
      controls = useAutoHide(2000)
      return null
    }
    try {
      host = document.createElement('div')
      document.body.appendChild(host)
      root = createRoot(host)
      await act(async () => {
        root!.render(<Controls />)
      })
      await act(async () => {
        controls.show()
      })
      await act(async () => {
        mock.timers.tick(1999)
      })
      expect(controls!.shown).equals(true)
      await act(async () => {
        mock.timers.tick(1)
      })
      expect(controls!.shown).equals(false)
      expect(controls!.shownRef.current).equals(false)
      await act(async () => {
        controls.show()
        mock.timers.tick(1000)
        controls.show()
      })
      await act(async () => {
        mock.timers.tick(1999)
      })
      expect(controls!.shown).equals(true)
      await act(async () => {
        mock.timers.tick(1)
      })
      expect(controls!.shown).equals(false)
      await act(async () => {
        controls.setPressed(true)
        mock.timers.tick(5000)
        controls.show()
        mock.timers.tick(5000)
      })
      expect(controls!.shown).equals(true)
      await act(async () => {
        controls.setPressed(false)
        mock.timers.tick(1999)
      })
      expect(controls!.shown).equals(true)
      await act(async () => {
        mock.timers.tick(1)
      })
      expect(controls!.shown).equals(false)
    } finally {
      mock.timers.reset()
    }
  })
})

/** Says the tile holds these stretches of its recording, in seconds. */
function fill(tile: FakeTile, ...ranges: Array<[number, number]>): void {
  tile.buffered = {
    length: ranges.length,
    start: index => ranges[index][0],
    end: index => ranges[index][1]
  }
}

/** Lets the watchdog look this many times. */
async function ticks(count: number): Promise<void> {
  await act(async () => {
    await new Promise(resolve => setTimeout(resolve, count * 1000 + 100))
  })
}

/** The grid, mounted, with its two tiles handed over and placed. */
async function grid(
  patch: Partial<MultiCamProps> = {},
  options: Partial<MultiCamOptions> = {},
  /** Done to the tiles before they are handed over. */
  before: (tiles: Record<string, FakeTile>) => void = () => undefined,
  /** The tiles handed over, by angle. */
  ids: string[] = ['A', 'B']
): Promise<{
  mc: () => MultiCam
  tiles: Record<string, FakeTile>
  changes: Array<{ order?: string[] }>
  /** Renders the grid again with these props changed. */
  rerender: (next: Partial<MultiCamProps>) => Promise<void>
}> {
  const client = new TeamStationClient({ baseUrl: '/api/v1' })
  client.playback = async (id: string) => ({
    videoId: id,
    storage: 'spaces',
    url: `https://media/${id}.m3u8`,
    expiresAt: null,
    durationSec: null,
    unavailable: false
  })
  const changes: Array<{ order?: string[] }> = []
  let latest: MultiCam | undefined
  let props: MultiCamProps = {
    client,
    // A starts at the take's beginning; B a minute later.
    videos: [video('A', 0), video('B', 60)],
    order: ['A', 'B'],
    audioId: 'A',
    zoomedId: null,
    atMs: T0 + 120_000,
    onChange: next => changes.push(next),
    onClose: () => undefined,
    ...patch
  }
  function Probe(): null {
    latest = useMultiCam(props, {
      width: WIDTH,
      height: HEIGHT,
      ...options
    })
    return null
  }
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  await act(async () => {
    root?.render(
      <ThemeProvider>
        <Probe />
      </ThemeProvider>
    )
  })
  const mc = (): MultiCam => {
    if (latest == null) throw new Error('not mounted')
    return latest
  }
  const tiles: Record<string, FakeTile> = Object.fromEntries(
    ids.map(id => [id, new FakeTile()])
  )
  before(tiles)
  await act(async () => {
    for (const [id, tile] of Object.entries(tiles)) {
      mc().takeElement(id)(tile)
      mc().attached(id, tile, mc().attaching(id))
    }
  })
  const rerender = async (next: Partial<MultiCamProps>): Promise<void> => {
    props = { ...props, ...next }
    await act(async () => {
      root?.render(
        <ThemeProvider>
          <Probe />
        </ThemeProvider>
      )
    })
  }
  return { mc, tiles, changes, rerender }
}

/** Four angles, A to D, all from the take's beginning. */
const four = {
  videos: [video('A', 0), video('B', 0), video('C', 0), video('D', 0)],
  order: ['A', 'B', 'C', 'D']
}

describe('useMultiCam moving tiles by hand', function () {
  it('upright, slides the others out of the way and inserts on the drop', async function () {
    const shuffles: number[] = []
    const { mc, changes } = await grid(four, {
      beforeShuffle: () => shuffles.push(1)
    })
    const rects = mc().rects
    expect(rects.map(rect => rect.x)).deep.equals(rects.map(() => rects[0].x))
    const down = rects[2].y - rects[0].y
    // Within its own row: nothing stands aside.
    await act(async () => {
      mc().moveTile(0, 0, 10)
    })
    expect(shuffles).length(0)
    expect(mc().shownRects).deep.equals(rects)
    // Over the third row: the second and third slide up a row each.
    await act(async () => {
      mc().moveTile(0, 0, down)
    })
    expect(shuffles).length(1)
    expect(mc().drag?.target).equals(2)
    expect(mc().shownRects).deep.equals([
      rects[0],
      rects[0],
      rects[1],
      rects[3]
    ])
    // A move that keeps the same target animates nothing new.
    await act(async () => {
      mc().moveTile(0, 0, down + 4)
    })
    expect(shuffles).length(1)
    await act(async () => {
      mc().dropTile(0, 0, down)
    })
    expect(changes).deep.equals([{ order: ['B', 'C', 'A', 'D'] }])
    expect(mc().shownRects).deep.equals(mc().rects)
  })

  it('sideways, swaps with the tile it is dropped on', async function () {
    const { mc, changes } = await grid(four, { width: 1600, height: 900 })
    const rects = mc().rects
    const dx = rects[3].x - rects[0].x
    const dy = rects[3].y - rects[0].y
    await act(async () => {
      mc().moveTile(0, dx, dy)
    })
    // Only the one underneath moves, into the gap.
    expect(mc().shownRects).deep.equals([
      rects[0],
      rects[1],
      rects[2],
      rects[0]
    ])
    await act(async () => {
      mc().dropTile(0, dx, dy)
    })
    expect(changes).deep.equals([{ order: ['D', 'B', 'C', 'A'] }])
  })

  it('keeps angles that are not on the grid after the ones that are', async function () {
    const { mc, changes } = await grid({
      ...four,
      order: ['A', 'gone', 'B', 'C', 'D']
    })
    const down = mc().rects[1].y - mc().rects[0].y
    await act(async () => {
      mc().dropTile(0, 0, down)
    })
    expect(changes).deep.equals([{ order: ['B', 'A', 'C', 'D', 'gone'] }])
  })

  it('drops nothing over its own slot', async function () {
    const { mc, changes } = await grid(four, { width: 1600, height: 900 })
    await act(async () => {
      mc().dropTile(1, 12, 12)
    })
    expect(changes).length(0)
  })
})

describe('useMultiCam', function () {
  onSteadyClock({ holdTimeouts: true })

  it('opens every tile at its own place on the one clock, and plays them', async function () {
    const { tiles } = await grid()
    // Two minutes into the take: A two minutes in, B one.
    expect(tiles.A.currentTime).equals(120)
    expect(tiles.B.currentTime).equals(60)
    expect(tiles.A.paused).equals(false)
    expect(tiles.B.paused).equals(false)
  })

  it('pauses and plays every tile together', async function () {
    const { mc, tiles } = await grid()
    await act(async () => {
      mc().toggle()
    })
    expect(tiles.A.paused).equals(true)
    expect(tiles.B.paused).equals(true)
    await act(async () => {
      mc().toggle()
    })
    expect(tiles.A.paused).equals(false)
    expect(tiles.B.paused).equals(false)
  })

  it('moves every tile when the take is moved, and parks one that was not recording yet', async function () {
    const { mc, tiles } = await grid()
    await act(async () => {
      mc().goTo(T0 + 30_000)
    })
    expect(tiles.A.currentTime).equals(30)
    // B had not started thirty seconds in: held at its first frame, stopped.
    expect(tiles.B.paused).equals(true)
    expect(tiles.B.currentTime).equals(0)
    expect(mc().tiles.B?.parked).equals('beforeStart')
    await act(async () => {
      mc().skip(60)
    })
    expect(tiles.A.currentTime).equals(90)
    expect(tiles.B.currentTime).equals(30)
    expect(tiles.B.paused).equals(false)
    expect(mc().tiles.B?.parked).equals(null)
  })

  it('swaps two tiles when one is dropped on the other, and nothing for a tap', async function () {
    const { mc, changes } = await grid()
    const rects = tileRects({
      width: WIDTH,
      height: HEIGHT,
      count: 2,
      aspect: 16 / 9,
      zoomed: null
    })
    const [first, second] = rects
    const dx = second.x + second.w / 2 - (first.x + first.w / 2)
    const dy = second.y + second.h / 2 - (first.y + first.h / 2)
    await act(async () => {
      mc().moveTile(0, dx, dy)
    })
    expect(mc().drag).deep.equals({ index: 0, x: dx, y: dy, target: 1 })
    await act(async () => {
      mc().dropTile(0, dx, dy)
    })
    expect(changes).deep.equals([{ order: ['B', 'A'] }])
    expect(mc().drag).equals(null)
    await act(async () => {
      mc().dropTile(0, 2, 2)
    })
    expect(changes).length(1)
  })

  it('reads a quick tap on the middle right as ten seconds on', async function () {
    const { mc, tiles } = await grid()
    await act(async () => {
      mc().pressStart(1, WIDTH * 0.9, HEIGHT * 0.5, 0)
      mc().pressEnd(1, WIDTH * 0.9, HEIGHT * 0.5)
    })
    expect(tiles.A.currentTime).equals(130)
  })

  it('stops the clock where the pictures stop when paused', async function () {
    const { mc, tiles } = await grid()
    tiles.A.currentTime = 120.8
    tiles.B.currentTime = 60.8
    await act(async () => {
      mc().toggle()
    })
    expect(mc().playing).equals(false)
    expect(mc().atWallMs).closeTo(T0 + 120_800, 1e-3)
    // And a skip from there is ten seconds from the picture.
    await act(async () => {
      mc().skip(-10)
    })
    expect(tiles.A.currentTime).closeTo(110.8, 1e-6)
  })

  it('holds the heard tile’s sound for a tap when its player was left playing silent, and no other’s', async function () {
    const { mc } = await grid()
    expect(mc().heardId).equals('A')
    await act(async () => {
      mc().soundHeld('B')
    })
    expect(mc().soundBlocked).equals(false)
    await act(async () => {
      mc().soundHeld('A')
    })
    expect(mc().soundBlocked).equals(true)
  })

  it('sets the game’s volume under a reel on the heard tile only, and follows the heard angle (U27)', async function () {
    const { mc, tiles, rerender } = await grid()
    expect(mc().heardId).equals('A')
    await act(async () => {
      mc().setGameVolume(0.2)
    })
    expect([tiles.A.volume, tiles.B.volume]).deep.equals([0.2, 1])
    expect(mc().gameVolumeSettable()).equals(true)
    // The sound moved mid-reel: the angle heard now is at the game's volume
    // at once, and the one left is at full again.
    await rerender({ audioId: 'B' })
    expect([tiles.A.volume, tiles.B.volume]).deep.equals([1, 0.2])
    await act(async () => {
      mc().setGameVolume(0.6)
    })
    expect([tiles.A.volume, tiles.B.volume]).deep.equals([1, 0.6])
    await rerender({ audioId: 'A' })
    expect([tiles.A.volume, tiles.B.volume]).deep.equals([0.6, 1])
    await act(async () => {
      mc().setGameVolume(1)
    })
    expect([tiles.A.volume, tiles.B.volume]).deep.equals([1, 1])
    await rerender({ audioId: 'B' })
    expect(mc().gameVolumeSettable()).equals(true)
    // A tile that reads back 1 whatever it is told, as iOS Safari's does.
    Object.defineProperty(tiles.B, 'volume', {
      get: () => 1,
      set: () => undefined,
      configurable: true
    })
    // Known settable already: asked once a tile.
    expect(mc().gameVolumeSettable()).equals(true)
    expect(mc().gameDucked).equals(false)
    await act(async () => {
      mc().setGameDucked(true)
    })
    expect(mc().gameDucked).equals(true)
  })

  it('finds a heard tile whose volume cannot be set (U27)', async function () {
    const { mc, tiles } = await grid()
    Object.defineProperty(tiles.A, 'volume', {
      get: () => 1,
      set: () => undefined,
      configurable: true
    })
    expect(mc().gameVolumeSettable()).equals(false)
  })

  it('holds the sound of the angle heard now, for a prime begun while another was', async function () {
    // B is heard, and its tile's prime takes this render's callback.
    const { mc, rerender } = await grid({ audioId: 'B' })
    expect(mc().heardId).equals('B')
    const { soundHeld } = mc()
    // The viewer moves the sound to A before the prime is done.
    await rerender({ audioId: 'A' })
    expect(mc().heardId).equals('A')
    await act(async () => {
      soundHeld('A')
    })
    expect(mc().soundBlocked).equals(true)
  })

  it('says where the pictures are now, for a close, not the clock’s last reading', async function () {
    const { mc, tiles } = await grid()
    expect(mc().wallNow()).equals(T0 + 120_000)
    tiles.A.currentTime = 120.8
    expect(mc().wallNow()).closeTo(T0 + 120_800, 1e-3)
    // Nothing playing: the clock.
    await act(async () => {
      tiles.A.pause()
      tiles.B.pause()
    })
    expect(mc().wallNow()).equals(mc().atWallMs)
  })

  it('skips ten seconds from where the pictures are, not from the clock’s last reading', async function () {
    const { mc, tiles } = await grid()
    expect(tiles.A.paused).equals(false)
    // Played on 0.8 s past the clock's last reading.
    tiles.A.currentTime = 120.8
    tiles.B.currentTime = 60.8
    await act(async () => {
      mc().pressStart(1, WIDTH * 0.9, HEIGHT * 0.5, 0)
      mc().pressEnd(1, WIDTH * 0.9, HEIGHT * 0.5)
    })
    expect(tiles.A.currentTime).closeTo(130.8, 1e-6)
    expect(tiles.B.currentTime).closeTo(70.8, 1e-6)
  })

  it('crawls every tile while the middle right is held, and lets go on the lift', async function () {
    this.timeout(5000)
    const { mc, tiles } = await grid()
    // The pictures have played on past the clock's last reading.
    expect(mc().atWallMs).equals(T0 + 120_000)
    expect(tiles.A.paused).equals(false)
    tiles.A.currentTime = 120.8
    tiles.B.currentTime = 60.8
    await act(async () => {
      mc().pressStart(1, WIDTH * 0.9, HEIGHT * 0.5, 0)
    })
    // Not yet at a quarter of a second: the hold is half of one.
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 300))
    })
    expect(mc().slow).equals(0)
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 300))
    })
    expect(mc().slow).equals(SLOW_RATE)
    expect(tiles.A.playbackRate).equals(SLOW_RATE)
    expect(tiles.B.playbackRate).equals(SLOW_RATE)
    expect(tiles.A.muted).equals(true)
    // It crawls on from there, not from the clock's reading: no tile is put
    // back.
    expect(mc().atWallMs).greaterThanOrEqual(T0 + 120_800)
    expect(tiles.A.currentTime).equals(120.8)
    expect(tiles.B.currentTime).equals(60.8)
    await act(async () => {
      expect(mc().pressEnd(1, WIDTH * 0.9, HEIGHT * 0.5)).equals('held')
    })
    expect(mc().slow).equals(0)
    expect(tiles.A.playbackRate).equals(1)
  })

  it('lets a running camera coast after a seek that landed on an earlier frame', async function () {
    const { mc, tiles } = await grid()
    let now = Date.now()
    const wall = mock.method(Date, 'now', () => now)
    const clock = mock.method(performance, 'now', () => now)
    mock.timers.enable({ apis: ['setTimeout'] })
    let writes = 0
    Object.defineProperty(tiles.B, 'currentTime', {
      get: () => 5,
      set: () => {
        writes++
      }
    })
    try {
      await act(async () => {
        mc().pressStart(1, WIDTH * 0.9, HEIGHT / 2, 0)
        now += 2000
        mock.timers.tick(500)
      })
      expect(writes).equals(1)
      await act(async () => {
        for (let i = 0; i < 120; i++) {
          now += 250
          mock.timers.tick(250)
        }
        mc().pressEnd(1, WIDTH * 0.9, HEIGHT / 2)
      })
      expect(writes).equals(1)
      // A new explicit seek remains a user command.
      await act(async () => {
        mc().goTo(T0 + 250_000)
      })
      expect(writes).equals(2)
    } finally {
      clock.mock.restore()
      wall.mock.restore()
      mock.timers.reset()
    }
  })

  for (const duration of [5000, 30000]) {
    it(`restores both saved rates after a ${duration} ms hold and handles the next tap`, async function () {
      const { mc, tiles } = await grid()
      tiles.A.playbackRate = 0.98
      tiles.B.playbackRate = 1.02
      let now = 0
      const clock = mock.method(performance, 'now', () => now)
      mock.timers.enable({ apis: ['setTimeout'] })
      const x = WIDTH * 0.9
      const y = HEIGHT / 2
      try {
        await act(async () => {
          mc().pressStart(1, x, y, 0)
          mock.timers.tick(500)
        })
        expect(tiles.A.playbackRate).equals(SLOW_RATE)
        const from = mc().atWallMs!
        // B's player is still landing an earlier seek. Its stale report must
        // not send it on the same seek again while the viewer holds.
        tiles.B.seeking = true
        let reads = 0
        let writes = 0
        Object.defineProperty(tiles.B, 'currentTime', {
          get: () => {
            reads++
            return 5
          },
          set: () => {
            writes++
          }
        })
        await act(async () => {
          for (now = 250; now <= duration - 500; now += 250) {
            mc().pressMove(1, x + 1, y)
            mock.timers.tick(250)
          }
        })
        expect(reads).lessThan((duration / 250) * 5)
        expect(writes).equals(0)
        // The final fraction of a delayed tick still belongs to the hold.
        now = duration - 500 + 73
        await act(async () => {
          expect(mc().pressEnd(1, x, y)).equals('held')
        })
        expect(mc().atWallMs).closeTo(from + now * SLOW_RATE, 0.01)
        expect([tiles.A.playbackRate, tiles.B.playbackRate]).deep.equals([
          0.98, 1.02
        ])
        expect(mc().slow).equals(0)
        await act(async () => {
          expect(mc().pressStart(2, WIDTH / 2, y, 0)).equals(true)
          expect(mc().pressEnd(2, WIDTH / 2, y)).equals('pending')
        })
        expect(mc().playing).equals(false)
        await act(async () => {
          mock.timers.tick(1000)
        })
        expect(mc().slow).equals(0)
      } finally {
        clock.mock.restore()
        mock.timers.reset()
      }
    })
  }

  it('keeps a replaced camera’s saved rate and restores a newly attached camera on cancellation', async function () {
    const { mc, tiles } = await grid()
    tiles.A.playbackRate = 1.04
    mock.timers.enable({ apis: ['setTimeout'] })
    try {
      const replacement = new FakeTile()
      const arriving = new FakeTile()
      arriving.playbackRate = 0.96
      await act(async () => {
        mc().pressStart(1, WIDTH * 0.9, HEIGHT / 2, 0)
        mock.timers.tick(500)
        mc().takeElement('A')(null)
        mc().takeElement('A')(replacement)
        mc().takeElement('C')(arriving)
      })
      expect([replacement.playbackRate, arriving.playbackRate]).deep.equals([
        SLOW_RATE,
        SLOW_RATE
      ])
      expect(arriving.muted).equals(true)
      await act(async () => {
        mc().pressCancel(1)
      })
      expect([replacement.playbackRate, arriving.playbackRate]).deep.equals([
        1.04, 0.96
      ])
      expect(replacement.muted).equals(false)
    } finally {
      mock.timers.reset()
    }
  })

  it('leaves the heard tile silent after a crawl when the sound is off', async function () {
    this.timeout(5000)
    const { mc, tiles } = await grid()
    await act(async () => {
      mc().runZone('audio')
    })
    expect(mc().soundOff).equals(true)
    await act(async () => {
      mc().pressStart(1, WIDTH * 0.9, HEIGHT * 0.5, 0)
    })
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 600))
    })
    expect(mc().slow).equals(SLOW_RATE)
    await act(async () => {
      mc().pressEnd(1, WIDTH * 0.9, HEIGHT * 0.5)
    })
    expect(tiles.A.playbackRate).equals(1)
    expect(tiles.A.muted).equals(true)
  })

  it('picks a tile up on a hold anywhere else, at half a second and not before (U14)', async function () {
    this.timeout(5000)
    const { mc } = await grid()
    await act(async () => {
      mc().pressStart(1, WIDTH * 0.1, HEIGHT * 0.5, 1)
    })
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 300))
    })
    expect(mc().armedTile).equals(null)
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 300))
    })
    expect(mc().slow).equals(0)
    expect(mc().armedTile).equals(1)
    await act(async () => {
      expect(mc().pressEnd(1, WIDTH * 0.1, HEIGHT * 0.5)).equals('reorder')
    })
    expect(mc().armedTile).equals(null)
  })

  it('picks nothing up with one angle, nor on the black around the tiles, and still reads the lift as a tap', async function () {
    this.timeout(5000)
    const { mc, tiles } = await grid({ videos: [video('A', 0)], order: ['A'] })
    for (const tile of [0, null]) {
      await act(async () => {
        mc().pressStart(1, WIDTH * 0.1, HEIGHT * 0.5, tile)
      })
      await act(async () => {
        await new Promise(resolve => setTimeout(resolve, 600))
      })
      expect(mc().armedTile).equals(null)
      // Rested and let go where it came down, it is a tap: ten seconds back.
      await act(async () => {
        expect(mc().pressEnd(1, WIDTH * 0.1, HEIGHT * 0.5)).equals('pending')
      })
    }
    expect(tiles.A.currentTime).equals(100)
  })

  it('pauses a one-angle grid for a press that rests on its centre before it lifts', async function () {
    this.timeout(5000)
    const { mc } = await grid({ videos: [video('A', 0)], order: ['A'] })
    expect(mc().playing).equals(true)
    await act(async () => {
      mc().pressStart(1, WIDTH * 0.5, HEIGHT * 0.5, 0)
    })
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 600))
    })
    await act(async () => {
      mc().pressEnd(1, WIDTH * 0.5, HEIGHT * 0.5)
    })
    expect(mc().playing).equals(false)
  })

  it('scrubs no more once a press has rested past the hold', async function () {
    this.timeout(5000)
    const { mc, tiles } = await grid({ videos: [video('A', 0)], order: ['A'] })
    await act(async () => {
      mc().pressStart(1, WIDTH * 0.3, HEIGHT * 0.3, 0)
    })
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 600))
    })
    await act(async () => {
      mc().pressMove(1, WIDTH * 0.7, HEIGHT * 0.3)
      // A frame, for a scrub's move to land if it were one.
      await new Promise(resolve => setTimeout(resolve, 50))
    })
    await act(async () => {
      expect(mc().pressEnd(1, WIDTH * 0.7, HEIGHT * 0.3)).equals('dead')
    })
    expect(tiles.A.currentTime).equals(120)
  })

  it('follows the clock of the tile that is showing, once a second', async function () {
    this.timeout(5000)
    const { mc, tiles } = await grid()
    // Both tiles play on by a second and a half: close enough to the clock
    // to be believed, which a tile two seconds off is not.
    tiles.A.currentTime = 121.5
    tiles.B.currentTime = 61.5
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 1100))
    })
    expect(mc().atWallMs).equals(T0 + 121_500)
    expect(mc().waiting).equals(false)
    expect(mc().ended).equals(false)
  })

  it('says every angle has ended once they all have', async function () {
    this.timeout(8000)
    const { mc, tiles } = await grid()
    for (const tile of Object.values(tiles)) {
      tile.ended = true
      tile.paused = true
    }
    // A few looks: the first records each tile as ended, a later one reads
    // it, and the look starts afresh whenever a tile's state changes.
    for (let look = 0; look < 25 && !mc().ended; look++) {
      await act(async () => {
        await new Promise(resolve => setTimeout(resolve, 200))
      })
    }
    expect(mc().ended).equals(true)
  })

  it('draws a strip on the bar for each angle, where it was recording', async function () {
    const { mc } = await grid()
    const take = mc().take
    if (take == null) throw new Error('no take')
    expect(mc().barAngles(take)).deep.equals([
      { id: 'A', name: 'A', fromMs: T0, toMs: T0 + 600_000 },
      { id: 'B', name: 'B', fromMs: T0 + 60_000, toMs: T0 + 660_000 }
    ])
    expect(mc().tileWaiting('A')).equals(false)
  })

  it('asks again for an address its player has given up on', async function () {
    const { mc } = await grid()
    expect(mc().urls.A).equals('https://media/A.m3u8')
    await act(async () => {
      mc().askAgain('A')
    })
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 0))
    })
    // Fetched again, and the same address is back.
    expect(mc().urls.A).equals('https://media/A.m3u8')
  })

  it('consumes hidden non-transport gestures from down through drag, hold, cancel and release', async function () {
    const { mc, tiles } = await grid()
    for (const zone of ['audio', 'corner', 'scrub'] as const) {
      await act(async () => {
        mc().hideControls()
      })
      const x = zone === 'audio' ? WIDTH * 0.1 : WIDTH * 0.9
      const y = zone === 'scrub' ? HEIGHT * 0.9 : HEIGHT * 0.1
      const before = tiles.A.currentTime
      await act(async () => {
        mc().pressStart(1, x, y, 0)
        mc().pressMove(1, WIDTH * 0.5, y)
        expect(mc().pressEnd(1, WIDTH * 0.5, y)).equals('dead')
      })
      expect(tiles.A.currentTime).equals(before)
      expect(mc().soundOff).equals(false)
      expect(mc().scrubShown).equals(true)
      expect(mc().controlsShown).equals(true)
    }
    await act(async () => {
      mc().hideBar()
      mc().pressStart(2, WIDTH * 0.5, HEIGHT * 0.9, 0)
      mc().pressCancel(2)
    })
    expect(tiles.A.currentTime).equals(120)
    await act(async () => {
      mc().pressStart(3, WIDTH * 0.3, HEIGHT * 0.9, 0)
      mc().pressMove(3, WIDTH * 0.6, HEIGHT * 0.9)
      mc().pressEnd(3, WIDTH * 0.6, HEIGHT * 0.9)
    })
    expect(tiles.A.currentTime).not.equals(120)
  })

  for (const zone of ['scrub', 'audio'] as const)
    it(`keeps a hidden ${zone} reveal consumed when a second pointer arrives`, async function () {
      const { mc, tiles } = await grid()
      const x = WIDTH * 0.1
      const y = HEIGHT * (zone === 'scrub' ? 0.9 : 0.1)
      const before = tiles.A.currentTime
      await act(async () => {
        mc().hideControls()
        expect(mc().pressStart(1, x, y, 0)).equals(true)
        expect(mc().pressStart(2, x, y, 0)).equals(false)
        mc().pressMove(2, WIDTH * 0.7, y)
        mc().pressEnd(2, WIDTH * 0.7, y)
        expect(mc().pressEnd(1, x, y)).equals('dead')
      })
      expect(tiles.A.currentTime).equals(before)
      expect(mc().soundOff).equals(false)
      await act(async () => {
        expect(mc().pressStart(3, x, y, 0)).equals(true)
        mc().pressEnd(3, x, y)
      })
      if (zone === 'scrub') expect(tiles.A.currentTime).not.equals(before)
      else expect(mc().soundOff).equals(true)
    })

  it('keeps a permitted gesture valid if controls expire before release', async function () {
    const { mc } = await grid()
    await act(async () => {
      mc().pressStart(1, WIDTH * 0.1, HEIGHT * 0.1, 0)
      mc().hideControls()
      mc().pressEnd(1, WIDTH * 0.1, HEIGHT * 0.1)
    })
    expect(mc().soundOff).equals(true)
    expect(mc().controlsShown).equals(true)
  })

  it('reveals direct hidden audio activation without changing audio or blocked sound', async function () {
    const { mc, tiles } = await grid()
    await act(async () => {
      mc().soundHeld('A')
      tiles.A.muted = true
      mc().hideControls()
      mc().pressStart(1, WIDTH * 0.1, HEIGHT * 0.1, 0)
      mc().pressEnd(1, WIDTH * 0.1, HEIGHT * 0.1)
    })
    expect(mc().soundBlocked).equals(true)
    expect(tiles.A.muted).equals(true)
    await act(async () => {
      mc().hideControls()
      mc().runZone('audio')
    })
    expect(mc().soundOff).equals(false)
    expect(mc().scrubShown).equals(true)
  })

  it('permits hidden skip and pause gestures while revealing both groups', async function () {
    const { mc, tiles } = await grid()
    for (const [x, expected] of [
      [WIDTH * 0.9, 130],
      [WIDTH * 0.1, 120]
    ]) {
      await act(async () => {
        mc().hideControls()
        mc().pressStart(1, x, HEIGHT * 0.5, 0)
        mc().pressEnd(1, x, HEIGHT * 0.5)
      })
      expect(tiles.A.currentTime).equals(expected)
      expect(mc().scrubShown).equals(true)
    }
    await act(async () => {
      mc().hideControls()
      mc().pressStart(1, WIDTH * 0.5, HEIGHT * 0.5, 0)
      mc().pressEnd(1, WIDTH * 0.5, HEIGHT * 0.5)
    })
    expect(mc().playing).equals(false)
  })

  it('shows controls and scrub line on a bottom-row tap, and hides both two seconds on', async function () {
    this.timeout(6000)
    const { mc } = await grid()
    await act(async () => {
      mc().pressStart(1, WIDTH * 0.5, HEIGHT * 0.9, 0)
      mc().pressEnd(1, WIDTH * 0.5, HEIGHT * 0.9)
    })
    expect(mc().scrubShown).equals(true)
    expect(mc().controlsShown).equals(true)
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 2100))
    })
    expect(mc().scrubShown).equals(false)
  })

  it('shows every control above the scrub line together on a tap in any of their squares', async function () {
    this.timeout(12000)
    const { mc, tiles } = await grid()
    expect(mc().controlsShown).equals(true)
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 2100))
    })
    expect(mc().controlsShown).equals(false)
    // The top-centre squares bring them up and do nothing else.
    await act(async () => {
      mc().pressStart(1, WIDTH * 0.4, HEIGHT * 0.1, 0)
      mc().pressEnd(1, WIDTH * 0.4, HEIGHT * 0.1)
    })
    expect(mc().controlsShown).equals(true)
    expect(mc().scrubShown).equals(true)
    expect(mc().playing).equals(true)
    expect(tiles.A.currentTime).equals(120)
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 2100))
    })
    // +10 s on either of its rows brings them up as well.
    for (const y of [HEIGHT * 0.3, HEIGHT * 0.6]) {
      await act(async () => {
        mc().pressStart(1, WIDTH * 0.9, y, 0)
        mc().pressEnd(1, WIDTH * 0.9, y)
      })
      expect(mc().controlsShown).equals(true)
      expect(mc().scrubShown).equals(true)
    }
    expect(tiles.A.currentTime).closeTo(140, 1)
  })

  it('turns the sound off and on in the top-left square, the heard tile at once', async function () {
    const { mc, tiles } = await grid()
    expect(mc().soundOff).equals(false)
    await act(async () => {
      mc().pressStart(1, WIDTH * 0.1, HEIGHT * 0.1, 0)
      mc().pressEnd(1, WIDTH * 0.1, HEIGHT * 0.1)
    })
    expect(mc().soundOff).equals(true)
    expect(tiles.A.muted).equals(true)
    expect(mc().controlsShown).equals(true)
    await act(async () => {
      mc().runZone('audio')
      // Inside the touch, before any render.
      expect(tiles.A.muted).equals(false)
    })
    expect(mc().soundOff).equals(false)
  })

  it('gives a press up to the sheet while it is waiting or nothing, and not once it is a scrub', async function () {
    const { mc } = await grid()
    expect(mc().pressYields(9)).equals(true)
    await act(async () => {
      mc().pressStart(1, WIDTH * 0.5, HEIGHT * 0.5, 0)
    })
    expect(mc().pressYields(1)).equals(true)
    // Slipped past the still slop, sideways and down: nothing, and yields.
    await act(async () => {
      mc().pressMove(1, WIDTH * 0.5 + 40, HEIGHT * 0.5 + 60)
    })
    expect(mc().pressYields(1)).equals(true)
    await act(async () => {
      mc().pressCancel(1)
      mc().pressStart(2, WIDTH * 0.3, HEIGHT * 0.9, 0)
      mc().pressMove(2, WIDTH * 0.6, HEIGHT * 0.9)
    })
    expect(mc().pressYields(2)).equals(false)
    await act(async () => {
      mc().pressEnd(2, WIDTH * 0.6, HEIGHT * 0.9)
    })
  })

  it('answers a press on an icon moved into another square with the icon, while it shows', async function () {
    // The sound icon drawn in the left middle square, below a board.
    const icons = [
      { zone: 'audio' as const, x: WIDTH * 0.1, y: HEIGHT * 0.4, r: 24 }
    ]
    const { mc, tiles } = await grid({}, { icons })
    expect(mc().controlsShown).equals(true)
    await act(async () => {
      mc().pressStart(1, WIDTH * 0.1, HEIGHT * 0.4, 0)
      mc().pressEnd(1, WIDTH * 0.1, HEIGHT * 0.4)
    })
    expect(mc().soundOff).equals(true)
    expect(tiles.A.currentTime).equals(120)
  })

  it('gives the held sound back on a tap of the sound square, rather than turning it off', async function () {
    const { mc, tiles } = await grid()
    // The browser held the heard tile's sound until a touch.
    await act(async () => {
      mc().soundHeld('A')
    })
    expect(mc().soundBlocked).equals(true)
    tiles.A.muted = true
    await act(async () => {
      mc().pressStart(1, WIDTH * 0.1, HEIGHT * 0.1, 0)
      mc().pressEnd(1, WIDTH * 0.1, HEIGHT * 0.1)
    })
    expect(mc().soundBlocked).equals(false)
    expect(mc().soundOff).equals(false)
    expect(tiles.A.muted).equals(false)
    // The next tap is the square's own: off.
    await act(async () => {
      mc().pressStart(1, WIDTH * 0.1, HEIGHT * 0.1, 0)
      mc().pressEnd(1, WIDTH * 0.1, HEIGHT * 0.1)
    })
    expect(mc().soundOff).equals(true)
  })

  it('closes from the top-right square only once its ✕ is showing', async function () {
    this.timeout(6000)
    let closes = 0
    const { mc } = await grid(
      {},
      {
        onCorner: () => {
          closes += 1
        }
      }
    )
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 2100))
    })
    expect(mc().controlsShown).equals(false)
    const tap = async (): Promise<void> => {
      await act(async () => {
        mc().pressStart(1, WIDTH * 0.95, HEIGHT * 0.05, 0)
        mc().pressEnd(1, WIDTH * 0.95, HEIGHT * 0.05)
      })
    }
    await tap()
    expect(closes).equals(0)
    expect(mc().controlsShown).equals(true)
    await tap()
    expect(closes).equals(1)
  })

  it('lays the squares on the block it is given, not the window', async function () {
    const block = { x: 0, y: 100, w: WIDTH, h: 200 }
    const { mc, tiles } = await grid({}, { block })
    // Below the block is the scrub row; the block's own middle is a toggle.
    await act(async () => {
      mc().pressStart(1, WIDTH * 0.5, 350, 0)
      mc().pressEnd(1, WIDTH * 0.5, 350)
    })
    expect(mc().scrubShown).equals(true)
    expect(mc().playing).equals(true)
    await act(async () => {
      mc().pressStart(1, WIDTH * 0.5, 200, 0)
      mc().pressEnd(1, WIDTH * 0.5, 200)
    })
    expect(mc().playing).equals(false)
    expect(tiles.A.paused).equals(true)
  })

  it('reads a slip of the finger as no tap, and a cancelled press as nothing', async function () {
    const { mc, tiles } = await grid()
    // Past the tap's slop, short of a drag.
    await act(async () => {
      mc().pressStart(1, WIDTH * 0.9, HEIGHT * 0.5, 0)
      mc().pressMove(1, WIDTH * 0.9 - 12, HEIGHT * 0.5)
      expect(mc().pressEnd(1, WIDTH * 0.9 - 12, HEIGHT * 0.5)).equals('pending')
    })
    expect(tiles.A.currentTime).equals(120)
    await act(async () => {
      mc().pressStart(2, WIDTH * 0.5, HEIGHT * 0.5, 0)
      mc().pressCancel(2)
    })
    expect(tiles.A.currentTime).equals(120)
    // Neither answers for a finger it is not following.
    expect(mc().pressEnd(3, 0, 0)).equals(null)
  })

  it('ignores a second finger while the first holds a crawl', async function () {
    this.timeout(5000)
    const { mc, tiles } = await grid()
    await act(async () => {
      mc().pressStart(1, WIDTH * 0.9, HEIGHT * 0.5, 0)
    })
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 600))
    })
    expect(mc().pressStart(2, WIDTH * 0.5, HEIGHT * 0.5, 0)).equals(false)
    await act(async () => {
      expect(mc().pressEnd(1, WIDTH * 0.9, HEIGHT * 0.5)).equals('held')
    })
    expect(mc().slow).equals(0)
    // A press only waiting is handed to the newer finger.
    await act(async () => {
      mc().pressStart(3, WIDTH * 0.5, HEIGHT * 0.5, 0)
      expect(mc().pressStart(4, WIDTH * 0.9, HEIGHT * 0.5, 0)).equals(true)
      mc().pressEnd(4, WIDTH * 0.9, HEIGHT * 0.5)
    })
    expect(tiles.A.currentTime).closeTo(130, 1)
  })
})

describe('useMultiCam scrubbing on the bottom row (U14)', function () {
  onSteadyClock({ holdTimeouts: true })

  /** Lets an animation frame or two go by. */
  const frame = async (): Promise<void> => {
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 50))
    })
  }
  /** The drawn track: from a tenth in to a tenth from the right. */
  const TRACK = { x: WIDTH * 0.1, y: 0, w: WIDTH * 0.8, h: 24 }
  // The take is A's start to B's end: eleven minutes.
  const SPAN = 660_000
  const ROW = HEIGHT * 0.9

  it('follows the finger along the drawn line, with all controls showing', async function () {
    const { mc, tiles } = await grid()
    mc().setTrackRect(TRACK)
    await act(async () => {
      mc().pressStart(1, WIDTH * 0.5, ROW, 0)
      mc().pressMove(1, WIDTH * 0.5 + 20, ROW + 2)
      mc().pressMove(1, WIDTH * 0.7, ROW + 2)
    })
    await frame()
    // 0.7 of the window is three quarters of the way along the line.
    const expected = T0 + 0.75 * SPAN
    expect(mc().atWallMs).closeTo(expected, 1)
    expect(mc().scrubShown).equals(true)
    expect(mc().controlsShown).equals(true)
    expect(tiles.A.currentTime).closeTo((expected - T0) / 1000, 0.01)
    expect(tiles.B.currentTime).closeTo((expected - T0) / 1000 - 60, 0.01)
    await act(async () => {
      expect(mc().pressEnd(1, WIDTH * 0.7, ROW)).equals('scrub')
    })
    // Past either end of the line lands at that end.
    await act(async () => {
      mc().pressStart(2, WIDTH * 0.5, ROW, 0)
      mc().pressMove(2, 0, ROW)
      mc().pressEnd(2, 0, ROW)
    })
    expect(mc().atWallMs).equals(T0)
  })

  it('seeks where a tap lands on the line, and to the end at its right end', async function () {
    const { mc } = await grid()
    mc().setTrackRect(TRACK)
    await act(async () => {
      mc().pressStart(1, WIDTH * 0.3, ROW, 0)
      mc().pressEnd(1, WIDTH * 0.3, ROW)
    })
    expect(mc().atWallMs).closeTo(T0 + 0.25 * SPAN, 1)
    await act(async () => {
      mc().pressStart(1, TRACK.x + TRACK.w, ROW, 0)
      mc().pressEnd(1, TRACK.x + TRACK.w, ROW)
    })
    expect(mc().atWallMs).closeTo(T0 + SPAN, 1)
  })

  it('measures against the block until the bar has said where its track is', async function () {
    const { mc } = await grid()
    await act(async () => {
      mc().pressStart(1, WIDTH * 0.25, ROW, null)
      mc().pressEnd(1, WIDTH * 0.25, ROW)
    })
    expect(mc().atWallMs).closeTo(T0 + 0.25 * SPAN, 1)
  })

  for (const playing of [false, true])
    it(`leaves the tiles ${playing ? 'playing' : 'paused'}`, async function () {
      const { mc, tiles } = await grid()
      mc().setTrackRect(TRACK)
      if (mc().playing !== playing)
        await act(async () => {
          mc().toggle()
        })
      const before = [mc().playing, tiles.A.paused, tiles.B.paused]
      await act(async () => {
        mc().pressStart(1, WIDTH * 0.5, ROW, 0)
        mc().pressMove(1, WIDTH * 0.7, ROW)
        mc().pressEnd(1, WIDTH * 0.7, ROW)
      })
      expect([mc().playing, tiles.A.paused, tiles.B.paused]).deep.equals(before)
    })

  it('moves nothing for a sideways drag above the scrub row, nor an up-and-down one on it', async function () {
    const { mc, tiles } = await grid()
    mc().setTrackRect(TRACK)
    for (const [x0, y0, x1, y1] of [
      [WIDTH * 0.5, HEIGHT * 0.5, WIDTH * 0.8, HEIGHT * 0.5],
      [WIDTH * 0.5, HEIGHT * 0.1, WIDTH * 0.2, HEIGHT * 0.1],
      [WIDTH * 0.5, ROW, WIDTH * 0.51, ROW - 40]
    ]) {
      await act(async () => {
        mc().pressStart(1, x0, y0, 0)
        mc().pressMove(1, x1, y1)
      })
      await frame()
      await act(async () => {
        expect(mc().pressEnd(1, x1, y1)).equals('dead')
      })
    }
    expect(tiles.A.currentTime).equals(120)
  })

  it('never turns a crawl into a scrub, and a hold on the scrub row is nothing', async function () {
    this.timeout(5000)
    const { mc } = await grid()
    await act(async () => {
      mc().pressStart(1, WIDTH * 0.9, HEIGHT * 0.5, 0)
    })
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 600))
    })
    const crawling = mc().atWallMs!
    await act(async () => {
      mc().pressMove(1, WIDTH * 0.5, HEIGHT * 0.5)
    })
    await frame()
    // A quarter-speed crawl moves the clock a little, never a drag's worth.
    expect(mc().atWallMs! - crawling).lessThan(1000)
    await act(async () => {
      expect(mc().pressEnd(1, WIDTH * 0.5, HEIGHT * 0.5)).equals('held')
    })
    await act(async () => {
      mc().pressStart(2, WIDTH * 0.5, ROW, 0)
    })
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 600))
    })
    expect(mc().armedTile).equals(null)
    expect(mc().slow).equals(0)
    await act(async () => {
      mc().pressCancel(2)
    })
  })
})

/** A camera live now, which began `startOffsetSec` into the take. */
function liveVideo(id: string, startOffsetSec: number): VideoSummary {
  return { ...video(id, startOffsetSec), status: 'live', durationSec: null }
}

/** Lets the grid run until `done` holds, or `ms` have passed. */
async function until(done: () => boolean, ms = 3000): Promise<void> {
  for (const end = Date.now() + ms; !done() && Date.now() < end;) {
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 25))
    })
  }
}

/** Asks again at once, as often as needed: a grid test's live retry. */
const quickRetry = (): number => 10
/** Asks again twice, then gives up. */
const twoQuickRetries = (asks: number): number | undefined =>
  asks < 2 ? 10 : undefined

describe('useMultiCam on live angles', function () {
  onSteadyClock({ holdTimeouts: true })

  // A began at the take's start and B a minute later. Each opens near its own
  // live edge: A 100 s in, B 30 s in, which is 90 s into the take.
  const live = {
    videos: [liveVideo('A', 0), liveVideo('B', 60)],
    atMs: undefined
  }
  /**
   * Each at its newest footage: A's ends three minutes into the take, B's
   * (a minute later to start) two and a half minutes into its own, which is
   * half a minute later on the wall. Each holds the stretch 45 s behind A's.
   */
  const atTheirEdges = (tiles: Record<string, FakeTile>): void => {
    tiles.A.duration = Number.POSITIVE_INFINITY
    tiles.B.duration = Number.POSITIVE_INFINITY
    tiles.A.currentTime = 180
    tiles.B.currentTime = 150
    Object.assign(tiles.A, { seekable: { length: 1, end: () => 180 } })
    Object.assign(tiles.B, { seekable: { length: 1, end: () => 150 } })
    fill(tiles.A, [130, 180])
    fill(tiles.B, [70, 150])
  }

  it('jumps to the current playable live point, consumes hidden activation and never rewinds', async function () {
    const { mc, tiles } = await grid(
      { ...live, atMs: T0 + 60_000 },
      {},
      atTheirEdges
    )
    await act(async () => {
      mc().hideControls()
      mc().jumpToPresent()
    })
    expect(mc().atWallMs).equals(T0 + 60_000)
    expect(mc().anyLive).equals(true)
    await act(async () => {
      mc().jumpToPresent()
    })
    expect(mc().atWallMs).equals(T0 + 135_000)
    expect(tiles.A.currentTime).equals(135)
    Object.assign(tiles.A, { seekable: { length: 1, end: () => 240 } })
    Object.assign(tiles.B, { seekable: { length: 1, end: () => 180 } })
    await act(async () => {
      mc().jumpToPresent()
    })
    expect(mc().atWallMs).equals(T0 + 195_000)
    await act(async () => {
      mc().jumpToPresent()
    })
    expect(mc().atWallMs).equals(T0 + 195_000)
  })

  it('does not jump a recorded take', async function () {
    const { mc } = await grid()
    expect(mc().anyLive).equals(false)
    await act(async () => {
      mc().jumpToPresent()
    })
    expect(mc().atWallMs).equals(T0 + 120_000)
  })

  it('opens 45 s behind the newest footage of the slowest tile, and plays every tile (U25)', async function () {
    this.timeout(5000)
    const { mc, tiles } = await grid(live, {}, atTheirEdges)
    // No moment to open on until the tiles have said where they are.
    expect(mc().atWallMs).equals(null)
    expect(tiles.A.paused).equals(true)
    expect(tiles.B.paused).equals(true)

    await ticks(1)
    expect(mc().atWallMs).equals(T0 + 135_000)
    expect(tiles.A.currentTime).equals(135)
    expect(tiles.B.currentTime).equals(75)
    expect(tiles.A.paused).equals(false)
    expect(tiles.B.paused).equals(false)
    expect(mc().waiting).equals(false)
  })

  it('asks again for a live angle that has no address yet, until it has one', async function () {
    this.timeout(5000)
    // B's stream is publishing, but its first segment is not written yet: the
    // server has no address for it on the first two asks.
    const asked: string[] = []
    const client = new TeamStationClient({ baseUrl: '/api/v1' })
    client.playback = async (id: string) => {
      asked.push(id)
      const ready = id !== 'B' || asked.filter(one => one === 'B').length > 2
      return {
        videoId: id,
        storage: 'spaces',
        url: ready ? `https://media/${id}.m3u8` : null,
        expiresAt: null,
        durationSec: null,
        unavailable: false
      }
    }
    const { mc } = await grid(
      { ...live, client },
      { liveRetryDelay: quickRetry },
      atTheirEdges
    )
    expect(mc().urls.B).equals(null)
    await until(() => mc().urls.B != null)
    expect(mc().urls.B).equals('https://media/B.m3u8')
    expect(asked.filter(one => one === 'B').length).equals(3)
    // A had its address at once and was not asked for again.
    expect(asked.filter(one => one === 'A').length).equals(1)
  })

  it('stops asking for a live angle once the delay says to give up', async function () {
    this.timeout(5000)
    const asked: string[] = []
    const client = new TeamStationClient({ baseUrl: '/api/v1' })
    client.playback = async (id: string) => {
      asked.push(id)
      return {
        videoId: id,
        storage: 'spaces',
        url: id === 'B' ? null : `https://media/${id}.m3u8`,
        expiresAt: null,
        durationSec: null,
        unavailable: false
      }
    }
    const { mc } = await grid(
      { ...live, client },
      { liveRetryDelay: twoQuickRetries },
      atTheirEdges
    )
    await until(() => asked.filter(one => one === 'B').length >= 3)
    await until(() => false, 500)
    expect(mc().urls.B).equals(null)
    expect(asked.filter(one => one === 'B').length).equals(3)
  })

  it('never asks again for a recorded angle with no address', async function () {
    this.timeout(5000)
    const asked: string[] = []
    const client = new TeamStationClient({ baseUrl: '/api/v1' })
    client.playback = async (id: string) => {
      asked.push(id)
      return {
        videoId: id,
        storage: 'spaces',
        url: id === 'B' ? null : `https://media/${id}.m3u8`,
        expiresAt: null,
        durationSec: null,
        unavailable: true
      }
    }
    const { mc } = await grid({ client }, { liveRetryDelay: quickRetry })
    await until(() => false, 500)
    expect(mc().urls.B).equals(null)
    expect(asked.filter(one => one === 'B').length).equals(1)
  })

  it('asks no address for a live angle this browser cannot decode, and hears and follows the one it can (U10)', async function () {
    this.timeout(8000)
    // A is H.264 and B HEVC, in a browser that decodes only H.264; the
    // viewer had chosen B's sound.
    const asked: string[] = []
    const client = new TeamStationClient({ baseUrl: '/api/v1' })
    client.playback = async (id: string) => {
      asked.push(id)
      return {
        videoId: id,
        storage: 'spaces',
        url: `https://media/${id}.m3u8`,
        expiresAt: null,
        durationSec: null,
        unavailable: false
      }
    }
    const { mc, tiles } = await grid(
      {
        ...live,
        videos: [
          { ...liveVideo('A', 0), codecs: 'avc1' },
          { ...liveVideo('B', 60), codecs: 'hvc1' }
        ],
        audioId: 'B',
        client
      },
      {
        liveRetryDelay: quickRetry,
        playable: video => video.codecs === 'avc1'
      },
      atTheirEdges
    )
    await until(() => mc().urls.A != null)
    expect(mc().urls.B).equals(null)
    // Not asked once, and not again as a live angle with no address.
    await until(() => false, 300)
    expect(asked).deep.equals(['A'])
    expect(mc().heardId).equals('A')
    await until(() => !tiles.A.paused, 3000)
    expect(tiles.A.paused).equals(false)
    await until(() => mc().masterId != null, 3000)
    expect(mc().masterId).equals('A')
  })

  it('retries a finished angle awaiting publication through a failed request', async function () {
    this.timeout(5000)
    let asked = 0
    const client = new TeamStationClient({ baseUrl: '/api/v1' })
    client.playback = async id => {
      if (id === 'B') {
        asked++
        if (asked === 2) throw new Error('offline')
      }
      const pending = id === 'B' && asked < 3
      return {
        videoId: id,
        storage: 'spaces',
        url: pending ? null : `https://media/${id}.m3u8`,
        expiresAt: null,
        durationSec: null,
        unavailable: pending,
        pending
      }
    }
    const { mc } = await grid({ client }, { liveRetryDelay: quickRetry })
    await until(() => mc().urls.B != null)
    expect(asked).equals(3)
  })

  it('asks once for each address, and waits once for a timeline that never comes', async function () {
    this.timeout(8000)
    const asked: string[] = []
    const client = new TeamStationClient({ baseUrl: '/api/v1' })
    client.playback = async (id: string) => {
      asked.push(id)
      return {
        videoId: id,
        storage: 'spaces',
        url: `https://media/${id}.m3u8`,
        expiresAt: null,
        durationSec: null,
        unavailable: false
      }
    }
    const opened = Date.now()
    // A's timeline is in; B's and C's are never fetched.
    const { mc } = await grid(
      {
        client,
        videos: [video('A', 0), video('B', 0), video('C', 0)],
        order: ['A', 'B', 'C']
      },
      { fallbackMapping: id => (id === 'A' ? null : undefined) }
    )
    await until(() => mc().urls.A != null, 1000)
    expect(mc().urls.B).equals(undefined)
    await until(() => mc().urls.B != null && mc().urls.C != null, 4000)
    // Both after the one wait, not one wait after the other.
    expect(Date.now() - opened).lessThan(MAPPING_WAIT_MS + 1000)
    expect(asked.sort()).deep.equals(['A', 'B', 'C'])
  })

  it('waits a moment for a tile with no picture yet, and then opens without it', async function () {
    const realNow = Date.now
    const realSet = globalThis.setInterval
    const realClear = globalThis.clearInterval
    const looks = new Map<unknown, () => void>()
    let now = T0
    Date.now = () => now
    globalThis.setInterval = ((
      callback: () => void,
      ms?: number,
      ...rest: unknown[]
    ) => {
      if (ms !== WATCHDOG_MS) return realSet(callback, ms, ...rest)
      const id = {}
      looks.set(id, callback)
      return id
    }) as unknown as typeof setInterval
    globalThis.clearInterval = (id: unknown) => {
      if (!looks.delete(id))
        realClear(id as Parameters<typeof clearInterval>[0])
    }
    const tick = async (elapsed: number): Promise<void> => {
      now = T0 + elapsed
      await act(async () => {
        for (const look of looks.values()) look()
      })
    }
    try {
      const { mc } = await grid(live, {}, tiles => {
        atTheirEdges(tiles)
        tiles.B.readyState = 1
      })
      expect(looks.size).equals(1)
      // Start the grace period at the first observed picture, then check
      // its boundary without assuming the runner schedules ticks on time.
      await tick(0)
      await tick(LIVE_OPEN_WAIT_MS - 1)
      expect(mc().atWallMs).equals(null)
      await tick(LIVE_OPEN_WAIT_MS)
      expect(mc().atWallMs).equals(T0 + 135_000)
    } finally {
      try {
        await act(async () => root?.unmount())
      } finally {
        root = undefined
        Date.now = realNow
        globalThis.setInterval = realSet
        globalThis.clearInterval = realClear
      }
    }
  })
})

describe('useMultiCam buffering', function () {
  onSteadyClock({ holdTimeouts: true })

  // A is two minutes in at 120 s; B, which started a minute later, at 60 s.

  it('holds every tile until each holds five seconds, then plays them together', async function () {
    this.timeout(5000)
    const { mc, tiles } = await grid({}, {}, tiles => {
      fill(tiles.A, [120, 123])
      fill(tiles.B, [60, 70])
    })
    expect(tiles.A.paused).equals(true)
    expect(tiles.B.paused).equals(true)
    await ticks(1)
    expect(mc().waiting).equals(true)
    expect(tiles.B.paused).equals(true)

    fill(tiles.A, [120, 126])
    await ticks(1)
    expect(mc().waiting).equals(false)
    expect(tiles.A.paused).equals(false)
    expect(tiles.B.paused).equals(false)
  })

  it('reads out, under debug, what the gate holds against each tile and who is heard', async function () {
    this.timeout(5000)
    const { mc, tiles } = await grid({}, { debug: true }, tiles => {
      fill(tiles.A, [120, 123])
      fill(tiles.B, [60, 70])
    })
    await ticks(1)
    const [a, b, clock] = mc().readout
    expect(a).match(
      /^A {8} buf 3\.0s {2}ready 4 {2}at 120\.0 {2}to 120\.0 {2}end — {2}paused {2}ok {2}short \d+(\.\d)?s/
    )
    // No tile has said where it sits on the wall yet.
    expect(a).match(/ {2}map none$/)
    expect(b).not.match(/short/)
    expect(clock).match(
      / {2}held {2}ahead ≤ \d+s {2}heard A {2}gate 1 short \d+(\.\d)?s$/
    )

    fill(tiles.A, [120, 126])
    await ticks(2)
    expect(mc().readout[2]).match(/ {2}playing {2}ahead ≤ \d+s {2}heard A$/)
    expect(tiles.A.paused).equals(false)
  })

  it('adds each tile’s trace after the tiles and the clock, only for a tile that keeps one (U4)', async function () {
    this.timeout(5000)
    setTracing(true)
    try {
      const { mc, tiles } = await grid({}, { debug: true }, tiles => {
        fill(tiles.A, [120, 123])
        fill(tiles.B, [60, 70])
      })
      await ticks(1)
      const [a, b, clock, ...traces] = mc().readout
      expect(a).match(/^A {8} buf /)
      expect(b).match(/^B {8} buf /)
      expect(clock).match(/^clock /)
      // Each tile the grid sent somewhere and held, in the tiles' order.
      expect(traces.map(line => line.split('  ')[0])).deep.equals([
        'trace A',
        'trace B'
      ])
      expect(traces[0]).match(/ [+-]\d+ seek:arrive 120\.0 r4 /)
      expect(traces[0]).match(/ pause\(\):arrive 120\.0 r4/)
      // The gate's release and the play it makes are in the trace too.
      fill(tiles.A, [120, 126])
      await ticks(2)
      expect(tiles.A.paused).equals(false)
      const [traceA] = mc().readout.slice(3)
      expect(traceA).match(/ release \S+ r4 .* play\(\):open /)
    } finally {
      setTracing(undefined)
    }
  })

  it('leaves a tile landing its seek playing at the arrival and the hold, takes no clock from it, and holds it once landed (U7)', async function () {
    this.timeout(8000)
    let landing: FakeTile | undefined
    const { mc, tiles } = await grid({}, { debug: true }, tiles => {
      fill(tiles.A, [120, 123])
      fill(tiles.B, [60, 70])
      // Safari's player lands its first seek playing, muted (`attachHls`):
      // still seeking, with too little to play on.
      landing = tiles.A
      tiles.A.paused = false
      tiles.A.seeking = true
      tiles.A.readyState = 2
      startLanding(tiles.A)
    })
    try {
      expect(tiles.A.paused, 'the arrival leaves it landing').equals(false)
      expect(tiles.A.pauses).equals(0)
      expect(tiles.B.paused).equals(true)
      // Played a little past where it was sent while it lands.
      tiles.A.currentTime = 121
      await ticks(1)
      expect(mc().waiting).equals(true)
      expect(tiles.A.pauses, 'nor does the hold pause it').equals(0)
      expect(mc().wallNow(), 'no clock from a landing tile').equals(
        T0 + 120_000
      )
      expect(mc().readout[0]).match(
        / {2}seeking {2}paused {2}ok {2}landing {2}/
      )
      // Its landing over before it landed (a reset), a tile still playing is
      // held like any other.
      endLanding(tiles.A)
      await ticks(1)
      expect(tiles.A.paused).equals(true)
      expect(mc().readout[0]).not.match(/landing/)
      // And the gate lets it go once it holds enough, as before.
      tiles.A.seeking = false
      tiles.A.readyState = 4
      fill(tiles.A, [120, 126])
      await ticks(2)
      expect(mc().waiting).equals(false)
      expect(tiles.A.paused).equals(false)
    } finally {
      if (landing != null) endLanding(landing)
    }
  })

  it('leaves a landing tile playing when play is pressed while the grid still holds it (U7)', async function () {
    this.timeout(8000)
    const { mc, tiles } = await grid({}, {}, tiles => {
      fill(tiles.A, [120, 123])
      fill(tiles.B, [60, 70])
    })
    await ticks(1)
    expect(mc().waiting, 'held, filling').equals(true)
    // Paused by the viewer, then scrubbed: Safari lands the seek playing.
    await act(async () => {
      mc().toggle()
    })
    tiles.A.paused = false
    tiles.A.seeking = true
    tiles.A.readyState = 2
    startLanding(tiles.A)
    const pauses = tiles.A.pauses
    try {
      await act(async () => {
        mc().toggle()
      })
      expect(mc().waiting, 'still held').equals(true)
      expect(tiles.A.pauses, 'left to land').equals(pauses)
      expect(tiles.A.paused).equals(false)
      expect(tiles.B.paused).equals(true)
    } finally {
      endLanding(tiles.A)
    }
  })

  it('asks a tile’s player before every play, and leaves one that may not play yet to its landing (the one guard)', async function () {
    let may = true
    let asked = 0
    const { mc, tiles } = await grid()
    const drop = setLander(tiles.A, {
      mayPlay: () => {
        asked += 1
        return may
      },
      holdSeek: () => false
    })
    try {
      await act(async () => {
        mc().toggle()
      })
      expect(tiles.A.paused).equals(true)
      // Reset by a reload, before its metadata: its player says not yet.
      may = false
      await act(async () => {
        mc().toggle()
      })
      expect(asked, 'the grid asked').greaterThan(0)
      expect(tiles.A.paused, 'its play waits for its landing').equals(true)
      expect(tiles.B.paused, 'a tile without a landing plays').equals(false)
      may = true
      await act(async () => {
        mc().toggle()
      })
      await act(async () => {
        mc().toggle()
      })
      expect(tiles.A.paused).equals(false)
    } finally {
      drop()
    }
  })

  it('hands a tile it holds while it still seeks, playing, to its landing instead of pausing it mid-seek (the 5.25 s near-end stand)', async function () {
    this.timeout(8000)
    const { mc, tiles } = await grid({}, {}, tiles => {
      fill(tiles.A, [120, 123])
      fill(tiles.B, [60, 70])
    })
    await ticks(1)
    expect(mc().waiting, 'held, filling').equals(true)
    await act(async () => {
      mc().toggle()
    })
    // Sent while the grid ran it: still seeking, playing, not landing.
    tiles.A.paused = false
    tiles.A.seeking = true
    tiles.A.readyState = 2
    let took = 0
    const drop = setLander(tiles.A, {
      mayPlay: () => true,
      holdSeek: () => {
        took += 1
        startLanding(tiles.A)
        return true
      }
    })
    const pauses = tiles.A.pauses
    try {
      // Play pressed while the grid still holds it: held, as at the gate.
      await act(async () => {
        mc().toggle()
      })
      expect(took, 'handed to its landing').equals(1)
      expect(tiles.A.pauses, 'never paused mid-seek').equals(pauses)
      expect(tiles.A.paused).equals(false)
      expect(tiles.B.paused, 'a tile not seeking is paused').equals(true)
    } finally {
      endLanding(tiles.A)
      drop()
    }
  })

  it('pauses a landing tile at once for the viewer’s pause (U7)', async function () {
    const { mc, tiles } = await grid()
    expect(tiles.A.paused).equals(false)
    startLanding(tiles.A)
    try {
      await act(async () => {
        mc().toggle()
      })
      expect(tiles.A.paused).equals(true)
      expect(tiles.B.paused).equals(true)
    } finally {
      endLanding(tiles.A)
    }
  })

  it('gives a landing heard tile its sound inside the play tap, and leaves the others silent (U7)', async function () {
    const { mc, tiles } = await grid()
    expect(mc().heardId).equals('A')
    await act(async () => {
      mc().toggle()
    })
    // Scrubbed while paused: Safari lands both seeks playing, muted.
    for (const tile of [tiles.A, tiles.B]) {
      tile.paused = false
      tile.muted = true
      startLanding(tile)
    }
    try {
      await act(async () => {
        mc().toggle()
      })
      expect(tiles.A.muted, 'the heard tile, inside the tap').equals(false)
      expect(tiles.B.muted, 'nobody hears B').equals(true)
    } finally {
      endLanding(tiles.A)
      endLanding(tiles.B)
    }
  })

  it('leaves a heard tile landing a seek muted at a crawl’s end, for the landing to give back (U7)', async function () {
    const { mc, tiles } = await grid()
    await act(async () => {
      mc().pressStart(1, WIDTH * 0.9, HEIGHT * 0.5, 0)
    })
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 600))
    })
    expect(mc().slow).equals(SLOW_RATE)
    expect(tiles.A.muted).equals(true)
    startLanding(tiles.A)
    try {
      await act(async () => {
        mc().pressEnd(1, WIDTH * 0.9, HEIGHT * 0.5)
      })
      expect(mc().slow).equals(0)
      expect(
        tiles.A.muted,
        'unmuted outside a tap, an iPhone pauses it'
      ).equals(true)
    } finally {
      endLanding(tiles.A)
    }
  })

  it('draws no trace for a tile that keeps none, as a phone app’s, and the rest as before (U4)', async function () {
    this.timeout(5000)
    setTracing(false)
    try {
      const { mc } = await grid({}, { debug: true }, tiles => {
        fill(tiles.A, [120, 123])
        fill(tiles.B, [60, 70])
      })
      await ticks(1)
      const lines = mc().readout
      expect(lines.length).equals(3)
      expect(lines.some(line => line.startsWith('trace '))).equals(false)
      expect(lines[2]).match(/^clock /)
    } finally {
      setTracing(undefined)
    }
  })

  it('a tile’s readout line carries its seekable end, network state and seeking', async function () {
    this.timeout(5000)
    const { mc } = await grid({}, { debug: true }, tiles => {
      fill(tiles.A, [120, 123])
      fill(tiles.B, [60, 70])
      tiles.A.seekable = { length: 1, end: () => 760 }
      tiles.A.networkState = 2
      tiles.A.seeking = true
    })
    await ticks(1)
    const [a, b] = mc().readout
    expect(a).match(
      / {2}to 120\.0 {2}end 760\.0 {2}net 2 {2}seeking {2}paused /
    )
    // A phone's tile says no network state, and one not seeking says nothing of it.
    expect(b).match(/ {2}end — {2}paused /)
    expect(b).not.match(/net |seeking/)
  })

  it('keeps looking once a second while the grid re-renders faster than that, as it does after a scrub', async function () {
    this.timeout(8000)
    const { mc, tiles, rerender } = await grid({}, { debug: true }, tiles => {
      fill(tiles.A, [120, 130])
      fill(tiles.B, [60, 70])
    })
    await ticks(1)
    expect(tiles.A.paused).equals(false)
    /** What the readout last said A holds: it is only rewritten by a look. */
    const shown = (): number =>
      Number(/ buf (-?[0-9.]+)s/.exec(mc().readout[0] ?? '')?.[1])
    // Three seconds of renders a third of a second apart, each changing
    // something the look reads (which angle is heard), while A's buffer
    // grows a second at a time.
    for (let step = 1; step <= 10; step++) {
      await act(async () => {
        await new Promise(resolve => setTimeout(resolve, 300))
      })
      fill(tiles.A, [120, 130 + step])
      await rerender({ audioId: step % 2 === 0 ? 'A' : 'B' })
    }
    // Looked at within the last second or so: at least 17 of the 20 s.
    expect(shown()).least(16)
  })

  it('plays a lone angle its player calls ready, though the gate measures it short at the clock for ever (the iPhone freeze)', async function () {
    this.timeout(8000)
    // Safari's state when it froze: paused at 306 s, six seconds loaded and
    // no more, ready to play by its own word; the clock 3.5 s ahead of it.
    const { mc, tiles } = await grid(
      { videos: [video('A', 0)], order: ['A'], atMs: T0 + 309_500 },
      { debug: true },
      tiles => {
        fill(tiles.A, [306, 312])
        tiles.A.currentTime = 306
      }
    )
    // Alone, it waits only for its player's word — not two seconds, not
    // five seconds of buffer at the clock.
    await ticks(1)
    expect(tiles.A.paused).equals(false)
    expect(mc().waiting).equals(false)
  })

  it('holds a grid of several angles for two seconds before trusting a player that stands ready', async function () {
    this.timeout(8000)
    const { mc, tiles } = await grid(
      {
        videos: [video('A', 0), video('B', 0)],
        order: ['A', 'B'],
        atMs: T0 + 309_500
      },
      {},
      tiles => {
        for (const tile of [tiles.A, tiles.B]) {
          fill(tile, [306, 312])
          tile.currentTime = 306
        }
      }
    )
    await ticks(1)
    expect(mc().waiting).equals(true)
    expect(tiles.A.paused).equals(true)
    await ticks(3)
    expect(tiles.A.paused).equals(false)
    expect(tiles.B.paused).equals(false)
  })

  describe("after a seek, a tile taken at its player's word (#242)", function () {
    const PLAYLIST = 'https://media.example.test/a/index.m3u8'
    const SOURCE = 'blob:https://media.example.test/1f2e'

    /** Every tile plays. */
    const playing = (tiles: Record<string, FakeTile>): boolean =>
      Object.values(tiles).every(tile => !tile.paused)

    /**
     * Tiles that hold `aheadSec` past 300 s, where the scrub sends them, and
     * nothing where the grid opens.
     */
    async function seeked(
      ids: string[],
      src: string,
      aheadSec: number,
      /** Done to each tile once it is placed, before the scrub. */
      prepare: (tile: FakeTile, id: string) => void = () => undefined
    ): Promise<{ mc: () => MultiCam; tiles: Record<string, FakeTile> }> {
      const placed = (tile: FakeTile, id: string): FakeTile => {
        tile.src = src
        fill(tile, [300, 300 + aheadSec])
        prepare(tile, id)
        return tile
      }
      const { mc, tiles } = await grid(
        { videos: ids.map(id => video(id, 0)), order: ids },
        {},
        tiles => {
          for (const [id, tile] of Object.entries(tiles)) placed(tile, id)
        }
      )
      // `grid` hands over A and B; the rest of the angles get theirs here.
      const mine: Record<string, FakeTile> = {}
      for (const id of ids) mine[id] = tiles[id] ?? placed(new FakeTile(), id)
      await act(async () => {
        for (const id of ids) {
          if (tiles[id] != null) continue
          mc().takeElement(id)(mine[id])
          mc().attached(id, mine[id], mc().attaching(id))
        }
      })
      await act(async () => {
        mc().scrub(T0 + 300_000)
      })
      return { mc, tiles: mine }
    }

    /** Lets the grid run, a quarter second at a time, until every tile plays. */
    async function released(
      mc: () => MultiCam,
      tiles: Record<string, FakeTile>,
      ms: number
    ): Promise<void> {
      for (const end = Date.now() + ms; Date.now() < end;) {
        if (playing(tiles) && !mc().waiting) return
        await act(async () => {
          await new Promise(resolve => setTimeout(resolve, 250))
        })
      }
    }

    it("plays four tiles Safari's own HLS plays at once, with half a second in hand", async function () {
      this.timeout(8000)
      const { mc, tiles } = await seeked(['A', 'B', 'C', 'D'], PLAYLIST, 0.5)
      const started = Date.now()
      // The watchdog lets them go: no wait of two seconds.
      await released(mc, tiles, HOLD_LIMIT_MS - 200)
      expect(playing(tiles), 'every tile plays').equals(true)
      expect(mc().waiting).equals(false)
      expect(Date.now() - started).lessThan(HOLD_LIMIT_MS)
    })

    it('keeps four hls.js tiles with half a second in hand waiting', async function () {
      this.timeout(8000)
      const { mc, tiles } = await seeked(['A', 'B', 'C', 'D'], SOURCE, 0.5)
      await act(async () => {
        await new Promise(resolve => setTimeout(resolve, 1500))
      })
      expect(mc().waiting).equals(true)
      expect(tiles.A.paused).equals(true)
    })

    it('plays a lone hls.js tile with half a second in hand at once', async function () {
      this.timeout(8000)
      const { mc, tiles } = await seeked(['A'], SOURCE, 0.5)
      await released(mc, tiles, HOLD_LIMIT_MS - 200)
      expect(tiles.A.paused).equals(false)
      expect(mc().waiting).equals(false)
    })

    for (const ids of [['A'], ['A', 'B', 'C', 'D']]) {
      it(`never holds ${ids.length === 1 ? 'a lone tile' : 'four tiles'} again for being let go under half a second in hand`, async function () {
        this.timeout(10000)
        const { mc, tiles } = await seeked(ids, PLAYLIST, 0.4)
        await released(mc, tiles, HOLD_LIMIT_MS - 200)
        expect(playing(tiles), 'let go').equals(true)
        const pauses = Object.values(tiles).map(tile => tile.pauses)
        // Two watchdog passes, and the dry check eight times over.
        await ticks(2)
        expect(Object.values(tiles).map(tile => tile.pauses)).deep.equals(
          pauses
        )
        expect(playing(tiles)).equals(true)
        expect(mc().waiting).equals(false)
      })
    }

    it('still holds a lone tile whose player stalls, well short of its end', async function () {
      this.timeout(10000)
      const { mc, tiles } = await seeked(['A'], PLAYLIST, 0.4)
      await released(mc, tiles, HOLD_LIMIT_MS - 200)
      expect(tiles.A.paused).equals(false)
      // Past our own seek's grace, its player says it cannot play on.
      await act(async () => {
        await new Promise(resolve => setTimeout(resolve, SEEK_GRACE_MS + 100))
      })
      tiles.A.readyState = 2
      await until(() => mc().waiting, 2000)
      expect(mc().waiting).equals(true)
      expect(tiles.A.paused).equals(true)
    })

    it('forgives a lone tile its player landing just after our own seek, and no longer', async function () {
      this.timeout(10000)
      const { mc, tiles } = await seeked(['A'], PLAYLIST, 0.4)
      // The scrub moved it: our own seek, and the grace runs from here.
      const movedAt = Date.now()
      await until(() => !tiles.A.paused && !mc().waiting, HOLD_LIMIT_MS)
      expect(tiles.A.paused, 'let go').equals(false)
      // Its player is still landing, as Safari's is for a moment after every
      // seek: not running dry while the grace lasts.
      tiles.A.readyState = 2
      await act(async () => {
        await new Promise(resolve => setTimeout(resolve, DRY_CHECK_MS + 50))
      })
      expect(Date.now() - movedAt).lessThan(SEEK_GRACE_MS)
      expect(tiles.A.paused).equals(false)
      expect(mc().waiting).equals(false)
      // Still landing once the grace is over: held.
      await until(() => mc().waiting, SEEK_GRACE_MS + 1000)
      expect(mc().waiting).equals(true)
      expect(tiles.A.paused).equals(true)
    })

    it('keeps a lone tile waiting while its seek has not landed, then plays it', async function () {
      this.timeout(10000)
      // Its player says it can play, with 0.4 s in hand: about the place the
      // seek is leaving.
      const { mc, tiles } = await seeked(['A'], PLAYLIST, 0.4, tile => {
        tile.seeking = true
      })
      await ticks(1)
      expect(tiles.A.paused).equals(true)
      expect(mc().waiting).equals(true)
      tiles.A.seeking = false
      await released(mc, tiles, HOLD_LIMIT_MS)
      expect(tiles.A.paused).equals(false)
      expect(mc().waiting).equals(false)
    })

    it("plays a tile Safari's own HLS plays that the gate sent across a start hole, beside another", async function () {
      this.timeout(10000)
      // B has nothing until three seconds past the moment: sent across to
      // 303 s, where it holds half a second and says it can play.
      const { mc, tiles } = await seeked(
        ['A', 'B'],
        PLAYLIST,
        0.5,
        (tile, id) => {
          if (id === 'B') fill(tile, [303, 303.5])
        }
      )
      await until(() => tiles.B.currentTime === 303, 3000)
      expect(tiles.B.currentTime, 'sent across').equals(303)
      await released(mc, tiles, HOLD_LIMIT_MS)
      expect(playing(tiles), 'every tile plays').equals(true)
      expect(mc().waiting).equals(false)
      expect(tiles.B.currentTime).equals(303)
    })

    it('lets a held tile it has just moved go only on a later look, not the one that moved it', async function () {
      this.timeout(10000)
      // Nothing in hand where the scrub sent it: held.
      const { mc, tiles } = await seeked(['A'], PLAYLIST, 0.4, tile => {
        fill(tile)
      })
      await ticks(1)
      expect(tiles.A.paused).equals(true)
      // Its player wanders off to where it holds nothing of the moment. Sent
      // back, it holds 0.4 s there at once, and says it can play.
      const tile = tiles.A
      let at = 100
      let moves = 0
      let pausedAfterMove: boolean | undefined
      Object.defineProperty(tile, 'currentTime', {
        configurable: true,
        get: () => at,
        set: (sec: number) => {
          at = sec
          if (Math.abs(sec - 300) > 0.01) return
          moves += 1
          fill(tile, [300, 300.4])
          // Once the look that moved it is over.
          setTimeout(() => {
            pausedAfterMove ??= tile.paused
          }, 0)
        }
      })
      await until(() => moves > 0, 3000)
      expect(moves, 'sent back').equals(1)
      await until(() => pausedAfterMove != null, 1000)
      expect(pausedAfterMove, 'held on the look that moved it').equals(true)
      await released(mc, tiles, 3000)
      expect(tile.paused).equals(false)
      expect(mc().waiting).equals(false)
      expect(moves).equals(1)
    })
  })

  it('sends a lone recording across a start hole wider than its player jumps, and plays it', async function () {
    this.timeout(5000)
    // Three seconds of nothing where it is to start, then the footage.
    const { mc, tiles } = await grid(
      { videos: [video('A', 0)], order: ['A'], atMs: T0 + 300_000 },
      {},
      tiles => {
        fill(tiles.A, [303, 340])
      }
    )
    await ticks(2)
    // Sent to 300 s, the moment, and from there to the footage at 303 s.
    expect(tiles.A.currentTime).equals(303)
    expect(tiles.A.paused).equals(false)
    expect(mc().waiting).equals(false)
  })

  it('stops every tile the moment one is about to run dry, and starts them once it has filled', async function () {
    this.timeout(5000)
    const { mc, tiles } = await grid({}, {}, tiles => {
      fill(tiles.A, [120, 180])
      fill(tiles.B, [60, 120])
    })
    expect(tiles.A.paused).equals(false)

    fill(tiles.B, [60, 60.3])
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 400))
    })
    expect(tiles.A.paused).equals(true)
    expect(tiles.B.paused).equals(true)
    expect(mc().waiting).equals(true)

    // Back to a second: still not enough to go again.
    fill(tiles.B, [60, 61])
    await ticks(1)
    expect(tiles.A.paused).equals(true)

    fill(tiles.B, [60, 66])
    await ticks(1)
    expect(tiles.A.paused).equals(false)
    expect(tiles.B.paused).equals(false)
    expect(mc().waiting).equals(false)
  })

  it('stops the clock where the tiles stopped, and starts again from there', async function () {
    this.timeout(5000)
    const { mc, tiles } = await grid({}, {}, tiles => {
      fill(tiles.A, [120, 180])
      fill(tiles.B, [60, 120])
    })
    // They play on past the clock's last reading before B runs short.
    tiles.A.currentTime = 120.8
    tiles.B.currentTime = 60.8
    fill(tiles.B, [60, 61])
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 400))
    })
    expect(tiles.A.paused).equals(true)
    expect(mc().atWallMs).equals(T0 + 120_800)

    fill(tiles.B, [60, 70])
    await ticks(1)
    expect(tiles.A.paused).equals(false)
    expect(tiles.A.currentTime).equals(120.8)
    expect(tiles.B.currentTime).equals(60.8)
  })

  it('leaves a tile still landing its seek, after another angle let the grid go, to land rather than joining it again', async function () {
    this.timeout(8000)
    const { mc, tiles } = await grid()
    expect(tiles.A.paused).equals(false)
    await ticks(1)
    // A carries the game; B's player still lands the scrub's seek, playing,
    // muted, where the game is.
    tiles.A.currentTime = 121
    tiles.B.currentTime = 61
    tiles.B.seeking = true
    tiles.B.readyState = 4
    startLanding(tiles.B)
    try {
      await ticks(1)
      expect(tiles.B.currentTime, 'its seek is not replaced').equals(61)
      expect(tiles.B.paused).equals(false)
      expect(
        mc().intents.current.get('B'),
        'wanted: its landing leaves it playing'
      ).equals(true)
    } finally {
      endLanding(tiles.B)
    }
  })

  it('forgives a phone tile buffering while it joins, and no longer', async function () {
    this.timeout(9000)
    // Phone tiles: no `buffered`, only whether the player is ready.
    const { mc, tiles } = await grid()
    expect(tiles.A.paused).equals(false)
    // Past the first look, which finds both still landing from being placed.
    await ticks(1)
    // B is too far out to close by speed: it is sent just ahead to wait, and
    // its player buffers there.
    tiles.A.currentTime = 121
    tiles.B.currentTime = 58
    await ticks(1)
    expect(tiles.B.currentTime).equals(61 + JOIN_LEAD_SEC)
    tiles.B.readyState = 2
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 400))
    })
    expect(tiles.A.paused).equals(false)
    expect(mc().waiting).equals(false)

    // Still buffering once it has started and had its moment: running dry.
    await act(async () => {
      await new Promise(resolve =>
        setTimeout(resolve, JOIN_LEAD_SEC * 2000 + 300)
      )
    })
    expect(tiles.A.paused).equals(true)
  })

  it('forgives a lone phone tile buffering while it joins', async function () {
    this.timeout(9000)
    // Phone tiles: no `buffered`, only whether the player is ready. B has
    // ended at two minutes; A starts a second later, so nothing covers the
    // moment and the clock runs on its own until it reaches A.
    const { mc, tiles } = await grid(
      {
        videos: [video('A', 121), { ...video('B', 0), durationSec: 120 }],
        audioId: 'B'
      },
      {},
      tiles => {
        tiles.B.duration = 120
        tiles.B.currentTime = 120
        tiles.B.ended = true
      }
    )
    // A is the one tile the grid waits for, taken at its player's word. The
    // clock reaches it, finds it paused, and sends it just ahead to join.
    await until(() => tiles.A.currentTime > JOIN_LEAD_SEC / 2, 4000)
    expect(tiles.A.paused).equals(true)
    expect(tiles.A.currentTime, 'joining ahead').greaterThan(0)
    // Its player buffers there, as a phone's does after every seek.
    tiles.A.readyState = 2
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 400))
    })
    // Within its lead, the grid is not held for it.
    expect(mc().waiting).equals(false)
  })

  it('brings a tile a little out back by speed, and starts one far out on the moment', async function () {
    this.timeout(8000)
    const { tiles } = await grid()
    await ticks(1)
    // Half a second behind: it runs faster, and is not moved.
    tiles.A.currentTime = 121
    tiles.B.currentTime = 60.5
    await ticks(1)
    expect(tiles.B.currentTime).equals(60.5)
    expect(tiles.B.playbackRate).closeTo(1.1, 1e-9)
    // The heard tile is the clock, and is never sped up.
    expect(tiles.A.playbackRate).equals(1)

    // Back on the moment: normal speed again.
    tiles.A.currentTime = 122
    tiles.B.currentTime = 62
    await ticks(1)
    expect(tiles.B.playbackRate).equals(1)

    // Three seconds out is too far to close by speed: it is sent just ahead,
    // held on that picture, and started when the game reaches it.
    tiles.A.currentTime = 123
    tiles.B.currentTime = 60
    await ticks(1)
    expect(tiles.B.currentTime).equals(63 + JOIN_LEAD_SEC)
    expect(tiles.B.paused).equals(true)
    expect(tiles.B.playbackRate).equals(1)
    // Not before the game reaches its picture…
    tiles.A.currentTime = 124
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 100))
    })
    expect(tiles.B.paused).equals(true)
    // …and on it once it does.
    tiles.A.currentTime = 123 + JOIN_LEAD_SEC
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 100))
    })
    expect(tiles.B.paused).equals(false)
    expect(tiles.B.currentTime).equals(63 + JOIN_LEAD_SEC)
  })

  it('sends a joining tile further ahead when the game passes it before it is ready', async function () {
    this.timeout(8000)
    const { tiles } = await grid()
    await ticks(1)
    tiles.A.currentTime = 121
    tiles.B.currentTime = 58
    await ticks(1)
    expect(tiles.B.currentTime).equals(61 + JOIN_LEAD_SEC)
    // Its player is still landing when the game gets there, and after.
    tiles.B.readyState = 2
    tiles.A.currentTime = 121 + JOIN_LEAD_SEC + 0.5
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 100))
    })
    expect(tiles.B.paused).equals(true)
    expect(tiles.B.currentTime).equals(
      61 + JOIN_LEAD_SEC + 0.5 + 2 * JOIN_LEAD_SEC
    )
  })

  it("holds the grid for a tile Safari's own HLS plays that is not ready while it joins", async function () {
    this.timeout(8000)
    // B is played by Safari's own HLS: taken at its player's word, with no
    // grace for a join, which each join again pushes further ahead.
    const { mc, tiles } = await grid({}, {}, tiles => {
      tiles.B.src = 'https://media.example.test/b/index.m3u8'
    })
    await ticks(1)
    expect(tiles.A.paused).equals(false)
    tiles.A.currentTime = 121
    tiles.B.currentTime = 58
    await ticks(1)
    expect(tiles.B.currentTime).equals(61 + JOIN_LEAD_SEC)
    // Safari's player says what it holds: nothing yet where it joins.
    fill(tiles.B)
    tiles.B.readyState = 2
    await until(() => tiles.A.paused, 1000)
    expect(tiles.A.paused).equals(true)
    expect(mc().waiting).equals(true)
  })

  it("puts a tile Safari's own HLS plays back on the moment when the hold stopped its join", async function () {
    this.timeout(10000)
    const { mc, tiles } = await grid({}, {}, tiles => {
      tiles.B.src = 'https://media.example.test/b/index.m3u8'
    })
    await ticks(1)
    tiles.A.currentTime = 121
    tiles.B.currentTime = 58
    await ticks(1)
    expect(tiles.B.currentTime).equals(61 + JOIN_LEAD_SEC)
    // Safari's player says what it holds: nothing yet where it joins.
    fill(tiles.B)
    tiles.B.readyState = 2
    await until(() => tiles.A.paused, 1000)
    expect(mc().waiting).equals(true)
    // Its seek lands where the join sent it, ahead of the moment the grid
    // stopped on (61 s), with something in hand, and the moment held too.
    fill(tiles.B, [58, 63])
    tiles.B.readyState = 4
    await until(() => !tiles.A.paused && !tiles.B.paused, 4000)
    expect(tiles.B.paused).equals(false)
    expect(mc().waiting).equals(false)
    expect(Math.abs(tiles.B.currentTime - 61), 'on the moment').lessThanOrEqual(
      NUDGE_MAX_SEC
    )
  })

  it("plays a tile Safari's own HLS plays that the gate moved for the moment and that landed 2 s past it", async function () {
    this.timeout(10000)
    const { mc, tiles } = await grid({}, {}, tiles => {
      tiles.B.src = 'https://media.example.test/b/index.m3u8'
    })
    await ticks(1)
    tiles.A.currentTime = 121
    tiles.B.currentTime = 58
    await ticks(1)
    expect(tiles.B.currentTime).equals(61 + JOIN_LEAD_SEC)
    // Safari's player says what it holds: nothing yet where it joins.
    fill(tiles.B)
    tiles.B.readyState = 2
    await until(() => tiles.A.paused, 1000)
    expect(mc().waiting).equals(true)
    // The gate sends it back to the moment (61 s), and Safari lands a live
    // seek up to a segment off: 2 s past it, where it holds half a second.
    const tile = tiles.B
    let at = tile.currentTime
    let landed = false
    Object.defineProperty(tile, 'currentTime', {
      configurable: true,
      get: () => at,
      set: (sec: number) => {
        at = !landed && Math.abs(sec - 61) < 0.01 ? 63 : sec
        landed ||= at === 63
      }
    })
    fill(tile, [62.5, 63.5])
    tile.readyState = 4
    await until(() => landed, 3000)
    expect(landed, 'moved, and landed off').equals(true)
    // Not left out at `LEAVE_OUT_MS`: on its place, wherever it landed.
    await until(() => !tiles.A.paused && !tile.paused, HOLD_LIMIT_MS + 1000)
    expect(tile.paused).equals(false)
    expect(tiles.A.paused).equals(false)
    expect(mc().waiting).equals(false)
  })

  it("puts a tile Safari's own HLS plays back on the moment when a hold on the moment the gate moved it for stopped its join", async function () {
    this.timeout(25000)
    const { mc, tiles } = await grid({}, {}, tiles => {
      tiles.B.src = 'https://media.example.test/b/index.m3u8'
    })
    await ticks(1)
    tiles.A.currentTime = 121
    tiles.B.currentTime = 58
    await ticks(1)
    expect(tiles.B.currentTime).equals(61 + JOIN_LEAD_SEC)
    tiles.B.readyState = 2
    fill(tiles.B, [58, 59])
    await until(() => tiles.A.paused, 1000)
    // The gate moves B to the moment, 61 s, where it is not ready: left out.
    await until(() => tiles.B.currentTime === 61, 3000)
    expect(tiles.B.currentTime).equals(61)
    await until(() => !tiles.A.paused, LEAVE_OUT_MS + 2000)
    expect(tiles.A.paused, 'B left out').equals(false)
    // B fills and joins; A stands still, so the game stays on 61 s.
    fill(tiles.B, [58, 70])
    tiles.B.readyState = 4
    await until(() => tiles.B.currentTime === 61 + JOIN_LEAD_SEC, 3000)
    expect(tiles.B.currentTime, 'joining').equals(61 + JOIN_LEAD_SEC)
    // A runs dry: the grid holds on 61 s again, the place the gate moved B for.
    tiles.A.readyState = 2
    await until(() => tiles.A.paused, 1000)
    tiles.A.readyState = 4
    await until(() => !tiles.A.paused && !tiles.B.paused, 4000)
    expect(mc().waiting).equals(false)
    expect(Math.abs(tiles.B.currentTime - 61), 'on the moment').lessThanOrEqual(
      NUDGE_MAX_SEC
    )
  })

  it('puts a joining tile back on the moment when the hold stopped its join', async function () {
    this.timeout(8000)
    // Phone tiles: no `buffered`, only whether the player is ready.
    const { mc, tiles } = await grid()
    await ticks(1)
    tiles.A.currentTime = 121
    tiles.B.currentTime = 58
    await ticks(1)
    expect(tiles.B.currentTime).equals(61 + JOIN_LEAD_SEC)
    // A runs dry while B joins: the grid stops on the moment, 61 s for B.
    tiles.A.readyState = 2
    await until(() => tiles.A.paused, 1000)
    expect(mc().waiting).equals(true)
    // Both ready again at once: the grid opens with B on the moment, not
    // where its stopped join had sent it.
    tiles.A.readyState = 4
    await until(() => !tiles.A.paused && !tiles.B.paused, 3000)
    expect(mc().waiting).equals(false)
    expect(Math.abs(tiles.B.currentTime - 61), 'on the moment').lessThanOrEqual(
      NUDGE_MAX_SEC
    )
  })

  it('puts a joining tile back on the moment when the hold stopped its join past its lead', async function () {
    this.timeout(8000)
    // Phone tiles. A stands still, so the game is slow to reach B's picture
    // and the join waits on past its lead.
    const { mc, tiles } = await grid()
    await ticks(1)
    tiles.A.currentTime = 121
    tiles.B.currentTime = 58
    await until(() => tiles.B.currentTime === 61 + JOIN_LEAD_SEC, 2000)
    expect(tiles.B.currentTime).equals(61 + JOIN_LEAD_SEC)
    await act(async () => {
      await new Promise(resolve =>
        setTimeout(resolve, JOIN_LEAD_SEC * 1000 + 100)
      )
    })
    // A runs dry once B's lead has run out, its join still waiting.
    tiles.A.readyState = 2
    await until(() => tiles.A.paused, 1000)
    expect(mc().waiting).equals(true)
    tiles.A.readyState = 4
    await until(() => !tiles.A.paused && !tiles.B.paused, 3000)
    expect(mc().waiting).equals(false)
    expect(Math.abs(tiles.B.currentTime - 61), 'on the moment').lessThanOrEqual(
      NUDGE_MAX_SEC
    )
  })

  it("plays a tile Safari's own HLS plays with no place on the clock, beside another", async function () {
    this.timeout(8000)
    // B has no start and no mapping: the gate cannot say where the moment
    // is for it, so it is never moved, and stands on its place.
    const { mc, tiles } = await grid(
      { videos: [video('A', 0), { ...video('B', 60), startAt: null }] },
      {},
      tiles => {
        tiles.A.src = 'https://media.example.test/a/index.m3u8'
        tiles.B.src = 'https://media.example.test/b/index.m3u8'
        fill(tiles.A, [100, 200])
        fill(tiles.B, [0, 0.5])
      }
    )
    await until(() => !tiles.A.paused && !tiles.B.paused, HOLD_LIMIT_MS)
    expect(tiles.A.paused).equals(false)
    expect(tiles.B.paused).equals(false)
    expect(mc().waiting).equals(false)
  })

  it('plays the heard tile without sound when the browser refuses it, and gives it back on a tap', async function () {
    // iOS Safari: a video with sound plays only when a touch starts it.
    const strict = (tile: FakeTile): void => {
      tile.play = async function (this: FakeTile) {
        if (!this.muted) {
          const refused = new Error('needs a gesture')
          refused.name = 'NotAllowedError'
          throw refused
        }
        this.paused = false
      }
    }
    const { mc, tiles } = await grid({}, {}, tiles => {
      strict(tiles.A)
      tiles.B.muted = true
    })
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 50))
    })
    expect(tiles.A.paused).equals(false)
    expect(tiles.A.muted).equals(true)
    expect(mc().soundBlocked).equals(true)

    await act(async () => {
      mc().pressStart(1, 10, 10, null)
      mc().pressEnd(1, 10, 10)
    })
    expect(tiles.A.muted).equals(false)
    expect(mc().soundBlocked).equals(false)
  })

  it('plays a step within what the tiles hold straight on, and holds one beyond it', async function () {
    const { tiles, mc } = await grid({}, {}, tiles => {
      fill(tiles.A, [120, 180])
      fill(tiles.B, [60, 120])
    })
    await act(async () => {
      mc().goTo(T0 + 130_000)
    })
    expect(tiles.A.currentTime).equals(130)
    expect(tiles.A.paused).equals(false)
    expect(tiles.B.paused).equals(false)

    await act(async () => {
      mc().goTo(T0 + 400_000)
    })
    expect(tiles.A.currentTime).equals(400)
    expect(tiles.A.paused).equals(true)
    expect(tiles.B.paused).equals(true)
  })

  it('leaves a tile that arrives while the others play out until it has filled', async function () {
    this.timeout(7000)
    const { mc, tiles } = await grid({}, {}, tiles => {
      fill(tiles.A, [120, 180])
      fill(tiles.B, [60, 120])
    })
    // B's player is handed a new source: it starts with nothing.
    const fresh = new FakeTile()
    fill(fresh)
    await act(async () => {
      mc().takeElement('B')(fresh)
      mc().attached('B', fresh, mc().attaching('B'))
    })
    expect(fresh.paused).equals(true)
    expect(tiles.A.paused).equals(false)
    expect(mc().tileWaiting('B')).equals(true)

    // The master plays on, as a real one does.
    tiles.A.currentTime = 121
    await ticks(1)
    expect(tiles.A.paused).equals(false)
    expect(fresh.paused).equals(true)

    tiles.A.currentTime = 122
    fill(fresh, [60, 70])
    await ticks(1)
    // It joins just ahead of the moment, and starts when the game gets there.
    expect(mc().tileWaiting('B')).equals(false)
    expect(fresh.currentTime).equals(62 + JOIN_LEAD_SEC)
    expect(fresh.paused).equals(true)
    tiles.A.currentTime = 122 + JOIN_LEAD_SEC
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 100))
    })
    expect(fresh.paused).equals(false)
  })

  it('loads every tile half a minute ahead, however full the others are (U29)', async function () {
    this.timeout(5000)
    const { mc, tiles } = await grid({}, {}, tiles => {
      fill(tiles.A, [120, 128])
      fill(tiles.B, [60, 100])
    })
    // Half a minute each, whatever the others hold: nobody is held back for
    // anybody else.
    for (const id of ['A', 'B'])
      expect(mc().bufferFor(id), id).deep.equals({ aheadSec: 30 })
    fill(tiles.A, [120, 175])
    await ticks(1)
    expect(mc().bufferFor('A')).deep.equals({ aheadSec: 30 })
    expect(tiles.A.paused).equals(false)
  })

  it('does not pull the others back to a master that has stopped drawing', async function () {
    this.timeout(5000)
    const { tiles } = await grid({}, {}, tiles => {
      fill(tiles.A, [120, 180])
      fill(tiles.B, [60, 120])
    })
    await ticks(1)
    // A, the master, is frozen at 120 s while B plays on.
    tiles.B.currentTime = 62
    await ticks(1)
    expect(tiles.B.currentTime).equals(62)
  })
})

describe('useMultiCam on each tile’s own dates (U22)', function () {
  it('lines two angles up by their program date-times, not by their starts', async function () {
    // Both rows say the same start, but their playlists begin a minute
    // apart on the wall: A's first fragment was captured at T0 + 60 s.
    const { mc, tiles } = await grid({
      videos: [video('A', 0), video('B', 0)],
      order: ['A', 'B']
    })
    const dated = (wall0: number): WallMapping =>
      fromFragments(
        Array.from({ length: 150 }, (unused, index) => ({
          start: index * 4,
          duration: 4,
          programDateTime: wall0 + index * 4000
        }))
      )
    await act(async () => {
      mc().takeMapping('A')(dated(T0 + 60_000))
      mc().takeMapping('B')(dated(T0))
    })
    await act(async () => {
      mc().goTo(T0 + 180_000)
    })
    expect(tiles.A.currentTime).closeTo(120, 0.01)
    expect(tiles.B.currentTime).closeTo(180, 0.01)
    // Without dates a tile falls back to its start, as before.
    await act(async () => {
      mc().takeMapping('A')(null)
      mc().goTo(T0 + 200_000)
    })
    expect(tiles.A.currentTime).closeTo(200, 0.01)
    expect(tiles.B.currentTime).closeTo(200, 0.01)
  })

  it('falls back to the server’s wall timeline for a tile with no dates', async function () {
    const { mc, tiles } = await grid(
      { videos: [video('A', 0), video('B', 0)], order: ['A', 'B'] },
      {
        fallbackMapping: id =>
          id === 'B'
            ? fromFragments([
                { start: 0, duration: 600, programDateTime: T0 + 30_000 }
              ])
            : null
      }
    )
    await act(async () => {
      mc().goTo(T0 + 100_000)
    })
    expect(tiles.A.currentTime).closeTo(100, 0.01)
    expect(tiles.B.currentTime).closeTo(70, 0.01)
  })
})

describe('useMultiCam with a lone recording that has no start (M5, M8)', function () {
  it('plays it on its own media time, whatever dates its player hands over', async function () {
    const lone = { ...video('A', 0), startAt: null }
    const { mc, tiles } = await grid({
      videos: [lone],
      order: ['A'],
      atMs: 40_000
    })
    await act(async () => {
      mc().takeMapping('A')(
        fromFragments([
          { start: 0, duration: 600, programDateTime: T0 + 30_000 }
        ])
      )
      mc().goTo(70_000)
    })
    expect(tiles.A.currentTime).closeTo(70, 0.01)
  })
})

describe('useMultiCam with a live camera behind the game (U27)', function () {
  onSteadyClock({ holdTimeouts: true })

  /** Four-second fragments from the take's start, `seconds` of them in all. */
  const dated = (seconds: number): WallMapping =>
    fromFragments(
      Array.from({ length: seconds / 4 }, (unused, index) => ({
        start: index * 4,
        duration: 4,
        programDateTime: T0 + index * 4000
      }))
    )

  it('holds a tile whose newest footage is behind the moment, labelled, out of the gate, never sought, and puts it back once it has caught up', async function () {
    this.timeout(10_000)
    // Each tile's dates, as its playlist gives them before its pictures.
    const held: Record<string, WallMapping> = {
      A: dated(300),
      B: dated(100)
    }
    const { mc, tiles } = await grid(
      {
        videos: [liveVideo('A', 0), liveVideo('B', 0)],
        order: ['A', 'B'],
        atMs: T0 + 150_000
      },
      { fallbackMapping: id => held[id] ?? null },
      tiles => {
        for (const tile of Object.values(tiles))
          tile.duration = Number.POSITIVE_INFINITY
        fill(tiles.A, [100, 300])
        Object.assign(tiles.A, { seekable: { length: 1, end: () => 300 } })
        fill(tiles.B, [60, 100])
        Object.assign(tiles.B, { seekable: { length: 1, end: () => 100 } })
        tiles.B.currentTime = 99
      }
    )
    await ticks(2)
    expect(mc().tiles.B?.parked).equals('notYet')
    expect(tiles.B.paused).equals(true)
    expect(tiles.B.currentTime, 'never sought').equals(99)
    // The other plays on, and the grid is not held for it.
    expect(tiles.A.paused).equals(false)
    expect(mc().waiting).equals(false)

    // B's playlist grows past the moment: it is put back on it.
    fill(tiles.B, [60, 260])
    Object.assign(tiles.B, { seekable: { length: 1, end: () => 260 } })
    held.B = dated(260)
    await until(() => mc().tiles.B?.parked === null, 5000)
    expect(mc().tiles.B?.parked ?? null).equals(null)
    expect(tiles.B.currentTime).greaterThan(140)
  })
  it('puts back a phone tile whose player went quiet while it waited, once its timeline has the moment past a hole', async function () {
    this.timeout(10_000)
    // B's camera was away for 64 s after its first 100 s: its media goes on
    // from 100 s at T0 + 164 s.
    const holed = (after: number): WallMapping =>
      fromFragments([
        ...Array.from({ length: 25 }, (unused, index) => ({
          start: index * 4,
          duration: 4,
          programDateTime: T0 + index * 4000
        })),
        ...Array.from({ length: after / 4 }, (unused, index) => ({
          start: 100 + index * 4,
          duration: 4,
          programDateTime: T0 + 164_000 + index * 4000
        }))
      ])
    const held: Record<string, WallMapping> = { A: dated(400), B: holed(0) }
    const { mc, tiles } = await grid(
      {
        videos: [liveVideo('A', 0), liveVideo('B', 0)],
        order: ['A', 'B'],
        atMs: T0 + 150_000
      },
      { fallbackMapping: id => held[id] ?? null },
      tiles => {
        for (const tile of Object.values(tiles))
          tile.duration = Number.POSITIVE_INFINITY
        fill(tiles.A, [100, 400])
        Object.assign(tiles.A, { seekable: { length: 1, end: () => 400 } })
        // An iPhone's player: no seekable or buffered ranges, only the end
        // it last reported, short of the hole, and nothing more while it is
        // paused.
        Object.assign(tiles.B, { seekableEnd: 92, seekableQuiet: true })
        tiles.B.currentTime = 92
      }
    )
    await ticks(2)
    expect(mc().tiles.B?.parked).equals('notYet')
    expect(tiles.A.paused).equals(false)

    // The camera is back: the server's timeline goes on past the hole, while
    // B's player, paused, still says 92 s.
    held.B = holed(100)
    await until(() => mc().tiles.B?.parked === null, 5000)
    expect(mc().tiles.B?.parked ?? null).equals(null)
    // Sent to the first picture after the hole, or just ahead of it.
    expect(tiles.B.currentTime).within(100, 100 + JOIN_LEAD_SEC)
    expect(mc().waiting).equals(false)
  })

  it('keeps a quiet phone tile waiting while its timeline has no newer footage either', async function () {
    this.timeout(10_000)
    const held: Record<string, WallMapping> = {
      A: dated(300),
      B: dated(100)
    }
    const { mc, tiles } = await grid(
      {
        videos: [liveVideo('A', 0), liveVideo('B', 0)],
        order: ['A', 'B'],
        atMs: T0 + 150_000
      },
      { fallbackMapping: id => held[id] ?? null },
      tiles => {
        for (const tile of Object.values(tiles))
          tile.duration = Number.POSITIVE_INFINITY
        fill(tiles.A, [100, 300])
        Object.assign(tiles.A, { seekable: { length: 1, end: () => 300 } })
        Object.assign(tiles.B, { seekableEnd: 92, seekableQuiet: true })
        tiles.B.currentTime = 92
      }
    )
    await ticks(3)
    expect(mc().tiles.B?.parked).equals('notYet')
    expect(tiles.B.currentTime, 'never sought').equals(92)
  })

  it('runs a live game’s bar from its first camera to the newest footage any angle has, and lands a move past live at the live point', async function () {
    const served: Record<string, WallMapping | null> = {
      A: dated(300),
      B: dated(300)
    }
    const { mc } = await grid(
      {
        videos: [liveVideo('A', 0), liveVideo('B', 0)],
        order: ['A', 'B'],
        atMs: T0 + 150_000
      },
      { fallbackMapping: id => served[id] ?? null },
      tiles => {
        for (const tile of Object.values(tiles)) {
          tile.duration = Number.POSITIVE_INFINITY
          // B's player can reach less than A's: the slower angle sets it.
          Object.assign(tile, {
            seekable: { length: 1, end: () => (tile === tiles.B ? 250 : 260) }
          })
          fill(tile, [140, 200])
        }
      }
    )
    // From the first camera's first picture to the newest footage either
    // angle has, A's 260 s, though the viewer has played only to 150 s.
    expect(mc().take?.fromMs).equals(T0)
    expect(mc().take?.toMs).equals(T0 + 260_000)
    // Dragged to the end, the grid goes to the live point: 45 s behind the
    // slower angle's newest footage, B's 250 s.
    await act(async () => {
      mc().goTo(T0 + 260_000)
    })
    expect(mc().atWallMs).equals(T0 + 205_000)
    // Back is anywhere in the take.
    await act(async () => {
      mc().goTo(T0 + 60_000)
    })
    expect(mc().atWallMs).equals(T0 + 60_000)
  })

  it('never sends a forward move back, when the grid already plays past the live point', async function () {
    // The live point moves a segment at a time, and an angle whose camera
    // has just gone holds it still: the pictures can be past it.
    const served: Record<string, WallMapping | null> = {
      A: dated(300),
      B: dated(300)
    }
    const { mc } = await grid(
      {
        videos: [liveVideo('A', 0), liveVideo('B', 0)],
        order: ['A', 'B'],
        atMs: T0 + 230_000
      },
      { fallbackMapping: id => served[id] ?? null },
      tiles => {
        for (const tile of Object.values(tiles)) {
          tile.duration = Number.POSITIVE_INFINITY
          // B's footage reaches 250 s: the live point is 205 s.
          Object.assign(tile, {
            seekable: { length: 1, end: () => (tile === tiles.B ? 250 : 260) }
          })
          fill(tile, [200, 260])
        }
      }
    )
    expect(mc().atWallMs).equals(T0 + 230_000)
    // Ten seconds on, past the live point: it stays where it is.
    await act(async () => {
      mc().goTo(T0 + 240_000)
    })
    expect(mc().atWallMs).equals(T0 + 230_000)
    // Back is still back.
    await act(async () => {
      mc().goTo(T0 + 220_000)
    })
    expect(mc().atWallMs).equals(T0 + 220_000)
  })

  it('keeps the bar’s end and the live point while every tile seeks out of what it holds', async function () {
    this.timeout(5000)
    const served: Record<string, WallMapping | null> = {
      A: dated(300),
      B: dated(300)
    }
    const { mc, tiles } = await grid(
      {
        videos: [liveVideo('A', 0), liveVideo('B', 0)],
        order: ['A', 'B'],
        atMs: T0 + 150_000
      },
      { fallbackMapping: id => served[id] ?? null },
      tiles => {
        for (const tile of Object.values(tiles)) {
          tile.duration = Number.POSITIVE_INFINITY
          Object.assign(tile, { seekable: { length: 1, end: () => 260 } })
          fill(tile, [140, 200])
        }
      }
    )
    // A move out of what they hold: a browser's tiles keep only their
    // metadata until the new place loads.
    await act(async () => {
      mc().goTo(T0 + 100_000)
    })
    for (const tile of Object.values(tiles)) tile.readyState = 1
    await ticks(1)
    expect(mc().take?.toMs).equals(T0 + 260_000)
    // And a move past live still lands at the live point.
    await act(async () => {
      mc().goTo(T0 + 260_000)
    })
    expect(mc().atWallMs).equals(T0 + 215_000)
  })

  it('lets no angle whose camera has stopped hold the live point back once the grid has played past it', async function () {
    // B keeps its address and its picture, but its footage stopped at 150 s,
    // and the grid already plays at 170 s.
    const served: Record<string, WallMapping | null> = {
      A: dated(300),
      B: dated(300)
    }
    const { mc } = await grid(
      {
        videos: [liveVideo('A', 0), liveVideo('B', 0)],
        order: ['A', 'B'],
        atMs: T0 + 170_000
      },
      { fallbackMapping: id => served[id] ?? null },
      tiles => {
        for (const tile of Object.values(tiles)) {
          tile.duration = Number.POSITIVE_INFINITY
          Object.assign(tile, {
            seekable: { length: 1, end: () => (tile === tiles.B ? 150 : 260) }
          })
          fill(tile, [140, 260])
        }
      }
    )
    await act(async () => {
      mc().goTo(T0 + 260_000)
    })
    // A's live point, not B's last picture less the delay.
    expect(mc().atWallMs).equals(T0 + 215_000)
  })

  it('ends a live bar at an angle’s seekable end where it has no mapping yet', async function () {
    // A phone's tile has no dates of its own, and the server's timeline has
    // not arrived: its player's seekable end, placed by its start.
    const { mc } = await grid(
      {
        videos: [liveVideo('A', 0), liveVideo('B', 0)],
        order: ['A', 'B'],
        atMs: T0 + 150_000
      },
      {},
      tiles => {
        for (const tile of Object.values(tiles)) {
          tile.duration = Number.POSITIVE_INFINITY
          Object.assign(tile, { seekable: { length: 1, end: () => 260 } })
          fill(tile, [140, 200])
        }
      }
    )
    expect(mc().take?.toMs).equals(T0 + 260_000)
  })

  it('lets no angle it cannot play hold the live point back at its own last footage', async function () {
    // B's camera has gone: the server still lists it as live, its timeline
    // ends at 100 s, and there is no address for it.
    const served: Record<string, WallMapping | null> = {
      A: dated(300),
      B: dated(100)
    }
    const client = new TeamStationClient({ baseUrl: '/api/v1' })
    client.playback = async (id: string) => ({
      videoId: id,
      storage: 'spaces',
      url: id === 'B' ? null : `https://media/${id}.m3u8`,
      expiresAt: null,
      durationSec: null,
      unavailable: id === 'B'
    })
    const { mc } = await grid(
      {
        client,
        videos: [liveVideo('A', 0), liveVideo('B', 0)],
        order: ['A', 'B'],
        atMs: T0 + 150_000
      },
      { fallbackMapping: id => served[id] ?? null },
      tiles => {
        for (const tile of Object.values(tiles)) {
          tile.duration = Number.POSITIVE_INFINITY
          // B's player stopped at its last footage.
          Object.assign(tile, {
            seekable: { length: 1, end: () => (tile === tiles.B ? 100 : 260) }
          })
          fill(tile, [140, 200])
        }
      }
    )
    await until(() => mc().urls.B === null)
    await act(async () => {
      mc().goTo(T0 + 260_000)
    })
    // A's live point, 45 s behind its newest footage: not B's, minutes back.
    expect(mc().atWallMs).equals(T0 + 215_000)
  })

  it('places a tile by the server’s wall timeline before its own stream’s dates, and reaches its newest footage by it', async function () {
    // The server's, by the frames' own clocks; the stream's dates 4.57 s
    // later, as a live ingest writes them.
    const served: Record<string, WallMapping | null> = {
      A: dated(300),
      B: dated(300)
    }
    const { mc } = await grid(
      {
        videos: [liveVideo('A', 0), liveVideo('B', 0)],
        order: ['A', 'B'],
        atMs: T0 + 150_000
      },
      { fallbackMapping: id => served[id] ?? null },
      tiles => {
        for (const tile of Object.values(tiles)) {
          tile.duration = Number.POSITIVE_INFINITY
          Object.assign(tile, { seekable: { length: 1, end: () => 260 } })
          fill(tile, [140, 200])
        }
      }
    )
    const own = fromFragments(
      Array.from({ length: 75 }, (unused, index) => ({
        start: index * 4,
        duration: 4,
        programDateTime: T0 + index * 4000 + 4570
      }))
    )
    await act(async () => {
      mc().takeMapping('A')(own)
    })
    const clockOf = (index: number): WallMapping =>
      (mc().chosen[index] as AngleVideo).clock!()!
    const clockA = clockOf(0)
    expect(clockA.wallAt(150)).equals(T0 + 150_000)
    expect(clockA.newestWall()).equals(T0 + 260_000)
    // With no timeline from the server, the stream's own dates.
    served.A = null
    expect(clockOf(0).wallAt(150)).equals(T0 + 154_570)
  })

  it('moves a held tile to where its dates put the moment once they arrive, once for each place', async function () {
    this.timeout(10_000)
    const held: Record<string, WallMapping> = {
      A: dated(300),
      B: dated(300)
    }
    const { mc, tiles } = await grid(
      {
        videos: [liveVideo('A', 0), liveVideo('B', 0)],
        order: ['A', 'B'],
        atMs: T0 + 150_000
      },
      { fallbackMapping: id => held[id] ?? null },
      tiles => {
        for (const tile of Object.values(tiles)) {
          tile.duration = Number.POSITIVE_INFINITY
          Object.assign(tile, { seekable: { length: 1, end: () => 300 } })
        }
        fill(tiles.A, [148, 190])
        fill(tiles.B, [150, 152])
      }
    )
    await ticks(1)
    expect(mc().waiting).equals(true)
    expect(tiles.A.currentTime).equals(150)

    // A's own dates put the moment 4.6 s earlier than its start did, where
    // it holds nothing — within a start hole of what it holds, so it would
    // count as ready there — and it is sent there; B, which holds where it
    // stands, is not.
    held.A = fromFragments(
      Array.from({ length: 75 }, (unused, index) => ({
        start: index * 4,
        duration: 4,
        programDateTime: T0 + index * 4000 + 4600
      }))
    )
    await ticks(1)
    expect(tiles.A.currentTime).closeTo(145.4, 1e-6)
    expect(tiles.B.currentTime).equals(150)

    // Its player steps over a hole there, and short of enough it is not
    // sent back for it.
    tiles.A.currentTime = 147
    fill(tiles.A, [147, 149])
    await ticks(1)
    expect(tiles.A.currentTime).equals(147)
    expect(mc().waiting).equals(true)

    fill(tiles.A, [147, 170])
    fill(tiles.B, [150, 200])
    await ticks(1)
    expect(mc().waiting).equals(false)
    expect(tiles.A.paused).equals(false)
    expect(tiles.A.currentTime).equals(147)
  })

  describe('across a hole in a phone tile’s own recording', function () {
    /**
     * Four-second fragments from the take's start, `totalSec` of them in
     * all, with the camera away for `holeSec` after `holeAtSec`: its media
     * goes on from there `holeSec` later on the wall.
     */
    const holedAt = (
      holeAtSec: number,
      holeSec: number,
      totalSec: number
    ): WallMapping =>
      fromFragments(
        Array.from({ length: totalSec / 4 }, (unused, index) => ({
          start: index * 4,
          duration: 4,
          programDateTime:
            T0 + index * 4000 + (index * 4 >= holeAtSec ? holeSec * 1000 : 0)
        }))
      )

    /**
     * An iPhone tile: a `NativeVideoHandle` in front of a player that acts
     * as react-native-video's on iOS does. Props arrive a moment after they
     * are set; a seek lands a moment after it is sent and restores the
     * player's paused prop; progress is reported every quarter second, and
     * only while the picture moves. And `setRate` away from a rate other
     * than 1 first sets the AVPlayer's rate to 1 — which plays it — and only
     * a tenth of a second later puts the paused prop back, so a paused tile
     * whose rate the grid puts back to 1 plays for that tenth and says so.
     *
     * A seek empties its buffer, and AVPlayer says it is likely to keep up
     * again a quarter second after it is played, but paused only once it has
     * filled at its leisure, `pausedFillMs` later: until then the handle
     * reads it as short (`readyState` 2), and its picture does not move.
     *
     * `android` makes it a Pixel's instead: ExoPlayer reports progress while
     * paused too, fills its buffer paused as it does playing, and changes its
     * rate without playing. Either way it plays no further than the footage
     * it can reach, a live stream's edge.
     */
    const phone = (
      seekableEnd: () => number,
      options: { android?: boolean } = {}
    ): { handle: NativeVideoHandle; at: () => number; stop: () => void } => {
      const android = options.android === true
      const pausedFillMs = android ? 250 : 4000
      let at = 0
      let filled = true
      let fills = 0
      let nativePaused = true
      let nativeRate = 1
      let avRate = 0
      let sentPaused = true
      let sentRate = 1
      const timers = new Set<ReturnType<typeof setTimeout>>()
      const later = (ms: number, run: () => void): void => {
        const timer = setTimeout(() => {
          timers.delete(timer)
          run()
        }, ms)
        timers.add(timer)
      }
      /** Fills in `ms`; played to fill, only if it is still playing then. */
      const fillIn = (ms: number, playingToFill: boolean): void => {
        const fill = fills
        later(ms, () => {
          if (filled || fill !== fills || (playingToFill && avRate === 0)) {
            return
          }
          filled = true
          handle.handleBuffer({ isBuffering: false })
        })
      }
      const setAv = (rate: number): void => {
        const was = avRate > 0
        avRate = rate
        if (was === rate > 0) return
        if (rate > 0 && !filled) fillIn(250, true)
        later(10, () => {
          handle.handlePlaybackState({ isPlaying: rate > 0, isSeeking: false })
        })
      }
      const setPaused = (paused: boolean): void => {
        setAv(paused ? 0 : nativeRate)
        nativePaused = paused
      }
      const setRate = (rate: number): void => {
        if (nativeRate === 1 || android) {
          nativeRate = rate
          setPaused(nativePaused)
          return
        }
        setAv(1)
        later(100, () => {
          nativeRate = rate
          setPaused(nativePaused)
        })
      }
      const handle: NativeVideoHandle = new NativeVideoHandle(() => {
        later(30, () => {
          const { paused, rate } = handle.props
          if (paused !== sentPaused) {
            sentPaused = paused
            setPaused(paused)
          }
          if (rate !== sentRate) {
            sentRate = rate
            setRate(rate)
          }
        })
      })
      handle.attach({
        seek: (to: number) => {
          if (!nativePaused) setAv(0)
          fills += 1
          filled = false
          later(10, () => {
            handle.handleBuffer({ isBuffering: true })
          })
          if (avRate > 0) fillIn(250, true)
          fillIn(pausedFillMs, false)
          later(150, () => {
            // No further than the footage it can reach, a live stream's edge.
            at = Math.min(to, seekableEnd())
            setPaused(nativePaused)
            handle.handleSeek({ currentTime: to, seekTime: to })
          })
        },
        resume: () => {
          setPaused(false)
        },
        pause: () => {
          setPaused(true)
        },
        setSource: () => undefined
      } as unknown as VideoRef)
      handle.handleLoad({
        duration: 0,
        currentTime: 0,
        naturalSize: { width: 1920, height: 1080, orientation: 'landscape' }
      } as unknown as OnLoadData)
      handle.handleReadyForDisplay()
      const report = (): void => {
        handle.handleProgress({
          currentTime: at,
          seekableDuration: seekableEnd(),
          playableDuration: at + 10
        })
      }
      report()
      let last = Date.now()
      let unreported = 0
      const ticker = setInterval(() => {
        const now = Date.now()
        const moving = avRate > 0 && filled && at < seekableEnd()
        if (moving) {
          at = Math.min(at + ((now - last) / 1000) * avRate, seekableEnd())
        }
        if (moving || android) {
          unreported += now - last
          if (unreported >= 250) {
            unreported = 0
            report()
          }
        }
        last = now
      }, 20)
      return {
        handle,
        at: () => at,
        stop: () => {
          clearInterval(ticker)
          for (const timer of timers) clearTimeout(timer)
        }
      }
    }

    /**
     * A plays the game; B, an iPhone tile, has an 8 s hole after its first
     * 100 s. Runs the grid from `fromSec` into the game until A's clock is
     * at `untilSec`, and says how far ahead of A's picture B's has been, on
     * the wall, at any look once the clock was past the hole, and how long
     * after the clock reached B's first picture after the hole B's picture
     * began to move (null if it never did).
     */
    const across = async (options: {
      fromSec: number
      untilSec: number
      /** B's footage so far, in its own seconds, until the clock passes `backAtSec`. */
      footageSec?: number
      backAtSec?: number
      /** Asked for the game's own moment just as B starts, a moment before its picture. */
      askOnStart?: boolean
    }): Promise<{
      aheadMs: number
      startMs: number | null
      /** How often B was paused again once played near its far side, before the clock was 1 s past it. */
      pausedAgain: number
      mc: () => MultiCam
    }> => {
      const { footageSec, backAtSec } = options
      const held: Record<string, WallMapping> = {
        A: dated(400),
        B: holedAt(100, 8, footageSec ?? 400)
      }
      let footageEnd = footageSec ?? 400
      const B = phone(() => footageEnd)
      const A = new FakeTile()
      let aheadMs = 0
      let startMs: number | null = null
      let pausedAgain = 0
      let played = false
      let mcOf: (() => MultiCam) | undefined
      const play = B.handle.play.bind(B.handle)
      B.handle.play = async () => {
        const clock = held.A.wallAt(A.currentTime) ?? 0
        if (!played && clock >= T0 + 107_000 && clock < T0 + 108_000) {
          played = true
          // A look in the moment between its start and its picture.
          if (options.askOnStart === true) {
            setTimeout(
              () => mcOf?.().scrub(held.A.wallAt(A.currentTime) ?? 0),
              0
            )
          }
        }
        await play()
      }
      const pause = B.handle.pause.bind(B.handle)
      B.handle.pause = () => {
        const clock = held.A.wallAt(A.currentTime) ?? 0
        if (played && clock < T0 + 109_000) pausedAgain += 1
        pause()
      }
      let ticker: ReturnType<typeof setInterval> | undefined
      try {
        const { mc } = await grid(
          {
            videos: [liveVideo('A', 0), liveVideo('B', 0)],
            order: ['A', 'B'],
            atMs: T0 + options.fromSec * 1000
          },
          { fallbackMapping: id => held[id] ?? null },
          tiles => {
            A.duration = Number.POSITIVE_INFINITY
            fill(A, [0, 400])
            Object.assign(A, { seekable: { length: 1, end: () => 400 } })
            Object.assign(tiles, { A, B: B.handle })
          }
        )
        mcOf = mc
        let last = Date.now()
        let bWas = B.at()
        ticker = setInterval(() => {
          const now = Date.now()
          if (!A.paused) A.currentTime += ((now - last) / 1000) * A.playbackRate
          last = now
          // Moving, not sent somewhere by a seek, once the game is near the
          // far side of the hole, at 108 s on the wall.
          const step = B.at() - bWas
          bWas = B.at()
          const clock = held.A.wallAt(A.currentTime) ?? 0
          if (
            startMs == null &&
            clock >= T0 + 107_000 &&
            step > 0 &&
            step < 0.2
          ) {
            startMs = clock - (T0 + 108_000)
          }
        }, 20)
        for (let looks = 0; looks < 60; looks++) {
          const clock = held.A.wallAt(A.currentTime) ?? 0
          if (clock >= T0 + options.untilSec * 1000) break
          if (backAtSec != null && clock > T0 + backAtSec * 1000) {
            // The camera is back: the timeline goes on past the hole.
            held.B = holedAt(100, 8, 400)
            footageEnd = 400
          }
          await act(async () => {
            await new Promise(resolve => setTimeout(resolve, 500))
          })
          const a = held.A.wallAt(A.currentTime) ?? 0
          const b = held.B.wallAt(B.at()) ?? 0
          if (a > T0 + 109_000) aheadMs = Math.max(aheadMs, b - a)
        }
        return { aheadMs, startMs, pausedAgain, mc }
      } finally {
        clearInterval(ticker)
        B.stop()
      }
    }

    it('keeps a phone tile that played into a hole at its far side until the game gets there', async function () {
      this.timeout(30_000)
      // B plays up to its hole and over it, on its own, a picture 8 s on;
      // brought back by speed and then made to wait, the rate it is given
      // back starts its player.
      const { aheadMs, mc } = await across({ fromSec: 96, untilSec: 113 })
      expect(aheadMs, 'B ahead of the game, ms').lessThan(1000)
      expect(mc().tiles.B?.parked ?? null).equals(null)
    })

    it('starts a phone tile waiting at the far side of its hole as the game gets there', async function () {
      this.timeout(30_000)
      // B, paused at its first picture after the hole, has filled its
      // buffer there long before the game arrives. Sent on from there to
      // join, an iPhone's player empties its buffer and, paused, says it is
      // ready only seconds later: the join, waiting on that, missed the game
      // and tried again further on, and B stood still for ten seconds.
      const { aheadMs, startMs, mc } = await across({
        fromSec: 96,
        untilSec: 122
      })

      expect(startMs, 'B starts, ms after the game reaches it').not.equals(null)
      expect(startMs ?? 0, 'B starts, ms after the game reaches it').lessThan(
        2000
      )
      expect(aheadMs, 'B ahead of the game, ms').lessThan(1000)
      expect(mc().tiles.B?.parked ?? null).equals(null)
    })

    it('leaves a phone tile started a moment before its far-side picture playing', async function () {
      this.timeout(30_000)
      // It starts START_LEAD_MS before the game reaches its picture; a look
      // in that moment still found the game inside its hole and held it again.
      const { startMs, pausedAgain } = await across({
        fromSec: 96,
        untilSec: 112,
        askOnStart: true
      })
      expect(startMs, 'B starts').not.equals(null)
      expect(pausedAgain, 'B paused again once started').equals(0)
    })

    it('sends a new player for a tile waiting at its far side there too', async function () {
      const held: Record<string, WallMapping> = {
        A: dated(400),
        B: holedAt(100, 8, 400)
      }
      const { mc, tiles } = await grid(
        {
          videos: [liveVideo('A', 0), liveVideo('B', 0)],
          order: ['A', 'B'],
          atMs: T0 + 90_000
        },
        { fallbackMapping: id => held[id] ?? null },
        given => {
          given.A.duration = Number.POSITIVE_INFINITY
          fill(given.A, [0, 400])
          Object.assign(given.A, { seekable: { length: 1, end: () => 400 } })
        }
      )
      await act(async () => {
        mc().scrub(T0 + 103_000)
      })
      expect(tiles.B.currentTime, 'B at its far side').closeTo(100, 0.5)
      // Its player is replaced, as a remount does: the new one starts at 0.
      const fresh = new FakeTile()
      await act(async () => {
        mc().takeElement('B')(fresh)
        mc().attached('B', fresh, mc().attaching('B'))
      })
      await act(async () => {
        mc().scrub(T0 + 103_500)
      })
      expect(fresh.currentTime, 'the new player at the far side').closeTo(
        100,
        0.5
      )
    })

    it('starts only the tile the game goes on from, when two wait at the far sides of their holes', async function () {
      this.timeout(20_000)
      // A is back 30 s after its hole begins, B 40 s after: the game goes on
      // from A's return, and B waits for it there.
      const held: Record<string, WallMapping> = {
        A: holedAt(100, 30, 400),
        B: holedAt(100, 40, 400)
      }
      const { mc, tiles } = await grid(
        {
          videos: [liveVideo('A', 0), liveVideo('B', 0)],
          order: ['A', 'B'],
          atMs: T0 + 90_000
        },
        { fallbackMapping: id => held[id] ?? null },
        given => {
          for (const tile of [given.A, given.B]) {
            tile.duration = Number.POSITIVE_INFINITY
            fill(tile, [0, 400])
            Object.assign(tile, { seekable: { length: 1, end: () => 400 } })
          }
        }
      )
      let last = Date.now()
      let bAhead = 0
      const ticker = setInterval(() => {
        const now = Date.now()
        for (const tile of [tiles.A, tiles.B]) {
          if (!tile.paused) {
            tile.currentTime += ((now - last) / 1000) * tile.playbackRate
          }
        }
        last = now
        const a = held.A.wallAt(tiles.A.currentTime) ?? 0
        const b = held.B.wallAt(tiles.B.currentTime) ?? 0
        if (!tiles.A.paused && !tiles.B.paused) bAhead = Math.max(bAhead, b - a)
      }, 20)
      try {
        await act(async () => {
          mc().scrub(T0 + 110_000)
        })
        await act(async () => {
          await new Promise(resolve => setTimeout(resolve, 4000))
        })
        expect(tiles.A.paused, 'A carries the game').equals(false)
        expect(tiles.B.paused, 'B waits for the game at its return').equals(
          true
        )
        expect(bAhead, 'B ahead of A, ms').lessThan(1000)
      } finally {
        clearInterval(ticker)
      }
    })

    // B's live edge before A's hole and after it: either way the game holds
    // where the footage ends, A's own up to its hole, B's past it.
    for (const edge of [96, 108])
      it(`does not carry the game past a hole while another camera’s footage is still on its way (edge ${edge} s)`, async function () {
        this.timeout(40_000)
        // A is away from 100 s to 130 s. B is recording, its newest footage
        // at \`edge\`: at its live edge, the moment past it is B's, only not
        // here yet. The game was carried to A's return over it, and the
        // healthy cameras waited at their edge for footage that did not
        // exist yet (Chrome's stream cuts).
        const held: Record<string, WallMapping> = {
          A: holedAt(100, 30, 400),
          B: dated(edge)
        }
        const { mc, tiles } = await grid(
          {
            videos: [liveVideo('A', 0), liveVideo('B', 0)],
            order: ['A', 'B'],
            atMs: T0 + 90_000
          },
          { fallbackMapping: id => held[id] ?? null },
          given => {
            given.A.duration = Number.POSITIVE_INFINITY
            fill(given.A, [0, 400])
            Object.assign(given.A, { seekable: { length: 1, end: () => 400 } })
            given.B.duration = Number.POSITIVE_INFINITY
            fill(given.B, [0, edge])
            Object.assign(given.B, { seekable: { length: 1, end: () => edge } })
          }
        )
        let last = Date.now()
        const ticker = setInterval(() => {
          const now = Date.now()
          for (const [tile, end] of [
            [tiles.A, 400],
            [tiles.B, edge]
          ] as const) {
            if (!tile.paused) {
              tile.currentTime = Math.min(
                end,
                tile.currentTime + ((now - last) / 1000) * tile.playbackRate
              )
            }
          }
          last = now
        }, 20)
        try {
          await act(async () => {
            await new Promise(resolve => setTimeout(resolve, 20_000))
          })
          // It waits where the footage ends; it does not leap the hole.
          expect(
            (mc().wallNow() ?? 0) - T0,
            'the game, ms into the take'
          ).closeTo(Math.max(edge, 100) * 1000, 1500)
          expect(tiles.A.paused, 'A waits at its far side').equals(true)
          expect(tiles.A.currentTime).closeTo(100, 0.5)
        } finally {
          clearInterval(ticker)
        }
      })

    it('does not run a quiet phone tile let go inside its hole ahead of the game', async function () {
      this.timeout(30_000)
      // B reaches the end of its footage at its hole and waits there, quiet;
      // the camera comes back while the clock is inside the hole.
      const { aheadMs, mc } = await across({
        fromSec: 99,
        untilSec: 114,
        footageSec: 100,
        backAtSec: 102
      })
      expect(aheadMs, 'B ahead of the game, ms').lessThan(1000)
      expect(mc().tiles.B?.parked ?? null).equals(null)
    })

    /**
     * The camera's stream away for 16 s of the wall from 100 s, while the
     * viewer watches 10 s behind live: the stream is back, at the live edge,
     * when the clock is at 106 s, inside the hole, and B's first picture
     * after the hole, at 116 s on the wall, grows from there in real time.
     * Runs the grid from 88 s until the clock is at 122 s, and says when B's
     * picture began to move, once the clock was near 116 s, and how far
     * ahead of the game it has been since.
     */
    const liveReturn = async (
      kind: 'ios' | 'android' | 'web'
    ): Promise<{ aheadMs: number; startMs: number | null }> => {
      const fromSec = 88
      const lagSec = 10
      const holeAtSec = 100
      const holeSec = 16
      const backWallSec = holeAtSec + holeSec
      /** B's footage, in its own seconds, at this live instant of the wall. */
      const footageAt = (liveSec: number): number =>
        liveSec < holeAtSec ? liveSec : Math.max(holeAtSec, liveSec - holeSec)
      /** B's mapping, with what it has written by then. */
      const mappingAt = (footageSec: number): WallMapping =>
        fromFragments(
          Array.from(
            { length: Math.ceil(footageSec / 2) },
            (unused, index) => ({
              start: index * 2,
              duration: Math.min(2, footageSec - index * 2),
              programDateTime:
                T0 +
                index * 2000 +
                (index * 2 >= holeAtSec ? holeSec * 1000 : 0)
            })
          )
        )
      const A = new FakeTile()
      const aMapping = dated(400)
      const clockSec = (): number =>
        ((aMapping.wallAt(A.currentTime) ?? T0) - T0) / 1000
      const footage = (): number => footageAt(clockSec() + lagSec)
      const held: Record<string, WallMapping> = {
        A: aMapping,
        B: mappingAt(footageAt(fromSec + lagSec))
      }
      const web = new FakeTile()
      const native =
        kind === 'web' ? null : phone(footage, { android: kind === 'android' })
      const B = native?.handle ?? web
      const bAt = (): number => native?.at() ?? web.currentTime
      if (kind === 'web') {
        web.duration = Number.POSITIVE_INFINITY
        Object.defineProperty(web, 'buffered', {
          get: () => ({ length: 1, start: () => 0, end: () => footage() })
        })
        Object.assign(web, { seekable: { length: 1, end: () => footage() } })
      }
      let aheadMs = 0
      let startMs: number | null = null
      let ticker: ReturnType<typeof setInterval> | undefined
      try {
        await grid(
          {
            videos: [liveVideo('A', 0), liveVideo('B', 0)],
            order: ['A', 'B'],
            atMs: T0 + fromSec * 1000
          },
          { fallbackMapping: id => held[id] ?? null },
          tiles => {
            A.duration = Number.POSITIVE_INFINITY
            fill(A, [0, 400])
            Object.assign(A, { seekable: { length: 1, end: () => 400 } })
            Object.assign(tiles, { A, B })
          }
        )
        let last = Date.now()
        let bWas = bAt()
        ticker = setInterval(() => {
          const now = Date.now()
          const dt = (now - last) / 1000
          last = now
          if (!A.paused) A.currentTime += dt * A.playbackRate
          if (kind === 'web' && !web.paused) {
            web.currentTime = Math.min(
              web.currentTime + dt * web.playbackRate,
              Math.max(web.currentTime, footage())
            )
          }
          held.B = mappingAt(footage())
          const step = bAt() - bWas
          bWas = bAt()
          const clock = clockSec()
          if (
            startMs == null &&
            clock >= backWallSec - 1 &&
            step > 0 &&
            step < 0.2
          ) {
            startMs = (clock - backWallSec) * 1000
          }
          const b = held.B.wallAt(bAt())
          if (clock > backWallSec + 1 && b != null) {
            aheadMs = Math.max(aheadMs, b - (T0 + clock * 1000))
          }
        }, 20)
        for (let looks = 0; looks < 90 && clockSec() < 122; looks++) {
          await act(async () => {
            await new Promise(resolve => setTimeout(resolve, 500))
          })
        }
        return { aheadMs, startMs }
      } finally {
        clearInterval(ticker)
        native?.stop()
      }
    }

    for (const kind of ['ios', 'android', 'web'] as const) {
      it(`starts a ${kind} tile whose stream came back inside the viewer's hole as the game reaches its return`, async function () {
        this.timeout(60_000)
        // Before, B was sent on from its far side to join: an iPhone's,
        // paused, said it was ready there only seconds later, and the join
        // went further on each time it found it not; the others waited out
        // the join's own lead. Within a second now, and not early.
        const { aheadMs, startMs } = await liveReturn(kind)
        expect(startMs, 'B starts, ms after the game reaches it').not.equals(
          null
        )
        expect(startMs ?? 0, 'B starts, ms after the game reaches it')
          .lessThan(1000)
          .greaterThan(-500)
        expect(aheadMs, 'B ahead of the game, ms').lessThan(1000)
      })
    }
  })
})

describe('useMultiCam with one live angle on Safari’s own player', function () {
  onSteadyClock({ holdTimeouts: true })

  /**
   * Safari's own player on a live stream: a seek lands `offSec` from where
   * it was sent — a segment's worth either way — a quarter second later,
   * and says it is seeking meanwhile. It plays no further than the live
   * edge, which grows as the clock on the wall does.
   */
  const safari = (
    offSec: number,
    edge: () => number
  ): { tile: FakeTile; stop: () => void } => {
    const tile = new FakeTile()
    tile.duration = Number.POSITIVE_INFINITY
    let at = 0
    let seeking = false
    let landing: ReturnType<typeof setTimeout> | undefined
    Object.defineProperty(tile, 'currentTime', {
      get: () => at,
      set: (to: number) => {
        clearTimeout(landing)
        at = to
        seeking = true
        landing = setTimeout(() => {
          at = Math.max(0, Math.min(to + offSec, edge()))
          seeking = false
        }, 250)
      }
    })
    Object.defineProperty(tile, 'seeking', { get: () => seeking })
    Object.assign(tile, { seekable: { length: 1, end: () => edge() } })
    Object.defineProperty(tile, 'buffered', {
      get: () => ({ length: 1, start: () => 0, end: () => edge() })
    })
    let last = Date.now()
    const ticker = setInterval(() => {
      const now = Date.now()
      if (!tile.paused && !seeking) {
        at = Math.min(at + ((now - last) / 1000) * tile.playbackRate, edge())
      }
      last = now
    }, 20)
    return {
      tile,
      stop: () => {
        clearInterval(ticker)
        clearTimeout(landing)
      }
    }
  }

  /**
   * One live angle, A, at the take's start, with its newest footage
   * `edgeSec` in and growing, placed by the server's timeline `anchors`;
   * its player a Safari one whose seeks land `offSec` off. Opens at
   * `fromSec` into the take and plays.
   */
  const alone = async (options: {
    anchors: WallAnchor[]
    edgeSec: number
    fromSec: number
    offSec: number
  }): Promise<{
    mc: () => MultiCam
    tile: FakeTile
    stop: () => void
  }> => {
    const began = Date.now()
    const edge = (): number => options.edgeSec + (Date.now() - began) / 1000
    const mapping = fromAnchors(options.anchors, edge)
    const { tile, stop } = safari(options.offSec, edge)
    const { mc } = await grid(
      {
        videos: [liveVideo('A', 0)],
        order: ['A'],
        audioId: 'A',
        atMs: T0 + options.fromSec * 1000
      },
      { fallbackMapping: id => (id === 'A' ? mapping : null) },
      tiles => {
        delete (tiles as Partial<Record<string, FakeTile>>).B
        Object.assign(tiles, { A: tile })
      }
    )
    return { mc, tile, stop }
  }

  /** Lets the grid run `ms`. */
  const run = async (ms: number): Promise<void> => {
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, ms))
    })
  }

  /**
   * Whether the lone tile plays on: not waiting, and its picture and the
   * clock both a good way further on `ms` later.
   */
  const playsOn = async (
    mc: () => MultiCam,
    tile: FakeTile,
    ms = 3000
  ): Promise<void> => {
    const at = tile.currentTime
    const clock = mc().wallNow() ?? 0
    await run(ms)
    expect(mc().waiting, 'waiting for the pictures').equals(false)
    expect(tile.paused, 'paused').equals(false)
    expect(tile.currentTime - at, 'picture moved, s').greaterThan(
      (ms / 1000) * 0.6
    )
    expect((mc().wallNow() ?? 0) - clock, 'clock moved, ms').greaterThan(
      ms * 0.6
    )
  }

  for (const offSec of [2, -2]) {
    it(`keeps playing after five rapid scrubs whose seeks land ${offSec} s off, with no camera away`, async function () {
      this.timeout(60_000)
      // Two-second segments, every one on time but two: one point out of
      // line — a frame's clock that jumped 2 s and came back — and, from
      // 300 s, a segment that arrived 1.5 s late, which every one after
      // keeps to. Neither is a camera away, and the timing of the scrubs is
      // what found them: before, a scrub that ended inside the step paused
      // the one tile at the far side of what was taken for a hole, to wait
      // for a game only that tile could move, and it stood still for good.
      const anchors: WallAnchor[] = []
      for (let ms = 0; ms <= 600_000; ms += 2000) {
        anchors.push([ms, T0 + ms + (ms >= 300_000 ? 1500 : 0)])
        if (ms === 200_000) anchors.push([200_500, T0 + 202_000])
      }
      const { mc, tile, stop } = await alone({
        anchors,
        edgeSec: 600,
        fromSec: 500,
        offSec
      })
      try {
        await until(() => !tile.paused && !mc().waiting, 8000)
        for (const sec of [150, 240, 200.7, 474, 300.2]) {
          await act(async () => {
            mc().scrub(T0 + sec * 1000)
          })
          await run(1000)
        }
        await run(2000)
        await playsOn(mc, tile)
      } finally {
        stop()
      }
    })
  }

  it('crosses a real 8 s hole in its camera’s recording, scrubbed into', async function () {
    this.timeout(60_000)
    // Before, it waited at the first picture after the hole for the game to
    // get there, and the game is only ever where a playing tile is.
    const { mc, tile, stop } = await alone({
      anchors: [
        [0, T0],
        [100_000, T0 + 108_000]
      ],
      edgeSec: 400,
      fromSec: 90,
      offSec: 0
    })
    try {
      await until(() => !tile.paused && !mc().waiting, 8000)
      await act(async () => {
        mc().scrub(T0 + 103_000)
      })
      await run(3000)
      await playsOn(mc, tile)
      // From the far side of the hole, and the clock with it.
      expect(mc().wallNow() ?? 0).greaterThan(T0 + 108_000)
      expect(tile.currentTime).greaterThan(100)
    } finally {
      stop()
    }
  })
})

describe("useMultiCam stopping at a highlight's end (U10)", function () {
  onSteadyClock({ holdTimeouts: true })

  const look = async (ms = 400): Promise<void> => {
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, ms))
    })
  }

  it('says once that the pictures have reached the end, and not before', async function () {
    let ends = 0
    const { tiles } = await grid({
      endAtMs: T0 + 125_000,
      onEndReached: () => {
        ends += 1
      }
    })
    tiles.A.currentTime = 124
    tiles.B.currentTime = 64
    await look()
    expect(ends).equals(0)
    tiles.A.currentTime = 125.3
    tiles.B.currentTime = 65.3
    await look()
    expect(ends).equals(1)
    tiles.A.currentTime = 126
    tiles.B.currentTime = 66
    await look()
    expect(ends).equals(1)
  })

  it('ends once per highlight, though its instant is worked out again', async function () {
    let ends = 0
    const { tiles, rerender } = await grid({
      endAtMs: T0 + 125_000,
      onEndReached: () => {
        ends += 1
      }
    })
    tiles.A.currentTime = 126
    tiles.B.currentTime = 66
    await look()
    expect(ends).equals(1)
    // The page worked its end out again, a little later.
    await rerender({ endAtMs: T0 + 125_400 })
    await look()
    expect(ends).equals(1)
    // Another highlight, once there was none: that one ends.
    await rerender({ endAtMs: null })
    await rerender({ endAtMs: T0 + 125_000 })
    await look()
    expect(ends).equals(2)
  })

  it('never stops a game opened without a highlight', async function () {
    let ends = 0
    const { tiles } = await grid({
      onEndReached: () => {
        ends += 1
      }
    })
    tiles.A.currentTime = 500
    tiles.B.currentTime = 440
    await look()
    expect(ends).equals(0)
  })

  it('lets the end go once the viewer seeks past it', async function () {
    let ends = 0
    const { mc, tiles } = await grid({
      endAtMs: T0 + 125_000,
      onEndReached: () => {
        ends += 1
      }
    })
    await act(async () => {
      mc().skip(10)
    })
    tiles.A.currentTime = 131
    tiles.B.currentTime = 71
    await look()
    expect(ends).equals(0)
  })

  it('keeps its end through a drag that passes it and lets go before it', async function () {
    let ends = 0
    const { mc, tiles } = await grid(
      {
        endAtMs: T0 + 125_000,
        onEndReached: () => {
          ends += 1
        }
      },
      { block: { x: 0, y: 0, w: WIDTH, h: HEIGHT } }
    )
    // A drag along the scrub row past the end, back to before it.
    await act(async () => {
      mc().scrub(T0 + 400_000, false)
      mc().scrub(T0 + 121_000, true)
    })
    tiles.A.currentTime = 126
    tiles.B.currentTime = 66
    await look()
    expect(ends).equals(1)
  })

  it('does not end while a drag along the line is held past it, nor after it lets go there', async function () {
    let ends = 0
    const { mc, tiles } = await grid(
      {
        endAtMs: T0 + 125_000,
        onEndReached: () => {
          ends += 1
        }
      },
      { block: { x: 0, y: 0, w: WIDTH, h: HEIGHT } }
    )
    mc().setTrackRect({ x: WIDTH * 0.1, y: 0, w: WIDTH * 0.8, h: 24 })
    const row = HEIGHT * 0.9
    await act(async () => {
      mc().pressStart(1, WIDTH * 0.5, row, 0)
      mc().pressMove(1, WIDTH * 0.5 + 20, row + 2)
      mc().pressMove(1, WIDTH * 0.7, row + 2)
    })
    // Held there, well past the end, with the pictures there too.
    tiles.A.currentTime = 495
    tiles.B.currentTime = 435
    await look()
    expect(ends, 'held').equals(0)
    await act(async () => {
      mc().pressEnd(1, WIDTH * 0.7, row)
    })
    await look()
    expect(ends, 'let go past it').equals(0)
  })

  for (const how of ['cancelled', 'taken over by a second finger'] as const)
    it(`does not end after a drag past it is ${how}`, async function () {
      let ends = 0
      const { mc, tiles } = await grid(
        {
          endAtMs: T0 + 125_000,
          onEndReached: () => {
            ends += 1
          }
        },
        { block: { x: 0, y: 0, w: WIDTH, h: HEIGHT } }
      )
      mc().setTrackRect({ x: WIDTH * 0.1, y: 0, w: WIDTH * 0.8, h: 24 })
      const row = HEIGHT * 0.9
      await act(async () => {
        mc().pressStart(1, WIDTH * 0.5, row, 0)
        mc().pressMove(1, WIDTH * 0.5 + 20, row + 2)
        mc().pressMove(1, WIDTH * 0.7, row + 2)
      })
      tiles.A.currentTime = 495
      tiles.B.currentTime = 435
      await act(async () => {
        if (how === 'cancelled') mc().pressCancel(1)
        else mc().pressStart(2, WIDTH * 0.5, HEIGHT * 0.5, 0)
      })
      await look()
      expect(ends).equals(0)
    })

  it('ends with the recordings when they all stop before it', async function () {
    this.timeout(8000)
    let ends = 0
    const { mc, tiles } = await grid({
      endAtMs: T0 + 900_000,
      onEndReached: () => {
        ends += 1
      }
    })
    for (const tile of Object.values(tiles)) {
      tile.ended = true
      tile.paused = true
    }
    for (let round = 0; round < 25 && !mc().ended; round++) await look(200)
    await look()
    expect(ends).equals(1)
  })
})

describe('useMultiCam landing its tiles after a viewer’s seek (U10–U17)', function () {
  // The default grid: A, heard, two minutes in at 120 s; B, which started a
  // minute later, at 60 s.
  let stops: Array<() => void> = []
  afterEach(function () {
    for (const stop of stops) stop()
    stops = []
  })

  /**
   * Plays each tile that is playing and has pictures on in real time, at its
   * rate, as a player does: the game moves, and a join is reached.
   */
  let playing = false
  const playOn = (tiles: Record<string, FakeTile>): void => {
    let last = Date.now()
    const timer = setInterval(() => {
      const now = Date.now()
      playing = true
      for (const tile of Object.values(tiles)) {
        if (!tile.paused && tile.readyState >= 3 && tile.seeking !== true)
          tile.currentTime += ((now - last) / 1000) * tile.playbackRate
      }
      playing = false
      last = now
    }, 20)
    stops.push(() => {
      clearInterval(timer)
    })
  }

  /** Every place the grid or the test sends this tile to from now on. */
  const seeksOf = (tile: FakeTile): number[] => {
    const sent: number[] = []
    let at = tile.currentTime
    Object.defineProperty(tile, 'currentTime', {
      configurable: true,
      get: () => at,
      set: (to: number) => {
        at = to
        // Not the picture moving on as it plays (`playOn`).
        if (!playing) sent.push(to)
      }
    })
    return sent
  }

  /** Lets the grid run for this many milliseconds. */
  const wait = async (ms: number): Promise<void> => {
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, ms))
    })
  }

  /** Until the next watchdog look has been and gone. */
  const nextLook = async (): Promise<void> => {
    await ticks(1)
  }

  /** Browser tiles: each holds the whole of its recording. */
  const full = (tiles: Record<string, FakeTile>): void => {
    for (const tile of Object.values(tiles)) fill(tile, [0, 600])
  }

  it('joins a follower 1.4 s out at the open after a step past what the tiles hold, and starts it on the game (U10)', async function () {
    this.timeout(10_000)
    const { mc, tiles } = await grid({}, {}, tiles => {
      fill(tiles.A, [100, 180])
      fill(tiles.B, [40, 120])
    })
    playOn(tiles)
    await act(async () => {
      mc().goTo(T0 + 400_000)
    })
    expect(tiles.A.paused).equals(true)
    // B's player lands 1.4 s short of the moment while the grid holds.
    tiles.B.currentTime = 338.6
    const sent = seeksOf(tiles.B)
    fill(tiles.A, [395, 460])
    fill(tiles.B, [335, 400])
    await until(() => !tiles.A.paused, 3000)
    expect(tiles.A.paused).equals(false)
    expect(tiles.B.paused, 'held at the lead').equals(true)
    expect(tiles.B.currentTime).equals(340 + JOIN_LEAD_SEC)
    expect(sent, 'never sought to the moment').not.include(340)
    // Started once the game reaches its picture.
    await until(() => !tiles.B.paused, 3000)
    expect(tiles.B.paused).equals(false)
    expect(tiles.A.currentTime).greaterThanOrEqual(400 + JOIN_LEAD_SEC - 0.05)
  })

  it('times the landing from the open after a long hold the seek caused (U10a)', async function () {
    this.timeout(20_000)
    const { mc, tiles } = await grid(four, {}, full, ['A', 'B', 'C', 'D'])
    playOn(tiles)
    // Nothing there yet, for nine seconds.
    for (const tile of Object.values(tiles)) fill(tile, [0, 300])
    await act(async () => {
      mc().goTo(T0 + 400_000)
    })
    expect(tiles.A.paused).equals(true)
    await ticks(9)
    expect(tiles.A.paused).equals(true)
    tiles.B.currentTime = 398.6
    const sent = seeksOf(tiles.B)
    full(tiles)
    await until(() => !tiles.A.paused, 3000)
    expect(tiles.B.paused).equals(true)
    expect(tiles.B.currentTime).equals(400 + JOIN_LEAD_SEC)
    expect(sent).not.include(400)

    // Two looks on, long past the window from the seek but inside the
    // window from the open: a second follower 0.7 s out is joined, not
    // nudged.
    await ticks(2)
    tiles.C.currentTime = tiles.A.currentTime - 0.7
    await until(() => tiles.C.paused, 1500)
    expect(tiles.C.paused, 'joined').equals(true)
    expect(tiles.C.playbackRate).equals(1)
    expect(tiles.C.currentTime - tiles.A.currentTime).within(
      0.3,
      JOIN_LEAD_SEC + 0.01
    )
  })

  it('joins a playing follower 0.7 s out inside the window, rather than nudging it (U11)', async function () {
    this.timeout(8000)
    const { mc, tiles } = await grid({}, {}, full)
    playOn(tiles)
    await act(async () => {
      mc().goTo(T0 + 200_000)
    })
    expect(tiles.A.paused).equals(false)
    tiles.B.currentTime = tiles.A.currentTime - 60 - 0.7
    await until(() => tiles.B.paused, 1500)
    expect(tiles.B.paused).equals(true)
    expect(tiles.B.playbackRate).equals(1)
    expect(tiles.B.currentTime - (tiles.A.currentTime - 60)).within(
      0.3,
      JOIN_LEAD_SEC + 0.01
    )
  })

  it('nudges a follower its landing join started 0.6 s behind, and does not join it again (U12)', async function () {
    this.timeout(10_000)
    const { mc, tiles } = await grid({}, {}, full)
    playOn(tiles)
    await act(async () => {
      mc().goTo(T0 + 200_000)
    })
    tiles.B.currentTime = tiles.A.currentTime - 60 - 0.7
    await until(() => tiles.B.paused, 1500)
    expect(tiles.B.paused).equals(true)
    await until(() => !tiles.B.paused, 3000)
    expect(tiles.B.paused).equals(false)
    // It started late.
    tiles.B.currentTime = tiles.A.currentTime - 60 - 0.6
    await nextLook()
    expect(tiles.B.paused, 'not joined again').equals(false)
    expect(tiles.B.playbackRate).greaterThan(1)
  })

  it('starts a landing join whose seek lands half a second late from where it stands, rather than sending it further ahead (U12a)', async function () {
    this.timeout(12_000)
    const { mc, tiles } = await grid({}, {}, full)
    playOn(tiles)
    await act(async () => {
      mc().goTo(T0 + 200_000)
    })
    tiles.B.currentTime = tiles.A.currentTime - 60 - 0.7
    await until(() => tiles.B.paused, 1500)
    expect(tiles.B.paused).equals(true)
    const heldAt = tiles.B.currentTime
    const sent = seeksOf(tiles.B)
    // Its seek is still on its way when the game reaches its picture.
    tiles.B.seeking = true
    await until(() => tiles.A.currentTime - 60 > heldAt + 0.45, 4000)
    expect(tiles.B.paused, 'still loading').equals(true)
    tiles.B.seeking = false
    await until(() => !tiles.B.paused, 500)
    expect(tiles.B.paused, 'started').equals(false)
    expect(sent, 'never sent again').deep.equals([])
  })

  it('sends a landing join further ahead once the game is past it by more than speed closes (U12b)', async function () {
    this.timeout(12_000)
    const { mc, tiles } = await grid({}, {}, full)
    playOn(tiles)
    await act(async () => {
      mc().goTo(T0 + 200_000)
    })
    tiles.B.currentTime = tiles.A.currentTime - 60 - 0.7
    await until(() => tiles.B.paused, 1500)
    const heldAt = tiles.B.currentTime
    const sent = seeksOf(tiles.B)
    tiles.B.seeking = true
    await until(() => sent.length > 0, 5000)
    expect(sent.length).equals(1)
    expect(sent[0] - heldAt).within(
      LANDING_LATE_SEC + 2 * JOIN_LEAD_SEC - 0.05,
      LANDING_LATE_SEC + 2 * JOIN_LEAD_SEC + 0.3
    )
  })

  it(
    'plays a follower on while the heard phone tile is still landing its seek, and lands it by its one join once that is over (U11a)',
    steadily(async function () {
      const { mc, tiles } = await grid()
      playOn(tiles)
      // Looks come about 0.3, 1.3 and 2.3 s after the seek.
      const before = mc().atWallMs
      await until(() => mc().atWallMs !== before, 1500)
      await wait(700)
      await act(async () => {
        mc().goTo(T0 + 200_000)
      })
      expect(tiles.A.paused, 'played straight on').equals(false)
      const held = [tiles.A.pauses, tiles.B.pauses]
      tiles.A.seeking = true
      tiles.B.seeking = true
      await wait(500)
      tiles.B.seeking = false
      await wait(1400)
      expect(tiles.B.pauses, 'never stopped for it').equals(held[1])
      expect(tiles.B.currentTime).greaterThan(141)
      tiles.A.seeking = false
      // Out by less than the steady rule joins: only the landing join, which
      // is still to be had, brings it in.
      tiles.B.currentTime = tiles.A.currentTime - 60 + 0.7
      await until(() => tiles.B.paused, 1500)
      expect(tiles.B.paused, 'joined').equals(true)
      expect(tiles.B.currentTime - (tiles.A.currentTime - 60)).within(
        0.3,
        JOIN_LEAD_SEC + 0.01
      )
      await until(() => !tiles.B.paused, 3000)
      expect(tiles.B.currentTime).closeTo(tiles.A.currentTime - 60, 0.2)
      expect(tiles.A.pauses, 'the heard one plays on').equals(held[0])
    })
  )

  it(
    'joins nobody at an open whose own tile is still landing its seek (U11b)',
    steadily(async function () {
      const { mc, tiles } = await grid()
      playOn(tiles)
      await ticks(1)
      tiles.A.readyState = 2
      await act(async () => {
        mc().goTo(T0 + 200_000)
      })
      await nextLook()
      expect(tiles.A.paused, 'held').equals(true)
      tiles.B.currentTime = 140.7
      tiles.A.seeking = true
      tiles.A.readyState = 4
      await until(() => !tiles.A.paused, 1500)
      expect(tiles.A.paused).equals(false)
      expect(tiles.B.paused, 'left to play').equals(false)
      tiles.A.seeking = false
      await until(() => tiles.B.paused, 1500)
      expect(tiles.B.paused, 'joined once it has landed').equals(true)
    })
  )

  it('nudges a follower 0.4 s out inside the window (U13)', async function () {
    this.timeout(8000)
    const { mc, tiles } = await grid({}, {}, full)
    playOn(tiles)
    await act(async () => {
      mc().goTo(T0 + 200_000)
    })
    tiles.B.currentTime = tiles.A.currentTime - 60 - 0.4
    await nextLook()
    expect(tiles.B.paused).equals(false)
    expect(tiles.B.playbackRate).closeTo(nudgeRate(0.4), 1e-9)
  })

  it('nudges a follower 0.7 s out once the window has passed, and at a cold open (U14)', async function () {
    this.timeout(20_000)
    const { mc, tiles } = await grid({}, {}, full)
    playOn(tiles)
    // The cold open: no seek yet.
    await ticks(2)
    tiles.B.currentTime = tiles.A.currentTime - 60 - 0.7
    await nextLook()
    expect(tiles.B.paused, 'cold open').equals(false)
    expect(tiles.B.playbackRate).closeTo(nudgeRate(0.7), 0.01)

    tiles.B.currentTime = tiles.A.currentTime - 60
    await act(async () => {
      mc().goTo(T0 + 200_000)
    })
    await ticks(LANDING_MS / 1000 + 1)
    tiles.B.currentTime = tiles.A.currentTime - 60 - 0.7
    await nextLook()
    expect(tiles.B.paused, `past ${LANDING_MS} ms`).equals(false)
    expect(tiles.B.playbackRate).closeTo(nudgeRate(0.7), 0.01)
  })

  it('seeks a follower 1.2 s out exactly at the grid’s cold open, as before (U14a)', async function () {
    this.timeout(8000)
    const { tiles } = await grid({}, {}, tiles => {
      fill(tiles.A, [120, 123])
      // Nor does its player say it can play there.
      tiles.A.readyState = 2
      fill(tiles.B, [50, 70])
    })
    await ticks(2)
    expect(tiles.A.paused).equals(true)
    tiles.B.currentTime = 58.8
    fill(tiles.A, [100, 180])
    tiles.A.readyState = 4
    await until(() => !tiles.A.paused, 3000)
    expect(tiles.A.paused).equals(false)
    expect(tiles.B.currentTime).equals(60)
    expect(tiles.B.paused).equals(false)
  })

  it('never joins a starved follower 1.2 s out inside the window (U14b)', async function () {
    this.timeout(10_000)
    const { mc, tiles } = await grid({}, {}, full)
    playOn(tiles)
    await act(async () => {
      mc().goTo(T0 + 200_000)
    })
    tiles.B.readyState = 1
    const sent = seeksOf(tiles.B)
    for (let look = 0; look < 3; look++) {
      // Starved, it stands still while the game goes on: kept 1.2 s out,
      // short of REPLACE_SEC, at every look.
      tiles.B.currentTime = tiles.A.currentTime - 60 - 1.2
      sent.length = 0
      await nextLook()
      expect(tiles.B.paused, `look ${look}`).equals(false)
      expect(sent, `look ${look}`).deep.equals([])
    }
  })

  for (const held of [false, true]) {
    it(`opens with the steady rule after a hold no seek caused, ${LANDING_MS} ms after a seek that ${held ? 'held' : 'did not hold'} the grid (U14c)`, async function () {
      this.timeout(30_000)
      const { mc, tiles } = await grid(four, {}, full, ['A', 'B', 'C', 'D'])
      playOn(tiles)
      if (held) for (const tile of Object.values(tiles)) fill(tile, [0, 100])
      await act(async () => {
        mc().goTo(T0 + 200_000)
      })
      expect(tiles.A.paused).equals(held)
      if (held) {
        full(tiles)
        await until(() => !tiles.A.paused, 3000)
        expect(tiles.A.paused).equals(false)
      }
      await ticks(LANDING_MS / 1000 + 1)
      // D runs dry, and the grid holds.
      const at = tiles.D.currentTime
      fill(tiles.D, [0, at + 0.3])
      await until(() => tiles.A.paused, 1500)
      expect(tiles.A.paused).equals(true)
      const there = tiles.A.currentTime
      tiles.B.currentTime = there - 0.7
      tiles.C.currentTime = there - 1.2
      full(tiles)
      await until(() => !tiles.A.paused, 3000)
      expect(tiles.A.paused).equals(false)
      expect(tiles.B.paused, 'B not joined').equals(false)
      expect(tiles.B.playbackRate).closeTo(nudgeRate(0.7), 0.01)
      expect(tiles.C.paused, 'C not joined').equals(false)
      expect(tiles.C.currentTime, 'C sought exactly').closeTo(there, 0.1)
    })
  }

  it('lets a second seek inside the window join a tile once more (U15)', async function () {
    this.timeout(12_000)
    const { mc, tiles } = await grid({}, {}, full)
    playOn(tiles)
    await act(async () => {
      mc().goTo(T0 + 200_000)
    })
    tiles.B.currentTime = tiles.A.currentTime - 60 - 0.7
    await until(() => tiles.B.paused, 1500)
    expect(tiles.B.paused).equals(true)
    await until(() => !tiles.B.paused, 3000)
    expect(tiles.B.paused).equals(false)

    await act(async () => {
      mc().goTo(T0 + 210_000)
    })
    tiles.B.currentTime = tiles.A.currentTime - 60 - 0.7
    await until(() => tiles.B.paused, 1500)
    expect(tiles.B.paused, 'joined for the second seek').equals(true)
    expect(tiles.B.playbackRate).equals(1)
  })

  /** Two live phone tiles, from the take's start, that say where they end. */
  const live = async (
    endOf: Record<string, () => number>,
    quiet = false
  ): ReturnType<typeof grid> =>
    await grid(
      {
        videos: [liveVideo('A', 0), liveVideo('B', 0)],
        order: ['A', 'B'],
        atMs: T0 + 150_000
      },
      {},
      tiles => {
        for (const [id, tile] of Object.entries(tiles)) {
          tile.duration = Number.POSITIVE_INFINITY
          Object.defineProperty(tile, 'seekableEnd', { get: endOf[id] })
          if (id === 'B' && quiet) Object.assign(tile, { seekableQuiet: true })
          tile.currentTime = 150
        }
      }
    )

  it('fits a join’s lead short of the tile’s seekable end, and its retry and its wait (U16)', async function () {
    this.timeout(12_000)
    let bEnd = 300
    const { tiles } = await live({ A: () => 300, B: () => bEnd })
    await ticks(1)
    expect(tiles.A.paused).equals(false)
    // B is far out, and its newest footage half a second past the moment.
    tiles.A.currentTime = 151
    tiles.B.currentTime = 148
    bEnd = 151.5
    await nextLook()
    expect(tiles.B.paused).equals(true)
    expect(tiles.B.currentTime).closeTo(151 + 0.5 - SEEKABLE_SLACK_SEC, 1e-9)

    // The game passes it before it is ready, and its footage reaches a
    // little further: sent on by all the room there now is, not by twice the
    // lead it was cut to.
    tiles.B.readyState = 2
    bEnd = 153
    tiles.A.currentTime = 151.75
    await wait(150)
    expect(tiles.B.paused).equals(true)
    expect(tiles.B.currentTime).closeTo(153 - SEEKABLE_SLACK_SEC, 1e-9)

    // Again, with no game to follow: started after the fitted lead.
    tiles.B.readyState = 4
    tiles.A.currentTime = 152
    tiles.B.currentTime = 149
    bEnd = 152.5
    await nextLook()
    expect(tiles.B.paused).equals(true)
    expect(tiles.B.currentTime).closeTo(152.25, 1e-9)
    tiles.A.pause()
    await wait(500)
    expect(tiles.B.paused, 'started after the fitted lead').equals(false)
  })

  it('does not send again a joining tile whose footage ends where it waits, and starts it once it is ready (U16b)', async function () {
    this.timeout(12_000)
    let bEnd = 300
    const { tiles } = await live({ A: () => 300, B: () => bEnd })
    await ticks(1)
    // B is far out, and its footage ends just past the moment: no lead.
    tiles.A.currentTime = 151
    tiles.B.currentTime = 148
    bEnd = 151 + SEEKABLE_SLACK_SEC
    // Its seek does not land when the game passes it, nor for longer than a
    // seek's own grace: a phone's player says it is not ready all that time.
    tiles.B.seeking = true
    await nextLook()
    expect(tiles.B.paused).equals(true)
    expect(tiles.B.currentTime).closeTo(151, 1e-9)
    tiles.B.readyState = 2

    const sent = seeksOf(tiles.B)
    const held = tiles.A.pauses
    for (const at of [151.5, 152, 152.5, 153]) {
      tiles.A.currentTime = at
      bEnd = at + SEEKABLE_SLACK_SEC
      await wait(600)
    }
    expect(sent, 'never sent again').deep.equals([])
    expect(tiles.B.paused).equals(true)
    expect(tiles.A.pauses, 'A plays on').equals(held)

    // It lands: started from where it stands.
    tiles.B.seeking = false
    tiles.B.readyState = 4
    await wait(150)
    expect(tiles.B.paused).equals(false)
    expect(sent).deep.equals([])
  })

  it('sends a joining tile on once its footage reaches further, though its footage gave it no lead at first (U16c)', async function () {
    this.timeout(12_000)
    let bEnd = 300
    const { tiles } = await live({ A: () => 300, B: () => bEnd })
    await ticks(1)
    // B's footage ends well behind the moment, as after the viewer's own
    // outage: no lead at all.
    tiles.A.currentTime = 151
    tiles.B.currentTime = 100
    bEnd = 101
    // Its seek does not land: ready there, it would start at once.
    tiles.B.seeking = true
    await nextLook()
    expect(tiles.B.paused).equals(true)
    expect(tiles.B.currentTime).closeTo(151, 1e-9)

    // Not ready there when the game passes it, and its footage arrives.
    tiles.A.currentTime = 152
    bEnd = 300
    await wait(150)
    expect(tiles.B.paused).equals(true)
    expect(tiles.B.currentTime).closeTo(152 + JOIN_LEAD_SEC, 1e-9)
  })

  it('sends a joining tile again when its seek has not landed in JOIN_RESEND_MS, with its footage reaching no further (U16d)', async function () {
    this.timeout(12_000)
    let bEnd = 300
    const { tiles } = await live({ A: () => 300, B: () => bEnd })
    await ticks(1)
    tiles.A.currentTime = 151
    tiles.B.currentTime = 100
    bEnd = 101
    tiles.B.seeking = true
    await nextLook()
    expect(tiles.B.paused).equals(true)
    expect(tiles.B.currentTime).closeTo(151, 1e-9)
    tiles.B.readyState = 2
    playOn(tiles)
    const sent = seeksOf(tiles.B)
    const held = tiles.A.pauses
    await wait(500)
    expect(sent, 'left to the seek it has').deep.equals([])
    await until(() => sent.length > 0, JOIN_RESEND_MS)
    expect(sent.length, 'sent once more').equals(1)
    expect(sent[0]).closeTo(tiles.A.currentTime, 0.1)
    await wait(1000)
    expect(sent.length, 'not on every poll').equals(1)
    expect(tiles.A.pauses, 'A plays on').equals(held)
  })

  it('gives a join its whole lead where the tile’s seekable end has gone quiet (U16a)', async function () {
    this.timeout(8000)
    let bEnd = 300
    const { tiles } = await live({ A: () => 300, B: () => bEnd }, true)
    await ticks(1)
    tiles.A.currentTime = 151
    tiles.B.currentTime = 148
    bEnd = 151.5
    await nextLook()
    expect(tiles.B.paused).equals(true)
    expect(tiles.B.currentTime).closeTo(151 + JOIN_LEAD_SEC, 1e-9)
  })

  it('never joins the heard tile, and keeps parked tiles parked, inside the window (U17)', async function () {
    this.timeout(10_000)
    // B was recording for its first minute only; C not yet.
    const short = { ...video('B', 0), durationSec: 60 }
    const { mc, tiles } = await grid(
      {
        videos: [video('A', 0), short, video('C', 300)],
        order: ['A', 'B', 'C']
      },
      {},
      tiles => {
        full(tiles)
        tiles.B.duration = 60
      },
      ['A', 'B', 'C']
    )
    playOn(tiles)
    await act(async () => {
      mc().goTo(T0 + 200_000)
    })
    const heard = seeksOf(tiles.A)
    for (let look = 0; look < 3; look++) {
      await nextLook()
      expect(tiles.A.paused, `heard, look ${look}`).equals(false)
      expect(tiles.A.playbackRate).equals(1)
      expect(heard, 'the heard tile never moved').deep.equals([])
      expect(mc().tiles.B?.parked).equals('afterEnd')
      expect(tiles.B.paused).equals(true)
      expect(tiles.B.currentTime).equals(60)
      expect(mc().tiles.C?.parked).equals('beforeStart')
      expect(tiles.C.paused).equals(true)
      expect(tiles.C.currentTime).equals(0)
    }
  })

  it('keeps a live tile whose footage has not reached the moment parked, never sought, inside the window (U17)', async function () {
    this.timeout(10_000)
    const dated = (seconds: number): WallMapping =>
      fromFragments(
        Array.from({ length: seconds / 4 }, (unused, index) => ({
          start: index * 4,
          duration: 4,
          programDateTime: T0 + index * 4000
        }))
      )
    const held: Record<string, WallMapping> = { A: dated(300), B: dated(100) }
    const { mc, tiles } = await grid(
      {
        videos: [liveVideo('A', 0), liveVideo('B', 0)],
        order: ['A', 'B'],
        atMs: T0 + 150_000
      },
      { fallbackMapping: id => held[id] ?? null },
      tiles => {
        for (const tile of Object.values(tiles))
          tile.duration = Number.POSITIVE_INFINITY
        fill(tiles.A, [100, 300])
        Object.assign(tiles.A, { seekable: { length: 1, end: () => 300 } })
        fill(tiles.B, [60, 100])
        Object.assign(tiles.B, { seekable: { length: 1, end: () => 100 } })
        tiles.B.currentTime = 99
      }
    )
    playOn(tiles)
    await ticks(1)
    await act(async () => {
      mc().goTo(T0 + 160_000)
    })
    for (let look = 0; look < 3; look++) {
      await nextLook()
      expect(mc().tiles.B?.parked, `look ${look}`).equals('notYet')
      expect(tiles.B.paused).equals(true)
      expect(tiles.B.currentTime, 'never sought').equals(99)
      expect(tiles.A.paused).equals(false)
    }
  })

  /** Two live phone tiles, A and B, whose footage reaches `newest` seconds. */
  const livePhones = async (
    newest: Record<string, number>,
    atSec: number | null,
    before: (tiles: Record<string, FakeTile>) => void = () => undefined
  ): ReturnType<typeof grid> =>
    await grid(
      {
        videos: [liveVideo('A', 0), liveVideo('B', 0)],
        order: ['A', 'B'],
        atMs: atSec == null ? undefined : T0 + atSec * 1000
      },
      {
        fallbackMapping: id =>
          fromFragments(
            Array.from({ length: newest[id] / 4 }, (unused, index) => ({
              start: index * 4,
              duration: 4,
              programDateTime: T0 + index * 4000
            }))
          )
      },
      tiles => {
        for (const [id, tile] of Object.entries(tiles)) {
          tile.duration = Number.POSITIVE_INFINITY
          Object.defineProperty(tile, 'seekableEnd', { get: () => newest[id] })
          tile.currentTime = atSec ?? 0
        }
        before(tiles)
      }
    )

  it('brings a held phone tile to the moment once its footage reaches it, before the grid plays (U18)', async function () {
    this.timeout(12_000)
    const newest = { A: 300, B: 100 }
    const { mc, tiles } = await livePhones(newest, 150)
    tiles.B.currentTime = 99
    playOn(tiles)
    await ticks(1)
    const sent = seeksOf(tiles.B)
    // Past B's footage: B is left where it stands, its player ready there,
    // while A loads.
    tiles.A.readyState = 2
    await act(async () => {
      mc().goTo(T0 + 160_000)
    })
    await nextLook()
    expect(tiles.A.paused).equals(true)
    expect(sent, 'nothing to seek to yet').deep.equals([])
    // B's footage arrives, and then A is ready.
    newest.B = 300
    await nextLook()
    tiles.A.readyState = 4
    await until(() => !tiles.A.paused && !tiles.B.paused, 5000)
    expect(sent, 'sent to the moment, not joined from afar').deep.equals([160])
    expect(tiles.A.paused).equals(false)
    expect(tiles.B.paused).equals(false)
    expect(tiles.B.currentTime).closeTo(tiles.A.currentTime, 0.1)
  })

  it('lands a drag to the live end where every camera has footage, not at the newest camera’s edge (U19)', async function () {
    this.timeout(12_000)
    const { mc, tiles } = await livePhones({ A: 300, B: 280 }, 100)
    playOn(tiles)
    await ticks(1)
    // Each seek of the drag leaves the players loading, and the grid held.
    for (const tile of Object.values(tiles)) tile.readyState = 2
    for (const [sec, final] of [
      [150, false],
      [298, false],
      [298, true]
    ] as const) {
      await act(async () => {
        mc().scrub(T0 + sec * 1000, final)
      })
      await wait(300)
    }
    expect(mc().tiles.B?.parked ?? null, 'B is not left behind').equals(null)
    expect(tiles.B.currentTime).lessThan(280)
    expect(tiles.B.currentTime).equals(tiles.A.currentTime)
  })

  /** These cameras send a segment, four seconds of footage, as it is shot. */
  const keepSending = (newest: Record<string, number>, ids: string[]): void => {
    const timer = setInterval(() => {
      for (const id of ids) newest[id] += 4
    }, 4000)
    stops.push(() => {
      clearInterval(timer)
    })
  }

  it('drags a live game to live from behind a camera that has stopped (U20)', async function () {
    this.timeout(30_000)
    // B is still listed live, its footage stopped at 100 s; the viewer is
    // behind that throughout, from 50 s.
    const newest = { A: 300, B: 100 }
    const { mc, tiles } = await livePhones(newest, 50)
    playOn(tiles)
    keepSending(newest, ['A'])
    await ticks(22)
    expect(tiles.A.currentTime).lessThan(newest.B)
    const live = T0 + (newest.A - LIVE_DELAY_SEC) * 1000
    for (const final of [false, false, true]) {
      await act(async () => {
        mc().scrub(live + 43_000, final)
      })
      // There, or as far past it as the grid has played since.
      expect(mc().atWallMs, 'the bar, at the live point').within(
        live,
        live + 1000
      )
      await wait(300)
    }
    expect(mc().tiles.B?.parked, 'B has no footage there').equals('notYet')
  })

  it('moves to live no further than a camera 55 s behind that keeps sending, and both play on (U20a)', async function () {
    this.timeout(40_000)
    const newest = { A: 300, B: 245 }
    const { mc, tiles } = await livePhones(newest, 150)
    playOn(tiles)
    keepSending(newest, ['A', 'B'])
    await ticks(22)
    const live = T0 + (newest.B - LIVE_DELAY_SEC) * 1000
    await act(async () => {
      mc().scrub(T0 + newest.A * 1000)
    })
    expect(mc().atWallMs, 'at B’s live point').equals(live)
    for (let look = 0; look < 6; look++) {
      await nextLook()
      expect(mc().tiles.B?.parked ?? null, `look ${look}`).equals(null)
      expect(tiles.B.paused, `look ${look}`).equals(false)
    }
  })

  it('counts a camera far behind as sending until it has been seen to stop (U20b)', async function () {
    this.timeout(12_000)
    const newest = { A: 300, B: 240 }
    const { mc, tiles } = await livePhones(newest, 150)
    playOn(tiles)
    await ticks(1)
    await act(async () => {
      mc().scrub(T0 + newest.A * 1000)
    })
    expect(mc().atWallMs).equals(T0 + (newest.B - LIVE_DELAY_SEC) * 1000)
  })

  /**
   * From now on each place this tile is sent to takes its player this long
   * to load, its `readyState` short and its seek under way until then, as a
   * phone's. Every place it is sent to.
   */
  const seekTakes = (tile: FakeTile, ms: number): number[] => {
    const sent: number[] = []
    let at = tile.currentTime
    let landing: ReturnType<typeof setTimeout> | undefined
    Object.defineProperty(tile, 'currentTime', {
      configurable: true,
      get: () => at,
      set: (to: number) => {
        at = to
        if (playing) return
        sent.push(to)
        tile.readyState = 2
        tile.seeking = true
        clearTimeout(landing)
        landing = setTimeout(() => {
          tile.readyState = 4
          tile.seeking = false
          tile.emit('seeked')
        }, ms)
      }
    })
    return sent
  }

  it('times the landing from the open after a hold the seek’s own loading caused, on tiles short only after it (U21)', async function () {
    this.timeout(20_000)
    // Phone tiles: they say only that they are ready, and still say so as
    // the seek is made.
    const { mc, tiles } = await grid(four, {}, undefined, ['A', 'B', 'C', 'D'])
    playOn(tiles)
    await ticks(2)
    await act(async () => {
      mc().goTo(T0 + 400_000)
    })
    expect(tiles.A.paused, 'not held at the seek').equals(false)
    for (const tile of Object.values(tiles)) tile.readyState = 2
    await until(() => tiles.A.paused, 3000)
    expect(tiles.A.paused, 'held once the grace is over').equals(true)
    await ticks(LANDING_MS / 1000)
    tiles.B.currentTime = 399.3
    for (const tile of Object.values(tiles)) tile.readyState = 4
    await until(() => !tiles.A.paused, 3000)
    expect(tiles.A.paused).equals(false)
    expect(tiles.B.paused, 'joined, not nudged').equals(true)
    expect(tiles.B.currentTime).equals(400 + JOIN_LEAD_SEC)
  })

  it('opens with the steady rule after a phone tile that played since the seek runs dry (U21a)', async function () {
    this.timeout(20_000)
    const { mc, tiles } = await grid(four, {}, undefined, ['A', 'B', 'C', 'D'])
    playOn(tiles)
    await ticks(2)
    await act(async () => {
      mc().goTo(T0 + 400_000)
    })
    await ticks(LANDING_MS / 1000 + 1)
    tiles.A.readyState = 2
    await until(() => tiles.A.paused, 1500)
    expect(tiles.A.paused).equals(true)
    tiles.B.currentTime = tiles.A.currentTime - 0.7
    tiles.A.readyState = 4
    await until(() => !tiles.A.paused, 3000)
    expect(tiles.A.paused).equals(false)
    expect(tiles.B.paused, 'not joined').equals(false)
    expect(tiles.B.playbackRate).closeTo(nudgeRate(0.7), 0.01)
  })

  it(
    'opens with the steady rule after a hold for a browser tile attached anew since the seek, which it had not drawn for (U21b)',
    steadily(async function () {
      const ids = ['A', 'B', 'C', 'D']
      const { mc, tiles } = await grid(four, {}, full, ids)
      playOn(tiles)
      await ticks(2)
      await act(async () => {
        mc().goTo(T0 + 400_000)
      })
      // C's element is replaced before it draws, and is long in loading.
      const again = new FakeTile()
      fill(again, [0, 1])
      tiles.C = again
      await act(async () => {
        mc().takeElement('C')(again)
        mc().attached('C', again, mc().attaching('C'))
      })
      await ticks(LANDING_MS / 1000 + 1)
      expect(tiles.A.paused, 'the others play on').equals(false)
      // It joins in, and goes short where it waits, before it has played.
      fill(again, [0, 600])
      await ticks(1)
      expect(again.plays, 'joining').equals(0)
      fill(again, [0, again.currentTime + 0.1])
      await until(() => tiles.A.paused, 1500)
      expect(tiles.A.paused, 'held for it').equals(true)
      tiles.B.currentTime = tiles.A.currentTime - 0.7
      fill(again, [0, 600])
      await until(() => !tiles.A.paused, 3000)
      expect(tiles.A.paused).equals(false)
      expect(tiles.B.paused, 'not joined').equals(false)
      expect(tiles.B.playbackRate).closeTo(nudgeRate(0.7), 0.01)
    })
  )

  /**
   * Seeks these tiles past what they hold, and has every player land 4 s
   * short of the moment, 400 s, before the grid opens.
   */
  const landShort = async (
    mc: () => MultiCam,
    tiles: Record<string, FakeTile>,
    ready: string[]
  ): Promise<void> => {
    for (const tile of Object.values(tiles)) fill(tile, [0, 300])
    await act(async () => {
      mc().goTo(T0 + 400_000)
    })
    await ticks(3)
    expect(tiles.A.paused).equals(true)
    for (const id of ready) {
      tiles[id].currentTime = 396
      fill(tiles[id], [390, 600])
    }
  }

  it('never joins a lone angle at the open, however far off it landed (U22)', async function () {
    this.timeout(20_000)
    const { mc, tiles } = await grid(
      { videos: [video('A', 0)], order: ['A'] },
      {},
      full,
      ['A']
    )
    playOn(tiles)
    await landShort(mc, tiles, ['A'])
    await until(() => !tiles.A.paused, 1500)
    expect(tiles.A.paused).equals(false)
    expect(tiles.A.currentTime).within(400, 400.1)
    const held = tiles.A.pauses
    await ticks(2)
    expect(tiles.A.pauses, 'plays on').equals(held)
    expect(mc().waiting).equals(false)
  })

  it('leaves the heard tile playing at the open when every tile landed 4 s off, and joins the others to it (U22a)', async function () {
    this.timeout(20_000)
    const { mc, tiles } = await grid(four, {}, full, ['A', 'B', 'C', 'D'])
    playOn(tiles)
    await landShort(mc, tiles, ['A', 'B', 'C', 'D'])
    await until(() => !tiles.A.paused, 1500)
    expect(tiles.A.paused, 'the heard tile plays').equals(false)
    expect(tiles.A.currentTime).within(400, 400.1)
    for (const id of ['B', 'C', 'D']) {
      expect(tiles[id].paused, `${id} joins`).equals(true)
      expect(tiles[id].currentTime).equals(400 + JOIN_LEAD_SEC)
    }
    const held = tiles.A.pauses
    await ticks(2)
    expect(tiles.A.pauses, 'never held again').equals(held)
    for (const id of ['B', 'C', 'D']) {
      expect(tiles[id].paused, `${id} started`).equals(false)
      expect(tiles[id].currentTime).closeTo(tiles.A.currentTime, 0.1)
    }
  })

  it('leaves one tile playing at the open when the heard one is left out and the rest landed 4 s off (U22b)', async function () {
    this.timeout(30_000)
    const { mc, tiles } = await grid(four, {}, full, ['A', 'B', 'C', 'D'])
    playOn(tiles)
    await landShort(mc, tiles, ['B', 'C', 'D'])
    // A never fills, and the grid goes without it.
    await until(() => !tiles.B.paused, LEAVE_OUT_MS + 2000)
    expect(tiles.A.paused).equals(true)
    expect(tiles.B.paused).equals(false)
    expect(tiles.C.paused, 'C joins').equals(true)
    expect(tiles.D.paused, 'D joins').equals(true)
    const held = tiles.B.pauses
    await ticks(2)
    expect(tiles.B.pauses, 'plays on').equals(held)
  })

  /** B on Safari's own HLS, about to be joined ahead of what it holds. */
  const safariJoin = async (
    loadsInMs: number
  ): Promise<{ tiles: Record<string, FakeTile>; held: number }> => {
    const { mc, tiles } = await grid({}, {}, tiles => {
      full(tiles)
      tiles.B.src = 'https://media/B.m3u8'
    })
    playOn(tiles)
    await act(async () => {
      mc().goTo(T0 + 200_000)
    })
    seekTakes(tiles.B, loadsInMs)
    playing = true
    tiles.B.currentTime = tiles.A.currentTime - 60 - 0.7
    playing = false
    // Paused, it holds half a second past where it stood.
    fill(tiles.B, [100, tiles.B.currentTime + 1.1])
    // Before the join: a dry check can come right after it.
    const held = tiles.A.pauses
    await until(() => tiles.B.paused, 1500)
    return { tiles, held }
  }

  it('does not stop the grid for the landing join of a tile Safari plays (U23)', async function () {
    this.timeout(12_000)
    const { tiles, held } = await safariJoin(700)
    expect(tiles.B.paused, 'joined').equals(true)
    await wait(700)
    fill(tiles.B, [tiles.B.currentTime, tiles.B.currentTime + 0.5])
    await until(() => !tiles.B.paused, 2000)
    expect(tiles.B.paused, 'started on the game').equals(false)
    expect(tiles.B.currentTime).closeTo(tiles.A.currentTime - 60, 0.1)
    expect(tiles.A.pauses, 'A was never held').equals(held)
  })

  it('stops the grid for a tile Safari plays that has not loaded by the time its landing join is given up (U23a)', async function () {
    this.timeout(12_000)
    const { tiles, held } = await safariJoin(60_000)
    await wait(SEEK_GRACE_MS - 200)
    expect(tiles.A.pauses, 'not within the grace').equals(held)
    await until(() => tiles.A.paused, (JOIN_LEAD_SEC + LANDING_LATE_SEC) * 1000)
    expect(tiles.A.paused).equals(true)
    // It loads, and lands 0.7 s off once more. It has had its landing join:
    // the grid opens with it playing, and speed brings it in.
    await ticks(1)
    playing = true
    tiles.B.currentTime = tiles.A.currentTime - 60 - 0.7
    playing = false
    fill(tiles.B, [100, 300])
    tiles.B.seeking = false
    tiles.B.readyState = 4
    await until(() => !tiles.A.paused, 3000)
    expect(tiles.A.paused, 'plays again').equals(false)
    expect(tiles.B.paused, 'not joined again').equals(false)
    await nextLook()
    expect(tiles.B.paused, 'nor at the next look').equals(false)
    expect(tiles.B.playbackRate).greaterThan(1)
  })

  it('leaves a tile its capped join started 1.8 s behind to speed, and joins it again only once its footage gives it the lead (U24)', async function () {
    this.timeout(20_000)
    let roomSec = 100
    let gameSec = (): number => 150
    const { tiles } = await live({
      A: () => 1000,
      // A hair slower than the game, so its room never grows by a rounding.
      B: () => gameSec() + roomSec - (gameSec() - 150) / 1000
    })
    gameSec = () => tiles.A.currentTime
    playOn(tiles)
    await ticks(1)
    const sent = seekTakes(tiles.B, 1900)
    // Far out, with footage a tenth of a second past the join's slack.
    playing = true
    tiles.B.currentTime = tiles.A.currentTime - 3
    playing = false
    roomSec = SEEKABLE_SLACK_SEC + 0.1
    await until(() => tiles.B.paused, 1500)
    expect(tiles.B.paused).equals(true)
    const held = tiles.A.pauses
    await until(() => !tiles.B.paused, 3000)
    expect(tiles.B.paused).equals(false)
    expect(tiles.A.currentTime - tiles.B.currentTime).within(1.7, 2)
    expect(sent.length).equals(1)
    // Look after look: never sought or stopped again, and closing by speed.
    for (let look = 0; look < 4; look++) {
      await nextLook()
      expect(sent.length, `look ${look}`).equals(1)
      expect(tiles.B.paused, `look ${look}`).equals(false)
      expect(tiles.B.playbackRate, `look ${look}`).greaterThan(1)
    }
    expect(tiles.A.currentTime - tiles.B.currentTime).lessThan(1.4)
    expect(tiles.A.pauses, 'A plays on').equals(held)

    // Out again, with footage to spare now: joined, and lands on the game.
    roomSec = 100
    playing = true
    tiles.B.currentTime = tiles.A.currentTime - 2.5
    playing = false
    await until(() => tiles.B.paused, 1500)
    expect(sent.length).equals(2)
    // By as long a lead as its last seek took: one seek, and it is there.
    await until(() => !tiles.B.paused, 6000)
    expect(sent.length, 'sent once').equals(2)
    expect(tiles.A.currentTime - tiles.B.currentTime).lessThan(0.2)
  })

  /** Joins' own timers, which can sleep as a browser's do in a hidden page. */
  const joinTimers = (): { asleep: boolean; restore: () => void } => {
    const own = globalThis.setInterval
    const scope = globalThis as unknown as {
      setInterval: (run: () => void, ms: number) => unknown
    }
    const timers = {
      asleep: false,
      restore: () => {
        scope.setInterval = own
      }
    }
    scope.setInterval = (run, ms) =>
      own(
        ms === 30
          ? () => {
              if (!timers.asleep) run()
            }
          : run,
        ms
      )
    return timers
  }

  for (const [loadsMs, leadSec] of [
    [1000, JOIN_LEAD_SEC],
    [20_000, JOIN_LEAD_SEC * 4]
  ]) {
    it(
      `joins a tile again at the next look, ${leadSec} s ahead, when its join's timer ran a minute late and it had loaded in ${loadsMs} ms (U24a)`,
      steadily(async function () {
        const joins = joinTimers()
        try {
          const { tiles } = await grid({}, {}, full)
          playOn(tiles)
          await ticks(1)
          const sent = seekTakes(tiles.B, loadsMs)
          playing = true
          tiles.B.currentTime = tiles.A.currentTime - 60 - 3
          playing = false
          joins.asleep = true
          await until(() => tiles.B.paused, 1500)
          expect(sent.length, 'joined').equals(1)
          await wait(58_000)
          joins.asleep = false
          await until(() => !tiles.B.paused, 200)
          expect(tiles.B.paused, 'started').equals(false)
          const behind = tiles.A.currentTime - 60 - tiles.B.currentTime
          expect(behind).greaterThan(50)
          expect(sent.length).equals(1)
          await until(() => sent.length > 1, 1500)
          expect(sent.length, 'joined at the next look').equals(2)
          expect(sent[1] - (tiles.A.currentTime - 60)).closeTo(leadSec, 0.1)
        } finally {
          joins.restore()
        }
      })
    )
  }

  for (const asleep of [false, true]) {
    it(
      `times a capped join's load to the ready that lasted, when its player went short in between${asleep ? ' and the join could only hear of it' : ''} (U24b)`,
      steadily(async function () {
        const joins = joinTimers()
        try {
          let gameSec = (): number => 150
          let roomSec = 100
          const { tiles } = await live({
            A: () => 1000,
            B: () => gameSec() + roomSec - (gameSec() - 150) / 1000
          })
          gameSec = () => tiles.A.currentTime
          playOn(tiles)
          await ticks(1)
          tiles.B.currentTime = tiles.A.currentTime - 3
          // A lead of a second: ready there before the game comes, and short
          // again by then.
          roomSec = SEEKABLE_SLACK_SEC + 1
          const sent = seeksOf(tiles.B)
          await until(() => sent.length > 0, 1500)
          expect(tiles.B.paused, 'joining').equals(true)
          const held = tiles.A.pauses
          tiles.B.readyState = 2
          tiles.B.seeking = true
          joins.asleep = asleep
          await wait(300)
          tiles.B.readyState = 4
          tiles.B.seeking = false
          tiles.B.emit('seeked')
          await wait(300)
          // A phone's handle says so just before its state follows.
          tiles.B.emit('waiting')
          tiles.B.readyState = 2
          await wait(1700)
          tiles.B.readyState = 4
          tiles.B.emit('canplay')
          joins.asleep = false
          await until(() => !tiles.B.paused, 300)
          expect(tiles.B.paused, 'started').equals(false)
          expect(tiles.A.currentTime - tiles.B.currentTime).within(1.1, 1.6)
          for (let look = 0; look < 4; look++) {
            await nextLook()
            expect(sent.length, `look ${look}`).equals(1)
            expect(tiles.B.paused, `look ${look}`).equals(false)
            expect(tiles.B.playbackRate, `look ${look}`).greaterThan(1)
          }
          expect(tiles.A.pauses, 'A plays on').equals(held)
        } finally {
          joins.restore()
        }
      })
    )
  }

  it('puts a tile still joining back on the moment as slow motion begins (U25)', async function () {
    this.timeout(12_000)
    const { mc, tiles } = await grid({}, {}, () => undefined, ['A', 'B'])
    playOn(tiles)
    await act(async () => {
      mc().goTo(T0 + 200_000)
    })
    seekTakes(tiles.B, 900)
    playing = true
    tiles.B.currentTime = tiles.A.currentTime - 60 - 0.8
    playing = false
    await until(() => tiles.B.paused, 1500)
    expect(tiles.B.paused, 'joining').equals(true)
    // Once while its seek is still landing, and once after.
    for (const waited of [300, 1000]) {
      await wait(waited)
      await act(async () => {
        expect(mc().beginSlow()).equals(true)
      })
      await wait(2000)
      expect(tiles.B.paused, `crawls, ${waited} ms in`).equals(false)
      expect(tiles.B.currentTime, `${waited} ms in`).closeTo(
        tiles.A.currentTime - 60,
        0.3
      )
      await act(async () => {
        mc().endSlow()
      })
      await act(async () => {
        mc().goTo(T0 + 220_000)
      })
      playing = true
      tiles.B.readyState = 4
      tiles.B.seeking = false
      tiles.B.currentTime = tiles.A.currentTime - 60 - 0.8
      playing = false
      await until(() => tiles.B.paused, 1500)
      expect(tiles.B.paused, 'joining again').equals(true)
    }
  })

  it('sends a phone tile that loads after the gate’s first look to the moment, before the grid plays (U26)', async function () {
    this.timeout(20_000)
    const newest = { A: 300, B: 300 }
    // A cold open: no moment yet, and B still loading.
    const { mc, tiles } = await livePhones(newest, null, tiles => {
      tiles.B.readyState = 0
      tiles.B.currentTime = 0
    })
    playOn(tiles)
    await until(() => mc().atWallMs != null, LIVE_OPEN_WAIT_MS + 2000)
    const opening = 300 - LIVE_DELAY_SEC
    expect(mc().atWallMs).equals(T0 + opening * 1000)
    await wait(300)
    expect(tiles.A.paused, 'waiting for B').equals(true)
    // It loads, and its handle reads where its source opened.
    tiles.B.currentTime = 290
    tiles.B.readyState = 4
    const sent = seeksOf(tiles.B)
    await until(() => sent.length > 0, 1500)
    expect(sent, 'sent to the moment').deep.equals([opening])
    expect(tiles.A.paused, 'while the grid is held').equals(true)
    await until(() => !tiles.A.paused, 3000)
    expect(tiles.A.paused).equals(false)
    expect(sent, 'and only once').deep.equals([opening])
    expect(tiles.B.currentTime).closeTo(tiles.A.currentTime, 0.1)
  })

  it('keeps a tile at the far side of a hole waiting there inside the window, and starts it where it stands (U17)', async function () {
    this.timeout(15_000)
    // B's camera was away for 8 s after its first 100 s.
    const fragments = (holeAtSec: number, holeSec: number): WallMapping =>
      fromFragments(
        Array.from({ length: 100 }, (unused, index) => ({
          start: index * 4,
          duration: 4,
          programDateTime:
            T0 + index * 4000 + (index * 4 >= holeAtSec ? holeSec * 1000 : 0)
        }))
      )
    const held: Record<string, WallMapping> = {
      A: fragments(400, 0),
      B: fragments(100, 8)
    }
    const { mc, tiles } = await grid(
      {
        videos: [liveVideo('A', 0), liveVideo('B', 0)],
        order: ['A', 'B'],
        atMs: T0 + 90_000
      },
      { fallbackMapping: id => held[id] ?? null },
      tiles => {
        for (const tile of Object.values(tiles)) {
          tile.duration = Number.POSITIVE_INFINITY
          fill(tile, [0, 400])
          Object.assign(tile, { seekable: { length: 1, end: () => 400 } })
        }
      }
    )
    playOn(tiles)
    await ticks(1)
    await act(async () => {
      mc().goTo(T0 + 105_000)
    })
    // Inside its hole: it waits at its first picture after it.
    await nextLook()
    expect(tiles.B.paused).equals(true)
    expect(tiles.B.currentTime).equals(100)
    expect(mc().tiles.B?.parked ?? null).equals(null)
    // And starts from there when the game reaches it, three seconds on.
    await until(() => !tiles.B.paused, 5000)
    expect(tiles.B.paused).equals(false)
    expect(tiles.A.currentTime).greaterThanOrEqual(107)
    expect(tiles.B.currentTime).closeTo(100, 1)
  })
})

describe('a tile a hole away from the moment', function () {
  const T0 = Date.parse('2026-05-01T18:00:00.000Z')
  const on = (anchors: WallAnchor[]): AngleVideo => {
    const mapping = fromAnchors(anchors)
    return {
      startAt: new Date(T0).toISOString(),
      syncOffsetSec: 0,
      durationSec: null,
      clock: () => mapping
    }
  }

  it('says a tile that played on over a hole is a hole away from the moment, and no other', function () {
    const video = on([
      [0, T0],
      [100_000, T0 + 108_000]
    ])
    // Just before the hole, the tile a second on, past it: a second apart in
    // media, 8 s apart on the wall.
    expect(acrossHole(video, 100.5, T0 + 99_500, 2)).equals(true)
    // Inside the hole, at its far side.
    expect(acrossHole(video, 100, T0 + 103_000, 2)).equals(true)
    // At the moment, before the hole or after it.
    expect(acrossHole(video, 99.5, T0 + 99_500, 2)).equals(false)
    expect(acrossHole(video, 102, T0 + 110_000, 2)).equals(false)
    // Far from the moment in its own media: not this question at all.
    expect(acrossHole(video, 10, T0 + 99_500, 3)).equals(false)
    // Behind the moment, still before its hole: the probes look forward.
    expect(acrossHole(video, 99, T0 + 108_500, 2)).equals(false)
  })

  it('finds no hole for a tile at one point out of line', function () {
    const video = on([
      [0, T0],
      [200_000, T0 + 202_000],
      [200_500, T0 + 200_500]
    ])
    expect(acrossHole(video, 200, T0 + 200_000, 2)).equals(false)
  })
})

describe('useMultiCam opening a tile’s source at its moment (openingSec)', function () {
  it('opens a recorded angle where its restore will put it, and marks nothing as restoring', async function () {
    const { mc, tiles } = await grid()
    // Two minutes into the take: A two minutes in, B (a minute later) one.
    expect(mc().openingSec('A')).equals(120)
    expect(mc().openingSec('B')).equals(60)
    // Asked at every render, as the tiles ask it: no tile is held out of
    // the clock as restoring, so the pause still stops where they stand.
    for (let render = 0; render < 3; render++) {
      mc().openingSec('A')
      mc().openingSec('B')
    }
    tiles.A.currentTime = 120.8
    tiles.B.currentTime = 60.8
    await act(async () => {
      mc().toggle()
    })
    expect(mc().atWallMs).closeTo(T0 + 120_800, 1e-3)
  })

  it('answers what attaching answers, and the attach that follows lands as without it', async function () {
    const { mc } = await grid()
    const fresh = new FakeTile()
    let opening: number | null = null
    let toSec: number | null = null
    await act(async () => {
      opening = mc().openingSec('B')
      mc().takeElement('B')(fresh)
      toSec = mc().attaching('B')
      mc().attached('B', fresh, toSec)
    })
    expect(opening).equals(60)
    expect(toSec).equals(60)
    expect(fresh.currentTime).equals(60)
  })

  it('opens an angle outside the moment, or one that cannot be placed, as before', async function () {
    // Thirty seconds in: B had not started.
    const early = await grid({ atMs: T0 + 30_000 })
    expect(early.mc().openingSec('A')).equals(30)
    expect(early.mc().openingSec('B')).equals(null)
    expect(early.mc().openingSec('nowhere')).equals(null)
    await act(async () => {
      root?.unmount()
    })
    host?.remove()
    // Past A's end: its ten minutes ran out half a minute before, and B's,
    // a minute later to start, still run.
    const late = await grid({ atMs: T0 + 630_000 })
    expect(late.mc().openingSec('A')).equals(null)
    expect(late.mc().openingSec('B')).equals(570)
    await act(async () => {
      root?.unmount()
    })
    host?.remove()
    const unplaced = await grid({
      videos: [{ ...video('A', 0), startAt: null }, video('B', 60)]
    })
    expect(unplaced.mc().openingSec('A')).equals(null)
    expect(unplaced.mc().openingSec('B')).equals(60)
  })

  it('opens an angle the moment is at the end of a second short of its end', async function () {
    // Ten minutes in: A's ten minutes end there; B's, a minute later, run.
    const { mc } = await grid({ atMs: T0 + 600_000 })
    expect(mc().openingSec('A')).equals(599)
    expect(mc().openingSec('B')).equals(540)
    // The restore still puts it at the end itself.
    expect(mc().attaching('A')).equals(600)
  })

  it('leaves a live angle to join at its live point, while its restore still sends it to the moment', async function () {
    const { mc } = await grid({
      videos: [video('A', 0), liveVideo('B', 60)]
    })
    expect(mc().openingSec('A')).equals(120)
    expect(mc().openingSec('B')).equals(null)
    // As on base: in range, so `attaching` sends it there and `attached`
    // writes it.
    const fresh = new FakeTile()
    let toSec: number | null = null
    await act(async () => {
      mc().takeElement('B')(fresh)
      toSec = mc().attaching('B')
      mc().attached('B', fresh, toSec)
    })
    expect(toSec).equals(60)
    expect(fresh.currentTime).equals(60)
  })

  it('opens as before with no moment to restore to', async function () {
    // A live take opened with no moment named has none until its tiles say
    // where they are.
    const { mc } = await grid({
      videos: [video('A', 0), liveVideo('B', 60)],
      atMs: undefined
    })
    expect(mc().atWallMs).equals(null)
    expect(mc().openingSec('A')).equals(null)
    expect(mc().openingSec('B')).equals(null)
  })
})

describe('useMultiCam in a hidden page (#709)', function () {
  onSteadyClock({ holdTimeouts: true })

  /** A tile that plays by the clock and sends its events as a browser does. */
  class EventTile extends FakeTile {
    plays = 0
    /** How many times it has been sent somewhere. */
    seeks = 0
    private readonly heard = new Map<string, Array<() => void>>()

    constructor() {
      super()
      let at = 0
      let since = Date.now()
      const settle = (): void => {
        const now = Date.now()
        if (!this.paused && this.readyState > 2) at += (now - since) / 1000
        since = now
      }
      let paused = true
      Object.defineProperty(this, 'paused', {
        get: () => paused,
        set: (next: boolean) => {
          if (next === paused) return
          settle()
          paused = next
        }
      })
      Object.defineProperty(this, 'currentTime', {
        get: () => {
          settle()
          return at
        },
        set: (to: number) => {
          settle()
          this.seeks += 1
          at = to
        }
      })
    }

    async play(): Promise<void> {
      this.plays += 1
      if (!this.paused) return
      this.paused = false
      this.send('play')
    }

    pause(): void {
      if (this.paused) return
      super.pause()
      this.send('pause')
    }

    /** Tells the listeners, after the call that caused it. */
    send(type: VideoEventName): void {
      queueMicrotask(() => {
        for (const listener of this.heard.get(type) ?? []) listener()
      })
    }

    addEventListener(type: VideoEventName, listener: () => void): void {
      this.heard.set(type, [...(this.heard.get(type) ?? []), listener])
    }
  }

  let visibility: 'visible' | 'hidden' = 'visible'
  let original: PropertyDescriptor | undefined
  beforeEach(function () {
    visibility = 'visible'
    original = Object.getOwnPropertyDescriptor(document, 'visibilityState')
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      get: () => visibility
    })
  })
  afterEach(function () {
    if (original == null) Reflect.deleteProperty(document, 'visibilityState')
    else Object.defineProperty(document, 'visibilityState', original)
  })

  /** Hides or shows the page. */
  const turn = async (to: 'visible' | 'hidden'): Promise<void> => {
    await act(async () => {
      visibility = to
      document.dispatchEvent(new window.Event('visibilitychange'))
    })
  }

  /** Lets the grid run `ms`. */
  const run = async (ms: number): Promise<void> => {
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, ms))
    })
  }

  interface Playing {
    mc: () => MultiCam
    a: EventTile
    b: EventTile
  }

  /** A grid playing A, heard, and B beside it when `both`. */
  const playing = async (
    both = false,
    options: Partial<MultiCamOptions> = {},
    patch: Partial<MultiCamProps> = {}
  ): Promise<Playing> => {
    const a = new EventTile()
    const b = new EventTile()
    const { mc } = await grid(
      {
        videos: both ? [video('A', 0), video('B', 60)] : [video('A', 0)],
        order: both ? ['A', 'B'] : ['A'],
        ...patch
      },
      options,
      tiles => {
        tiles.A = a
        if (both) tiles.B = b
        else delete (tiles as Partial<Record<string, FakeTile>>).B
      }
    )
    await until(() => !a.paused && (!both || !b.paused))
    expect(a.paused, 'opened').equals(false)
    return { mc, a, b }
  }

  /** The same, given way: hidden, then A paused by something else. */
  const givenWay = async (
    both = false,
    options: Partial<MultiCamOptions> = {}
  ): Promise<Playing> => {
    const made = await playing(both, options)
    await turn('hidden')
    await act(async () => {
      made.a.pause()
    })
    await run(1200)
    expect(made.a.paused, 'gave way').equals(true)
    return made
  }

  it('leaves the sound to another tab whose video paused it, instead of the two pausing each other (U1)', async function () {
    this.timeout(12_000)
    const { mc, a, b } = await playing(true)
    await turn('hidden')
    // The other tab, on show: iOS gives one tab the sound, so each player
    // that starts pauses the other tab's, this hidden one's about 100 ms
    // after its own start. The other's grid plays again at its next look.
    let otherPlaying = false
    let interrupted = 0
    a.addEventListener('play', () => {
      if (otherPlaying) interrupted += 1
      otherPlaying = false
      setTimeout(() => {
        a.pause()
      }, 100)
    })
    const look = (): void => {
      if (otherPlaying) return
      otherPlaying = true
      a.pause()
    }
    look()
    const other = setInterval(look, WATCHDOG_MS)
    const plays = a.plays
    try {
      await run(6000)
    } finally {
      clearInterval(other)
    }
    expect(interrupted, 'the other tab interrupted').equals(0)
    expect(a.plays, 'played again').equals(plays)
    expect([a.paused, b.paused]).deep.equals([true, true])
    expect([...mc().intents.current.values()]).deep.equals([false, false])
  })

  it('plays on from where it stopped as soon as its page is shown (U2)', async function () {
    this.timeout(6000)
    const { mc, a, b } = await playing(true)
    await turn('hidden')
    // B plays on past A until the grid looks, later in a hidden page.
    await act(async () => {
      a.pause()
      b.currentTime += 0.6
    })
    const at = a.currentTime
    expect(b.currentTime + 60 - at, 'B ahead').greaterThan(0.5)
    await run(1200)
    expect([a.paused, b.paused], 'gave way').deep.equals([true, true])
    expect([...mc().intents.current.values()]).deep.equals([false, false])
    expect(a.currentTime, 'A is not moved').equals(at)
    // B starts a minute into the take.
    expect(b.currentTime + 60, 'B is put back').closeTo(at, 0.01)
    expect(mc().atWallMs, 'the clock').closeTo(T0 + at * 1000, 10)
    await turn('visible')
    expect([a.paused, b.paused]).deep.equals([false, false])
    expect(a.currentTime).closeTo(at, 0.2)
    expect(b.currentTime + 60).closeTo(a.currentTime, 0.1)
  })

  it('moves a lone tile nowhere as it gives way and plays on (U2)', async function () {
    this.timeout(8000)
    const { mc, a } = await playing()
    await turn('hidden')
    const { seeks, plays, pauses } = a
    await act(async () => {
      a.pause()
    })
    await run(1200)
    expect([...mc().intents.current.values()]).deep.equals([false])
    // The one pause is the other tab's.
    expect([a.seeks, a.plays, a.pauses]).deep.equals([seeks, plays, pauses + 1])
    await turn('visible')
    await run(1200)
    expect(a.paused).equals(false)
    expect([...mc().intents.current.values()]).deep.equals([true])
    expect([a.seeks, a.plays, a.pauses]).deep.equals([
      seeks,
      plays + 1,
      pauses + 1
    ])
  })

  it('plays every tile once the heard one is played from outside, and for no other (U3)', async function () {
    this.timeout(8000)
    const { mc, a, b } = await givenWay(true)
    // They say what they hold, as a browser's tiles do: one that does not is
    // a phone's, and the gate moves it back first and waits for it (U18).
    fill(a, [0, 600])
    fill(b, [0, 600])
    await act(async () => {
      await b.play()
    })
    await run(1200)
    expect(a.paused, 'the other tile starts nothing').equals(true)
    await act(async () => {
      b.pause()
      await a.play()
    })
    await run(1200)
    expect([a.paused, b.paused]).deep.equals([false, false])
    expect([...mc().intents.current.values()]).deep.equals([true, true])
  })

  it('plays on hidden while nothing else pauses it, through its own holds (U4)', async function () {
    this.timeout(12_000)
    const { a } = await playing()
    await turn('hidden')
    await run(3100)
    expect(a.paused).equals(false)
    a.readyState = 2
    fill(a, [0, a.currentTime])
    await run(600)
    expect(a.paused, 'held, short of pictures').equals(true)
    a.readyState = 4
    fill(a, [0, 600])
    await run(1200)
    expect(a.paused, 'started again').equals(false)
  })

  it('plays a tile paused from outside again while its page is on show (U5)', async function () {
    this.timeout(5000)
    const { a } = await playing()
    await act(async () => {
      a.pause()
    })
    await run(1200)
    expect(a.paused).equals(false)
  })

  it('plays a tile again after a reload, hidden (U6)', async function () {
    this.timeout(8000)
    const { a } = await playing()
    await turn('hidden')
    // `load()` pauses without a `pause` event.
    await act(async () => {
      a.paused = true
      a.readyState = 0
      a.send('emptied')
    })
    await run(500)
    a.readyState = 4
    await run(2200)
    expect(a.paused).equals(false)
  })

  it('plays a live tile again after it ran out of footage, hidden (U7)', async function () {
    this.timeout(8000)
    const { a } = await playing(false, {}, { videos: [liveVideo('A', 0)] })
    let newest = a.currentTime
    a.duration = Number.POSITIVE_INFINITY
    Object.assign(a, { seekable: { length: 1, end: () => newest } })
    await turn('hidden')
    await act(async () => {
      a.ended = true
      a.pause()
      a.send('ended')
    })
    await run(1200)
    a.ended = false
    newest += 60
    await until(() => !a.paused, 4000)
    expect(a.paused).equals(false)
  })

  it('starts no tile handed a new source while it gives way (U8)', async function () {
    this.timeout(6000)
    const { mc } = await givenWay()
    const next = new EventTile()
    await act(async () => {
      mc().takeElement('A')(null)
      mc().takeElement('A')(next)
      mc().attached('A', next, mc().attaching('A'))
    })
    await run(1200)
    expect(next.plays).equals(0)
    expect(next.paused).equals(true)
  })

  it('stays paused by the viewer when its page is shown (U9)', async function () {
    this.timeout(6000)
    const { mc, a } = await playing()
    await act(async () => {
      mc().toggle()
    })
    await turn('hidden')
    await run(1200)
    await turn('visible')
    await run(1200)
    expect(a.paused).equals(true)
  })

  it('gives way while also short of pictures, and stays so once full (U10)', async function () {
    this.timeout(6000)
    const { a } = await playing()
    await turn('hidden')
    const plays = a.plays
    await act(async () => {
      a.readyState = 2
      fill(a, [0, a.currentTime])
      a.pause()
    })
    await run(DRY_CHECK_MS + 100)
    a.readyState = 4
    fill(a, [0, 600])
    await run(2200)
    expect(a.plays).equals(plays)
    expect(a.paused).equals(true)
  })

  it('never gives way where there is no page, as in the phone app (U11)', async function () {
    this.timeout(6000)
    const { a } = await playing()
    const page = Object.getOwnPropertyDescriptor(globalThis, 'document')!
    Object.defineProperty(globalThis, 'document', {
      configurable: true,
      value: undefined
    })
    try {
      a.pause()
      await run(1500)
    } finally {
      Object.defineProperty(globalThis, 'document', page)
    }
    expect(a.paused).equals(false)
  })

  it('draws its readout while it gives way (U12)', async function () {
    this.timeout(6000)
    setTracing(true)
    try {
      const { mc } = await givenWay(false, { debug: true })
      const [, clock, traceA] = mc().readout
      expect(clock).match(/^clock .* {2}held {2}/)
      expect(traceA).match(/ gave-way /)
    } finally {
      setTracing(undefined)
    }
  })

  it('plays an unheard tile again when only that one is paused (U13)', async function () {
    this.timeout(10_000)
    const { a, b } = await playing(true)
    await turn('hidden')
    const pauses = a.pauses
    await act(async () => {
      b.pause()
    })
    expect(b.paused).equals(true)
    // It joins ahead of the game, and is started when the game gets there.
    await until(() => !b.paused, 6000)
    expect(a.pauses, 'the heard tile plays on').equals(pauses)
    expect([a.paused, b.paused]).deep.equals([false, false])
  })

  it('takes no landing for a play from outside (U14)', async function () {
    this.timeout(8000)
    const { mc, a } = await givenWay()
    startLanding(a)
    try {
      await act(async () => {
        await a.play()
      })
      await run(2200)
      // Its landing still plays it, through two looks at least.
      expect(a.paused, 'landing').equals(false)
      expect([...mc().intents.current.values()]).deep.equals([false])
      await act(async () => {
        a.pause()
      })
    } finally {
      endLanding(a)
    }
    const plays = a.plays
    await run(1200)
    expect(a.plays, 'played after its landing').equals(plays)
    expect(a.paused).equals(true)
    expect([...mc().intents.current.values()]).deep.equals([false])
  })

  it('gives way to a pause during a landing once the landing is over (U14)', async function () {
    this.timeout(6000)
    const { mc, a } = await playing()
    await turn('hidden')
    const plays = a.plays
    startLanding(a)
    try {
      await act(async () => {
        a.pause()
      })
      // One look at least, with the landing still under way.
      await run(DRY_CHECK_MS + 100)
      expect([...mc().intents.current.values()]).deep.equals([true])
    } finally {
      endLanding(a)
    }
    await run(2200)
    expect([...mc().intents.current.values()]).deep.equals([false])
    expect(a.plays).equals(plays)
    expect(a.paused).equals(true)
  })
})

describe('useMultiCam refilling an Android tile that ran dry', function () {
  onSteadyClock({ holdTimeouts: true })

  /** How often a joining tile is looked at (`useMultiCam.ts`). */
  const JOIN_POLL_MS = 30
  /** How far ahead a refilling tile is sent to join: lead, start, refill. */
  const REFILL_LEAD_SEC = JOIN_LEAD_SEC + TILE_BUFFER.startSec + 3
  /**
   * How long a tile loading in real time takes to say ready after it ran
   * dry: its start buffer. Its 3 s refill then takes 3 s.
   */
  const LOAD_MS = TILE_BUFFER.startSec * 1000
  /**
   * The latest a tile that loaded its start buffer in `LOAD_MS` plays after
   * its ready: its running dry is seen up to a look before the grid stops,
   * and its ready stamped up to a look late, both lengthening the load its
   * refill is stretched by, and it plays at the look after that.
   */
  const LONGEST_REFILL_MS =
    (3000 * (LOAD_MS + 2 * WATCHDOG_MS + 500)) / LOAD_MS + WATCHDOG_MS + 500
  /** Lets this many milliseconds pass. */
  async function wait(ms: number): Promise<void> {
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, ms))
    })
  }

  /** A playing grid's two phone tiles, A refilling 3 s after running dry. */
  async function refillGrid(
    patch: Partial<MultiCamProps> = {},
    /** Whether A draws pictures of its own before it runs dry. */
    draws = true
  ): ReturnType<typeof grid> {
    const made = await grid(patch, {}, tiles => {
      tiles.A.refillSec = 3
    })
    if (!draws) {
      // Past the first look, which finds both still landing from being placed.
      await ticks(1)
      expect(made.tiles.A.paused).equals(false)
      return made
    }
    // Every tile plays, and A has drawn pictures of its own past the grace
    // of its placing by the time it runs dry: what makes its player need a
    // refill.
    for (const tile of Object.values(made.tiles)) runsInRealTime(tile)
    await ticks(2)
    expect(made.tiles.A.paused).equals(false)
    return made
  }

  /** A runs dry: the grid holds every tile. */
  async function runDry(
    mc: () => MultiCam,
    tiles: Record<string, FakeTile>,
    id = 'A'
  ): Promise<void> {
    tiles[id].readyState = 2
    await until(() => Object.values(tiles).every(tile => tile.paused), 2000)
    expect(mc().waiting).equals(true)
  }

  it('holds the grid for the refill after its player says ready', async function () {
    this.timeout(20000)
    const { mc, tiles } = await refillGrid()
    await runDry(mc, tiles)
    await wait(LOAD_MS)
    tiles.A.readyState = 4
    const readyAt = Date.now()
    await wait(1500)
    expect(tiles.A.paused).equals(true)
    expect(tiles.B.paused).equals(true)
    expect(mc().waiting).equals(true)
    await until(
      () => !tiles.A.paused && !tiles.B.paused,
      LONGEST_REFILL_MS - 1500
    )
    expect(tiles.A.paused).equals(false)
    expect(tiles.B.paused).equals(false)
    const playedAt = tiles.A.playedAt!
    expect(playedAt - readyAt).greaterThanOrEqual(3000 - REFILL_SLACK_MS)
    expect(playedAt - readyAt).lessThanOrEqual(LONGEST_REFILL_MS)
  })

  it('waits less than its refill after a fast reload', async function () {
    this.timeout(15000)
    const { mc, tiles } = await refillGrid()
    // A refill long enough to tell a third of it from all of it, whichever
    // look sees the ready.
    tiles.A.refillSec = 9
    await runDry(mc, tiles)
    const dryAt = Date.now()
    // Ready again a moment after it ran dry: a short blip on a fast
    // connection, seen within a look, so at least twice real time.
    tiles.A.readyState = 4
    await until(() => !tiles.A.paused && !tiles.B.paused, 9000 + 2000)
    expect(tiles.A.paused).equals(false)
    expect(tiles.A.playedAt! - dryAt).lessThan(9000 - 1000)
  })

  it('starts the refill again when its player runs short during it', async function () {
    this.timeout(30000)
    // A lone tile: held this long in a grid, it would be left out
    // (`LEAVE_OUT_MS`) for the others to play on.
    const { mc, tiles } = await refillGrid({
      videos: [video('A', 0)],
      order: ['A']
    })
    tiles.A.readyState = 2
    await until(() => tiles.A.paused, 2000)
    expect(mc().waiting).equals(true)
    await wait(LOAD_MS)
    tiles.A.readyState = 4
    await wait(1500)
    // Short again, long enough for the gate to see it.
    tiles.A.readyState = 2
    await wait(WATCHDOG_MS + 200)
    expect(tiles.A.paused).equals(true)
    tiles.A.readyState = 4
    const readyAt = Date.now()
    // Its load runs from when it first ran dry: the longest refill.
    await until(
      () => !tiles.A.paused,
      3000 * REFILL_STRETCH_MAX + 2 * WATCHDOG_MS + 2000
    )
    expect(tiles.A.paused).equals(false)
    expect(tiles.A.playedAt! - readyAt).greaterThanOrEqual(
      3000 - REFILL_SLACK_MS
    )
  })

  it('is forgotten on a scrub, which starts on the player’s own ready', async function () {
    this.timeout(10000)
    const { mc, tiles } = await refillGrid()
    await runDry(mc, tiles)
    tiles.A.readyState = 4
    const scrubbedAt = Date.now()
    await act(async () => {
      mc().goTo(T0 + 250_000)
    })
    await until(() => !tiles.A.paused && !tiles.B.paused, WATCHDOG_MS + 500)
    expect(tiles.A.paused).equals(false)
    expect(tiles.B.paused).equals(false)
    expect(Date.now() - scrubbedAt).lessThan(3000)
  })

  it('is not asked of a tile that ran dry before it drew a picture of its own, as a live tile opened on its newest footage does', async function () {
    this.timeout(12000)
    const { mc, tiles } = await refillGrid({}, false)
    await runDry(mc, tiles)
    tiles.A.readyState = 4
    const readyAt = Date.now()
    await until(() => !tiles.A.paused && !tiles.B.paused, 3000 + WATCHDOG_MS)
    expect(tiles.A.paused).equals(false)
    expect(tiles.B.paused).equals(false)
    expect(tiles.A.playedAt! - readyAt).lessThan(3000 - REFILL_SLACK_MS)
  })

  it('is not asked of a tile with no refill, which plays on the first look after its ready', async function () {
    this.timeout(10000)
    const { mc, tiles } = await refillGrid()
    await runDry(mc, tiles, 'B')
    tiles.B.readyState = 4
    const readyAt = Date.now()
    await until(() => !tiles.A.paused && !tiles.B.paused, WATCHDOG_MS + 500)
    expect(tiles.B.paused).equals(false)
    expect(Date.now() - readyAt).lessThanOrEqual(WATCHDOG_MS + 500)
  })

  it('holds a lone tile for its refill too', async function () {
    this.timeout(20000)
    const { mc, tiles } = await refillGrid({
      videos: [video('A', 0)],
      order: ['A']
    })
    tiles.A.readyState = 2
    await until(() => tiles.A.paused, 2000)
    expect(mc().waiting).equals(true)
    await wait(LOAD_MS)
    tiles.A.readyState = 4
    const readyAt = Date.now()
    await wait(1500)
    expect(tiles.A.paused).equals(true)
    await until(() => !tiles.A.paused, LONGEST_REFILL_MS - 1500)
    expect(tiles.A.paused).equals(false)
    expect(tiles.A.playedAt! - readyAt).greaterThanOrEqual(
      3000 - REFILL_SLACK_MS
    )
    expect(tiles.A.playedAt! - readyAt).lessThanOrEqual(LONGEST_REFILL_MS)
  })

  it('refills again when the tile runs dry again after the grid played', async function () {
    this.timeout(40000)
    const { mc, tiles } = await refillGrid()
    await runDry(mc, tiles)
    await wait(LOAD_MS)
    tiles.A.readyState = 4
    await until(() => !tiles.A.paused && !tiles.B.paused, LONGEST_REFILL_MS)
    expect(tiles.A.paused).equals(false)
    // Past the grace of the grid's own start.
    await wait(SEEK_GRACE_MS + 200)
    await runDry(mc, tiles)
    await wait(LOAD_MS)
    tiles.A.readyState = 4
    const readyAt = Date.now()
    await wait(1500)
    expect(tiles.A.paused, 'refilling again').equals(true)
    await until(
      () => !tiles.A.paused && !tiles.B.paused,
      LONGEST_REFILL_MS - 1500
    )
    expect(tiles.A.paused).equals(false)
    expect(tiles.A.playedAt! - readyAt).greaterThanOrEqual(
      3000 - REFILL_SLACK_MS
    )
  })

  /**
   * Makes a tile's picture move on in real time while it plays, so the game's
   * clock, read from it, does.
   */
  function runsInRealTime(tile: FakeTile): void {
    let base = tile.currentTime
    let since: number | null = tile.paused ? null : Date.now()
    const now = (): number =>
      base + (since == null ? 0 : (Date.now() - since) / 1000)
    Object.defineProperty(tile, 'currentTime', {
      configurable: true,
      get: now,
      set: (sec: number) => {
        base = sec
        since = tile.paused ? null : Date.now()
      }
    })
    const play = tile.play.bind(tile)
    const pause = tile.pause.bind(tile)
    tile.play = async () => {
      if (tile.paused) {
        base = now()
        since = Date.now()
      }
      await play()
    }
    tile.pause = () => {
      if (!tile.paused) {
        base = now()
        since = null
      }
      pause()
    }
  }

  /** Records every place a tile is sent to from now on, and when. */
  function recordSeeks(tile: FakeTile): Array<{ sec: number; at: number }> {
    const seeks: Array<{ sec: number; at: number }> = []
    let at = tile.currentTime
    Object.defineProperty(tile, 'currentTime', {
      configurable: true,
      get: () => at,
      set: (sec: number) => {
        at = sec
        seeks.push({ sec, at: Date.now() })
      }
    })
    return seeks
  }

  /**
   * A runs dry and stays short until it is left out, the grid playing on B,
   * whose picture is the game's clock; then A fills and rejoins, and is sent
   * ahead to join. Says where A was sent and when.
   */
  async function leftOutAndJoining(): Promise<{
    mc: () => MultiCam
    tiles: Record<string, FakeTile>
    seeks: Array<{ sec: number; at: number }>
    gameSec: () => number
  }> {
    const { mc, tiles } = await refillGrid({ audioId: 'B' })
    runsInRealTime(tiles.B)
    await runDry(mc, tiles)
    await until(() => !tiles.B.paused, LEAVE_OUT_MS + 3000)
    expect(tiles.B.paused, 'A left out').equals(false)
    expect(tiles.A.paused).equals(true)
    const seeks = recordSeeks(tiles.A)
    // B started a minute into the take, so A's picture is a minute ahead.
    const gameSec = (): number => tiles.B.currentTime + 60
    // It fills where it stands, rejoins and is sent ahead of the game: its
    // join lead, what its player loads there before it says ready, and its
    // refill.
    tiles.A.readyState = 4
    await until(() => seeks.length > 0, 3000)
    expect(seeks.length, 'sent to join').equals(1)
    expect(seeks[0].sec - gameSec()).closeTo(REFILL_LEAD_SEC, 0.3)
    // The seek makes its player not ready there.
    tiles.A.readyState = 2
    return { mc, tiles, seeks, gameSec }
  }

  it('sends a left-out tile its refill ahead to join, and starts it once refilled', async function () {
    this.timeout(40000)
    const { tiles, seeks, gameSec } = await leftOutAndJoining()
    const joinSec = seeks[0].sec
    const plays = tiles.A.plays
    // Ready there two seconds on: the game reaches it before its refill runs
    // out, and it is not sent further ahead for that.
    await wait(2000)
    tiles.A.readyState = 4
    const readyAt = Date.now()
    await wait(1500)
    expect(tiles.A.paused, 'refilling').equals(true)
    await until(() => !tiles.A.paused, 6000)
    const startedAt = tiles.A.playedAt!
    expect(tiles.A.paused, 'started').equals(false)
    expect(tiles.A.plays - plays, 'started once').equals(1)
    expect(seeks.length, 'never sent further ahead').equals(1)
    expect(startedAt - readyAt).greaterThanOrEqual(3000)
    // The game reaches the join place a lead and a refill after the seek.
    const arrivedAt = seeks[0].at + REFILL_LEAD_SEC * 1000
    expect(startedAt).lessThanOrEqual(
      Math.max(readyAt + 3000, arrivedAt) + JOIN_POLL_MS + 500
    )
    expect(gameSec()).greaterThanOrEqual(joinSec - 0.3)
  })

  it('sends a left-out tile further ahead once when it was not ready in time, and refills it there', async function () {
    this.timeout(45000)
    const { tiles, seeks, gameSec } = await leftOutAndJoining()
    // Still short once the game has passed its place: sent further ahead.
    await until(() => seeks.length > 1, REFILL_LEAD_SEC * 1000 + 2000)
    expect(seeks.length, 'sent further ahead').equals(2)
    const furtherSec = Math.max(JOIN_LEAD_SEC * 4, REFILL_LEAD_SEC)
    expect(seeks[1].sec - gameSec()).closeTo(furtherSec, 0.3)
    tiles.A.readyState = 4
    const readyAt = Date.now()
    await until(() => !tiles.A.paused, furtherSec * 1000 + 2000)
    expect(tiles.A.paused, 'started').equals(false)
    expect(seeks.length, 'once').equals(2)
    expect(tiles.A.playedAt! - readyAt).greaterThanOrEqual(3000)
  })

  it('starts a refilling tile the game passed where the game is, not behind it', async function () {
    this.timeout(45000)
    const { tiles, seeks, gameSec } = await leftOutAndJoining()
    // Ready there 3.5 s on: 1.75 times as long as real time, so it waits
    // 5.25 s for its refill, and the game passes its place by about 2.25 s
    // meanwhile, inside the 3 s it holds past a start buffer there.
    await wait(3500)
    tiles.A.readyState = 4
    await until(() => !tiles.A.paused, 3 * 2 * 1000 + 2000)
    expect(tiles.A.paused, 'started').equals(false)
    expect(seeks.length, 'moved once more').equals(2)
    expect(seeks[1].sec - gameSec(), 'where the game is').closeTo(0, 0.3)
  })

  it('sends a refilling tile the game passed beyond what it holds ahead again, by its own rate', async function () {
    this.timeout(60000)
    const { tiles, seeks, gameSec } = await leftOutAndJoining()
    // Ready there 6 s after a 6.5 s lead: a third of real time, so it waits
    // 9 s for its refill, holding about 5 s past its place, and the game is
    // 8.5 s past it by then. Moved there, it would start on nothing.
    await wait(6000)
    tiles.A.readyState = 4
    await until(() => seeks.length > 1, 9000 + 2000)
    expect(seeks.length, 'sent ahead again').equals(2)
    expect(tiles.A.paused, 'not started on nothing').equals(true)
    // Its lead, and its start buffer and refill at a third of real time.
    expect(seeks[1].sec - gameSec()).closeTo(
      JOIN_LEAD_SEC + (TILE_BUFFER.startSec + 3) * REFILL_STRETCH_MAX,
      0.3
    )
  })

  it('waits the full stretched refill when the ready comes after a short pause', async function () {
    this.timeout(25000)
    const { mc, tiles } = await refillGrid()
    await runDry(mc, tiles)
    const dryAt = Date.now()
    await wait(500)
    await act(async () => {
      mc().toggle()
    })
    // Loading through the pause, as an Android player does, and still short
    // when the viewer plays again. Short of `LEAVE_OUT_MS` with its refill,
    // which would end the refill there (`refillOverdue`).
    await wait(2000)
    await act(async () => {
      mc().toggle()
    })
    await wait(500)
    tiles.A.readyState = 4
    const readyAt = Date.now()
    await until(
      () => !tiles.A.paused && !tiles.B.paused,
      3000 * REFILL_STRETCH_MAX + 2 * WATCHDOG_MS
    )
    expect(tiles.A.paused).equals(false)
    expect(tiles.B.paused).equals(false)
    // The whole load, pause and all: about 1.5× real time, so about 4.5 s,
    // not the pause taken out of it.
    const stretch = Math.min(
      REFILL_STRETCH_MAX,
      (readyAt - dryAt) / (TILE_BUFFER.startSec * 1000)
    )
    expect(tiles.A.playedAt! - readyAt).greaterThanOrEqual(
      3000 * stretch - REFILL_SLACK_MS
    )
  })

  it('plays on the first look after a long pause it refilled during', async function () {
    this.timeout(20000)
    const { mc, tiles } = await refillGrid()
    await runDry(mc, tiles)
    await act(async () => {
      mc().toggle()
    })
    // Ready early in the pause, and refilled well before it ends: under
    // real time, its 3 s refill is done in about 2 s.
    await wait(500)
    tiles.A.readyState = 4
    await wait(6000)
    expect(tiles.A.paused).equals(true)
    await act(async () => {
      mc().toggle()
    })
    const resumedAt = Date.now()
    await until(() => !tiles.A.paused && !tiles.B.paused, 2 * WATCHDOG_MS + 500)
    expect(tiles.A.paused).equals(false)
    expect(tiles.B.paused).equals(false)
    expect(tiles.A.playedAt! - resumedAt).lessThan(WATCHDOG_MS + 500)
  })

  it('stretches the refill by how slowly the tile loaded its start buffer', async function () {
    this.timeout(20000)
    const { mc, tiles } = await refillGrid()
    tiles.A.refillSec = 2
    await runDry(mc, tiles)
    const dryAt = Date.now()
    // Its start buffer took three seconds: 2 s in 3 s is two thirds of real
    // time, so its 2 s refill takes at least 3 s.
    await wait(3000)
    tiles.A.readyState = 4
    const readyAt = Date.now()
    await until(
      () => !tiles.A.paused && !tiles.B.paused,
      2 * 3 * 1000 + 2 * WATCHDOG_MS
    )
    expect(tiles.A.paused).equals(false)
    expect(tiles.B.paused).equals(false)
    const stretch = (readyAt - dryAt) / (TILE_BUFFER.startSec * 1000)
    expect(tiles.A.playedAt! - readyAt).greaterThanOrEqual(
      2000 * stretch - REFILL_SLACK_MS
    )
  })

  it("times a refill after an outage by its last scrub's load, playing every tile well before one is left out", async function () {
    this.timeout(30000)
    const { mc, tiles } = await refillGrid()
    // A scrub A loads on the link as it is: short at the gate's first look,
    // and ready by its next, so its 2 s start buffer loaded in at most 2 s.
    tiles.A.readyState = 2
    await act(async () => {
      mc().goTo(T0 + 250_000)
    })
    await until(() => mc().waiting, WATCHDOG_MS + 500)
    expect(mc().waiting, 'the gate found A short').equals(true)
    tiles.A.readyState = 4
    await until(() => !tiles.A.paused && !tiles.B.paused, 2 * WATCHDOG_MS)
    // Past the grace of the scrub's seek: A has drawn pictures since.
    await wait(SEEK_GRACE_MS + 400)
    await runDry(mc, tiles)
    const dryAt = Date.now()
    // Its link drops for 3.5 s, then comes back fast: ready at once.
    await wait(3500)
    tiles.A.readyState = 4
    await until(() => !tiles.A.paused && !tiles.B.paused, LEAVE_OUT_MS)
    expect(tiles.A.paused, 'A plays, not left out').equals(false)
    expect(tiles.B.paused).equals(false)
    // Its 3 s refill at the scrub's rate, at most real time: played by the
    // outage, a look to see the ready and three for the refill, 7.5 s.
    // Timed by the outage instead, 1.75× or slower, it takes over 8.75 s.
    expect(tiles.A.playedAt! - dryAt).lessThan(8250)
  })

  it('ends a refill at the longest any tile may keep the grid waiting, rather than leaving a ready tile out', async function () {
    this.timeout(30000)
    const { mc, tiles } = await refillGrid()
    // A refill long enough that, stretched, it runs past `LEAVE_OUT_MS`.
    tiles.A.refillSec = 9
    await runDry(mc, tiles)
    const dryAt = Date.now()
    await wait(LOAD_MS)
    tiles.A.readyState = 4
    await until(
      () => !tiles.A.paused && !tiles.B.paused,
      LEAVE_OUT_MS + 2 * WATCHDOG_MS
    )
    expect(tiles.A.paused, 'A plays, not left out').equals(false)
    expect(tiles.B.paused).equals(false)
    expect(tiles.A.playedAt! - dryAt).greaterThanOrEqual(
      LEAVE_OUT_MS - WATCHDOG_MS
    )
    expect(tiles.A.playedAt! - dryAt).lessThan(LEAVE_OUT_MS + 2 * WATCHDOG_MS)
  })

  it('refills a tile that runs dry soon after the grid started it', async function () {
    this.timeout(25000)
    const { mc, tiles } = await refillGrid()
    await act(async () => {
      mc().goTo(T0 + 250_000)
    })
    await until(() => !tiles.A.paused && !tiles.B.paused, WATCHDOG_MS + 1500)
    // Past the grace of the scrub's seek, and dry before the watchdog has
    // looked at it twice since.
    await wait(SEEK_GRACE_MS + 400)
    await runDry(mc, tiles)
    await wait(LOAD_MS)
    tiles.A.readyState = 4
    const readyAt = Date.now()
    await wait(1500)
    expect(tiles.A.paused, 'refilling').equals(true)
    await until(
      () => !tiles.A.paused && !tiles.B.paused,
      LONGEST_REFILL_MS - 1500
    )
    expect(tiles.A.playedAt! - readyAt).greaterThanOrEqual(
      3000 - REFILL_SLACK_MS
    )
  })

  it('forgets the refill when slow motion plays the grid through it', async function () {
    this.timeout(12000)
    const { mc, tiles } = await refillGrid()
    await runDry(mc, tiles)
    tiles.A.readyState = 4
    await act(async () => {
      expect(mc().beginSlow()).equals(true)
    })
    await wait(500)
    await act(async () => {
      mc().endSlow()
    })
    const endedAt = Date.now()
    await until(
      () => !tiles.A.paused && !tiles.B.paused && !mc().waiting,
      WATCHDOG_MS + 500
    )
    expect(tiles.A.paused).equals(false)
    expect(mc().waiting).equals(false)
    expect(Date.now() - endedAt).lessThan(3000 - REFILL_SLACK_MS)
  })

  for (const event of ['emptied', 'reopened'] as const) {
    it(`forgets the refill when the tile’s source opens again (${event})`, async function () {
      this.timeout(10000)
      const { mc, tiles } = await refillGrid()
      await runDry(mc, tiles)
      // A while on, so its refill would take seconds.
      await wait(LOAD_MS)
      // Reloaded: its player starts on its start buffer.
      tiles.A.emit(event)
      tiles.A.readyState = 4
      const readyAt = Date.now()
      await until(() => !tiles.A.paused && !tiles.B.paused, WATCHDOG_MS + 500)
      expect(tiles.A.paused).equals(false)
      expect(Date.now() - readyAt).lessThan(3000 - REFILL_SLACK_MS)
    })
  }
})
