import assert from 'node:assert/strict'

import { describe, it } from 'mocha'

import {
  appShown,
  cellsApart,
  cellsOf,
  framesApart,
  gapLine,
  keptMoving,
  movementOf,
  movesAgain,
  onceInPlace,
  playedFrom,
  playedOn,
  readingLine,
  type ReturnPicture,
  stoodAfterReload,
  stoodStill,
  tilePlayedOn,
  untilGone
} from './appReturn'
import type { CounterReading } from './counter'
import { samplesOf } from './motion'

const RETURN = 20_000

const at = (atMs: number, frame: number | null): CounterReading => ({
  atMs,
  frame
})

/** A reading each 500 ms from `fromMs`, playing at 60 fps from `frame`. */
const playing = (
  fromMs: number,
  frame: number,
  count: number
): CounterReading[] =>
  Array.from({ length: count }, (_, i) => at(fromMs + i * 500, frame + i * 30))

const standing = (
  fromMs: number,
  frame: number,
  count: number
): CounterReading[] =>
  Array.from({ length: count }, (_, i) => at(fromMs + i * 500, frame))

/** A return on which nothing could be read, watched for 9.5 s. */
const dark: CounterReading[] = Array.from({ length: 20 }, (_, i) =>
  at(RETURN + i * 500, null)
)

const absence = {
  before: playing(13_000, 100, 4), // frame 190 at 14 500
  awayAtMs: 15_500,
  shownAtMs: RETURN
}

describe('onceInPlace', () => {
  const shown = (film: CounterReading[]): Array<number | null> =>
    onceInPlace(film).map(one => one.frame)

  it('drops a counter cut off while the app slides in', () => {
    assert.deepEqual(
      shown([at(0, null), at(200, 142), at(400, 1428), at(600, 1428)]),
      [null, null, 1428, 1428]
    )
    assert.deepEqual(shown([at(0, 44), at(200, 449), at(400, 460)]), [
      null,
      449,
      460
    ])
  })

  it('keeps everything after that, a jump included', () => {
    const film = [at(0, 5), at(200, 5), at(400, 900), at(600, 7)]
    assert.deepEqual(shown(film), [5, 5, 900, 7])
  })

  it('reads nothing when no two pictures agree', () => {
    assert.deepEqual(shown([at(0, 14), at(200, 142)]), [null, null])
  })
})

describe('untilGone', () => {
  it('drops a counter cut off while the app slides away', () => {
    const film = [at(0, 1400), at(200, 1412), at(400, 142), at(600, null)]
    assert.deepEqual(
      untilGone(film).map(one => one.frame),
      [1400, 1412, null, null]
    )
  })

  it('reads nothing when no two pictures agree', () => {
    assert.equal(untilGone([at(0, 1400), at(200, 14)])[0].frame, null)
  })
})

/** A plain picture, `right` of the way across in another shade. */
const plain = (
  width: number,
  height: number,
  shade: number,
  other = shade,
  right = 0.5
): { width: number; height: number; data: Buffer } => {
  const data = Buffer.alloc(width * height * 4, 255)
  for (let i = 0; i < width * height; i++)
    data.fill((i % width) / width < right ? shade : other, i * 4, i * 4 + 3)
  return { width, height, data }
}

describe('cellsApart', () => {
  it('finds one screen the same at two sizes, and two shades apart', () => {
    const one = cellsOf(plain(360, 720, 40, 200))
    assert.ok(cellsApart(one, cellsOf(plain(540, 1080, 40, 200)), []) < 0.01)
    assert.ok(cellsApart(one, cellsOf(plain(360, 720, 40)), []) > 70)
  })

  it('leaves out the picture that plays', () => {
    const one = cellsOf(plain(360, 720, 40, 200))
    const two = cellsOf(plain(360, 720, 40))
    assert.equal(cellsApart(one, two, [{ x: 0.5, y: 0, w: 0.5, h: 1 }]), 0)
    assert.equal(cellsApart(one, two, [{ x: 0, y: 0, w: 1, h: 1 }]), 0)
  })

  it('counts a cell too small to be looked at as dark', () => {
    assert.equal(cellsOf(plain(3, 3, 90)).filter(cell => cell > 0).length, 1)
  })
})

