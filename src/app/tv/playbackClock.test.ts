import { expect } from 'chai'
import { describe, it } from 'mocha'

import type {
  GameClock,
  GameClockAngle,
  WallTimeline
} from '../../common/wallTimeline'
import { PlaybackClock } from './playbackClock'

const START = 1_000_000
const live = (anchors: WallTimeline['anchors']): WallTimeline => ({
  anchors,
  source: 'arrival',
  confidence: 'approximate',
  live: true,
  startAt: null
})

const recorded = (start: number): WallTimeline => ({
  anchors: [[0, start]],
  source: 'start',
  confidence: 'approximate',
  live: false,
  startAt: null
})
const angle = (videoId: string, from: number, to: number): GameClockAngle => ({
  videoId,
  label: videoId,
  spans: [[from, to]],
  source: 'start',
  confidence: 'approximate',
  live: false,
  throughMs: null,
  unplaceable: false
})

/** Every camera reports `seconds`, the master first, as AVPlayer's progress does. */
function tick(clock: PlaybackClock, seconds: number): void {
  for (let i = 0; i < clock.ports.length; i++) clock.progress(i, seconds)
}

describe('TV native playback clock through one live camera outage', () => {
  it('keeps the others at their cushion when the master returns from a 64 s outage, and rejoins it after its hole', () => {
    const seeks: number[][] = [[], [], [], []]
    const clock = new PlaybackClock()
    for (let i = 0; i < 4; i++) {
      clock.register(i, live([[0, START]]), seconds => seeks[i].push(seconds))
      clock.load(i, Infinity)
    }
    // The opening lines every camera up on the master's live position.
    tick(clock, 600)
    for (let i = 0; i < 4; i++) clock.settled(i)
    for (const s of seeks) s.length = 0
    for (let t = 600.25; t <= 650; t += 0.25) tick(clock, t)
    expect(clock.master).equals(0)
    // SynthA's publisher was cut for 64 s; the server continues its playlist
    // with the media contiguous and the return placed by the wall clock.
    clock.ports[0].timeline = live([
      [0, START],
      [659_000, START + 723_000]
    ])
    for (let t = 650.25; t <= 700; t += 0.25) tick(clock, t)
    // The game went on at 1× from another camera: nobody was dragged 64 s
    // forward, to the live edge of a stream played 45 s behind it.
    expect(seeks.slice(1).map(s => s.length)).deep.equals([0, 0, 0])
    expect(clock.wall).equals(START + 700_000)
    expect(clock.master).not.equals(0)
    // SynthA waits at the far side of its hole: unavailable at this moment.
    expect(seeks[0].at(-1)).equals(659)
    expect(clock.available(0)).equals(false)
    for (const i of [1, 2, 3]) expect(clock.available(i)).equals(true)
    clock.settled(0)
    for (let t = 700.25; t <= 725; t += 0.25) tick(clock, t)
    expect(clock.available(0)).equals(true)
    expect(seeks[0].at(-1)).equals(660)

    // AVPlayer gave up on the camera meanwhile: the others play on, and the
    // camera, opened again, rejoins at the wall.
    expect(clock.fail(0)).equals(false)
    expect(clock.available(0)).equals(false)
    clock.retry(0)
    clock.load(0, Infinity)
    expect(clock.available(0)).equals(true)
    expect(seeks[0].at(-1)).equals(661)
  })

  it('still crosses a hole when no other camera has the moment', () => {
    const clock = new PlaybackClock()
    clock.register(
      0,
      live([
        [0, START],
        [10_000, START + 74_000]
      ]),
      () => undefined
    )
    clock.load(0, Infinity)
    clock.progress(0, 9)
    clock.progress(0, 10.25)
    expect(clock.wall).equals(START + 74_250)
    expect(clock.available(0)).equals(true)
  })

  it('goes on from the earliest picture after an outage every camera shared, sought into', () => {
    const seeks: number[][] = [[], []]
    const clock = new PlaybackClock()
    // Both away from 100 s on the wall; A back 30 s later, B 40 s later.
    clock.register(
      0,
      live([
        [0, START],
        [100_000, START + 130_000]
      ]),
      s => seeks[0].push(s)
    )
    clock.register(
      1,
      live([
        [0, START],
        [100_000, START + 140_000]
      ]),
      s => seeks[1].push(s)
    )
    clock.load(0, 600)
    clock.load(1, 600)
    clock.seek(START + 110_000)
    // Not every camera ended with the clock standing still: the game is at A's return.
    expect(clock.wall).equals(START + 130_000)
    expect(clock.ports.map(p => p.ended)).deep.equals([false, true])
    expect(clock.available(clock.master)).equals(true)
    expect(clock.master).equals(0)
    expect(seeks[0].at(-1)).equals(100)
    // A moment past both ends is still the end.
    clock.seek(START + 900_000)
    expect(clock.ports.every(p => p.ended)).equals(true)
  })

  it('never hands the clock to a camera reopened and not yet loaded', () => {
    const clock = new PlaybackClock()
    // A was reopened; B, the master, is away from 100 s to 130 s; C has every moment.
    clock.register(0, live([[0, START]]), () => undefined)
    clock.register(
      1,
      live([
        [0, START],
        [100_000, START + 130_000]
      ]),
      () => undefined
    )
    clock.register(2, live([[0, START]]), () => undefined)
    for (const i of [0, 1, 2]) clock.load(i, 600)
    clock.seek(START + 50_000)
    clock.master = 1
    clock.fail(0)
    clock.retry(0)
    // Scrubbed into B's hole: C carries the clock, not A, whose player is not there yet.
    clock.seek(START + 110_000)
    expect(clock.master).equals(2)
    clock.load(0, 600)
    expect(clock.master).equals(2)
  })

  it('hands the clock on when a camera fails while the master is reopened and not yet loaded', () => {
    const clock = new PlaybackClock()
    for (const i of [0, 1, 2])
      clock.register(i, live([[0, START]]), () => undefined)
    for (const i of [0, 1, 2]) clock.load(i, 600)
    clock.seek(START + 50_000)
    expect(clock.master).equals(0)
    // The master failed, and nobody else took over before it was reopened.
    clock.ports[0].failed = true
    clock.retry(0)
    expect(clock.fail(1)).equals(false)
    expect(clock.master).equals(2)
    // With every camera gone but the one not loaded, the clock says so once it
    // can never load either.
    expect(clock.fail(2)).equals(false)
    expect(clock.fail(0)).equals(true)
  })
})

