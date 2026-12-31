import { mock } from 'node:test'

import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'

import { buildPractices } from '../../test/practiceSolver'
import * as gameTime from '../gameTime'
import type {
  BuildEvent,
  BuildSession,
  OptionPractices,
  PracticeLimit,
  SharedCoaches
} from '../schedulePreviews'
import { EngineFailureError } from '../scheduler/wire'
import { wallInstant } from '../weeklyHours'
import { practiceConflicts } from './buildPractices'
import { buildDevicePractices } from './device'
import { buildOptionPractices } from './optionPractices'
import {
  displacedBy,
  type DisplacementCause,
  type Planned,
  withPlanned
} from './planned'
import type { PlannedPractice, PracticeInput, PracticeResult } from './types'

const monday = '2027-03-01'
const tuesday = '2027-03-02'
const sunday = '2027-02-28'
const everyDay = [0, 1, 2, 3, 4, 5, 6].map(weekday => ({
  weekday,
  start: '08:00',
  end: '22:00'
}))
const at = (day: string, time: string, zone = 'UTC'): string =>
  new Date(wallInstant(day, time, zone)).toISOString()

type Division = PracticeInput['divisions'][number]
function division(id: string, changes: Partial<Division> = {}): Division {
  return {
    id,
    timezone: 'UTC',
    teamIds: ['hawks', 'owls'],
    practiceDates: {},
    occupiedPracticeDates: {},
    settings: {
      fieldIds: ['east', 'west'],
      blocks: [
        {
          from: monday,
          until: '2027-03-14',
          hours: everyDay,
          weekdayPractices: 1,
          weekendPractices: 0,
          practiceMinutes: 90,
          sameSlot: true,
          shareTeams: 1
        }
      ],
      blackouts: [],
      timedBlackouts: [],
      teamPreferences: {}
    },
    ...changes
  }
}
/** A league's input as the server prepares it, with nothing published. */
function input(changes: Partial<PracticeInput> = {}): PracticeInput {
  return {
    divisions: [division('spring')],
    fields: ['east', 'west'].map(id => ({
      id,
      name: id,
      availability: {
        timezone: 'UTC',
        startsOn: null,
        endsOn: null,
        hours: everyDay,
        blackouts: []
      }
    })),
    fieldBusy: [],
    practiceDayHolds: [],
    teamBusy: [],
    gameDays: {},
    headCoaches: {},
    notBefore: 0,
    ...changes
  }
}
type Game = Planned['games'][number]
/** A game from one time to another, `on` a day, by default Monday. */
function game(
  teams: [string, string],
  fieldId: string,
  start: string,
  end: string,
  on = monday,
  divisionId = 'games'
): Game {
  return {
    divisionId,
    homeTeamId: teams[0],
    awayTeamId: teams[1],
    fieldId,
    startAt: at(on, start),
    endAt: at(on, end)
  }
}
function practice(
  teamId: string,
  time = '16:00',
  fieldId = 'east',
  day = monday,
  divisionId = 'spring'
): PlannedPractice {
  return {
    key: [divisionId, teamId, fieldId, day, time].join(' '),
    divisionId,
    teamId,
    fieldId,
    startAt: at(day, time),
    endAt: new Date(wallInstant(day, time, 'UTC') + 5_400_000).toISOString()
  }
}
const nothing: Planned = { games: [], practices: [], buffers: {}, zones: {} }