describe('appShown', () => {
  const picture = (
    afterMs: number,
    fromAway: number,
    fromApp: number
  ): ReturnPicture => ({ atMs: RETURN + afterMs, fromAway, fromApp })
  const film = [
    picture(0, 0, 18),
    picture(4000, 0.3, 18),
    picture(4200, 5.7, 19),
    picture(4400, 26, 13),
    picture(4600, 18, 2)
  ]

  it('takes the first picture the other app has left', () => {
    assert.deepEqual(appShown(film, RETURN, 18), {
      shownAtMs: RETURN + 4200,
      reasons: []
    })
  })

  it('fails, with no moment, when the app never comes up', () => {
    for (const never of [film.slice(0, 2), film.slice(0, 4)]) {
      const { shownAtMs, reasons } = appShown(never, RETURN, 18)
      assert.equal(shownAtMs, null)
      assert.match(reasons.join(), /the launch was not seen to bring/)
    }
  })

  it('fails, with no moment, when it cannot be told', () => {
    for (const [pictures, apart, why] of [
      [film, 7, /looks like/],
      [[], 18, /not filmed/],
      [film.slice(2), 18, /does not open/]
    ] as const) {
      const { shownAtMs, reasons } = appShown(pictures, RETURN, apart)
      assert.equal(shownAtMs, null)
      assert.match(reasons.join(), why)
    }
  })

  it('blames the launch, not the player, when the app takes too long', () => {
    const slow = film.map((one, i) =>
      i < 2 ? one : { ...one, atMs: one.atMs + 11_000 }
    )
    assert.deepEqual(appShown(slow, RETURN, 18).reasons, [
      'the launch took 15200 ms to bring the app up'
    ])
  })
})

describe('playedOn', () => {
  it('passes a picture that plays on from where it stopped', () => {
    const verdict = playedOn({
      ...absence,
      after: [at(RETURN + 200, null), ...playing(RETURN + 500, 230, 20)]
    })
    assert.deepEqual(verdict.reasons, [])
    assert.equal(verdict.pass, true)
    assert.equal(verdict.leftAt, 190)
    assert.equal(verdict.cameBackAt, 230)
    assert.equal(verdict.startMs, 500)
  })

  it('fails a picture that never moves', () => {
    const verdict = playedOn({
      ...absence,
      after: standing(RETURN + 500, 230, 20)
    })
    assert.equal(verdict.startMs, null)
    assert.match(verdict.reasons.join(), /never played on/)
  })

  it('fails a player that starts by itself and is then stopped', () => {
    const verdict = playedOn({
      ...absence,
      after: [
        ...playing(RETURN + 500, 230, 2),
        ...standing(RETURN + 1500, 270, 20)
      ]
    })
    assert.equal(verdict.pass, false)
    assert.match(verdict.reasons.join(), /never played on/)
    const later = playedOn({
      ...absence,
      after: [
        ...playing(RETURN + 500, 230, 5),
        ...standing(RETURN + 3000, 360, 20)
      ]
    })
    assert.match(later.reasons.join(), /stood still at frame 360/)
  })

  it('fails a start past the budget, which the caller may widen', () => {
    const late = {
      ...absence,
      after: [
        ...standing(RETURN + 500, 230, 9),
        ...playing(RETURN + 5000, 230, 20)
      ]
    }
    assert.deepEqual(playedOn(late).reasons, [
      'moved only 5000 ms after the app was shown'
    ])
    assert.equal(playedOn({ ...late, budgetMs: 10_000 }).pass, true)
  })

  it('fails a picture black for 5 s that had 4 s to show and 10 s to move', () => {
    const late = { ...absence, after: playing(RETURN + 5000, 230, 20) }
    const limits = { budgetMs: 10_000, blackMs: 4000 }
    assert.deepEqual(playedOn({ ...late, ...limits }).reasons, [
      'black or unreadable for 5000 ms after the app was shown'
    ])
    assert.equal(playedOn({ ...late, budgetMs: 10_000 }).pass, true)
  })

  it('passes a start just inside the budget and fails one just outside', () => {
    const startingAt = (ms: number): string[] =>
      playedOn({
        ...absence,
        after: [
          ...standing(RETURN + 500, 230, 7),
          ...playing(RETURN + ms, 230, 20)
        ]
      }).reasons
    assert.deepEqual(startingAt(4000), [])
    assert.deepEqual(startingAt(4001), [
      'moved only 4001 ms after the app was shown'
    ])
  })

  it('judges the place on the run, not on a frame a reload flashes', () => {
    const flash = standing(RETURN + 2500, 6720, 2)
    const verdict = playedOn({
      ...absence,
      after: [...flash, ...playing(RETURN + 3500, 240, 20)]
    })
    assert.deepEqual(verdict.reasons, [])
    assert.equal(verdict.cameBackAt, 240)
    assert.match(
      playedOn({
        ...absence,
        after: [...flash, ...playing(RETURN + 3500, 1680, 20)]
      }).reasons.join(),
      /from frame 1680, past/
    )
  })

  it('allows what played unseen, but not time it was seen standing', () => {
    const run = playing(RETURN + 3500, 440, 20)
    assert.equal(playedOn({ ...absence, after: run }).pass, true)
    assert.match(
      playedOn({
        ...absence,
        after: [at(RETURN + 3000, 230), ...run]
      }).reasons.join(),
      /from frame 440, past 340/
    )
  })

  it('fails one that played on out of sight, or went back', () => {
    const on = playedOn({ ...absence, after: playing(RETURN + 500, 500, 20) })
    assert.match(on.reasons.join(), /past 340/)
    const back = playedOn({ ...absence, after: playing(RETURN + 500, 10, 20) })
    assert.match(back.reasons.join(), /before 190/)
  })

  it('fails when nothing was read', () => {
    const verdict = playedOn({
      ...absence,
      before: [at(13_000, null)],
      after: []
    })
    assert.equal(verdict.reasons.length, 2)
    assert.equal(verdict.leftAt, null)
    assert.equal(verdict.cameBackAt, null)
  })
})

