import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'

import type { TeamStationClient } from '../../common/api'
import { HttpError } from '../../common/errors'
import type { GameClock, GameClockAngle } from '../../common/wallTimeline'
import type { Schedule } from '../scoreboard/scoreboardSocket'
import {
  angleOf,
  awaitingGameClock,
  GAME_CLOCK_KEEP_MS,
  GAME_CLOCK_RETRY_CAP_MS,
  gameClockEntries,
  gameLabel,
  gameSeconds,
  gameWindow,
  heldGameClock,
  joinClock,
  onGameClockMiss,
  rereadGameClock,
  retryable,
  retryDelayMs,
  spanAt,
  subscribeGameClock,
  wallCursor,
  wallOfGameSeconds
} from './gameClock'
import { WALL_POLL_MS } from './scoreboardOverlay/useWallTimeline'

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
    it('moves its end as a live window grows, running on from where it stood', function () {
      let now = 0
      const cursor = wallCursor(() => now)
      cursor.extend(ZERO + 1000)
      expect(cursor.at()).equals(null)
      cursor.start(ZERO, ZERO + 4000)
      now += 3000
      cursor.extend(ZERO + 8000)
      now += 2000
      expect(cursor.at()).equals(ZERO + 5000)
      // Held at the end it had: the next runs on from there, with no jump.
      now += 10_000
      expect(cursor.ended()).equals(true)
      cursor.extend(ZERO + 20_000)
      expect(cursor.at()).equals(ZERO + 8000)
      expect(cursor.running()).equals(true)
      now += 1000
      expect(cursor.at()).equals(ZERO + 9000)
      cursor.pause()
      cursor.extend(null)
      now += 60_000
      expect(cursor.at()).equals(ZERO + 9000)
      cursor.resume()
      now += 60_000
      expect(cursor.at()).equals(ZERO + 69_000)
    })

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

    /**
     * A schedule whose timers run when the test says: those due after `ms`,
     * or all of them.
     */
    function manualSchedule(): {
      schedule: Schedule
      fire: (ms?: number) => void
      pending: (ms?: number) => number
      delays: () => number[]
    } {
      let queue: Array<{ run: () => void; ms: number }> = []
      return {
        schedule: (run, ms) => {
          const timer = { run, ms }
          queue.push(timer)
          return () => {
            queue = queue.filter(one => one !== timer)
          }
        },
        fire: ms => {
          const due = queue.filter(one => ms == null || one.ms === ms)
          queue = queue.filter(one => !due.includes(one))
          for (const one of due) one.run()
        },
        pending: ms => queue.filter(one => ms == null || one.ms === ms).length,
        delays: () => queue.map(one => one.ms)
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

      // The last to leave stands the poll down: the clock is kept for the
      // next, and dropped once the keep runs out.
      leaveSecond()
      expect(timers.pending(GAME_CLOCK_KEEP_MS)).equals(1)
      expect(heldGameClock('g1')).equals(second.at(-1))
      timers.fire(WALL_POLL_MS)
      await settle()
      expect(asked).lengthOf(3)
      timers.fire()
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
      timers.fire()
    })

    it('asks on while a finished angle’s points are still to be replaced, and reads it whole once they are', async function () {
      const asked: Array<string | null> = []
      const cam = (
        spans: Array<[number, number]>,
        extra: Partial<GameClockAngle>
      ): GameClock =>
        clockOf([angle('cam', spans, { throughMs: 9000, ...extra })])
      const answers: GameClock[] = [
        cam([[ZERO, ZERO + 9000]], { live: true, source: 'arrival' }),
        cam([[ZERO + 9000, ZERO + 9000]], { settling: true }),
        cam([[ZERO + 9000, ZERO + 9000]], { settling: true }),
        cam([[ZERO + 9000, ZERO + 9000]], {}),
        cam([[ZERO + 100, ZERO + 9100]], {})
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
        'gSettling',
        () => undefined,
        timers.schedule
      )
      await settle()
      for (let poll = 0; poll < 4; poll++) {
        expect(timers.pending()).equals(1)
        timers.fire()
        await settle()
      }
      // From its cursor while it settles, then whole, once.
      expect(asked).deep.equals([
        null,
        'cam:9000',
        'cam:9000',
        'cam:9000',
        null
      ])
      expect(heldGameClock('gSettling')?.angles[0].spans).deep.equals([
        [ZERO + 100, ZERO + 9100]
      ])
      expect(timers.pending()).equals(0)
      leave()
      timers.fire()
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
          throw new HttpError('offline', 'No signal')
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
      timers.fire()
      await settle()

      const refusing = {
        gameClock: async () => {
          throw new HttpError('notFound', 'No such game')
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
      // Nor when a listener comes back to it.
      const back = subscribeGameClock(
        refusing,
        'g4',
        c => heard.push(c),
        timers.schedule
      )
      await settle()
      expect(timers.pending()).equals(0)
      back()
      timers.fire()
    })

    it('asks a first read the network or the server failed again, until it answers', async function () {
      const recorded = clockOf([angle('cam', [[ZERO, ZERO + 4000]])])
      const failures: Error[] = [
        new HttpError('offline', 'No signal'),
        new HttpError('internal', 'The server answered 502')
      ]
      let calls = 0
      const client = {
        gameClock: async () => {
          calls += 1
          const failure = failures.shift()
          if (failure != null) throw failure
          return recorded
        }
      } as unknown as TeamStationClient
      const heard: Array<GameClock | null> = []
      const timers = manualSchedule()
      const leave = subscribeGameClock(
        client,
        'g7',
        c => heard.push(c),
        timers.schedule
      )
      await settle()
      expect(heard).deep.equals([])
      // Each failure in a row waits twice as long, spread ±25%.
      const [first] = timers.delays()
      expect(first).within(WALL_POLL_MS * 0.75, WALL_POLL_MS * 1.25)
      timers.fire()
      await settle()
      const [second] = timers.delays()
      expect(second).within(WALL_POLL_MS * 1.5, WALL_POLL_MS * 2.5)
      timers.fire()
      await settle()
      expect(calls).equals(3)
      expect(heard).deep.equals([recorded])
      // A recorded game, answered: nothing more to ask.
      expect(timers.pending()).equals(0)
      leave()
      timers.fire()
    })

    it('tells a failure worth asking again from a refusal', function () {
      // An answer the client could not read is read the same way next time.
      expect(retryable(new TypeError('Expected a number'))).equals(false)
      expect(retryable(new HttpError('offline', 'offline'))).equals(true)
      expect(retryable(new HttpError('internal', '500'))).equals(true)
      expect(retryable(new HttpError('unavailable', '503'))).equals(true)
      expect(retryable(new HttpError('rateLimited', '429'))).equals(true)
      expect(retryable(new HttpError('forbidden', '403'))).equals(false)
      expect(retryable(new HttpError('membersOnly', '403'))).equals(false)
      expect(retryable(new HttpError('notFound', '404'))).equals(false)
      expect(retryable(new HttpError('unauthorized', '401'))).equals(false)
    })

    it('waits longer after each failure in a row, up to a minute, and at least what a rate limit asks', function () {
      const middle = (): number => 0.5
      expect(retryDelayMs(1, undefined, middle)).equals(WALL_POLL_MS)
      expect(retryDelayMs(2, undefined, middle)).equals(WALL_POLL_MS * 2)
      expect(retryDelayMs(3, undefined, middle)).equals(WALL_POLL_MS * 4)
      expect(retryDelayMs(30, undefined, middle)).equals(
        GAME_CLOCK_RETRY_CAP_MS
      )
      expect(retryDelayMs(1, undefined, () => 0)).equals(WALL_POLL_MS * 0.75)
      expect(retryDelayMs(1, undefined, () => 1)).equals(WALL_POLL_MS * 1.25)
      const limited = new HttpError('rateLimited', 'Too many', {
        retryAfterSec: 30
      })
      expect(retryDelayMs(1, limited, middle)).equals(30_000)
      // A wait shorter than the backoff's own does not shorten it.
      expect(retryDelayMs(6, limited, middle)).equals(GAME_CLOCK_RETRY_CAP_MS)
      expect(
        retryDelayMs(1, new HttpError('rateLimited', 'Too many'), middle)
      ).equals(WALL_POLL_MS)
    })

    it('stops asking a live game refused or answered unreadably, and keeps the clock it has', async function () {
      const live = clockOf([
        angle('cam', [[ZERO, ZERO + 4000]], { live: true, throughMs: 4000 })
      ])
      const failures: Error[] = [
        new HttpError('forbidden', 'Not found'),
        new TypeError('Expected a number')
      ]
      for (const failure of failures) {
        let calls = 0
        const client = {
          gameClock: async () => {
            calls += 1
            if (calls === 1) return live
            throw failure
          }
        } as unknown as TeamStationClient
        const timers = manualSchedule()
        const leave = subscribeGameClock(
          client,
          'g11',
          () => undefined,
          timers.schedule
        )
        await settle()
        timers.fire(WALL_POLL_MS)
        await settle()
        expect(calls).equals(2)
        expect(timers.pending()).equals(0)
        expect(heldGameClock('g11')).deep.equals(live)
        leave()
        timers.fire()
      }
    })

    it('holds a failed read while the client has no signal, and asks once its backoff is out and the client is back', async function () {
      const recorded = clockOf([angle('cam', [[ZERO, ZERO + 4000]])])
      const listeners = new Set<(offline: boolean) => void>()
      let calls = 0
      const client: {
        offline: boolean
        subscribeOffline: (listener: (offline: boolean) => void) => () => void
        gameClock: () => Promise<GameClock>
      } = {
        offline: false,
        subscribeOffline: listener => {
          listeners.add(listener)
          return () => listeners.delete(listener)
        },
        gameClock: async () => {
          calls += 1
          if (calls > 2) return recorded
          // A missed deadline fails as `offline` and sets the flag itself.
          client.offline = true
          throw new HttpError('offline', 'No signal')
        }
      }
      const heard: Array<GameClock | null> = []
      const timers = manualSchedule()
      const leave = subscribeGameClock(
        client as unknown as TeamStationClient,
        'g12',
        c => heard.push(c),
        timers.schedule
      )
      await settle()
      // No signal: the backoff's wait, the longest wait spread ±25%, and a
      // listener.
      const [wait, cap] = timers.delays()
      expect(wait).within(WALL_POLL_MS * 0.75, WALL_POLL_MS * 1.25)
      expect(cap).within(
        GAME_CLOCK_RETRY_CAP_MS * 0.75,
        GAME_CLOCK_RETRY_CAP_MS * 1.25
      )
      expect(listeners.size).equals(1)
      // Another request answered before the backoff is out: nothing asked.
      client.offline = false
      for (const listener of [...listeners]) listener(false)
      await settle()
      expect(calls).equals(1)
      // The backoff out with the client back: asked.
      timers.fire(wait)
      await settle()
      expect(calls).equals(2)
      // The second failure (the flag set again) waits twice as long, and the
      // client back once it is out asks at once.
      expect(client.offline).equals(true)
      const [second] = timers.delays()
      expect(second).within(WALL_POLL_MS * 1.5, WALL_POLL_MS * 2.5)
      timers.fire(second)
      await settle()
      expect(calls).equals(2)
      client.offline = false
      for (const listener of [...listeners]) listener(false)
      await settle()
      expect(calls).equals(3)
      expect(heard).deep.equals([recorded])
      // The waits and the listener went with the ask.
      expect(timers.pending()).equals(0)
      expect(listeners.size).equals(0)
      leave()
      timers.fire()
    })

    it('asks with no signal at all once the longest wait is out', async function () {
      const recorded = clockOf([angle('cam', [[ZERO, ZERO + 4000]])])
      let calls = 0
      const client = {
        offline: true,
        subscribeOffline: () => () => undefined,
        gameClock: async () => {
          calls += 1
          if (calls === 1) throw new HttpError('offline', 'No signal')
          return recorded
        }
      }
      const timers = manualSchedule()
      const leave = subscribeGameClock(
        client as unknown as TeamStationClient,
        'g12b',
        () => undefined,
        timers.schedule
      )
      await settle()
      const [wait, cap] = timers.delays()
      timers.fire(wait)
      await settle()
      expect(calls).equals(1)
      timers.fire(cap)
      await settle()
      expect(calls).equals(2)
      expect(timers.pending()).equals(0)
      leave()
      timers.fire()
    })

    it('reads a kept clock once from its cursors when a listener comes back after the hand-off, and lists a camera started since', async function () {
      const asked: Array<string | null> = []
      const before = clockOf([
        angle('cam', [[ZERO, ZERO + 4000]], { throughMs: 4000 })
      ])
      const since = clockOf([
        angle('cam', [[ZERO, ZERO + 4000]], { throughMs: 4000 }),
        angle('late', [[ZERO + 9000, ZERO + 12_000]], {
          live: true,
          throughMs: 3000
        })
      ])
      const answers = [before, since]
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
          if (answer == null) throw new HttpError('notFound', 'no more')
          return answer
        }
      } as unknown as TeamStationClient
      const timers = manualSchedule()
      subscribeGameClock(client, 'g13', () => undefined, timers.schedule)()
      await settle()
      expect(asked).deep.equals([null])
      const heard: Array<GameClock | null> = []
      const back = subscribeGameClock(
        client,
        'g13',
        c => heard.push(c),
        timers.schedule
      )
      await settle()
      expect(asked).deep.equals([null, 'cam:4000'])
      expect(heard.at(-1)?.angles.map(one => one.videoId)).deep.equals([
        'cam',
        'late'
      ])
      // The camera that started is live: the poll carries on.
      expect(timers.pending(WALL_POLL_MS)).equals(1)
      back()
      timers.fire()
      await settle()
    })

    it('reads a recorded game’s clock once more from its cursors when its videos change, and polls on for the camera it then lists', async function () {
      const asked: Array<string | null> = []
      const recorded = clockOf([
        angle('cam', [[ZERO, ZERO + 4000]], { throughMs: 4000 })
      ])
      const since = clockOf([
        angle('cam', [[ZERO, ZERO + 4000]], { throughMs: 4000 }),
        angle('late', [[ZERO + 9000, ZERO + 12_000]], {
          live: true,
          throughMs: 3000
        })
      ])
      const answers = [recorded, since]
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
          if (answer == null) throw new HttpError('notFound', 'no more')
          return answer
        }
      } as unknown as TeamStationClient
      const timers = manualSchedule()
      // Nobody has asked for this game: nothing to read, nothing to wait for.
      rereadGameClock(client, 'g14')
      expect(awaitingGameClock(client, 'g14')).equals(false)
      const heard: Array<GameClock | null> = []
      const leave = subscribeGameClock(
        client,
        'g14',
        c => heard.push(c),
        timers.schedule
      )
      expect(awaitingGameClock(client, 'g14')).equals(true)
      await settle()
      expect(awaitingGameClock(client, 'g14')).equals(false)
      // Nothing live: no poll is due while the viewer stays.
      expect(timers.pending()).equals(0)
      // Another viewer's client does not ask for this one.
      rereadGameClock({} as unknown as TeamStationClient, 'g14')
      await settle()
      expect(asked).deep.equals([null])
      rereadGameClock(client, 'g14')
      await settle()
      expect(asked).deep.equals([null, 'cam:4000'])
      expect(heard.at(-1)?.angles.map(one => one.videoId)).deep.equals([
        'cam',
        'late'
      ])
      expect(timers.pending(WALL_POLL_MS)).equals(1)
      leave()
      timers.fire()
      await settle()
    })

    it('does not wait for, or ask again, a clock the viewer was refused', async function () {
      let calls = 0
      const client = {
        gameClock: async () => {
          calls += 1
          throw new HttpError('notFound', 'no clock')
        }
      } as unknown as TeamStationClient
      const timers = manualSchedule()
      const leave = subscribeGameClock(
        client,
        'g15',
        () => undefined,
        timers.schedule
      )
      const missed: string[] = []
      const unlisten = onGameClockMiss(id => missed.push(id))
      expect(awaitingGameClock(client, 'g15')).equals(true)
      await settle()
      expect(awaitingGameClock(client, 'g15')).equals(false)
      expect(missed).deep.equals(['g15'])
      unlisten()
      rereadGameClock(client, 'g15')
      await settle()
      expect(calls).equals(1)
      leave()
      timers.fire()
    })

    it('does not wait for a clock whose read failed, says so, and still asks again', async function () {
      let calls = 0
      const recorded = clockOf([
        angle('cam', [[ZERO, ZERO + 4000]], { live: true })
      ])
      const client = {
        gameClock: async () => {
          calls += 1
          if (calls !== 2) throw new HttpError('offline', 'No signal')
          return recorded
        }
      } as unknown as TeamStationClient
      const timers = manualSchedule()
      const missed: string[] = []
      const unlisten = onGameClockMiss(id => missed.push(id))
      const leave = subscribeGameClock(
        client,
        'gMissed',
        () => undefined,
        timers.schedule
      )
      expect(awaitingGameClock(client, 'gMissed')).equals(true)
      await settle()
      expect(awaitingGameClock(client, 'gMissed')).equals(false)
      expect(missed).deep.equals(['gMissed'])
      timers.fire()
      await settle()
      expect(heldGameClock('gMissed')).deep.equals(recorded)
      // A later failure is no miss: the clock is held.
      timers.fire()
      await settle()
      expect(calls).equals(3)
      expect(missed).deep.equals(['gMissed'])
      unlisten()
      leave()
      timers.fire()
    })

    it('hands a recorded game’s clock from the card to the grid without reading it again', async function () {
      let calls = 0
      const recorded = clockOf([angle('cam', [[ZERO, ZERO + 4000]])])
      const client = {
        gameClock: async () => {
          calls += 1
          return recorded
        }
      } as unknown as TeamStationClient
      const timers = manualSchedule()
      const leaveCard = subscribeGameClock(
        client,
        'g8',
        () => undefined,
        timers.schedule
      )
      await settle()
      // One commit: the card's cleanup runs before the grid's subscribe.
      leaveCard()
      expect(heldGameClock('g8')).deep.equals(recorded)
      const leaveGrid = subscribeGameClock(
        client,
        'g8',
        () => undefined,
        timers.schedule
      )
      await settle()
      expect(calls).equals(1)
      expect(heldGameClock('g8')).deep.equals(recorded)
      expect(timers.pending()).equals(0)
      leaveGrid()
      timers.fire(GAME_CLOCK_KEEP_MS)
      expect(heldGameClock('g8')).equals(null)
    })

    it('keeps a clock for the client that asked, not for another signed in since', async function () {
      const recorded = clockOf([angle('cam', [[ZERO, ZERO + 4000]])])
      let calls = 0
      const clientOf = (): TeamStationClient =>
        ({
          gameClock: async () => {
            calls += 1
            return recorded
          }
        }) as unknown as TeamStationClient
      const first = clientOf()
      const second = clientOf()
      const timers = manualSchedule()
      subscribeGameClock(first, 'g10', () => undefined, timers.schedule)()
      await settle()
      expect(heldGameClock('g10', first)).deep.equals(recorded)
      expect(heldGameClock('g10', second)).equals(null)
      const leave = subscribeGameClock(
        second,
        'g10',
        () => undefined,
        timers.schedule
      )
      await settle()
      expect(calls).equals(2)
      expect(heldGameClock('g10', second)).deep.equals(recorded)
      leave()
      timers.fire()
    })

    it('stands a live game’s poll down while nobody listens, and carries on from its cursors', async function () {
      const asked: Array<string | null> = []
      const answers: GameClock[] = [
        clockOf([
          angle('cam', [[ZERO, ZERO + 4000]], { live: true, throughMs: 4000 })
        ]),
        clockOf([
          angle('cam', [[ZERO + 4000, ZERO + 9000]], {
            live: true,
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
        'g9',
        () => undefined,
        timers.schedule
      )
      await settle()
      leave()
      // Its poll comes due with nobody listening: nothing is asked.
      timers.fire(WALL_POLL_MS)
      await settle()
      expect(asked).deep.equals([null])
      expect(timers.pending(WALL_POLL_MS)).equals(0)

      const heard: Array<GameClock | null> = []
      const back = subscribeGameClock(
        client,
        'g9',
        c => heard.push(c),
        timers.schedule
      )
      await settle()
      expect(asked).deep.equals([null, 'cam:4000'])
      expect(heard.at(-1)?.angles[0].spans).deep.equals([[ZERO, ZERO + 9000]])
      // The keep it had was ended by the return.
      expect(timers.pending(GAME_CLOCK_KEEP_MS)).equals(0)
      back()
      timers.fire()
    })

    it('keeps an answer that arrives after the last subscriber left, until the keep runs out', async function () {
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
      const late = clockOf([
        angle('cam', [[ZERO, ZERO + 1000]], { live: true })
      ])
      ;(answer as unknown as (clock: GameClock) => void)(late)
      await settle()
      expect(heard).deep.equals([])
      expect(heldGameClock('g5')).deep.equals(late)
      timers.fire()
      await settle()
      expect(heldGameClock('g5')).equals(null)
      expect(timers.pending()).equals(0)

      const leaveAgain = subscribeGameClock(
        client,
        'g6',
        c => heard.push(c),
        timers.schedule
      )
      leaveAgain()
      timers.fire()
      ;(fail as unknown as (error: Error) => void)(new Error('late'))
      await settle()
      expect(heard).deep.equals([])
      expect(timers.pending()).equals(0)
    })
  })
})
