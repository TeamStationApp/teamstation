import type { WeekdayHours } from '../venues'
import type {
  EngineDivision,
  EngineField,
  EngineInput,
  FixedGame
} from './types'

// Inputs the engine suites share: invented teams on an invented field.

export const ZONE = 'America/Chicago'
export const DIVISION = 'sea_demo'
export const FIELD = 'fld_one'

export const PARTICIPANTS = [
  'tem_hawks',
  'tem_owls',
  'tem_foxes',
  'tem_bears',
  'tem_wolves',
  'tem_lynx',
  'tem_elks'
]
/**
 * Teams the base fixture flagged as exhibition teams. The engine schedules
 * no exhibition games, so a test that wants them adds them as participants.
 */
export const EXHIBITION_TEAMS = ['tem_otters', 'tem_herons']

export const TEAM_NAMES: Record<string, string> = {
  tem_hawks: 'Demo Hawks',
  tem_owls: 'Demo Owls',
  tem_foxes: 'Demo Foxes',
  tem_bears: 'Demo Bears',
  tem_wolves: 'Demo Wolves',
  tem_lynx: 'Demo Lynx',
  tem_elks: 'Demo Elks',
  tem_otters: 'Demo Otters',
  tem_herons: 'Demo Herons'
}

/** The same hours on several weekdays. */
export function hoursOn(
  weekdays: number[],
  start: string,
  end: string
): WeekdayHours[] {
  return weekdays.map(weekday => ({ weekday, start, end }))
}

const WEEKDAYS = [1, 2, 3, 4, 5]
const SATURDAY = [6]

/** Field 1: weekday evenings 17:30–21:00 and Saturdays 08:00–18:00. */
export function field(changes: Partial<EngineField> = {}): EngineField {
  return {
    id: FIELD,
    name: 'Field 1',
    venueName: 'Demo Park',
    byVenue: false,
    sizes: ['46/60', '50/70'],
    availability: {
      startsOn: '2026-10-01',
      endsOn: '2027-09-30',
      hours: [
        ...hoursOn(WEEKDAYS, '17:30', '21:00'),
        ...hoursOn(SATURDAY, '08:00', '18:00')
      ],
      blackouts: [],
      timezone: ZONE
    },
    switchMinutes: 30,
    ...changes
  }
}

/**
 * The E7 division: seven participants, 4 regular games each, 90-minute
 * games with 10 minutes between, March to
 * July, with a period from June 1 of weekdays 18:00–21:00.
 */
export function division(
  settings: Partial<EngineDivision['settings']> = {},
  changes: Partial<EngineDivision> = {}
): EngineDivision {
  return {
    id: DIVISION,
    name: 'Demo Spring',
    participants: PARTICIPANTS,
    ...changes,
    settings: {
      fieldIds: [FIELD],
      fieldSize: '50/70',
      gameMinutes: 90,
      bufferMinutes: 10,
      regularGames: 4,
      doubleheaders: 'ifNecessary',
      // These legacy scenarios isolate field capacity and daily rules.
      maxGamesOnWeekdays: 200,
      maxGamesOnWeekend: 200,
      startsOn: '2027-03-01',
      endsOn: '2027-07-31',
      blackouts: [],
      windows: [
        {
          from: '2027-03-01',
          hours: [
            ...hoursOn(WEEKDAYS, '17:30', '21:00'),
            ...hoursOn(SATURDAY, '08:00', '18:00')
          ]
        },
        {
          from: '2027-06-01',
          hours: [
            ...hoursOn(WEEKDAYS, '18:00', '21:00'),
            ...hoursOn(SATURDAY, '08:00', '18:00')
          ]
        }
      ],
      ...settings
    }
  }
}

/** A run of the given divisions and fields, from 2026-10-22. */
export function input(changes: Partial<EngineInput> = {}): EngineInput {
  return {
    divisions: [division()],
    fields: [field()],
    bookings: [],
    fixed: [],
    teamNames: TEAM_NAMES,
    notBefore: Date.parse('2026-10-22T05:00:00Z'),
    seed: 7,
    ...changes
  }
}

/** E10: Saturdays 08:00–18:00 only, and many regular games each. */
export function saturdaysInput(regularGames: number): EngineInput {
  const saturdays = hoursOn(SATURDAY, '08:00', '18:00')
  return input({
    divisions: [
      division({
        regularGames,
        windows: [{ from: '2027-03-01', hours: saturdays }]
      })
    ],
    fields: [
      field({
        availability: { ...field().availability, hours: saturdays }
      })
    ]
  })
}

/** A fixed game of the division at a Chicago wall time. */
export function fixedGame(
  key: string,
  home: string,
  away: string,
  startAt: string,
  minutes = 90,
  changes: Partial<FixedGame> = {}
): FixedGame {
  const start = Date.parse(startAt)
  return {
    key,
    divisionId: DIVISION,
    homeTeamId: home,
    awayTeamId: away,
    exhibition: false,
    fieldId: FIELD,
    size: '50/70',
    start,
    end: start + minutes * 60_000,
    ...changes
  }
}