describe('a picture black after the return', () => {
  const lateFrom = (ms: number): CounterReading[] => [
    ...dark.filter(one => one.atMs < RETURN + ms),
    ...playing(RETURN + ms, 200, 30)
  ]

  it('fails, and says for how long, when it was readable before', () => {
    const black = ['black or unreadable for 9500 ms after the app was shown']
    const judged = { ...absence, after: dark }
    assert.deepEqual(playedOn(judged).reasons, black)
    assert.deepEqual(tilePlayedOn(judged).reasons, black)
    assert.deepEqual(
      movesAgain({ after: dark, samples: [], shownAtMs: RETURN }).reasons,
      black
    )
  })

  it('fails when it is readable only past the budget', () => {
    const after = lateFrom(4500)
    const black = /^black or unreadable for 4500 ms after the app was shown/
    assert.match(playedOn({ ...absence, after }).reasons.join(), black)
    assert.match(tilePlayedOn({ ...absence, after }).reasons.join(), black)
    assert.match(
      movesAgain({ after, samples: [], shownAtMs: RETURN }).reasons.join(),
      black
    )
    assert.doesNotMatch(
      playedOn({ ...absence, after: lateFrom(4000) }).reasons.join(),
      /black/
    )
  })

  it('is not measured when it was unread before, or no picture was taken', () => {
    assert.deepEqual(
      playedOn({ ...absence, before: [], after: dark }).reasons,
      ['no counter read before leaving', 'no counter read after the return']
    )
    assert.deepEqual(playedOn({ ...absence, after: [] }).reasons, [
      'no counter read after the return'
    ])
  })
})