describe('a run’s games and practices entered in a league’s input', () => {
  it('leaves the input it is given as it was, and answers one the same when nothing is planned', () => {
    const given = input()
    const before = structuredClone(given)
    expect(withPlanned(given, nothing)).deep.equals(given)
    withPlanned(given, {
      ...nothing,
      games: [game(['hawks', 'rays'], 'east', '16:00', '17:30')],
      practices: [practice('owls')]
    })
    expect(given).deep.equals(before)
  })

  it('closes a game’s field from its own division’s buffer, holds its teams, and marks their day in each division’s zone', () => {
    const planned = withPlanned(
      input({
        divisions: [
          division('spring'),
          division('late', { timezone: 'Asia/Tokyo', teamIds: ['hawks'] })
        ],
        gameDaysByTimezone: { UTC: { hawks: [tuesday] }, 'Asia/Tokyo': {} },
        headCoaches: { cubs: 'coach:1' }
      }),
      {
        ...nothing,
        games: [
          game(['hawks', 'rays'], 'east', '16:00', '17:30', monday, 'majors'),
          game(['cubs', 'rays'], 'far', '10:00', '11:00', monday, 'minors'),
          game(['rays', 'mets'], 'west', '10:00', '11:00', monday, 'minors'),
          game(['rays', 'mets'], 'west', '13:00', '14:00', monday, 'unsaved')
        ],
        buffers: { majors: 30, minors: 0 }
      }
    )
    const held = (from: string, until: string): object => ({
      start: Date.parse(at(monday, from)),
      end: Date.parse(at(monday, until))
    })
    expect(planned.fieldBusy).deep.equals([
      { fieldId: 'east', ...held('15:30', '17:30') },
      { fieldId: 'west', ...held('10:00', '11:00') },
      // A division that saved no buffer has the usual one.
      { fieldId: 'west', ...held('12:45', '14:00') }
    ])
    // The Rays and the Mets are nobody's here; the Cubs share a coach.
    expect(planned.teamBusy).deep.equals([
      { teamIds: ['hawks'], ...held('16:00', '17:30'), game: true },
      { teamIds: ['cubs'], ...held('10:00', '11:00'), game: true }
    ])
    expect(planned.gameDaysByTimezone).deep.equals({
      UTC: { hawks: [tuesday, monday] },
      'Asia/Tokyo': { hawks: [tuesday] }
    })
    // Only a practice takes a practice's day.
    expect(planned.divisions[0].occupiedPracticeDates).deep.equals({})
  })

  it('counts a practice of its own division toward the week, and lets another team join its slot', () => {
    const planned = withPlanned(
      input({
        divisions: [division('spring', { publishedSlots: [] })]
      }),
      { ...nothing, practices: [practice('hawks')] }
    )
    const [spring] = planned.divisions
    expect(spring.practiceDates).deep.equals({ hawks: [monday] })
    expect(spring.occupiedPracticeDates).deep.equals({ hawks: [monday] })
    expect(spring.publishedSlots).deep.equals([
      { teamId: 'hawks', fieldId: 'east', date: monday, minute: 16 * 60 }
    ])
    expect(planned.fieldBusy[0]).deep.include({
      divisionId: 'spring',
      teamId: 'hawks'
    })
    expect(planned.teamBusy[0]).deep.include({
      divisionId: 'spring',
      fieldId: 'east'
    })
    // The Hawks need only their second week; the Owls fit beside them.
    const built = buildPractices(planned)
    expect(built.shortfalls).deep.equals([])
    expect(
      built.practices.filter(each => each.teamId === 'hawks').length
    ).equals(1)
    expect(practiceConflicts(planned, [practice('owls')])).deep.equals([])
    expect(practiceConflicts(planned, [practice('hawks')])).length(1)
  })

  it('keeps published slots in order, and enters none for a day outside the division’s windows', () => {
    const [spring] = withPlanned(
      input({
        divisions: [
          division('spring', {
            publishedSlots: [
              { teamId: 'owls', fieldId: 'east', date: tuesday, minute: 960 },
              { teamId: 'owls', fieldId: 'east', date: monday, minute: 1000 }
            ]
          })
        ]
      }),
      {
        ...nothing,
        practices: [
          practice('hawks'),
          practice('hawks', '16:00', 'east', sunday)
        ]
      }
    ).divisions
    expect(
      spring.publishedSlots?.map(slot => [slot.date, slot.minute])
    ).deep.equals([
      [monday, 960],
      [monday, 1000],
      [tuesday, 960]
    ])
  })

  it('gives a team of two leagues one practice a day, its day read in the other division’s zone', () => {
    // Monday 16:00 UTC is Tuesday in Tokyo, where the other league plays.
    const other = {
      ...nothing,
      practices: [practice('hawks', '16:00', 'far', monday, 'theirs')]
    }
    const here = withPlanned(input(), other)
    const tokyo = withPlanned(input(), {
      ...other,
      zones: { theirs: 'Asia/Tokyo' }
    })
    // A practice of another division holds the slot whole and joins nothing.
    expect(here.divisions[0].practiceDates).deep.equals({})
    expect(here.fieldBusy).deep.equals([])
    expect(here.teamBusy).deep.equals([
      {
        teamIds: ['hawks'],
        start: Date.parse(at(monday, '16:00')),
        end: Date.parse(at(monday, '17:30'))
      }
    ])
    const mine = [practice('hawks', '08:00')]
    expect(practiceConflicts(input(), mine)).deep.equals([])
    expect(practiceConflicts(here, mine)).deep.equals([mine[0].key])
    expect(tokyo.practiceDayHolds).deep.equals([
      {
        teamId: 'hawks',
        start: wallInstant(tuesday, '00:00', 'Asia/Tokyo'),
        end: wallInstant(tuesday, '24:00', 'Asia/Tokyo')
      }
    ])
  })

  it('reads an input that says no occupied days as it did before', () => {
    const bare = division('spring')
    delete bare.occupiedPracticeDates
    delete bare.practiceDates
    const planned = withPlanned(input({ divisions: [bare] }), {
      ...nothing,
      practices: [practice('hawks')]
    })
    expect(planned.divisions[0]).not.have.property('occupiedPracticeDates')
    expect(planned.gameDays).deep.equals({ hawks: [monday] })
    expect(practiceConflicts(planned, [practice('hawks', '20:00')])).length(1)
  })
})

