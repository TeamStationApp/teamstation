import { expect } from 'chai'
import { describe, it } from 'mocha'

import type { BuildEvent } from '../../common/schedulePreviews'
import {
  type BuildLog,
  type BuildLogAction,
  clockText,
  CONTINUING,
  eventText,
  FINISHING,
  leaguesText,
  limitText,
  lineText,
  logClock,
  logReducer,
  reachedAt,
  runningText,
  startLog,
  stoppedText,
  ticking,
  USING_FIRST
} from './buildLog'

/** The build's log after each action, from a start at 1,000,000 ms. */
const T0 = 1_000_000
function logAfter(...actions: BuildLogAction[]): BuildLog {
  return actions.reduce(logReducer, startLog(T0))
}
const event = (at: number, built: BuildEvent): BuildLogAction => ({
  type: 'event',
  event: built,
  at: T0 + at
})
const shown = (log: BuildLog): string[] => log.lines.map(lineText)
const logged = (log: BuildLog): string[] => log.transcript.map(lineText)

describe('the schedule build log', () => {
  it('times lines in minutes and seconds from the start', () => {
    expect(clockText(0)).equals('0:00')
    expect(clockText(3400)).equals('0:03')
    expect(clockText(120000)).equals('2:00')
    expect(clockText(725000)).equals('12:05')
    expect(clockText(-5)).equals('0:00')
  })

  it('says what each step did and how long it took', () => {
    expect(
      eventText({
        kind: 'phase',
        phase: 'model',
        ms: 1234,
        detail: { columns: 23776, rows: 10685 }
      })
    ).equals('Model: 23,776 possible games, 10,685 rules (1.2 s)')
    expect(
      eventText({
        kind: 'phase',
        phase: 'model',
        ms: 1234,
        detail: { columns: 5 }
      })
    ).equals('Model: 5 possible games, 0 rules (1.2 s)')
    expect(eventText({ kind: 'phase', phase: 'targets', ms: 8000 })).equals(
      'Games per team settled (8.0 s)'
    )
    expect(
      eventText({
        kind: 'phase',
        phase: 'cause',
        ms: 500,
        detail: { divisionName: 'Spring 12U' }
      })
    ).equals('Shortfall explained: Spring 12U (0.5 s)')
    expect(eventText({ kind: 'phase', phase: 'cause', ms: 0 })).equals(
      'Shortfall explained (0.0 s)'
    )
    expect(eventText({ kind: 'phase', phase: 'preparing', ms: 400 })).equals(
      'Prepared (0.4 s)'
    )
    expect(eventText({ kind: 'phase', phase: 'upload', ms: 250 })).equals(
      'Saved (0.3 s)'
    )
  })

  it('reports the solver’s best schedule and how far it can still be from the best', () => {
    expect(
      lineText({
        atMs: 9100,
        text: eventText({
          kind: 'progress',
          incumbentGames: 330,
          boundGames: 338,
          gap: 0.024
        })
      })
    ).equals(
      '0:09  Found a schedule with 330 games — at most 338 possible (2.4%)'
    )
  })

  it('logs each time limit, with or without a schedule found', () => {
    const limit = {
      kind: 'limit' as const,
      stage: 'targets' as const,
      boundGames: 338,
      solvedMs: 3000
    }
    expect(eventText({ ...limit, bestGames: 330 })).equals(
      'Time limit reached: best 330 games; at most 338 possible'
    )
    expect(eventText({ ...limit, bestGames: null })).equals(
      'Time limit reached: no schedule yet; at most 338 games possible'
    )
  })

  it('words the limit by the solve time so far', () => {
    expect(
      limitText({
        stage: 'targets',
        solvedMs: 120000,
        bestGames: 330,
        boundGames: 338
      })
    ).equals(
      'After 2:00 the solver hasn’t proven this is the best schedule. Best found: 330 games; at most 338 possible.'
    )
    expect(
      limitText({
        stage: 'targets',
        solvedMs: 240500,
        bestGames: 1336,
        boundGames: 1338
      })
    ).equals(
      'After 4:00 the solver hasn’t proven this is the best schedule. Best found: 1,336 games; at most 1,338 possible.'
    )
    expect(
      limitText({
        stage: 'targets',
        solvedMs: 3200,
        bestGames: null,
        boundGames: 338
      })
    ).equals(
      'After 0:03 the solver hasn’t found a schedule yet; at most 338 games possible.'
    )
  })

  it('counts one game as one game', () => {
    const limit = {
      kind: 'limit' as const,
      stage: 'targets' as const,
      bestGames: 1,
      boundGames: 1,
      solvedMs: 3000
    }
    expect(
      eventText({
        kind: 'progress',
        incumbentGames: 1,
        boundGames: 2,
        gap: 0.5
      })
    ).equals('Found a schedule with 1 game — at most 2 possible (50.0%)')
    expect(eventText(limit)).equals(
      'Time limit reached: best 1 game; at most 1 possible'
    )
    expect(eventText({ ...limit, bestGames: null })).equals(
      'Time limit reached: no schedule yet; at most 1 game possible'
    )
    expect(limitText(reachedAt(limit))).equals(
      'After 0:03 the solver hasn’t proven this is the best schedule. Best found: 1 game; at most 1 possible.'
    )
    expect(limitText(reachedAt({ ...limit, bestGames: null }))).equals(
      'After 0:03 the solver hasn’t found a schedule yet; at most 1 game possible.'
    )
    expect(
      eventText({
        kind: 'phase',
        phase: 'model',
        ms: 1234,
        detail: { columns: 1, rows: 1 }
      })
    ).equals('Model: 1 possible game, 1 rule (1.2 s)')
  })

  it('says every game is placed at a limit in a pass that only betters them', () => {
    const limit = {
      kind: 'limit' as const,
      bestGames: 1192,
      boundGames: 1192,
      solvedMs: 150_000
    }
    const priority = { ...limit, stage: 'fieldPriority' as const }
    expect(reachedAt(priority)).deep.equals({
      stage: 'fieldPriority',
      bestGames: 1192,
      boundGames: 1192,
      solvedMs: 150_000
    })
    expect(limitText(reachedAt(priority))).equals(
      'After 2:30 all 1,192 possible games are placed, but the solver hasn’t finished giving fields to the divisions with the higher numbers.'
    )
    expect(limitText(reachedAt({ ...priority, bestGames: 1 }))).equals(
      'After 2:30 the 1 possible game is placed, but the solver hasn’t finished giving fields to the divisions with the higher numbers.'
    )
    expect(eventText(priority)).equals(
      'Time limit reached: 1,192 games placed; still giving fields to the higher numbers'
    )
    const over = { ...limit, stage: 'bookedOver' as const }
    expect(limitText(reachedAt(over))).equals(
      'After 2:30 all 1,192 possible games are placed, but the solver hasn’t finished keeping them off other leagues’ time.'
    )
    // Using the schedule there skips the field priorities too.
    expect(limitText(reachedAt({ ...over, prioritiesWait: true }))).equals(
      'After 2:30 all 1,192 possible games are placed, but the solver hasn’t finished keeping them off other leagues’ time, or started giving fields to the divisions with the higher numbers.'
    )
    expect(eventText(over)).equals(
      'Time limit reached: 1,192 games placed; still keeping them off other leagues’ time'
    )
  })

  it('never says a pass that ended before its solve did was applied', () => {
    expect(
      (['bookedOver', 'fieldPriority'] as const).map(phase =>
        eventText({
          kind: 'phase',
          phase,
          ms: 1200,
          detail: { unfinished: true }
        })
      )
    ).deep.equals([
      'Booking over other leagues’ time not finished (1.2 s)',
      'Field priorities not finished (1.2 s)'
    ])
    // The line of the pass the admin used, in place, the one before it done.
    const log = logAfter(
      event(0, { kind: 'phase-start', phase: 'fieldPriority' }),
      event(2000, { kind: 'phase', phase: 'fieldPriority', ms: 2000 }),
      event(2000, { kind: 'phase-start', phase: 'fieldPriority' }),
      event(9000, {
        kind: 'limit',
        stage: 'fieldPriority',
        bestGames: 192,
        boundGames: 192,
        solvedMs: 9000
      }),
      { type: 'resume', choice: 'use', at: T0 + 20_000 },
      event(20_000, {
        kind: 'phase',
        phase: 'fieldPriority',
        ms: 7000,
        detail: { unfinished: true }
      })
    )
    expect(shown(log)).deep.equals([
      '0:02  Field priorities applied (2.0 s)',
      '0:09  Time limit reached: 192 games placed; still giving fields to the higher numbers',
      '0:09  Finishing with this schedule…',
      '0:09  Field priorities not finished (7.0 s)'
    ])
  })

  it('words each step while it runs', () => {
    expect(
      (
        [
          'preparing',
          'context',
          'model',
          'targets',
          'placement',
          'bookedOver',
          'fieldPriority',
          'practices',
          'cause',
          'polish',
          'options',
          'upload'
        ] as const
      ).map(phase => runningText({ kind: 'phase-start', phase }))
    ).deep.equals([
      'Preparing…',
      'Reading fields and dates…',
      'Building the model…',
      'Finding a schedule…',
      'Placing games…',
      'Booking over other leagues’ time…',
      'Applying field priorities…',
      'Placing practices…',
      'Explaining the shortfall…',
      'Polishing options…',
      'Choosing options…',
      'Saving…'
    ])
    expect(
      eventText({
        kind: 'phase-start',
        phase: 'cause',
        detail: { divisionName: 'S5' }
      })
    ).equals('Explaining S5’s shortfall…')
  })

  it('words each pass once it is done', () => {
    expect(
      (['bookedOver', 'fieldPriority', 'practices'] as const).map(phase =>
        eventText({ kind: 'phase', phase, ms: 1200 })
      )
    ).deep.equals([
      'Booked over other leagues’ time (1.2 s)',
      'Field priorities applied (1.2 s)',
      'Practices placed (1.2 s)'
    ])
  })

  it('counts a run’s leagues and division groups', () => {
    expect(leaguesText(3, 2)).equals('3 leagues, 2 division groups')
    expect(leaguesText(2, 1)).equals('2 leagues, 1 division group')
    expect(leaguesText(1, 0)).equals('1 league, 0 division groups')
  })

  it('says how far a practice build came at its limit', () => {
    const limit = {
      kind: 'limit' as const,
      stage: 'practices' as const,
      placed: 1412,
      week: 5,
      weeks: 12,
      solvedMs: 130_000
    }
    expect(eventText(limit)).equals(
      'Time limit reached: placed 1,412 practices through week 5 of 12'
    )
    expect(reachedAt(limit)).deep.equals({
      placed: 1412,
      week: 5,
      weeks: 12,
      solvedMs: 130_000
    })
    expect(limitText(reachedAt(limit))).equals(
      'Placed 1,412 practices through week 5 of 12.'
    )
    expect(limitText({ ...reachedAt(limit), placed: 1, week: 1 })).equals(
      'Placed 1 practice through week 1 of 12.'
    )
  })

  describe('as the modal keeps it', () => {
    it('starts empty, with its clock at the build’s start', () => {
      const log = startLog(T0)
      expect(log.lines).deep.equals([])
      expect(log.transcript).deep.equals([])
      expect(logClock(log, T0 + 1500)).equals(1500)
      expect(logClock(log, T0 - 5)).equals(0)
      expect(ticking(log)).equals(false)
    })

    it('shows a step running at once, its clock ticking, then its finished line in the same place', () => {
      const started = logAfter(
        event(0, { kind: 'phase-start', phase: 'targets' })
      )
      expect(shown(started)).deep.equals(['0:00  Finding a schedule…'])
      expect(ticking(started)).equals(true)
      const ticked = logReducer(started, { type: 'tick', at: T0 + 2100 })
      expect(shown(ticked)).deep.equals(['0:02  Finding a schedule…'])
      // A tick at the same or an earlier time changes nothing.
      expect(logReducer(ticked, { type: 'tick', at: T0 + 2100 })).equals(ticked)
      expect(
        shown(logReducer(ticked, { type: 'tick', at: T0 + 1000 }))
      ).deep.equals(['0:02  Finding a schedule…'])
      const better = logReducer(
        ticked,
        event(9000, {
          kind: 'progress',
          incumbentGames: 330,
          boundGames: 341,
          gap: 0.024
        })
      )
      expect(shown(better)).deep.equals([
        '0:09  Found a schedule with 330 games — at most 341 possible (2.4%)',
        '0:02  Finding a schedule…'
      ])
      // The running line is still the one it was, wherever it stands.
      expect(better.lines.map(line => line.id)).deep.equals([1, 0])
      const later = logReducer(better, { type: 'tick', at: T0 + 12_000 })
      expect(shown(later)[1]).equals('0:12  Finding a schedule…')
      const done = logReducer(
        later,
        event(19_300, { kind: 'phase', phase: 'targets', ms: 19_300 })
      )
      expect(shown(done)).deep.equals([
        '0:09  Found a schedule with 330 games — at most 341 possible (2.4%)',
        '0:19  Games per team settled (19.3 s)'
      ])
      expect(done.lines.map(line => line.id)).deep.equals([1, 0])
      expect(ticking(done)).equals(false)
      expect(logReducer(done, { type: 'tick', at: T0 + 30_000 })).equals(done)
      // Every line as it was logged: the start, the better schedule, the end.
      expect(logged(done)).deep.equals([
        '0:00  Finding a schedule…',
        '0:09  Found a schedule with 330 games — at most 341 possible (2.4%)',
        '0:19  Games per team settled (19.3 s)'
      ])
    })

    it('keeps each division’s cause apart, and a step of no time still gets its line', () => {
      const log = logAfter(
        event(100, {
          kind: 'phase-start',
          phase: 'cause',
          detail: { divisionName: 'S5' }
        }),
        event(5100, {
          kind: 'phase',
          phase: 'cause',
          ms: 5000,
          detail: { divisionName: 'S5' }
        }),
        event(5100, {
          kind: 'phase-start',
          phase: 'cause',
          detail: { divisionName: 'S6' }
        }),
        event(5100, {
          kind: 'phase',
          phase: 'cause',
          ms: 0,
          detail: { divisionName: 'S6' }
        })
      )
      expect(shown(log)).deep.equals([
        '0:05  Shortfall explained: S5 (5.0 s)',
        '0:05  Shortfall explained: S6 (0.0 s)'
      ])
      expect(logged(log)).deep.equals([
        '0:00  Explaining S5’s shortfall…',
        '0:05  Shortfall explained: S5 (5.0 s)',
        '0:05  Explaining S6’s shortfall…',
        '0:05  Shortfall explained: S6 (0.0 s)'
      ])
    })

    it('counts the practices’ weeks on their one line, in place', () => {
      const week = (at: number, n: number): BuildLogAction =>
        event(at, {
          kind: 'phase-start',
          phase: 'practices',
          detail: { week: n, weeks: 9 }
        })
      const second = logAfter(
        event(0, { kind: 'phase-start', phase: 'practices' }),
        week(100, 1),
        week(1500, 2)
      )
      expect(shown(second)).deep.equals([
        '0:01  Placing practices, week 2 of 9…'
      ])
      expect(ticking(second)).equals(true)
      // A limit's line and its answer go above; the next week goes on in place.
      const third = [
        event(3000, {
          kind: 'limit',
          stage: 'practices',
          placed: 160,
          week: 2,
          weeks: 9,
          solvedMs: 3000
        }),
        {
          type: 'resume' as const,
          choice: 'continue' as const,
          at: T0 + 4000
        },
        week(5000, 3)
      ].reduce(logReducer, second)
      expect(shown(third)).deep.equals([
        '0:03  Time limit reached: placed 160 practices through week 2 of 9',
        '0:03  Continuing to process…',
        '0:04  Placing practices, week 3 of 9…'
      ])
      expect(third.lines.map(line => line.id)).deep.equals([1, 2, 0])
      const done = logReducer(
        third,
        event(9000, { kind: 'phase', phase: 'practices', ms: 8000 })
      )
      expect(shown(done)[2]).equals('0:08  Practices placed (8.0 s)')
      expect(ticking(done)).equals(false)
      // Every week is in the full log.
      expect(logged(done)).deep.equals([
        '0:00  Placing practices…',
        '0:00  Placing practices, week 1 of 9…',
        '0:01  Placing practices, week 2 of 9…',
        '0:03  Time limit reached: placed 160 practices through week 2 of 9',
        '0:03  Continuing to process…',
        '0:04  Placing practices, week 3 of 9…',
        '0:08  Practices placed (8.0 s)'
      ])
      // Stopped by a failure, it says the week it was in.
      expect(
        shown(logReducer(second, { type: 'stop', at: T0 + 2500 }))
      ).deep.equals(['0:02  Placing practices, week 2 of 9 — stopped (2.5 s)'])
    })

    it('has a line for each option’s practices, naming each league in place, and says when they broke', () => {
      const place = (
        at: number,
        option: number,
        league: string,
        n?: number
      ): BuildLogAction =>
        event(at, {
          kind: 'phase-start',
          phase: 'practices',
          option,
          league,
          ...(n != null && { detail: { week: n, weeks: 9 } })
        })
      const second = logAfter(
        place(0, 1, 'Eastside'),
        place(100, 1, 'Eastside', 9),
        place(1000, 1, 'Westside', 1),
        event(2000, {
          kind: 'phase',
          phase: 'practices',
          option: 1,
          ms: 2000
        }),
        place(2000, 2, 'Eastside', 2)
      )
      expect(shown(second)).deep.equals([
        '0:02  Practices placed for Option 1 (2.0 s)',
        '0:02  Placing practices for Option 2, Eastside, week 2 of 9…'
      ])
      expect(logged(second).slice(0, 3)).deep.equals([
        '0:00  Placing practices for Option 1, Eastside…',
        '0:00  Placing practices for Option 1, Eastside, week 9 of 9…',
        '0:01  Placing practices for Option 1, Westside, week 1 of 9…'
      ])
      const broken = logReducer(
        second,
        event(3000, {
          kind: 'phase',
          phase: 'practices',
          option: 2,
          ms: 1000,
          failed: true
        })
      )
      expect(shown(broken)[1]).equals(
        '0:03  The practices could not be built. The games are kept.'
      )
      expect(ticking(broken)).equals(false)
      // With one option or one league, only the other is named.
      expect(
        runningText({
          kind: 'phase-start',
          phase: 'practices',
          league: 'Eastside',
          detail: { week: 1, weeks: 2 }
        })
      ).equals('Placing practices for Eastside, week 1 of 2…')
      expect(
        runningText({ kind: 'phase-start', phase: 'practices', option: 3 })
      ).equals('Placing practices for Option 3…')
    })

    it('adds a finished step it never saw start, as before', () => {
      expect(
        shown(
          logAfter(event(400, { kind: 'phase', phase: 'preparing', ms: 400 }))
        )
      ).deep.equals(['0:00  Prepared (0.4 s)'])
    })

    it('stops a step that never said it ended when the next starts', () => {
      const log = logAfter(
        event(0, { kind: 'phase-start', phase: 'model' }),
        event(1500, { kind: 'phase-start', phase: 'targets' }),
        { type: 'tick', at: T0 + 3000 }
      )
      expect(shown(log)).deep.equals([
        '0:01  Building the model…',
        '0:03  Finding a schedule…'
      ])
    })

    it('finishes a stopped step’s line in place when its end comes late', () => {
      const late = logAfter(
        event(0, { kind: 'phase-start', phase: 'model' }),
        event(1500, { kind: 'phase-start', phase: 'targets' }),
        event(1600, { kind: 'phase', phase: 'model', ms: 1600 }),
        { type: 'tick', at: T0 + 3000 }
      )
      expect(shown(late)).deep.equals([
        '0:01  Model (1.6 s)',
        '0:03  Finding a schedule…'
      ])
      expect(late.lines[1].step).equals('targets')
      expect(logged(late)).deep.equals([
        '0:00  Building the model…',
        '0:01  Finding a schedule…',
        '0:01  Model (1.6 s)'
      ])
      // After the build stops, too; a cause by its division.
      const stopped = logAfter(
        event(0, {
          kind: 'phase-start',
          phase: 'cause',
          detail: { divisionName: 'S5' }
        }),
        { type: 'stop', at: T0 + 2000 },
        event(2100, {
          kind: 'phase',
          phase: 'cause',
          ms: 2100,
          detail: { divisionName: 'S5' }
        })
      )
      expect(shown(stopped)).deep.equals([
        '0:02  Shortfall explained: S5 (2.1 s)'
      ])
      expect(ticking(stopped)).equals(false)
      // A step started again ends its latest line.
      const again = logAfter(
        event(0, { kind: 'phase-start', phase: 'targets' }),
        event(1000, { kind: 'phase-start', phase: 'model' }),
        event(2000, { kind: 'phase-start', phase: 'targets' }),
        event(3000, { kind: 'phase', phase: 'targets', ms: 1000 })
      )
      expect(shown(again)).deep.equals([
        '0:01  Finding a schedule…',
        '0:02  Building the model…',
        '0:03  Games per team settled (1.0 s)'
      ])
    })

    it('stops its clock at a time limit, and goes on from there on Continue', () => {
      const limit: BuildEvent = {
        kind: 'limit',
        stage: 'targets',
        bestGames: 330,
        boundGames: 338,
        solvedMs: 3000
      }
      const paused = logAfter(
        event(0, { kind: 'phase-start', phase: 'targets' }),
        event(3000, limit)
      )
      expect(shown(paused)).deep.equals([
        '0:03  Time limit reached: best 330 games; at most 338 possible',
        '0:03  Finding a schedule…'
      ])
      expect(ticking(paused)).equals(false)
      // A minute's wait for the answer: the clock stays.
      expect(logReducer(paused, { type: 'tick', at: T0 + 63_000 })).equals(
        paused
      )
      expect(logClock(paused, T0 + 63_000)).equals(3000)
      // The session's own pause at the same limit changes nothing more.
      expect(logReducer(paused, { type: 'pause', at: T0 + 4000 })).equals(
        paused
      )
      const resumed = logReducer(paused, {
        type: 'resume',
        choice: 'continue',
        at: T0 + 63_000
      })
      // The answer's line, with the running step under it, its clock going on.
      expect(shown(resumed)).deep.equals([
        '0:03  Time limit reached: best 330 games; at most 338 possible',
        '0:03  Continuing to process…',
        '0:03  Finding a schedule…'
      ])
      expect(resumed.lines.map(line => line.id)).deep.equals([1, 2, 0])
      expect(ticking(resumed)).equals(true)
      expect(logClock(resumed, T0 + 64_000)).equals(4000)
      // Answered once, it is answered.
      expect(
        logReducer(resumed, { type: 'resume', choice: 'use', at: T0 + 70_000 })
      ).equals(resumed)
      const ticked = logReducer(resumed, { type: 'tick', at: T0 + 64_000 })
      expect(shown(ticked).at(-1)).equals('0:04  Finding a schedule…')
      const noted = logReducer(ticked, {
        type: 'note',
        text: 'A line of its own',
        at: T0 + 65_000
      })
      expect(shown(noted).slice(-2)).deep.equals([
        '0:05  A line of its own',
        '0:04  Finding a schedule…'
      ])
      const done = logReducer(
        noted,
        event(80_000, { kind: 'phase', phase: 'targets', ms: 20_000 })
      )
      expect(shown(done).at(-1)).equals('0:20  Games per team settled (20.0 s)')
    })

    const LIMIT: BuildEvent = {
      kind: 'limit',
      stage: 'targets',
      bestGames: 330,
      boundGames: 338,
      solvedMs: 3000
    }

    it('says which answer was given, and a later better schedule or limit goes above the running step', () => {
      const answers = [
        [{ choice: 'continue' }, CONTINUING],
        [{ choice: 'use' }, FINISHING],
        // With no schedule yet, the first is waited for.
        [{ choice: 'use', first: true }, USING_FIRST]
      ] as const
      for (const [given, words] of answers) {
        const log = logAfter(
          event(0, { kind: 'phase-start', phase: 'targets' }),
          event(3000, LIMIT),
          { type: 'resume', ...given, at: T0 + 10_000 },
          event(12_000, {
            kind: 'progress',
            incumbentGames: 336,
            boundGames: 338,
            gap: 0.006
          }),
          event(13_000, { ...LIMIT, bestGames: 336 })
        )
        expect(shown(log)).deep.equals([
          '0:03  Time limit reached: best 330 games; at most 338 possible',
          `0:03  ${words}`,
          '0:05  Found a schedule with 336 games — at most 338 possible (0.6%)',
          '0:06  Time limit reached: best 336 games; at most 338 possible',
          '0:06  Finding a schedule…'
        ])
        expect(log.lines.map(line => line.id)).deep.equals([1, 2, 3, 4, 0])
        // The full log stays in the order things happened.
        expect(logged(log)).deep.equals([
          '0:00  Finding a schedule…',
          ...shown(log).slice(0, -1)
        ])
      }
    })

    it('ticks the answer’s own line between two steps, until the next starts', () => {
      const between = logAfter(
        event(0, { kind: 'phase', phase: 'targets', ms: 3000 }),
        event(3000, LIMIT),
        { type: 'resume', choice: 'continue', at: T0 + 3000 }
      )
      expect(ticking(between)).equals(true)
      const ticked = logReducer(between, { type: 'tick', at: T0 + 5000 })
      expect(shown(ticked).at(-1)).equals('0:05  Continuing to process…')
      // What comes meanwhile goes above it, as above a step's.
      const better = logReducer(
        ticked,
        event(5500, {
          kind: 'progress',
          incumbentGames: 336,
          boundGames: 338,
          gap: 0.006
        })
      )
      expect(shown(better).at(-1)).equals('0:05  Continuing to process…')
      const next = logReducer(
        better,
        event(6000, { kind: 'phase-start', phase: 'placement' })
      )
      const later = logReducer(next, { type: 'tick', at: T0 + 8000 })
      expect(shown(later).slice(-2)).deep.equals([
        '0:06  Continuing to process…',
        '0:08  Placing games…'
      ])
      // A second answer before any step takes the clock over from the first.
      const again = [
        event(6000, LIMIT),
        { type: 'resume' as const, choice: 'use' as const, at: T0 + 7000 },
        { type: 'tick' as const, at: T0 + 9000 }
      ].reduce(logReducer, ticked)
      expect(shown(again).slice(-3)).deep.equals([
        '0:06  Time limit reached: best 330 games; at most 338 possible',
        '0:06  Continuing to process…',
        '0:08  Finishing with this schedule…'
      ])
      // The build's end stops it, and nothing says that a step did.
      const stopped = logReducer(again, { type: 'stop', at: T0 + 10_000 })
      expect(ticking(stopped)).equals(false)
      expect(shown(stopped).at(-1)).equals(
        '0:09  Finishing with this schedule…'
      )
      expect(logged(stopped)).deep.equals(logged(again))
    })

    it('leaves no line running once the build stops', () => {
      const running = logAfter(
        event(0, { kind: 'phase-start', phase: 'polish' })
      )
      const stopped = logReducer(running, { type: 'stop', at: T0 + 2500 })
      expect(ticking(stopped)).equals(false)
      // It says it stopped, and after how long: never its running wording.
      expect(shown(stopped)).deep.equals([
        '0:02  Polishing options — stopped (2.5 s)'
      ])
      expect(logged(stopped)).deep.equals([
        '0:00  Polishing options…',
        '0:02  Polishing options — stopped (2.5 s)'
      ])
      expect(stopped.lines[0].step).equals(undefined)
      expect(stopped.lines[0].stopped).equals('polish')
      expect(logReducer(stopped, { type: 'stop', at: T0 + 3000 })).equals(
        stopped
      )
      expect(logReducer(stopped, { type: 'tick', at: T0 + 9000 })).equals(
        stopped
      )
    })

    it('says each step whose end never came stopped, with how long it ran, when the build fails', () => {
      const failed = logAfter(
        event(0, { kind: 'phase', phase: 'preparing', ms: 400 }),
        event(1000, { kind: 'phase-start', phase: 'model' }),
        // The model's end never comes: the next step's start stops its line.
        event(2500, { kind: 'phase-start', phase: 'targets' }),
        event(9000, {
          kind: 'progress',
          incumbentGames: 330,
          boundGames: 341,
          gap: 0.024
        }),
        { type: 'stop', at: T0 + 14_500 }
      )
      expect(shown(failed)).deep.equals([
        '0:00  Prepared (0.4 s)',
        '0:02  Building the model — stopped (1.5 s)',
        '0:09  Found a schedule with 330 games — at most 341 possible (2.4%)',
        '0:14  Finding a schedule — stopped (12.0 s)'
      ])
      expect(logged(failed).slice(-2)).deep.equals([
        '0:02  Building the model — stopped (1.5 s)',
        '0:14  Finding a schedule — stopped (12.0 s)'
      ])
      expect(failed.lines.every(line => line.fromMs == null)).equals(true)
      // A cause by its division.
      expect(
        shown(
          logAfter(
            event(0, {
              kind: 'phase-start',
              phase: 'cause',
              detail: { divisionName: 'S5' }
            }),
            { type: 'stop', at: T0 + 3000 }
          )
        )
      ).deep.equals(['0:03  Explaining S5’s shortfall — stopped (3.0 s)'])
    })

    it('words every step’s stopped line alike', () => {
      const phases = [
        'preparing',
        'context',
        'model',
        'targets',
        'placement',
        'bookedOver',
        'fieldPriority',
        'practices',
        'cause',
        'polish',
        'options',
        'upload'
      ] as const
      for (const phase of phases) {
        const running = runningText({ kind: 'phase-start', phase })
        expect(running).matches(/…$/)
        const stopped = stoppedText(running, 1234)
        expect(stopped).equals(`${running.slice(0, -1)} — stopped (1.2 s)`)
        expect(stopped).not.includes('…')
      }
      expect(stoppedText('Saving…', -5)).equals('Saving — stopped (0.0 s)')
    })
  })
})