describe('a picture that goes black after it was readable', () => {
  const unread = (fromMs: number, toMs: number): CounterReading[] =>
    Array.from({ length: Math.ceil((toMs - fromMs) / 200) }, (_, i) =>
      at(RETURN + fromMs + i * 200, null)
    )
  /** Playing from `fromMs` to before `toMs` after the return, frame 230 at 500 ms. */
  const plays = (fromMs: number, toMs: number): CounterReading[] =>
    Array.from({ length: Math.ceil((toMs - fromMs) / 200) }, (_, i) =>
      at(RETURN + fromMs + i * 200, 230 + ((fromMs - 500) * 60) / 1000 + i * 12)
    )
  const stands = (fromMs: number, toMs: number): CounterReading[] =>
    plays(fromMs, toMs).map(one => ({ ...one, frame: 190 }))
  const paused = [at(1, 190)]
  const verdicts = (
    film: (shows: typeof plays) => CounterReading[]
  ): Record<'playedOn' | 'tilePlayedOn' | 'stoodStill', string[]> => ({
    playedOn: playedOn({ ...absence, after: film(plays) }).reasons,
    tilePlayedOn: tilePlayedOn({ ...absence, after: film(plays) }).reasons,
    stoodStill: stoodStill(paused, film(stands), 'ios', RETURN).reasons
  })
  const all = (reasons: string[]): ReturnType<typeof verdicts> => ({
    playedOn: reasons,
    tilePlayedOn: reasons,
    stoodStill: reasons
  })

  it('passes the phone’s snapshot and a 600 ms gap before the picture, and says how long it was', () => {
    const film = (shows: typeof plays): CounterReading[] => [
      ...shows(100, 200),
      ...unread(200, 700),
      ...shows(700, 9700)
    ]
    assert.deepEqual(verdicts(film), all([]))
    assert.equal(gapLine(film(stands), RETURN), '600 ms from 100 ms')
    assert.equal(gapLine(plays(500, 9700), RETURN), null)
    assert.equal(gapLine(dark, RETURN), null)
  })

  it('counts what is black from the end of the start limit on, over half a second of it', () => {
    const film =
      (toMs: number) =>
      (shows: typeof plays): CounterReading[] => [
        ...shows(500, 3500),
        ...unread(3500, toMs),
        ...shows(toMs, 12_500)
      ]
    assert.deepEqual(verdicts(film(4000)), all([]))
    assert.deepEqual(verdicts(film(4500)), all([]))
    assert.deepEqual(
      verdicts(film(4700)),
      all(['went black 3300 ms after the app was shown, for 1400 ms'])
    )
  })

  it('fails one black in the middle of the film, past the limit', () => {
    assert.deepEqual(
      verdicts(shows => [
        ...shows(500, 6500),
        ...unread(6500, 7300),
        ...shows(7300, 12_500)
      ]),
      all(['went black 6300 ms after the app was shown, for 1000 ms'])
    )
  })

  it('fails one black at the end of the film, whenever that began', () => {
    assert.deepEqual(
      verdicts(shows => [...shows(500, 6500), ...unread(6500, 9500)]),
      all([
        'went black 6300 ms after the app was shown, for 3000 ms, to the end of the film'
      ])
    )
    // Four good readings, and nothing since: within the start limit too.
    assert.deepEqual(
      verdicts(shows => [...shows(500, 1300), ...unread(1300, 3300)]),
      all([
        'went black 1100 ms after the app was shown, for 2000 ms, to the end of the film'
      ])
    )
  })

  it('takes one reading missed for no black picture, however far apart they are', () => {
    const missed = (shows: typeof plays): CounterReading[] => [
      ...shows(500, 6500),
      at(RETURN + 6900, null),
      ...shows(7300, 9500)
    ]
    assert.deepEqual(verdicts(missed), all([]))
    assert.deepEqual(
      verdicts(shows => [...missed(shows), at(RETURN + 11_000, null)]),
      all([])
    )
    // Two in half a second are none either.
    assert.deepEqual(
      verdicts(shows => [...shows(500, 6500), ...unread(6500, 6900)]),
      all([])
    )
  })

  it('gives a start with a longer limit as long, and no more', () => {
    const film = (toMs: number): CounterReading[] => [
      at(RETURN + 100, 190),
      ...unread(200, toMs),
      ...plays(toMs, 20_000).map(one => ({
        ...one,
        frame: 200 + ((one.atMs - RETURN - toMs) * 60) / 1000
      }))
    ]
    const late = { ...absence, budgetMs: 10_000, blackMs: 4000 }
    assert.deepEqual(playedOn({ ...late, after: film(6000) }).reasons, [])
    assert.match(
      playedOn({ ...late, budgetMs: 4000, after: film(6000) }).reasons.join(),
      /went black 100 ms after the app was shown, for 5900 ms/
    )
  })

  it('fails a preview too', () => {
    const after = [...plays(500, 6500), ...unread(6500, 9500)]
    assert.match(
      movesAgain({ after, samples: [], shownAtMs: RETURN }).reasons.join(),
      /went black 6300 ms/
    )
  })

  it('does not call one moving that ended black', () => {
    const film = plays(500, 6500)
    assert.equal(movementOf(film, RETURN).moving, true)
    assert.equal(
      movementOf([...film, at(RETURN + 9000, null)], RETURN).moving,
      true
    )
    assert.equal(
      movementOf([...film, ...unread(6500, 9500)], RETURN).moving,
      false
    )
  })
})