/** A value the test knows is there, or a failure saying it isn't. */
export function present<T>(value: T | null | undefined): T {
  if (value == null) throw new Error('Expected a value')
  return value
}

/** Every day of the week. */
const EVERY_DAY = [0, 1, 2, 3, 4, 5, 6]

/** Team ids of a league's division, `tem_<name>_1` on. */
export function leagueTeams(name: string, count: number): string[] {
  return Array.from({ length: count }, (_, i) => `tem_${name}_${i + 1}`)
}

/** A league's division `sea_<name>` on a field of its own, `fld_<name>`. */
export function leagueDivision(
  name: string,
  league: number,
  teams: number,
  settings: Partial<EngineDivision['settings']> = {}
): EngineDivision {
  return division(
    {
      fieldIds: [`fld_${name}`],
      maxGamesOnWeekdays: 1,
      maxGamesOnWeekend: 1,
      startsOn: '2027-03-01',
      endsOn: '2027-06-13',
      windows: [
        {
          from: '2027-03-01',
          hours: hoursOn(EVERY_DAY, '08:00', '21:00')
        }
      ],
      ...settings
    },
    {
      id: `sea_${name}`,
      name,
      league,
      participants: leagueTeams(name, teams)
    }
  )
}

/** A field only one of the run's leagues has times on. */
export function leagueField(
  name: string,
  league: number,
  leagues: number,
  hours: WeekdayHours[]
): EngineField {
  const availability = { ...field().availability, hours }
  return field({
    id: `fld_${name}`,
    name,
    availability,
    availabilityByLeague: Array.from({ length: leagues }, (_, i) =>
      i === league ? availability : null
    )
  })
}

/** Names for a run's teams: "Westside Majors 1". */
function leagueNames(divisions: EngineDivision[]): Record<string, string> {
  return Object.fromEntries(
    divisions.flatMap(({ name, participants }) =>
      participants.map((team, i): [string, string] => [
        team,
        `${name.replace('_', ' ')} ${i + 1}`
      ])
    )
  )
}

/**
 * Westside and Eastside, each with Majors and Minors on fields of their own,
 * and the two Majors in one group: each Majors team plays `games`, of them
 * `interleague` against the other league's. Eastside's fields open later on
 * weekdays, and on Saturday mornings only.
 */
export function twoLeagues(
  games = 12,
  interleague = 3,
  teams = 4
): EngineInput {
  const west = [
    ...hoursOn(WEEKDAYS, '17:30', '19:10'),
    ...hoursOn(SATURDAY, '08:00', '18:00')
  ]
  const east = [
    ...hoursOn(WEEKDAYS, '18:00', '19:45'),
    ...hoursOn(SATURDAY, '08:30', '13:00')
  ]
  const divisions = [
    leagueDivision('Westside_Majors', 0, teams, { regularGames: games }),
    leagueDivision('Westside_Minors', 0, 4),
    leagueDivision('Eastside_Majors', 1, teams, { regularGames: games }),
    leagueDivision('Eastside_Minors', 1, 4)
  ]
  return input({
    leagues: ['lea_west', 'lea_east'],
    groups: [
      {
        id: 'grp_majors',
        name: 'Majors',
        divisionIds: ['sea_Westside_Majors', 'sea_Eastside_Majors'],
        interleagueGames: {
          sea_Westside_Majors: interleague,
          sea_Eastside_Majors: interleague
        }
      }
    ],
    divisions,
    fields: [
      leagueField('Westside_Majors', 0, 2, west),
      leagueField('Westside_Minors', 0, 2, west),
      leagueField('Eastside_Majors', 1, 2, east),
      leagueField('Eastside_Minors', 1, 2, east)
    ],
    teamNames: leagueNames(divisions)
  })
}

/**
 * Leagues of one 10U division each, all in one group, on 75 days of four
 * slots: 300 each. With `minors`, each league also has a division of that
 * many teams, in no group, on 300 slots of its own. `interleague` is one
 * number for every league, or one for each.
 */
export function manyLeagues(
  sizes: number[],
  games: number,
  interleague: number | number[],
  minors = 0
): EngineInput {
  const hours = hoursOn(EVERY_DAY, '08:00', '14:30')
  const settings = { regularGames: games, endsOn: '2027-05-14' }
  const tens = sizes.map((size, i) =>
    leagueDivision(`Tens_${i + 1}`, i, size, settings)
  )
  const others =
    minors === 0
      ? []
      : sizes.map((_, i) =>
          leagueDivision(`Minors_${i + 1}`, i, minors, settings)
        )
  const divisions = [...tens, ...others]
  return input({
    leagues: sizes.map((_, i) => `lea_${i + 1}`),
    groups: [
      {
        id: 'grp_10u',
        divisionIds: tens.map(({ id }) => id),
        interleagueGames: Object.fromEntries(
          tens.map(({ id }, i) => [
            id,
            typeof interleague === 'number' ? interleague : interleague[i]
          ])
        )
      }
    ],
    divisions,
    fields: divisions.map(({ name, league = 0 }) =>
      leagueField(name, league, sizes.length, hours)
    ),
    teamNames: leagueNames(divisions)
  })
}
