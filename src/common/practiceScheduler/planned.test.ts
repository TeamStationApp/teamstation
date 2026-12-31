import { expect } from 'chai'
import { describe, it } from 'mocha'

import { buildPractices } from '../../test/practiceSolver'
import type { SharedCoaches } from '../schedulePreviews'
import { wallInstant } from '../weeklyHours'
import { practiceConflicts } from './buildPractices'
import {
  displacedBy,
  type DisplacementCause,
  type Planned,
  withPlanned
} from './planned'
import type { PlannedPractice, PracticeInput } from './types'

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