describe('tilePlayedOn', () => {
  // A Pixel's tile, every 200 ms from 400 ms after the app was shown: it
  // creeps, then catches up in two readings.
  const creep = [
    763, 771, 779, 781, 789, 793, 804, 812, 840, 870, 882, 894, 905, 918, 930
  ].map((frame, i) => at(RETURN + 400 + i * 200, frame))
  const left = {
    before: [at(15_476, 717)],
    awayAtMs: 16_094,
    shownAtMs: RETURN
  }

  it('passes a creep and a catch-up that keep to the time', () => {
    const verdict = tilePlayedOn({ ...left, after: creep })
    assert.deepEqual(verdict.reasons, [])
    assert.equal(verdict.pass, true)
    assert.equal(verdict.cameBackAt, 763)
    assert.equal(verdict.startMs, 2200)
    assert.equal(verdict.jumpFrames, 18)
    assert.ok(Math.abs((verdict.creepRate ?? 0) - 49 / 84) < 0.001)
  })

  it('has no creep when it runs at once', () => {
    const verdict = tilePlayedOn({
      ...left,
      after: standing(RETURN + 400, 740, 1).concat(
        playing(RETURN + 600, 752, 20)
      )
    })
    assert.deepEqual(verdict.reasons, [])
    assert.equal(verdict.creepRate, null)
  })

  it('fails footage skipped before the run or within it', () => {
    const skipFrom = (first: number, by: number): CounterReading[] =>
      creep.map((one, i) =>
        i < first ? one : { ...one, frame: (one.frame ?? 0) + by }
      )
    assert.match(
      tilePlayedOn({ ...left, after: skipFrom(9, 60) }).reasons.join(),
      /skipped ahead: 59 frames more/
    )
    // The catch-up ends 1 frame behind the time: 16 more is 15 ahead.
    assert.equal(tilePlayedOn({ ...left, after: skipFrom(9, 16) }).pass, true)
    assert.match(
      tilePlayedOn({ ...left, after: skipFrom(9, 17) }).reasons.join(),
      /skipped ahead: 16 frames more/
    )
  })

  it('fails a first frame outside either place limit', () => {
    // 717, 618 ms to being away, 400 ms unseen and a second: 838.
    const first = (frame: number): string =>
      tilePlayedOn({
        ...left,
        after: playing(RETURN + 400, frame, 20)
      }).reasons.join()
    assert.equal(first(717), '')
    assert.match(first(716), /from frame 716, before 717/)
    assert.equal(first(838), '')
    assert.match(first(839), /from frame 839, past 838/)
  })

  it('takes nothing from before the app was shown', () => {
    const verdict = tilePlayedOn({
      ...left,
      after: [at(RETURN - 200, 100), ...creep]
    })
    assert.equal(verdict.cameBackAt, 763)
  })

  it('fails a start past the budget, a tile that stands, and no reading', () => {
    assert.match(
      tilePlayedOn({ ...left, after: creep, budgetMs: 2199 }).reasons.join(),
      /moved only 2200 ms after/
    )
    assert.match(
      tilePlayedOn({
        ...left,
        after: standing(RETURN + 400, 740, 20)
      }).reasons.join(),
      /never played on after the return: frame 740 to 740/
    )
    assert.deepEqual(tilePlayedOn({ ...left, before: [], after: [] }).reasons, [
      'no counter read before leaving',
      'no counter read after the return'
    ])
  })
})

describe('movesAgain', () => {
  const samplesFor = (
    readings: CounterReading[],
    diff: (atMs: number) => number = () => 5
  ): ReturnType<typeof samplesOf> =>
    samplesOf(
      readings.map(one => one.atMs),
      readings.slice(1).map(one => diff(one.atMs))
    )

  it('passes a preview that starts anywhere and keeps moving', () => {
    const after = playing(RETURN + 1000, 1, 24)
    const verdict = movesAgain({
      after,
      samples: samplesFor(after),
      shownAtMs: RETURN
    })
    assert.deepEqual(verdict.reasons, [])
    assert.equal(verdict.startMs, 1000)
  })

  it('holds the start to the budget it is given', () => {
    const after = playing(RETURN + 5000, 1, 24)
    const back = { after, samples: samplesFor(after), shownAtMs: RETURN }
    assert.match(movesAgain(back).reasons.join(), /moved only 5000 ms/)
    assert.equal(movesAgain({ ...back, budgetMs: 8000 }).pass, true)
  })

  it('fails one that stands still again, or was not watched long enough', () => {
    const after = [
      ...playing(RETURN + 1000, 1, 8),
      ...standing(RETURN + 5000, 211, 16)
    ]
    const stopped = movesAgain({
      after,
      samples: samplesFor(after, atMs => (atMs > RETURN + 4500 ? 0 : 5)),
      shownAtMs: RETURN
    })
    assert.match(stopped.reasons.join(), /stood still for/)
    const brief = playing(RETURN + 1000, 1, 8)
    assert.match(
      movesAgain({
        after: brief,
        samples: samplesFor(brief),
        shownAtMs: RETURN
      }).reasons.join(),
      /only 3500 readable ms/
    )
  })

  it('fails when nothing moved, was read, or was pictured', () => {
    const still = standing(RETURN, 5, 10)
    assert.match(
      movesAgain({
        after: still,
        samples: samplesFor(still, () => 0),
        shownAtMs: RETURN
      }).reasons.join(),
      /never moved/
    )
    assert.match(
      movesAgain({
        after: [],
        samples: [],
        shownAtMs: RETURN
      }).reasons.join(),
      /no counter/
    )
    assert.match(
      movesAgain({
        after: playing(RETURN, 1, 10),
        samples: [],
        shownAtMs: RETURN
      }).reasons.join(),
      /did not keep changing/
    )
  })
})