describe('TV native playback clock on the game clock', () => {
  // Home plate from START, first base a minute later, each ten minutes
  // long; the game starts two minutes after home plate's first picture.
  const ZERO = START + 120_000
  const game: GameClock = {
    zeroMs: ZERO,
    firstPictureMs: START,
    angles: [
      angle('home', START, START + 600_000),
      angle('first', START + 60_000, START + 660_000)
    ],
    live: false
  }
  function cameras(seeks: number[][] = [[], []]): PlaybackClock {
    const clock = new PlaybackClock()
    clock.register(0, recorded(START), s => seeks[0].push(s))
    clock.register(1, recorded(START + 60_000), s => seeks[1].push(s))
    return clock
  }

  it('starts the window at the earliest picture when the first camera failed to load, and opens at the first picture it can show', () => {
    const seeks: number[][] = [[], []]
    const clock = cameras(seeks)
    clock.fail(0)
    clock.load(1, 600)
    // Without the game's clock, only what loaded: first base.
    expect(clock.recordingExtent()).deep.equals({
      start: START + 60_000,
      end: START + 660_000
    })
    clock.game = game
    expect(clock.recordingExtent()).deep.equals({
      start: START,
      end: START + 660_000
    })
    expect(clock.extent()).deep.equals({
      start: START,
      end: START + 659_900
    })
    // Nothing on the TV has home plate's first minute: playback goes on
    // from first base's first picture, not frozen before it.
    clock.start()
    expect(clock.wall).equals(START + 60_000)
    expect(clock.master).equals(1)
    expect(clock.available(1)).equals(true)
    expect(seeks[1].at(-1)).equals(0)
    expect(seeks[0]).deep.equals([])
  })

  it('opens at the earliest picture, before zero, with every camera loaded', () => {
    const seeks: number[][] = [[], []]
    const clock = cameras(seeks)
    clock.game = game
    clock.load(0, 600)
    clock.load(1, 600)
    clock.start()
    expect(clock.wall).equals(START)
    expect(clock.master).equals(0)
    expect(clock.label(clock.wall!)).equals('-2:00')
    // First base has not started: it waits at its first picture.
    expect(clock.available(1)).equals(false)
    expect(seeks[1].at(-1)).equals(0)
  })

  it('reads the label from the game’s start, the same whichever camera carries it', () => {
    const clock = cameras()
    clock.load(0, 600)
    clock.load(1, 600)
    // Before the clock answers: from the game's start time.
    clock.startAt = ZERO
    expect(clock.label(ZERO + 61_000)).equals('0:01:01')
    // With neither, from the window's start.
    clock.startAt = null
    expect(clock.label(START + 61_000)).equals('0:01:01')
    clock.game = { ...game, zeroMs: ZERO + 3_600_000 }
    expect(clock.label(ZERO)).equals('-1:00:00')
    clock.game = game
    clock.seek(ZERO + 30_000)
    const shown = clock.label(clock.wall!)
    clock.master = 1
    expect(clock.label(clock.wall!)).equals(shown)
    expect(shown).equals('0:00:30')
    expect(clock.label(clock.recordingExtent()!.end)).equals('0:09:00')
  })

  it('goes to the last picture it can show for a moment only a camera it does not show has', () => {
    const seeks: number[][] = [[], []]
    const clock = cameras(seeks)
    // A fifth camera, not on the TV, ran on ten minutes longer.
    clock.game = {
      ...game,
      angles: [
        ...game.angles,
        {
          ...game.angles[0],
          videoId: 'fifth',
          spans: [[START, START + 1_260_000]]
        }
      ]
    }
    clock.load(0, 600)
    clock.load(1, 600)
    // The window, and so the total time, is still the whole game's.
    expect(clock.recordingExtent()?.end).equals(START + 1_260_000)
    clock.seek(START + 900_000)
    expect(clock.wall).equals(START + 659_900)
    expect(clock.master).equals(1)
    expect(clock.available(1)).equals(true)
    // It plays from there, and ends as the last camera does.
    clock.settled(1)
    expect(clock.progress(1, 599.95)).equals(START + 659_950)
    expect(clock.end(1)).equals(true)
    // A skip past them says where it went, and one back plays again.
    expect(clock.move(300)).equals(START + 659_900)
    expect(clock.move(-60)).equals(START + 599_900)
    expect(clock.available(0)).equals(true)
  })

  it('skips within the game window', () => {
    const clock = cameras()
    clock.game = game
    clock.load(0, 600)
    clock.load(1, 600)
    clock.seek(START + 5_000)
    expect(clock.move(-10)).equals(START)
    expect(clock.move(10_000)).equals(START + 659_900)
    // No clock and nothing finite: a live camera skips within its recording so far.
    const live = new PlaybackClock()
    expect(live.move(10)).equals(null)
    live.register(0, recorded(START), () => undefined)
    live.load(0, Infinity)
    live.seek(START + 30_000)
    expect(live.recordingExtent()).equals(null)
    expect(live.move(-60)).equals(START)
    expect(live.move(60)).equals(START + 60_000)
    live.fail(0)
    expect(live.move(10)).equals(null)
  })
})
