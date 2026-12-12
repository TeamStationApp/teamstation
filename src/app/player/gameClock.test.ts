import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'

import type { TeamStationClient } from '../../common/api'
import type { GameClock, GameClockAngle } from '../../common/wallTimeline'
import type { Schedule } from '../scoreboard/scoreboardSocket'
import {
  angleOf,
  gameClockEntries,
  gameLabel,
  gameSeconds,
  gameWindow,
  heldGameClock,
  joinClock,
  spanAt,
  subscribeGameClock,
  wallCursor,
  wallOfGameSeconds
} from './gameClock'

const ZERO = 1_791_800_000_000

function angle(
  videoId: string,
  spans: Array<[number, number]>,
  extra: Partial<GameClockAngle> = {}
): GameClockAngle {
  return {
    videoId,
    label: videoId,
    spans,
    source: 'sei',
    confidence: 'frame',
    live: false,
    throughMs: spans.length === 0 ? null : 1000,
    unplaceable: false,
    ...extra
  }
}

function clockOf(
  angles: GameClockAngle[],
  extra: Partial<GameClock> = {}
): GameClock {
  const firsts = angles
    .filter(one => one.spans.length > 0 && !one.unplaceable)
    .map(one => one.spans[0][0])
  return {
    zeroMs: ZERO,
    firstPictureMs: firsts.length === 0 ? null : Math.min(...firsts),
    angles,
    live: angles.some(one => one.live),
    ...extra
  }
}