describe('movementOf', () => {
  it('times a start that is stopped a moment later', () => {
    assert.deepEqual(
      movementOf(
        [
          at(RETURN + 100, 230),
          at(RETURN + 200, 230),
          at(RETURN + 300, 236),
          at(RETURN + 400, 240),
          at(RETURN + 500, 240)
        ],
        RETURN
      ),
      { first: 230, last: 240, movedFromMs: 200, lastNewMs: 400, moving: false }
    )
  })

  it('tells a picture still moving from one that never did', () => {
    assert.equal(movementOf(playing(RETURN, 1, 4), RETURN).moving, true)
    const still = movementOf(standing(RETURN, 1, 4), RETURN)
    assert.equal(still.moving, false)
    assert.equal(still.movedFromMs, null)
    assert.equal(movementOf([at(RETURN, 5)], RETURN).moving, false)
  })

  it('says nothing of readings with no frame', () => {
    assert.equal(movementOf([at(RETURN, null)], RETURN).first, null)
  })
})

describe('stoodStill', () => {
  it('passes four readings of the paused frame', () => {
    const after = [at(RETURN, null), ...standing(RETURN, 77, 4)]
    assert.equal(stoodStill([at(1, 77)], after, 'ios', RETURN).pass, true)
    assert.equal(stoodStill([at(1, 77)], after, 'android', RETURN).pass, true)
  })

  it('lets Android alone come back one frame on, and only stand there', () => {
    const paused = [at(1, 77)]
    const one = standing(RETURN, 78, 4)
    assert.equal(stoodStill(paused, one, 'android', RETURN).pass, true)
    assert.match(
      stoodStill(paused, one, 'ios', RETURN).reasons.join(),
      /paused at frame 77, then showed 78/
    )
    assert.match(
      stoodStill(
        paused,
        standing(RETURN, 79, 4),
        'android',
        RETURN
      ).reasons.join(),
      /paused at frame 77, then showed 79/
    )
    assert.match(
      stoodStill(
        paused,
        standing(RETURN, 76, 4),
        'android',
        RETURN
      ).reasons.join(),
      /paused at frame 77, then showed 76/
    )
    assert.match(
      stoodStill(
        paused,
        [...one, at(RETURN + 5000, 79)],
        'android',
        RETURN
      ).reasons.join(),
      /came back at frame 78, then showed 79/
    )
  })

  it('fails a picture that moved, too few readings, or none while paused', () => {
    assert.match(
      stoodStill(
        [at(1, 77)],
        [...standing(RETURN, 77, 4), at(RETURN + 5000, 78)],
        'ios',
        RETURN
      ).reasons.join(),
      /came back at frame 77, then showed 78/
    )
    assert.match(
      stoodStill(
        [at(1, 77)],
        standing(RETURN, 77, 3),
        'ios',
        RETURN
      ).reasons.join(),
      /only 3/
    )
    assert.match(
      stoodStill([at(1, 77)], dark, 'ios', RETURN).reasons.join(),
      /^black or unreadable for 9500 ms after the app was shown$/
    )
    assert.match(
      stoodStill([], dark, 'ios', RETURN).reasons.join(),
      /^no counter read while paused,only 0 readable/
    )
    assert.equal(
      stoodStill([], standing(RETURN, 77, 4), 'ios', RETURN).pass,
      false
    )
  })
})