describe('the practices a game takes the place of', () => {
  const coaches = { hawks: 'coach:1', cubs: 'coach:1' }
  const shared: SharedCoaches[] = [
    { divisionIds: ['spring'], teams: [['hawks', 'cubs']] }
  ]
  // The Hawks on Monday at four on East, and the Owls on Tuesday.
  const placed = [practice('hawks'), practice('owls', '16:00', 'east', tuesday)]
  const cases: Array<
    [
      name: string,
      game: Game,
      cause: DisplacementCause | undefined,
      options?: { buffer?: number; apart?: boolean; zone?: string }
    ]
  > = [
    [
      'meets it on its field',
      game(['rays', 'mets'], 'east', '17:00', '18:30'),
      'overlap'
    ],
    [
      'starts at its end, with no time kept free before a game',
      game(['rays', 'mets'], 'east', '17:30', '19:00'),
      undefined,
      { buffer: 0 }
    ],
    [
      'starts at its end, within the time its division keeps free',
      game(['rays', 'mets'], 'east', '17:30', '19:00'),
      'overlap',
      { buffer: 15 }
    ],
    [
      'ends as it starts',
      game(['rays', 'mets'], 'east', '14:30', '16:00'),
      undefined
    ],
    [
      'is on another field between other teams',
      game(['rays', 'mets'], 'west', '16:00', '17:30'),
      undefined
    ],
    [
      'has its team in both at once',
      game(['rays', 'hawks'], 'west', '16:30', '18:00'),
      'overlap'
    ],
    [
      'has its team that day',
      game(['hawks', 'rays'], 'west', '10:00', '11:30'),
      'sameDay'
    ],
    [
      'has its team past midnight into that day',
      {
        ...game(['hawks', 'rays'], 'west', '23:00', '23:30', sunday),
        endAt: at(monday, '00:30')
      },
      'sameDay'
    ],
    [
      'has its team the day before, ending at midnight',
      {
        ...game(['hawks', 'rays'], 'west', '23:00', '23:30', sunday),
        endAt: at(monday, '00:00')
      },
      undefined
    ],
    [
      'has its team that day only as the practice’s field has it',
      // Sunday evening in Los Angeles is Monday in UTC.
      game(['hawks', 'rays'], 'west', '02:00', '03:30'),
      undefined,
      { zone: 'America/Los_Angeles' }
    ],
    [
      'needs its head coach at another team',
      game(['cubs', 'rays'], 'west', '16:30', '18:00'),
      'coach'
    ],
    [
      'needs its head coach later',
      game(['cubs', 'rays'], 'west', '17:30', '19:00'),
      undefined
    ],
    [
      'needs its head coach, in a league that lets that be',
      game(['cubs', 'rays'], 'west', '16:30', '18:00'),
      undefined,
      { apart: false }
    ]
  ]
  for (const [name, added, cause, options = {}] of cases)
    it(`${name}: ${cause ?? 'none'}, as the publish check finds it`, () => {
      const { buffer = 0, apart = true, zone = 'UTC' } = options
      const buffers = { games: buffer }
      const base = input({ headCoaches: apart ? coaches : {} })
      const league = {
        ...base,
        fields: base.fields.map(field => ({
          ...field,
          availability: { ...field.availability, timezone: zone }
        }))
      }
      expect(practiceConflicts(league, placed)).deep.equals([])
      const displaced = displacedBy(added, placed, {
        buffers,
        fieldZones: { east: zone, west: zone },
        sharedCoaches: apart ? shared : []
      })
      expect(displaced).deep.equals(
        cause === undefined ? [] : [{ practice: placed[0], cause }]
      )
      expect(
        practiceConflicts(
          withPlanned(league, { ...nothing, games: [added], buffers }),
          placed
        )
      ).deep.equals(displaced.map(({ practice: each }) => each.key))
    })

  it('reads a field it is told no zone of, and a division it is told no buffer of, as the usual ones', () => {
    expect(
      displacedBy(game(['rays', 'mets'], 'east', '17:40', '19:00'), placed, {
        buffers: {},
        fieldZones: {},
        sharedCoaches: []
      }).map(({ cause }) => cause)
    ).deep.equals(['overlap'])
    expect(
      displacedBy(game(['hawks', 'mets'], 'west', '10:00', '11:00'), placed, {
        buffers: {},
        fieldZones: {},
        sharedCoaches: []
      }).map(({ cause }) => cause)
    ).deep.equals(['sameDay'])
  })
})