describe('the game clock (M4)', function () {
  describe('its label', function () {
    it('reads from the game’s start: zero, a minute either side, an hour before', function () {
      expect(gameLabel(0)).equals('0:00:00')
      expect(gameLabel(-60_000)).equals('-1:00')
      expect(gameLabel(60_000)).equals('0:01:00')
      expect(gameLabel(-3_600_000)).equals('-1:00:00')
      expect(gameLabel(3_725_000)).equals('1:02:05')
      expect(gameLabel(-65_000)).equals('-1:05')
    })

    it('never reads minus zero, and steps on whole seconds', function () {
      expect(gameLabel(-400)).equals('0:00:00')
      expect(gameLabel(-600)).equals('-0:01')
      expect(gameLabel(1_400)).equals('0:00:01')
    })

    it('turns a wall time into the signed seconds a link carries, and back', function () {
      const clock = { zeroMs: ZERO }
      expect(gameSeconds(clock, ZERO - 90_000)).equals(-90)
      expect(gameSeconds(clock, ZERO + 734_400)).equals(734)
      expect(wallOfGameSeconds(clock, -90)).equals(ZERO - 90_000)
    })
  })

  describe('its window', function () {
    it('opens at the earliest picture, before zero', function () {
      const clock = clockOf([
        angle('first', [[ZERO - 60_000, ZERO + 600_000]]),
        angle('third', [
          [ZERO + 60_000, ZERO + 120_000],
          [ZERO + 140_000, ZERO + 900_000]
        ])
      ])
      expect(gameWindow(clock)).deep.equals({
        fromMs: ZERO - 60_000,
        toMs: ZERO + 900_000
      })
      expect(gameLabel((gameWindow(clock)?.fromMs ?? 0) - clock.zeroMs)).equals(
        '-1:00'
      )
    })

    it('runs on to a live picture further on than the poll read', function () {
      const clock = clockOf([
        angle('live', [[ZERO, ZERO + 10_000]], { live: true })
      ])
      expect(gameWindow(clock, ZERO + 14_000)?.toMs).equals(ZERO + 14_000)
      expect(gameWindow(clock, null)?.toMs).equals(ZERO + 10_000)
    })

    it('is null with nothing placed, and never has no width', function () {
      expect(gameWindow(null)).equals(null)
      expect(
        gameWindow(clockOf([angle('none', [], { unplaceable: true })]))
      ).equals(null)
      expect(gameWindow(clockOf([angle('still', [[ZERO, ZERO]])]))).deep.equals(
        {
          fromMs: ZERO,
          toMs: ZERO + 1000
        }
      )
    })

    it('does not move a label when the earliest video is deleted', function () {
      const early = angle('early', [[ZERO - 300_000, ZERO + 60_000]])
      const late = angle('late', [[ZERO + 30_000, ZERO + 600_000]])
      const before = clockOf([early, late])
      const after = clockOf([late])
      const moment = ZERO + 45_000
      expect(gameLabel(moment - before.zeroMs)).equals(
        gameLabel(moment - after.zeroMs)
      )
      expect(gameLabel(moment - after.zeroMs)).equals('0:00:45')
      // The window opens later; zero, and so every label, stays.
      expect(gameWindow(after)?.fromMs).equals(ZERO + 30_000)
    })

    it('leaves an unplaceable angle out of the window, and answers it so', function () {
      const loose = angle('loose', [], { unplaceable: true, throughMs: null })
      const clock = clockOf([angle('placed', [[ZERO, ZERO + 60_000]]), loose])
      expect(gameWindow(clock)).deep.equals({
        fromMs: ZERO,
        toMs: ZERO + 60_000
      })
      expect(spanAt(angleOf(clock, 'loose'), ZERO + 1000)).deep.equals({
        kind: 'unplaceable'
      })
      expect(spanAt(null, ZERO)).deep.equals({ kind: 'unplaceable' })
      expect(angleOf(clock, 'missing')).equals(null)
      expect(angleOf(null, 'placed')).equals(null)
      expect(angleOf(clock, null)).equals(null)
    })
  })

  describe('where an angle is at a moment', function () {
    const holed = angle('holed', [
      [ZERO, ZERO + 60_000],
      [ZERO + 70_000, ZERO + 120_000],
      [ZERO + 130_000, ZERO + 200_000]
    ])

    it('is inside a span, before it started, in a hole, or after it ended', function () {
      expect(spanAt(holed, ZERO + 30_000)).deep.equals({
        kind: 'inside',
        span: [ZERO, ZERO + 60_000]
      })
      expect(spanAt(holed, ZERO + 70_000)).deep.equals({
        kind: 'inside',
        span: [ZERO + 70_000, ZERO + 120_000]
      })
      expect(spanAt(holed, ZERO - 1)).deep.equals({
        kind: 'beforeStart',
        next: [ZERO, ZERO + 60_000]
      })
      expect(spanAt(holed, ZERO + 65_000)).deep.equals({
        kind: 'hole',
        next: [ZERO + 70_000, ZERO + 120_000]
      })
      expect(spanAt(holed, ZERO + 125_000)).deep.equals({
        kind: 'hole',
        next: [ZERO + 130_000, ZERO + 200_000]
      })
      expect(spanAt(holed, ZERO + 200_001)).deep.equals({
        kind: 'afterEnd',
        last: [ZERO + 130_000, ZERO + 200_000]
      })
    })

    it('is not recording yet for a live angle with no picture read', function () {
      expect(spanAt(angle('waiting', [], { live: true }), ZERO)).deep.equals({
        kind: 'beforeStart',
        next: null
      })
    })
  })

  describe('the cursor with no picture', function () {
    it('runs at 1× from where it started, pauses, resumes and stops at its end', function () {
      let now = 1000
      const cursor = wallCursor(() => now)
      expect(cursor.at()).equals(null)
      expect(cursor.running()).equals(false)
      expect(cursor.ended()).equals(false)
      cursor.start(ZERO, ZERO + 10_000)
      now += 5000
      expect(cursor.at()).equals(ZERO + 5000)
      expect(cursor.running()).equals(true)
      cursor.pause()
      now += 3000
      expect(cursor.at()).equals(ZERO + 5000)
      expect(cursor.running()).equals(false)
      cursor.pause()
      expect(cursor.at()).equals(ZERO + 5000)
      cursor.resume()
      cursor.resume()
      now += 4000
      expect(cursor.at()).equals(ZERO + 9000)
      now += 4000
      expect(cursor.at()).equals(ZERO + 10_000)
      expect(cursor.ended()).equals(true)
      expect(cursor.running()).equals(false)
      cursor.stop()
      expect(cursor.at()).equals(null)
      cursor.resume()
      expect(cursor.at()).equals(null)
    })

    it('runs with no end, on performance.now by default', function () {
      const cursor = wallCursor()
      cursor.start(ZERO)
      expect(cursor.at() ?? 0).at.least(ZERO)
      expect(cursor.ended()).equals(false)
    })
  })

  describe('joining a poll', function () {
    it('joins a cursor read to the held spans, replaces a whole read, and drops a gone angle', function () {
      const held = clockOf([
        angle('a', [[ZERO, ZERO + 10_000]], { live: true, throughMs: 10_000 }),
        angle('b', [[ZERO, ZERO + 5000]], { throughMs: 5000 }),
        angle('gone', [[ZERO, ZERO + 1000]])
      ])
      const answer = clockOf(
        [
          angle('a', [[ZERO + 10_000, ZERO + 14_000]], {
            live: true,
            throughMs: 14_000
          }),
          angle('b', [[ZERO + 1000, ZERO + 9000]], { throughMs: null }),
          angle('new', [[ZERO + 2000, ZERO + 3000]], { throughMs: 1000 })
        ],
        { firstPictureMs: null }
      )
      const joined = joinClock(
        held,
        answer,
        new Map([
          ['a', 10_000],
          ['b', 5000]
        ])
      )
      expect(joined.angles.map(one => one.videoId)).deep.equals([
        'a',
        'b',
        'new'
      ])
      expect(joined.angles[0].spans).deep.equals([[ZERO, ZERO + 14_000]])
      expect(joined.angles[0].throughMs).equals(14_000)
      // Read from its cursor with nothing new: its own cursor stands.
      expect(joined.angles[1].throughMs).equals(5000)
      expect(joined.angles[1].spans).deep.equals([[ZERO, ZERO + 9000]])
      expect(joined.angles[2].spans).deep.equals([[ZERO + 2000, ZERO + 3000]])
      expect(joined.firstPictureMs).equals(ZERO)
      expect(joinClock(null, answer, new Map()).firstPictureMs).equals(null)
    })
  })

  describe('one poll per game', function () {
    afterEach(function () {
      expect(gameClockEntries()).equals(0)
    })

    /** A schedule whose timers run when the test says. */
    function manualSchedule(): {
      schedule: Schedule
      fire: () => void
      pending: () => number
    } {
      let queue: Array<() => void> = []
      return {
        schedule: run => {
          queue.push(run)
          return () => {
            queue = queue.filter(one => one !== run)
          }
        },
        fire: () => {
          const due = queue
          queue = []
          for (const run of due) run()
        },
        pending: () => queue.length
      }
    }

    const settle = async (): Promise<void> => {
      for (let i = 0; i < 5; i += 1) await Promise.resolve()
    }

    it('is shared by two subscribers, sends each angle’s throughMs back, joins the spans, and stops when the last leaves', async function () {
      const asked: Array<string | null> = []
      const answers: GameClock[] = [
        clockOf([
          angle('live', [[ZERO, ZERO + 8000]], { live: true, throughMs: 8000 }),
          angle('done', [[ZERO - 60_000, ZERO + 5000]], { throughMs: 65_000 })
        ]),
        clockOf(
          [
            angle('live', [[ZERO + 8000, ZERO + 12_000]], {
              live: true,
              throughMs: 12_000
            }),
            angle('done', [[ZERO + 5000, ZERO + 5000]], { throughMs: 65_000 })
          ],
          { firstPictureMs: ZERO - 60_000 }
        ),
        clockOf(
          [
            angle('live', [[ZERO + 12_000, ZERO + 16_000]], {
              live: true,
              throughMs: 16_000
            }),
            angle('done', [[ZERO + 5000, ZERO + 5000]], { throughMs: 65_000 })
          ],
          { firstPictureMs: ZERO - 60_000 }
        )
      ]
      const client = {
        gameClock: async (
          _gameId: string,
          after?: ReadonlyMap<string, number>
        ): Promise<GameClock> => {
          asked.push(
            after == null
              ? null
              : [...after].map(([id, ms]) => `${id}:${ms}`).join(',')
          )
          const answer = answers.shift()
          if (answer == null) throw new Error('no more')
          return answer
        }
      } as unknown as TeamStationClient
      const timers = manualSchedule()
      const first: Array<GameClock | null> = []
      const second: Array<GameClock | null> = []
      const leaveFirst = subscribeGameClock(
        client,
        'g1',
        c => first.push(c),
        timers.schedule
      )
      const leaveSecond = subscribeGameClock(
        client,
        'g1',
        c => second.push(c),
        timers.schedule
      )
      await settle()
      expect(asked).deep.equals([null])
      expect(first).lengthOf(1)
      expect(second).lengthOf(1)
      expect(heldGameClock('g1')?.angles[0].spans).deep.equals([
        [ZERO, ZERO + 8000]
      ])
      expect(timers.pending()).equals(1)

      timers.fire()
      await settle()
      expect(asked[1]).equals('live:8000,done:65000')
      const joined = heldGameClock('g1')
      expect(joined?.angles[0].spans).deep.equals([[ZERO, ZERO + 12_000]])
      expect(joined?.angles[1].spans).deep.equals([
        [ZERO - 60_000, ZERO + 5000]
      ])
      expect(second.at(-1)).equals(joined)

      leaveFirst()
      timers.fire()
      await settle()
      expect(asked[2]).equals('live:12000,done:65000')
      expect(first).lengthOf(2)
      expect(second).lengthOf(3)

      leaveSecond()
      expect(timers.pending()).equals(0)
      expect(heldGameClock('g1')).equals(null)
      expect(heldGameClock(null)).equals(null)
    })

    it('reads a live angle that finished whole once more, then stops polling', async function () {
      const asked: Array<string | null> = []
      const answers: GameClock[] = [
        clockOf([
          angle('cam', [[ZERO, ZERO + 8000]], {
            live: true,
            source: 'arrival',
            throughMs: 8000
          })
        ]),
        clockOf([
          angle('cam', [[ZERO + 8000, ZERO + 9000]], {
            live: false,
            source: 'arrival',
            throughMs: 9000
          })
        ]),
        clockOf([
          angle('cam', [[ZERO + 100, ZERO + 9100]], {
            live: false,
            source: 'sei',
            throughMs: 9000
          })
        ])
      ]
      const client = {
        gameClock: async (
          _gameId: string,
          after?: ReadonlyMap<string, number>
        ) => {
          asked.push(
            after == null
              ? null
              : [...after].map(([id, ms]) => `${id}:${ms}`).join(',')
          )
          const answer = answers.shift()
          if (answer == null) throw new Error('no more')
          return answer
        }
      } as unknown as TeamStationClient
      const timers = manualSchedule()
      const leave = subscribeGameClock(
        client,
        'g2',
        () => undefined,
        timers.schedule
      )
      await settle()
      timers.fire()
      await settle()
      expect(timers.pending()).equals(1)
      timers.fire()
      await settle()
      expect(asked).deep.equals([null, 'cam:8000', null])
      expect(heldGameClock('g2')?.angles[0].spans).deep.equals([
        [ZERO + 100, ZERO + 9100]
      ])
      expect(timers.pending()).equals(0)
      leave()
    })

    it('asks a failed live poll again, and a refused first read never', async function () {
      let calls = 0
      const live = clockOf([
        angle('cam', [[ZERO, ZERO + 4000]], { live: true, throughMs: 4000 })
      ])
      const client = {
        gameClock: async () => {
          calls += 1
          if (calls === 1) return live
          throw new Error('offline')
        }
      } as unknown as TeamStationClient
      const timers = manualSchedule()
      const leave = subscribeGameClock(
        client,
        'g3',
        () => undefined,
        timers.schedule
      )
      await settle()
      timers.fire()
      await settle()
      expect(calls).equals(2)
      expect(timers.pending()).equals(1)
      leave()

      const refusing = {
        gameClock: async () => {
          throw new Error('404')
        }
      } as unknown as TeamStationClient
      const heard: Array<GameClock | null> = []
      const leaveRefused = subscribeGameClock(
        refusing,
        'g4',
        c => heard.push(c),
        timers.schedule
      )
      await settle()
      expect(heard).deep.equals([])
      expect(timers.pending()).equals(0)
      leaveRefused()
    })

    it('drops an answer that arrives after the last subscriber left', async function () {
      let answer: ((clock: GameClock) => void) | null = null
      let fail: ((error: Error) => void) | null = null
      const client = {
        gameClock: async () =>
          await new Promise<GameClock>((resolve, reject) => {
            answer = resolve
            fail = reject
          })
      } as unknown as TeamStationClient
      const heard: Array<GameClock | null> = []
      const timers = manualSchedule()
      const leave = subscribeGameClock(
        client,
        'g5',
        c => heard.push(c),
        timers.schedule
      )
      leave()
      ;(answer as unknown as (clock: GameClock) => void)(
        clockOf([angle('cam', [[ZERO, ZERO + 1000]], { live: true })])
      )
      await settle()
      expect(heard).deep.equals([])
      expect(timers.pending()).equals(0)

      const leaveAgain = subscribeGameClock(
        client,
        'g6',
        c => heard.push(c),
        timers.schedule
      )
      leaveAgain()
      ;(fail as unknown as (error: Error) => void)(new Error('late'))
      await settle()
      expect(timers.pending()).equals(0)
    })
  })
})