describe('stoodAfterReload', () => {
  const paused = [at(1, 3600)]
  /** A reading each 200 ms from `fromMs`, all of one frame. */
  const shows = (
    fromMs: number,
    frame: number | null,
    ms: number
  ): CounterReading[] =>
    Array.from({ length: Math.ceil(ms / 200) }, (_, i) =>
      at(fromMs + i * 200, frame)
    )
  /** Black for 2 s, `flashMs` of the newest frame, then the paused one. */
  const reloaded = (flashMs: number, stoodMs = 12_400): CounterReading[] => [
    ...shows(RETURN, null, 2000),
    ...shows(RETURN + 2000, 10_680, flashMs),
    ...shows(RETURN + 2000 + flashMs, 3600, stoodMs)
  ]
  const judge = (
    after: CounterReading[],
    reloadedAtMs: number | null = RETURN + 1500
  ): ReturnType<typeof stoodAfterReload> =>
    stoodAfterReload(paused, after, 'ios', RETURN, reloadedAtMs)

  it('passes a 0.4 s flash of another frame while it was loaded again', () => {
    assert.deepEqual(judge(reloaded(400)), {
      pass: true,
      reasons: [],
      settledMs: 2400,
      wrong: { count: 2, ms: 400 }
    })
    // The picture it replaces may still show the paused frame before that.
    const before = [at(RETURN + 100, 3600), ...reloaded(400).slice(1)]
    assert.equal(judge(before).pass, true)
  })

  it('takes the replaced picture’s frame, read after the estimated reload, for no settling', () => {
    // The app was on film before its own event: the estimate is early.
    const after = [...shows(RETURN, 3600, 2000), ...reloaded(400).slice(10)]
    assert.deepEqual(judge(after), {
      pass: true,
      reasons: [],
      settledMs: 2400,
      wrong: { count: 2, ms: 400 }
    })
    const long = [...shows(RETURN, 3600, 2000), ...reloaded(1500).slice(10)]
    assert.deepEqual(judge(long).reasons, [
      'showed other frames than 3600 for 1500 ms'
    ])
  })

  it('fails a 1.5 s one', () => {
    assert.deepEqual(judge(reloaded(1500)).reasons, [
      'showed other frames than 3600 for 1500 ms'
    ])
    assert.equal(judge(reloaded(1000)).pass, true)
  })

  it('fails a 0.4 s one when nothing was loaded again', () => {
    assert.match(
      judge(reloaded(400), null).reasons.join(),
      /paused at frame 3600, then showed 10680/
    )
    assert.equal(judge(reloaded(0), null).pass, true)
  })

  it('fails one that is black for longer than it may be, where that is limited', () => {
    const limited = (blackMs: number): string[] =>
      stoodAfterReload(
        paused,
        reloaded(400),
        'ios',
        RETURN,
        RETURN + 1500,
        blackMs
      ).reasons
    assert.deepEqual(limited(2000), [])
    assert.deepEqual(limited(1999), [
      'black or unreadable for 2000 ms after the app was shown'
    ])
  })

  it('fails one that goes black after it has settled, once the reload’s own limit is over', () => {
    const after = (fromMs: number, toMs: number | null): CounterReading[] =>
      reloaded(400, 18_000).map(one =>
        one.atMs >= RETURN + fromMs &&
        (toMs == null || one.atMs < RETURN + toMs)
          ? { ...one, frame: null }
          : one
      )
    assert.deepEqual(judge(after(5000, 7000)).reasons, [])
    assert.deepEqual(judge(after(12_000, 14_000)).reasons, [
      'went black 11800 ms after the app was shown, for 2200 ms'
    ])
    assert.match(
      judge(after(17_000, null)).reasons.join(),
      /to the end of the film/
    )
  })

  it('fails another frame after it has settled', () => {
    const after = [...reloaded(400), at(RETURN + 15_000, 5280)]
    assert.deepEqual(judge(after).reasons, [
      'came back at frame 3600, then showed 5280'
    ])
  })

  it('fails one that is never back, or late, or not seen for long enough', () => {
    assert.match(
      judge([
        ...shows(RETURN, null, 2000),
        ...shows(RETURN + 2000, 5280, 12_000)
      ]).reasons.join(),
      /never came back to frame 3600 after it was loaded again/
    )
    const late = [
      ...shows(RETURN, null, 10_200),
      ...shows(RETURN + 10_200, 3600, 12_400)
    ]
    assert.deepEqual(judge(late).reasons, [
      'came back to frame 3600 only 10200 ms after the app was shown'
    ])
    assert.deepEqual(judge(reloaded(400, 4000)).reasons, [
      'seen for only 3800 ms after it came back'
    ])
  })
})