describe('the days of what is planned', () => {
  afterEach(() => {
    mock.restoreAll()
  })

  it('are read once for each start and zone, however many practices share it', () => {
    const reads = mock.method(gameTime, 'gameCalendarDay')
    const teams = Array.from({ length: 50 }, (_, index) => `team${index}`)
    const planned = (teamIds: string[]): PracticeInput =>
      withPlanned(input({ divisions: [division('spring', { teamIds })] }), {
        ...nothing,
        practices: teamIds.flatMap(team => [
          practice(team),
          // Another league's, whose zone is another.
          practice(`${team}b`, '16:00', 'far', monday, 'summer')
        ]),
        zones: { summer: 'America/Los_Angeles' }
      })
    const { practiceDates } = planned(teams).divisions[0]
    expect(practiceDates).deep.equals(
      Object.fromEntries(teams.map(team => [team, [monday]]))
    )
    expect(reads.mock.callCount()).equals(2)
  })
})

describe('the practices of a build’s options', () => {
  type Build = Parameters<typeof buildOptionPractices>[2]
  const east = { leagueId: 'lea_e', name: 'Eastside', input: input() }
  const west = {
    leagueId: 'lea_w',
    name: 'Westside',
    input: input({
      divisions: [division('summer', { teamIds: ['rays', 'cubs'] })]
    })
  }
  const engine = {
    divisions: [{ id: 'games', settings: { bufferMinutes: 30 } }]
  }
  const limit: PracticeLimit = {
    kind: 'limit',
    stage: 'practices',
    placed: 1,
    week: 1,
    weeks: 2,
    solvedMs: 1
  }
  const none: PracticeResult = { practices: [], shortfalls: [] }
  /** The option's practices, which did not fail. */
  const placedOf = (option: OptionPractices): PracticeResult => {
    if ('failed' in option) throw new Error('Its practices failed')
    return option
  }
  /** Checks a result as the server does before it stores it. */
  function accepted(
    leagues: Array<typeof east>,
    games: Game[],
    { practices }: PracticeResult
  ): void {
    const before: PlannedPractice[] = []
    for (const { input } of leagues) {
      const ids = input.divisions.map(({ id }) => id)
      const own = practices.filter(item => ids.includes(item.divisionId))
      expect(
        practiceConflicts(
          withPlanned(input, {
            games,
            practices: before,
            buffers: { games: 30 },
            zones: {}
          }),
          own
        )
      ).deep.equals([])
      before.push(...own)
    }
  }

  it('places option by option and league by league, each around its option’s games and the leagues before it', async () => {
    const first = game(['hawks', 'mets'], 'east', '16:00', '17:30')
    const second = game(['hawks', 'mets'], 'west', '09:00', '10:00')
    const given: PracticeInput[] = []
    const heard: BuildEvent[] = []
    const build: Build = async (sent, { onProgress }) => {
      given.push(sent)
      onProgress?.({
        kind: 'phase-start',
        phase: 'practices',
        detail: { week: 1, weeks: 2 }
      })
      onProgress?.(limit)
      const spring = sent.divisions[0].id === 'spring'
      return {
        practices: [
          spring
            ? practice('hawks', '12:00')
            : practice('rays', '12:00', 'west', monday, 'summer')
        ],
        shortfalls: []
      }
    }
    const options = await buildOptionPractices(
      { input: engine, practices: [east, west], practiceLimitMs: 5000 },
      [{ games: [first] }, { games: [second] }],
      build,
      { onProgress: event => heard.push(event) }
    )
    const planned = (games: Game[], practices: PlannedPractice[]): Planned => ({
      games,
      practices,
      buffers: { games: 30 },
      zones: { spring: 'UTC', summer: 'UTC' }
    })
    const hawks = [practice('hawks', '12:00')]
    expect(
      given.map(({ solverLeftMs: _left, solverLimitMs, ...sent }) => {
        expect(solverLimitMs).equals(5000)
        return sent
      })
    ).deep.equals([
      withPlanned(east.input, planned([first], [])),
      withPlanned(west.input, planned([first], hawks)),
      withPlanned(east.input, planned([second], [])),
      withPlanned(west.input, planned([second], hawks))
    ])
    for (const option of options)
      expect(
        placedOf(option).practices.map(({ teamId }) => teamId)
      ).deep.equals(['hawks', 'rays'])
    const run = (option: number, league: string): object[] => [
      { kind: 'phase-start', phase: 'practices', option, league },
      {
        kind: 'phase-start',
        phase: 'practices',
        option,
        league,
        detail: { week: 1, weeks: 2 }
      },
      limit
    ]
    expect(
      heard.map(event => (event.kind === 'phase' ? { ...event, ms: 0 } : event))
    ).deep.equals([
      ...run(1, 'Eastside'),
      ...run(1, 'Westside'),
      { kind: 'phase', phase: 'practices', ms: 0, option: 1 },
      ...run(2, 'Eastside'),
      ...run(2, 'Westside'),
      { kind: 'phase', phase: 'practices', ms: 0, option: 2 }
    ])
    // One option and one league are not named.
    heard.length = 0
    await buildOptionPractices(
      { input: engine, practices: [east] },
      [{ games: [] }],
      async () => none,
      { onProgress: event => heard.push(event) }
    )
    expect(heard[0]).deep.equals({ kind: 'phase-start', phase: 'practices' })
    expect(Object.keys(heard[1])).deep.equals(['kind', 'phase', 'ms'])
  })

  describe('on one time limit', () => {
    /** What each run starts with, as runs take `took` of a clock of its own. */
    async function starts(
      took: number[],
      answers: Array<'continue' | 'use'>,
      /** The runs that ask, before they work on for as long again. */
      asks: number[]
    ): Promise<{ left: Array<number | undefined>; asked: number }> {
      const real = Date.now
      let now = 1_000_000
      let asked = 0
      const left: Array<number | undefined> = []
      Date.now = () => now
      try {
        await buildOptionPractices(
          { input: engine, practices: [east, west], practiceLimitMs: 10_000 },
          [{ games: [] }, { games: [] }],
          async (sent, { onLimit }) => {
            const run = left.push(sent.solverLeftMs) - 1
            now += took[run]
            if (asks.includes(run)) {
              await onLimit?.(limit)
              now += took[run]
            }
            return none
          },
          {
            onLimit: async () => {
              // The question stands a while.
              now += 600_000
              return answers[asked++]
            }
          }
        )
      } finally {
        Date.now = real
      }
      return { left, asked }
    }

    it('gives each run what those before it left, and 1 ms once it is spent, so that it asks', async () => {
      expect(await starts([3000, 4000, 9000, 0], [], [])).deep.equals({
        left: [10_000, 7000, 3000, 1],
        asked: 0
      })
    })

    it('gives the whole limit again on Continue, and takes nothing off while the question stands', async () => {
      expect(await starts([2000, 1000, 500, 0], ['continue'], [1])).deep.equals(
        { left: [10_000, 8000, 9000, 8500], asked: 1 }
      )
    })

    it('leaves later runs nothing once the admin uses what is placed, and asks no more', async () => {
      expect(await starts([2000, 0, 0, 0], ['use'], [0])).deep.equals({
        left: [10_000, 0, 0, 0],
        asked: 1
      })
    })
  })

  it('ends with a valid result once what is placed is used: nothing more, and a shortfall for each practice wanted', async () => {
    let asked = 0
    let runs = 0
    const options = await buildOptionPractices(
      { input: engine, practices: [east, west] },
      [{ games: [] }, { games: [] }],
      async (sent, session) => {
        if (runs++ > 0) return await buildDevicePractices(sent, session)
        await session.onLimit?.(limit)
        return { practices: [practice('hawks')], shortfalls: [] }
      },
      {
        onLimit: async () => {
          asked++
          return 'use'
        }
      }
    )
    expect(asked).equals(1)
    const [first, second] = options.map(placedOf)
    expect(first.practices).deep.equals([practice('hawks')])
    expect(second.practices).deep.equals([])
    // Two teams of each league, for two weeks.
    expect([first.shortfalls.length, second.shortfalls.length]).deep.equals([
      4, 8
    ])
    for (const line of second.shortfalls)
      expect(line).include({ timeLimit: true, wanted: 1, placed: 0 })
    accepted([east, west], [], first)
  })

  it('keeps what is placed when there is nobody to ask', async () => {
    const left: Array<number | undefined> = []
    await buildOptionPractices(
      { input: engine, practices: [east, west] },
      [{ games: [] }],
      async (sent, { onLimit }) => {
        left.push(sent.solverLeftMs)
        expect(await onLimit?.(limit)).equals('use')
        return none
      }
    )
    expect(left).deep.equals([120_000, 0])
  })

  it('answers that every option’s practices failed when one breaks, or throws it when no option has a game', async () => {
    const broken = new Error('The worker broke')
    let runs = 0
    const breaks: Build = async () => {
      if (++runs === 2) throw broken
      return none
    }
    const heard: BuildEvent[] = []
    const session: BuildSession = { onProgress: event => heard.push(event) }
    const played = { games: [game(['hawks', 'owls'], 'far', '09:00', '10:00')] }
    const prepared = { input: engine, practices: [east] }
    expect(
      await buildOptionPractices(
        prepared,
        [played, { games: [] }, { games: [] }],
        breaks,
        session
      )
    ).deep.equals([{ failed: true }, { failed: true }, { failed: true }])
    expect(runs).equals(2)
    expect(heard.at(-1)).include({
      kind: 'phase',
      phase: 'practices',
      option: 2,
      failed: true
    })
    // A recalculation's kept games are games to show.
    runs = 1
    expect(
      await buildOptionPractices(
        { ...prepared, keep: { games: played.games, practices: [] } },
        [{ games: [] }],
        breaks
      )
    ).deep.equals([{ failed: true }])
    runs = 1
    expect(
      await buildOptionPractices(prepared, [{ games: [] }], breaks).catch(
        (error: unknown) => error
      )
    ).equals(broken)
  })

  it('is canceled, never failed, by the abort or by the run’s own cancel', async () => {
    const played = [
      { games: [game(['hawks', 'owls'], 'far', '09:00', '10:00')] }
    ]
    const prepared = { input: engine, practices: [east] }
    const canceled = async (
      build: Build,
      signal?: AbortSignal
    ): Promise<void> => {
      const error = await buildOptionPractices(prepared, played, build, {
        signal
      }).catch((failure: unknown) => failure)
      expect(error).instanceOf(EngineFailureError)
      expect(error).include({ failure: 'canceled' })
    }
    await canceled(async () => {
      throw new EngineFailureError('canceled', 'Practice build canceled')
    })
    const stop = new AbortController()
    await canceled(async () => {
      stop.abort()
      return none
    }, stop.signal)
    // Already stopped, it starts no run.
    await canceled(async () => {
      throw new Error('It started')
    }, stop.signal)
  })

  describe('in short turns', () => {
    const shown = Object.getOwnPropertyDescriptor(globalThis, 'document')
    /** A page that shows or is hidden, or with null a phone, which has none. */
    const stand = (visibilityState: string | null): void => {
      Object.defineProperty(globalThis, 'document', {
        configurable: true,
        value: visibilityState === null ? undefined : { visibilityState }
      })
      // Every step is a turn of its own.
      let now = 0
      mock.method(performance, 'now', () => (now += 100))
    }
    afterEach(() => {
      mock.restoreAll()
      if (shown === undefined) Reflect.deleteProperty(globalThis, 'document')
      else Object.defineProperty(globalThis, 'document', shown)
    })
    const prepared = { input: engine, practices: [east] }
    const played = [
      { games: [game(['hawks', 'owls'], 'far', '09:00', '10:00')] }
    ]

    it('waits for no timer while the page is hidden, and for one on a page that shows and on a phone', async () => {
      const timersOn = async (page: string | null): Promise<number> => {
        stand(page)
        const timers = mock.method(globalThis, 'setTimeout')
        const [option] = await buildOptionPractices(
          prepared,
          played,
          async () => none
        )
        expect(option).deep.equals(none)
        const set = timers.mock.callCount()
        mock.restoreAll()
        return set
      }
      const visible = await timersOn('visible')
      expect(visible).greaterThan(0)
      expect(await timersOn(null)).equals(visible)
      expect(await timersOn('hidden')).equals(0)
    })

    it('still gives others a turn while it is hidden, and stops at the abort in one', async () => {
      stand('hidden')
      const stop = new AbortController()
      // Another task of the page's, which only runs between turns.
      setImmediate(() => {
        stop.abort()
      })
      const many = Array.from({ length: 4000 }, (_, index) =>
        game([`home${index}`, `away${index}`], 'far', '09:00', '10:00')
      )
      const error = await buildOptionPractices(
        prepared,
        [{ games: many }],
        async () => {
          throw new Error('It started')
        },
        { signal: stop.signal }
      ).catch((failure: unknown) => failure)
      expect(error).include({ failure: 'canceled' })
    })
  })

  describe('in a recalculation', () => {
    const recalculated = async (
      leagues: Array<typeof east>,
      games: Game[],
      practices: PlannedPractice[]
    ): Promise<PracticeResult> => {
      const [option] = await buildOptionPractices(
        // The first game is the one placed again; the rest were kept.
        {
          input: engine,
          practices: leagues,
          keep: { games: games.slice(1), practices }
        },
        [{ games: games.slice(0, 1) }],
        buildDevicePractices
      )
      const result = placedOf(option)
      accepted(leagues, games, result)
      return result
    }

    it('lets a game win over a kept practice, places that one again, and holds every other once', async () => {
      const kept = [
        practice('hawks'),
        practice('owls', '16:00', 'west', tuesday),
        practice('hawks', '16:00', 'east', '2027-03-08'),
        practice('owls', '16:00', 'west', '2027-03-09')
      ]
      const { practices, shortfalls } = await recalculated(
        [east],
        [
          game(['hawks', 'mets'], 'east', '16:00', '17:30'),
          game(['owls', 'mets'], 'far', '16:00', '17:30', '2027-03-06')
        ],
        kept
      )
      expect(shortfalls).deep.equals([])
      expect(practices).length(4)
      expect(practices).includes.deep.members(kept.slice(1))
      const again = practices.filter(
        ({ key }) => !kept.slice(1).some(item => item.key === key)
      )
      expect(again).length(1)
      expect(again[0].teamId).equals('hawks')
      expect(again[0].startAt.slice(0, 10)).not.equals(monday)
    })

    /** One team that practices once, at 4 PM on one of these days, on a field. */
    const single = (
      { input: whole, ...rest }: typeof east,
      id: string,
      team: string,
      fieldId = 'east',
      weekdays = [1, 2]
    ): typeof east => {
      const hours = weekdays.map(weekday => ({
        weekday,
        start: '16:00',
        end: '17:30'
      }))
      return {
        ...rest,
        input: {
          ...whole,
          fields: whole.fields
            .filter(field => field.id === fieldId)
            .map(field => ({
              ...field,
              availability: { ...field.availability, hours }
            })),
          divisions: [division(id, { teamIds: [team] })].map(item => ({
            ...item,
            settings: {
              ...item.settings,
              fieldIds: [fieldId],
              blocks: item.settings.blocks.map(block => ({
                ...block,
                until: '2027-03-07',
                hours
              }))
            }
          }))
        }
      }
    }

    it('keeps one league’s displaced practice off the field another league’s kept one has', async () => {
      const rays = practice('rays', '16:00', 'east', tuesday, 'summer')
      const { practices, shortfalls } = await recalculated(
        [single(east, 'spring', 'hawks'), single(west, 'summer', 'rays')],
        [game(['hawks', 'mets'], 'east', '16:00', '17:30')],
        [practice('hawks'), rays]
      )
      expect(practices).deep.equals([rays])
      expect(shortfalls.map(({ teamId }) => teamId)).deep.equals(['hawks'])
    })

    it('places a later league’s kept practice anew, or not at all, where an earlier one without its coach rule has taken its time', async () => {
      const spring = single(east, 'spring', 'hawks')
      const summer = (weekdays: number[]): typeof east => {
        const league = single(west, 'summer', 'rays', 'west', weekdays)
        const headCoaches = { hawks: 'coach:1', rays: 'coach:1' }
        return { ...league, input: { ...league.input, headCoaches } }
      }
      const rays = practice('rays', '16:00', 'west', tuesday, 'summer')
      // The Hawks' practice can only go to Tuesday, when the Rays have theirs.
      const over = [game(['hawks', 'mets'], 'east', '16:00', '17:30')]
      const where = ({ practices }: PracticeResult): string[][] =>
        practices.map(({ teamId, startAt }) => [teamId, startAt])

      const moved = await recalculated([spring, summer([2, 3])], over, [
        practice('hawks'),
        rays
      ])
      expect(where(moved)).to.have.deep.members([
        ['hawks', at(tuesday, '16:00')],
        ['rays', at('2027-03-03', '16:00')]
      ])
      expect(moved.shortfalls).deep.equals([])

      const short = await recalculated([spring, summer([2])], over, [
        practice('hawks'),
        rays
      ])
      expect(where(short)).deep.equals([['hawks', at(tuesday, '16:00')]])
      expect(short.shortfalls.map(({ teamId }) => teamId)).deep.equals(['rays'])

      // An option whose games leave the Hawks' practice be keeps both.
      const options = await buildOptionPractices(
        {
          input: engine,
          practices: [spring, summer([2, 3])],
          keep: { games: [], practices: [practice('hawks'), rays] }
        },
        [{ games: over }, { games: [] }],
        buildDevicePractices
      )
      expect(where(placedOf(options[0]))).to.have.deep.members(where(moved))
      expect(placedOf(options[1]).practices).deep.equals([
        practice('hawks'),
        rays
      ])
    })

    it('drops the later league’s of two kept practices whose teams have come to share a head coach', async () => {
      const headCoaches = { hawks: 'coach:1', rays: 'coach:1' }
      const coached = [east, west].map(league => ({
        ...league,
        input: { ...league.input, headCoaches }
      }))
      const rays = practice('rays', '16:00', 'west', monday, 'summer')
      const { practices } = await recalculated(
        coached,
        [game(['cubs', 'mets'], 'far', '09:00', '10:00')],
        [practice('hawks'), rays]
      )
      const keys = practices.map(({ key }) => key)
      expect(keys).includes(practice('hawks').key)
      expect(keys).not.includes(rays.key)
      expect(practices).length(8)
    })
  })
})