describe('playedFrom', () => {
  const paused = standing(0, 3600, 4)
  // Filmed from before the tap: standing until RETURN + 1000.
  const stands = standing(RETURN, 3600, 3)

  it('passes a tap that plays on from the frame it stood at, however late the command answers', () => {
    assert.deepEqual(
      playedFrom(
        paused,
        [...stands, ...playing(RETURN + 1500, 3620, 8)],
        'ios'
      ),
      []
    )
  })

  it('allows the film time between the two readings and a second', () => {
    const next = (frame: number): string[] =>
      playedFrom(
        paused,
        [...stands, at(RETURN + 1200, null), at(RETURN + 1500, frame)],
        'ios'
      )
    assert.deepEqual(next(3690), [])
    assert.match(next(3691).join(), /from frame 3691, past 3690/)
  })

  it('fails a jump of two seconds, and one back', () => {
    assert.match(
      playedFrom(
        paused,
        [...stands, ...playing(RETURN + 1500, 3720, 8)],
        'ios'
      ).join(),
      /played on from frame 3720, past 3690/
    )
    assert.match(
      playedFrom(
        paused,
        [...stands, ...playing(RETURN + 1500, 3480, 8)],
        'ios'
      ).join(),
      /played on from frame 3480, before 3600/
    )
  })

  it('has measured nothing without a standing picture before it, or one that moved', () => {
    const unseen = /not measured: the film does not show frame 3600/
    assert.match(
      playedFrom(paused, playing(RETURN, 3610, 8), 'ios').join(),
      unseen
    )
    assert.match(playedFrom(paused, dark, 'ios').join(), unseen)
    assert.match(
      playedFrom(paused, stands, 'ios').join(),
      /not measured: the film shows no frame that moved/
    )
    assert.match(
      playedFrom([], stands, 'ios').join(),
      /not measured: no counter read while paused/
    )
  })

  it('takes the frame Android redraws on a return for the paused one, and measures from there', () => {
    const held = standing(0, 13_459, 4)
    const from = (
      stood: number,
      next: number,
      platform: 'ios' | 'android'
    ): string =>
      playedFrom(
        held,
        [...standing(RETURN, stood, 3), at(RETURN + 1500, next)],
        platform
      ).join()
    const unseen = /not measured: the film does not show frame 13459/
    assert.equal(from(13_460, 13_481, 'android'), '')
    assert.match(from(13_460, 13_481, 'ios'), unseen)
    assert.match(from(13_461, 13_481, 'android'), unseen)
    assert.match(from(13_458, 13_481, 'android'), unseen)
    assert.equal(from(13_460, 13_550, 'android'), '')
    assert.match(
      from(13_460, 13_551, 'android'),
      /played on from frame 13551, past 13550/
    )
    assert.match(
      from(13_460, 13_459, 'android'),
      /played on from frame 13459, before 13460/
    )
  })
})

describe('keptMoving', () => {
  it('passes real speed and fails a picture that stopped', () => {
    assert.equal(keptMoving([at(0, 0)], [at(3000, 180)]).pass, true)
    assert.equal(keptMoving([at(0, 0)], [at(3000, 60)]).pass, false)
  })

  it('fails when a side was not read', () => {
    assert.deepEqual(keptMoving([], [at(3000, 60)]), {
      pass: false,
      rate: null,
      from: null,
      to: 60
    })
    assert.equal(keptMoving([at(0, 4)], []).from, 4)
  })
})

describe('framesApart', () => {
  it('compares the tiles in the nearest picture both were read in', () => {
    const one = [at(1000, 10), at(6000, 310), at(6500, 340)]
    const two = [at(1000, 90), at(6000, null), at(6500, 345)]
    assert.equal(framesApart([one, two], 6000), 5)
  })

  it('answers null when no picture has both', () => {
    assert.equal(framesApart([[at(1, 1)], [at(1, null)]], 1), null)
    assert.equal(framesApart([], 1), null)
  })
})

describe('readingLine', () => {
  it('writes ms and frame, and - for an unread one', () => {
    assert.equal(
      readingLine([at(1500, 7), at(2000, null)], 1000),
      '500:7 1000:-'
    )
  })
})
