import { expect } from 'chai'
import { afterEach, beforeEach, describe, it } from 'mocha'

import type { PlannedGame } from '../../common/autoScheduler/types'
import { displacedBy } from '../../common/practiceScheduler/planned'
import type {
  PlannedPractice,
  PracticeShortfall
} from '../../common/practiceScheduler/types'
import {
  editedGames,
  type SchedulePreview
} from '../../common/schedulePreviews'
import { MAIN_FIELD } from '../../common/venues'
import { countFormats } from '../../test/countFormats'
import {
  bookedOverWords,
  bothKinds,
  displacementLines,
  failedPracticesLine,
  leftOverLine,
  shortfallLines,
  shortfallReason
} from '../scheduling/practiceWords'
import {
  ALL_EVENTS,
  awayTeams,
  type CalendarWeek,
  calendarWeeks,
  dayHeader,
  fieldLabels,
  fieldPillLabel,
  filterChoices,
  filteredEvents,
  firstDayOf,
  gameEvent,
  gameScopes,
  type GameWords,
  homeTeams,
  mondayOnOrBefore,
  normalizeFilter,
  playsOn,
  practiceEvents,
  type PracticeWords,
  type PreviewEvent,
  type PreviewFilter,
  previewPlaces,
  sameEventWords,
  sameFilter,
  sameWeekWords,
  weekAnchor,
  weekTitle,
  type WeekWords,
  weekWords
} from './schedulePreviewCalendar'

const PREVIEW = {
  teams: [
    { id: 'tem_hawks', name: 'Demo Hawks' },
    { id: 'tem_owls', name: 'Demo Owls' },
    { id: 'tem_foxes', name: 'Demo Foxes' },
    { id: 'tem_otters', name: 'Demo Otters' },
    { id: 'tem_bears', name: 'Demo Bears' }
  ],
  divisions: [
    {
      id: 'sea_spring',
      name: 'Spring',
      timezone: 'UTC',
      gameMinutes: 90,
      startsOn: '2027-03-07',
      // Every active team, the flagged Otters included.
      participants: ['tem_hawks', 'tem_owls', 'tem_foxes', 'tem_otters']
    },
    {
      id: 'sea_summer',
      name: 'Summer',
      timezone: 'UTC',
      gameMinutes: 90,
      startsOn: '2027-06-01',
      participants: ['tem_bears', 'tem_hawks']
    }
  ],
  fields: [
    {
      id: 'fld_tb1',
      name: 'TB1',
      venueName: 'Morley Field Sports Complex',
      byVenue: false,
      sizes: ['46/60' as const],
      timezone: 'America/Los_Angeles'
    },
    {
      id: 'fld_one',
      name: 'Field 1',
      venueName: 'Balboa',
      byVenue: false,
      sizes: ['46/60' as const],
      timezone: 'America/Los_Angeles'
    }
  ]
}

let next = 0
function game(
  startAt: string,
  changes: Partial<PlannedGame> = {}
): PlannedGame {
  next++
  return {
    key: `g${String(next).padStart(3, '0')}`,
    divisionId: 'sea_spring',
    homeTeamId: 'tem_hawks',
    awayTeamId: 'tem_owls',
    exhibition: false,
    fieldId: 'fld_tb1',
    size: '46/60',
    startAt,
    endAt: new Date(Date.parse(startAt) + 90 * 60000).toISOString(),
    ...changes
  }
}

const UTC = { zone: 'UTC' }

const events = (games: PlannedGame[]): PreviewEvent[] => games.map(gameEvent)
const weeksOf = (
  games: PlannedGame[],
  options: Parameters<typeof calendarWeeks>[1]
): CalendarWeek[] => calendarWeeks(events(games), options)
const gamesIn = (games: PlannedGame[], filter: PreviewFilter): PlannedGame[] =>
  filteredEvents(events(games), filter).flatMap(event =>
    event.kind === 'game' ? [event.game] : []
  )
/** The game of a week's row and day, Monday first. */
const gameAt = (
  week: CalendarWeek,
  row: number,
  day: number
): PlannedGame | undefined => {
  const event = week.rows[row][day]
  return event?.kind === 'game' ? event.game : undefined
}
const gamesOn = (
  week: CalendarWeek,
  day: number
): Array<PlannedGame | undefined> =>
  week.rows.map((_, row) => gameAt(week, row, day))

describe('the schedule preview calendar', () => {
  it('names a field by its shortened venue and its own name', () => {
    expect(fieldPillLabel(PREVIEW.fields[0])).equals('MFS/TB1')
    // A venue of ten characters or fewer stays whole.
    expect(fieldPillLabel(PREVIEW.fields[1])).equals('BALBOA/Field 1')
    expect(
      fieldPillLabel({ venueName: 'Park', name: 'B', byVenue: false })
    ).not.includes(' /')
  })

  it('names a venue’s only Main field by its shortened venue alone', () => {
    const main = {
      id: 'main',
      name: MAIN_FIELD,
      venueName: 'Demo Ridge Sports Complex',
      byVenue: true
    }
    const grove = {
      id: 'grove',
      name: 'Field 1',
      venueName: 'Demo Grove',
      byVenue: false
    }
    expect(fieldPillLabel(main)).equals('DRS')
    expect([...fieldLabels([main, grove]).values()]).deep.equals([
      'DRS',
      'DEMO GROVE/Field 1'
    ])
    // Two venues that shorten alike read in full: the venue alone.
    expect([
      ...fieldLabels([
        main,
        { ...main, id: 'b', venueName: 'Demo Ridge Softball Complex' },
        { ...main, id: 'c', venueName: '***' }
      ]).values()
    ]).deep.equals([
      'Demo Ridge Sports Complex',
      'Demo Ridge Softball Complex',
      '***'
    ])
  })

  it('names two fields whose short labels would match in full', () => {
    const fields = [
      { id: 'a', name: 'Field 1', venueName: 'Morley Field Sports Complex' },
      { id: 'b', name: 'Field 1', venueName: 'Morley Field Softball Complex' },
      { id: 'c', name: 'TB1', venueName: 'Morley Field Sports Complex' },
      { id: 'd', name: 'Main', venueName: '***' },
      { id: 'e', name: 'Field 1', venueName: 'The' },
      { id: 'f', name: 'Field 2', venueName: 'Team' }
    ].map(field => ({ ...field, byVenue: false }))
    expect([...fieldLabels(fields).values()]).deep.equals([
      'Morley Field Sports Complex/Field 1',
      'Morley Field Softball Complex/Field 1',
      'MFS/TB1',
      '***/Main',
      // Only "The" would read as the shortener's placeholder.
      'The/Field 1',
      'TEAM/Field 2'
    ])
  })

  it('offers the teams at a division’s events and the fields those are on, or all of them', () => {
    const games = [
      game('2027-03-08T18:00:00.000Z'),
      game('2027-06-08T18:00:00.000Z', {
        divisionId: 'sea_summer',
        fieldId: 'fld_one',
        homeTeamId: 'tem_bears',
        awayTeamId: 'tem_hawks'
      })
    ]
    const all = filterChoices(PREVIEW, events(games), null)
    expect(all.teams.map(team => team.label)).deep.equals([
      'Demo Bears',
      'Demo Hawks',
      'Demo Owls'
    ])
    expect(all.fields.map(field => field.label)).deep.equals([
      'BALBOA/Field 1',
      'MFS/TB1'
    ])
    const spring = filterChoices(PREVIEW, events(games), 'sea_spring')
    expect(spring.teams.map(team => team.id)).deep.equals([
      'tem_hawks',
      'tem_owls'
    ])
    expect(spring.fields.map(field => field.id)).deep.equals(['fld_tb1'])
    // A team the preview does not name still has a pill.
    const unnamed = filterChoices(
      { ...PREVIEW, teams: [] },
      events(games),
      'sea_summer'
    )
    expect(unnamed.teams.map(team => team.label)).deep.equals([
      'A team',
      'A team'
    ])
  })

  it('names the league of a team whose name another of the run’s leagues has too, whichever division is chosen', () => {
    const [spring, summer] = PREVIEW.divisions
    const crossed = {
      ...PREVIEW,
      teams: [
        ...PREVIEW.teams,
        { id: 'tem_east_owls', name: 'Demo Owls' },
        // In none of its divisions.
        { id: 'tem_lost_owls', name: 'Demo Owls' }
      ],
      leagues: [
        { id: 'lea_w', name: 'Westside' },
        { id: 'lea_e', name: 'Eastside' }
      ],
      divisions: [
        { ...spring, leagueId: 'lea_w' },
        {
          ...summer,
          leagueId: 'lea_e',
          participants: ['tem_bears', 'tem_east_owls']
        }
      ]
    }
    const labels = (
      divisionId: string | null,
      preview: Parameters<typeof filterChoices>[0] = crossed
    ): string[] =>
      filterChoices(
        preview,
        events([
          ...['tem_hawks', 'tem_otters'].map((homeTeamId, index) =>
            game('2027-03-08T18:00:00.000Z', {
              homeTeamId,
              awayTeamId: ['tem_owls', 'tem_foxes'][index]
            })
          ),
          game('2027-06-08T18:00:00.000Z', {
            divisionId: 'sea_summer',
            homeTeamId: 'tem_bears',
            awayTeamId: 'tem_east_owls'
          }),
          game('2027-06-09T18:00:00.000Z', {
            homeTeamId: 'tem_lost_owls'
          })
        ]),
        divisionId
      ).teams.map(({ label }) => label)
    expect(labels(null)).deep.equals([
      'Demo Bears',
      'Demo Foxes',
      'Demo Hawks',
      'Demo Otters',
      'Demo Owls',
      'Demo Owls · Eastside',
      'Demo Owls · Westside'
    ])
    expect(labels('sea_spring')).includes('Demo Owls · Westside')
    expect(labels('sea_summer')).deep.equals([
      'Demo Bears',
      'Demo Owls · Eastside'
    ])
    // One league's divisions are told apart by the row above.
    expect(
      labels('sea_spring', { ...crossed, leagues: crossed.leagues.slice(0, 1) })
    ).includes('Demo Owls')
  })

  it('puts a team or field the rows no longer offer back to all of them', () => {
    const games = [
      game('2027-03-08T18:00:00.000Z'),
      game('2027-06-08T18:00:00.000Z', {
        divisionId: 'sea_summer',
        fieldId: 'fld_one',
        homeTeamId: 'tem_bears',
        awayTeamId: 'tem_hawks'
      })
    ]
    expect(
      normalizeFilter(
        { divisionId: 'sea_summer', teamId: 'tem_owls', fieldId: 'fld_tb1' },
        PREVIEW,
        events(games)
      ).filter
    ).deep.equals({ divisionId: 'sea_summer', teamId: null, fieldId: null })
    expect(
      normalizeFilter(
        { divisionId: 'sea_summer', teamId: 'tem_hawks', fieldId: 'fld_one' },
        PREVIEW,
        events(games)
      ).filter
    ).deep.equals({
      divisionId: 'sea_summer',
      teamId: 'tem_hawks',
      fieldId: 'fld_one'
    })
    // A field whose last game was rejected leaves the row.
    expect(
      normalizeFilter(
        { divisionId: 'sea_summer', teamId: null, fieldId: 'fld_one' },
        PREVIEW,
        events(games.slice(0, 1))
      ).filter.fieldId
    ).equals(null)
    // A division the preview no longer has.
    const gone = normalizeFilter(
      { divisionId: 'sea_gone', teamId: 'tem_hawks', fieldId: null },
      PREVIEW,
      events(games)
    )
    expect(gone.filter).deep.equals({
      divisionId: null,
      teamId: 'tem_hawks',
      fieldId: null
    })
    // With the rows it is drawn in.
    expect(gone.choices).deep.equals(
      filterChoices(PREVIEW, events(games), null)
    )
    expect(sameFilter(gone.filter, { ...gone.filter })).equals(true)
    expect(sameFilter(gone.filter, ALL_EVENTS)).equals(false)
  })

  it('keeps the games in the division, with the team, on the field', () => {
    const a = game('2027-03-08T18:00:00.000Z')
    const b = game('2027-03-09T18:00:00.000Z', {
      homeTeamId: 'tem_foxes',
      awayTeamId: 'tem_hawks',
      fieldId: 'fld_one'
    })
    const c = game('2027-06-08T18:00:00.000Z', {
      divisionId: 'sea_summer',
      homeTeamId: 'tem_bears',
      awayTeamId: 'tem_owls'
    })
    const games = [a, b, c]
    expect(gamesIn(games, ALL_EVENTS)).deep.equals(games)
    expect(
      gamesIn(games, { ...ALL_EVENTS, divisionId: 'sea_spring' })
    ).deep.equals([a, b])
    // Home or away.
    expect(gamesIn(games, { ...ALL_EVENTS, teamId: 'tem_hawks' })).deep.equals([
      a,
      b
    ])
    expect(gamesIn(games, { ...ALL_EVENTS, fieldId: 'fld_tb1' })).deep.equals([
      a,
      c
    ])
    expect(
      gamesIn(games, {
        divisionId: 'sea_spring',
        teamId: 'tem_owls',
        fieldId: 'fld_tb1'
      })
    ).deep.equals([a])
  })

  it('starts from the chosen division’s first day, or the earliest one', () => {
    expect(firstDayOf(PREVIEW, null)).equals('2027-03-07')
    expect(firstDayOf(PREVIEW, 'sea_summer')).equals('2027-06-01')
    expect(firstDayOf({ divisions: [] }, null)).equals(undefined)
    // A division that does not say is passed over.
    const undated = { ...PREVIEW.divisions[0], startsOn: undefined }
    expect(
      firstDayOf({ divisions: [undated, PREVIEW.divisions[1]] }, null)
    ).equals('2027-06-01')
    expect(firstDayOf({ divisions: [undated] }, null)).equals(undefined)
  })

  it('counts the weeks from the division, whichever team or field is chosen', () => {
    const undated = {
      divisions: PREVIEW.divisions.map(division => ({
        ...division,
        startsOn: undefined
      }))
    }
    const games = [
      game('2027-03-09T18:00:00.000Z'),
      game('2027-03-16T18:00:00.000Z', {
        homeTeamId: 'tem_foxes',
        awayTeamId: 'tem_otters'
      }),
      game('2027-06-08T18:00:00.000Z', { divisionId: 'sea_summer' })
    ]
    // A division that says: its first day.
    expect(weekAnchor(PREVIEW, events(games), 'sea_spring', 'UTC')).equals(
      '2027-03-07'
    )
    // None says: the first of the division's games, not the chosen team's.
    expect(weekAnchor(undated, events(games), 'sea_spring', 'UTC')).equals(
      '2027-03-09'
    )
    expect(weekAnchor(undated, events(games), 'sea_summer', 'UTC')).equals(
      '2027-06-08'
    )
    expect(weekAnchor(undated, events(games), null, 'UTC')).equals('2027-03-09')
    expect(weekAnchor(undated, [], null, 'UTC')).equals(undefined)
    // A dated division's game read before its first Monday, by a viewer
    // west of the field, moves the anchor back for every team alike.
    const early = [
      game('2027-03-01T05:30:00.000Z'),
      game('2027-03-09T18:00:00.000Z', {
        homeTeamId: 'tem_foxes',
        awayTeamId: 'tem_otters'
      })
    ]
    const west = 'America/Los_Angeles'
    const dated = weekAnchor(PREVIEW, events(early), 'sea_spring', west)
    expect(dated).equals('2027-02-28')
    const numbers = (teamId: string | null): number[] =>
      weeksOf(gamesIn(early, { ...ALL_EVENTS, teamId }), {
        firstDay: dated,
        zone: west
      }).map(week => week.number)
    expect(numbers(null)).deep.equals([1, 3])
    expect(numbers('tem_foxes')).deep.equals([3])
    const anchor = weekAnchor(undated, events(games), 'sea_spring', 'UTC')
    const foxes = weeksOf(
      gamesIn(games, { ...ALL_EVENTS, teamId: 'tem_foxes' }),
      { firstDay: anchor, ...UTC }
    )
    expect(foxes.map(week => week.number)).deep.equals([2])
  })

  it('reads one day to count the weeks from, and each start’s day once', () => {
    const shared = ['2031-05-06T18:00:00.000Z', '2031-05-08T18:00:00.000Z']
    const played = [
      // Two hundred games at two starts, the earliest of all last.
      ...Array.from({ length: 200 }, (_, index) => game(shared[index % 2])),
      game('2031-05-05T18:00:00.000Z')
    ]
    const counted = countFormats()
    try {
      expect(weekAnchor({ divisions: [] }, events(played), null, 'UTC')).equals(
        '2031-05-05'
      )
      expect(counted.written).length(1)
      const weeks = weeksOf(played, { firstDay: undefined, ...UTC })
      expect(weeks).length(1)
      expect(weeks[0].rows).length(100)
      expect(counted.written).length(3)
      weeksOf(played, { firstDay: undefined, ...UTC })
      expect(counted.written).length(3)
      // Another zone's day of the same instant is its own.
      const [first] = weeksOf([game('2031-05-05T02:00:00.000Z')], {
        firstDay: undefined,
        zone: 'America/Los_Angeles'
      })
      expect(first.days[0]).equals('2031-04-28')
    } finally {
      counted.restore()
    }
  })

  it('finds the Monday on or before a day', () => {
    expect(mondayOnOrBefore('2027-03-01')).equals('2027-03-01')
    expect(mondayOnOrBefore('2027-03-07')).equals('2027-03-01')
    expect(mondayOnOrBefore('2027-03-06')).equals('2027-03-01')
    expect(mondayOnOrBefore('2023-12-31')).equals('2023-12-25')
  })

  it('numbers weeks from the Monday on or before the first day', () => {
    // A division starting on a Sunday: that Sunday is the last day of Week 1.
    const sunday = weeksOf([game('2027-03-07T18:00:00.000Z')], {
      firstDay: '2027-03-07',
      ...UTC
    })
    expect(
      sunday.map(week => [week.number, week.days[0], week.days[6]])
    ).deep.equals([[1, '2027-03-01', '2027-03-07']])
    expect(gameAt(sunday[0], 0, 6)?.startAt).equals('2027-03-07T18:00:00.000Z')
    // A division starting on a Monday starts Week 1 there.
    const monday = weeksOf([game('2027-03-09T18:00:00.000Z')], {
      firstDay: '2027-03-08',
      ...UTC
    })
    expect(monday[0].days[0]).equals('2027-03-08')
    // A game before Week 1's Monday moves Week 1 back to its own Monday.
    const early = weeksOf(
      [game('2027-02-24T18:00:00.000Z'), game('2027-03-09T18:00:00.000Z')],
      { firstDay: '2027-03-08', ...UTC }
    )
    expect(early.map(week => [week.number, week.days[0]])).deep.equals([
      [1, '2027-02-22'],
      [3, '2027-03-08']
    ])
    // With no first day the first game's Monday starts Week 1.
    expect(
      weeksOf([game('2027-03-10T18:00:00.000Z')], {
        firstDay: undefined,
        ...UTC
      })[0].days[0]
    ).equals('2027-03-08')
  })

  it('gives a week as many rows as its busiest day has games', () => {
    const late = game('2027-03-10T20:00:00.000Z', {
      homeTeamId: 'tem_foxes',
      awayTeamId: 'tem_otters'
    })
    const early = game('2027-03-10T15:00:00.000Z')
    const tuesday = game('2027-03-09T18:00:00.000Z')
    const friday = game('2027-03-12T18:00:00.000Z', {
      homeTeamId: 'tem_foxes',
      awayTeamId: 'tem_otters'
    })
    const [week] = weeksOf([late, tuesday, friday, early], {
      firstDay: '2027-03-08',
      ...UTC
    })
    expect(week.rows.length).equals(2)
    // Wednesday's two games in start order, one per row.
    expect(gameAt(week, 0, 2)).equals(early)
    expect(gameAt(week, 1, 2)).equals(late)
    // Two teams on different days share the first row.
    expect(gameAt(week, 0, 1)).equals(tuesday)
    expect(gameAt(week, 0, 4)).equals(friday)
    expect(gameAt(week, 1, 1)).equals(undefined)
    expect(gameAt(week, 1, 4)).equals(undefined)
    expect(gameAt(week, 0, 0)).equals(undefined)
    // Two games at the same start keep their keys' order.
    const same = [
      game('2027-03-09T18:00:00.000Z'),
      game('2027-03-09T18:00:00.000Z')
    ]
    const [tied] = weeksOf([same[1], same[0]], {
      firstDay: '2027-03-08',
      ...UTC
    })
    expect(gamesOn(tied, 1)).deep.equals(same)
  })

  it('orders teams and games with no `localeCompare`, which makes a collator for every call on Android', () => {
    const early = game('2027-03-02T18:00:00.000Z')
    const late = game('2027-03-02T20:00:00.000Z')
    const games = [late, { ...early, key: 'h' }, { ...early, key: 'a' }]
    const strings = String.prototype
    const compare = Object.getOwnPropertyDescriptor(strings, 'localeCompare')!
    let calls = 0
    Object.defineProperty(strings, 'localeCompare', {
      ...compare,
      value: () => {
        calls++
        return 0
      }
    })
    try {
      filterChoices(PREVIEW, events(games), null)
      const [week] = weeksOf(games, { firstDay: undefined, ...UTC })
      const edits = { option: 0, rejectedGameKeys: [], addedGames: [] }
      const orders = [
        gamesOn(week, 1).map(each => each?.key),
        editedGames({ games }, edits, 0).map(({ key }) => key)
      ]
      expect(orders).deep.equals([
        ['a', 'h', late.key],
        ['a', 'h', late.key]
      ])
    } finally {
      Object.defineProperty(strings, 'localeCompare', compare)
    }
    expect(calls).equals(0)
  })

  it('leaves out the weeks with no game, and the rest keep their numbers', () => {
    const weeks = weeksOf(
      [game('2027-03-09T18:00:00.000Z'), game('2027-03-30T18:00:00.000Z')],
      { firstDay: '2027-03-08', ...UTC }
    )
    expect(weeks.map(week => week.number)).deep.equals([1, 4])
    expect(weekTitle(weeks[1])).equals('Week 4 · Mar 29 – Apr 4')
    expect(weeksOf([], { firstDay: '2027-03-08', ...UTC })).deep.equals([])
  })

  it('reads each game’s day in the viewer’s zone', () => {
    const zone = 'America/Los_Angeles'
    // 11:30 PM Saturday in New York is 8:30 PM Saturday in Los Angeles.
    const newYork = game('2027-03-14T03:30:00.000Z')
    // 1:30 AM Sunday UTC is 6:30 PM Saturday in Los Angeles.
    const utc = game('2027-03-14T01:30:00.000Z')
    const [week] = weeksOf([newYork, utc], {
      firstDay: '2027-03-08',
      zone
    })
    expect(gamesOn(week, 5)).deep.equals([utc, newYork])
    expect(gameAt(week, 0, 6)).equals(undefined)
  })

  it('names a week by its games in their places, and tells one that draws otherwise', () => {
    const games = [
      game('2027-03-09T18:00:00.000Z', { key: 'one' }),
      game('2027-03-09T20:00:00.000Z', { key: 'two' }),
      game('2027-03-10T18:00:00.000Z', { key: 'three' })
    ]
    const words = (changes: Partial<GameWords> = {}, settled = ''): WeekWords =>
      weekWords(
        weeksOf(games, { firstDay: undefined, ...UTC })[0],
        event => {
          const { key } = event.kind === 'game' ? event.game : event
          return { ...wordsOf(key), ...(key === 'two' ? changes : {}) }
        },
        ({ key }) => (key === 'two' ? settled : '')
      )
    const wordsOf = (key: string): GameWords => ({
      kind: 'game',
      key,
      time: '6:00 PM',
      place: 'BALBOA/Field 1 · 46/60',
      away: 'Demo Owls',
      home: 'Demo Hawks',
      exhibition: false,
      reject: `Reject ${key}`
    })
    const week = words()
    expect([week.monday, week.title, week.mark]).deep.equals([
      '2027-03-08',
      'Week 1 · Mar 8 – Mar 14',
      '|one|three||||/|two|||||'
    ])
    expect(week.rows[1].map(each => each?.key)).deep.equals([
      undefined,
      'two',
      ...Array<undefined>(5).fill(undefined)
    ])
    expect(sameWeekWords(week, week)).equals(true)
    expect(sameWeekWords(week, words())).equals(true)
    // One that waits says so in place; one rejected is another week's worth.
    const waits = words({ state: 'Waiting for approval' })
    expect(waits.mark).equals(week.mark)
    expect(sameWeekWords(week, waits)).equals(false)
    expect(words({}, ' rejected').mark).not.equals(week.mark)
    for (const change of [
      { time: '7:00 PM' },
      { place: 'MFS/TB1 · 46/60' },
      { division: 'Spring' },
      { crossover: 'Interdivision · vs Demo Owls (Summer)' },
      { away: 'Demo Foxes' },
      { home: 'Demo Foxes' },
      { exhibition: true },
      { reject: undefined }
    ])
      expect(sameWeekWords(week, words(change)), JSON.stringify(change)).equals(
        false
      )
    expect(sameWeekWords(week, { ...words(), rows: [week.rows[0]] })).equals(
      false
    )
    for (const change of [
      { monday: '2027-03-01' },
      { title: '' },
      { mark: '' }
    ])
      expect(sameWeekWords(week, { ...words(), ...change })).equals(false)
  })

  it('heads each column with its weekday, month and two-digit day', () => {
    expect(dayHeader('2027-03-02')).equals('Tue · Mar · 02')
    expect(dayHeader('2027-12-26')).equals('Sun · Dec · 26')
    expect(dayHeader('2027-01-11')).equals('Mon · Jan · 11')
  })

  describe('on Hermes, whose formatToParts leaves out weekday and month', () => {
    const prototype = Intl.DateTimeFormat.prototype
    // Kept to be called on each formatter, and put back after.
    // eslint-disable-next-line @typescript-eslint/unbound-method
    const real = prototype.formatToParts
    beforeEach(() => {
      prototype.formatToParts = function (date) {
        const options = this.resolvedOptions()
        return real
          .call(this, date)
          .filter(
            part =>
              !(
                (part.type === 'weekday' && options.weekday === 'short') ||
                (part.type === 'month' && options.month === 'short')
              )
          )
      }
    })
    afterEach(() => {
      prototype.formatToParts = real
    })

    it('still heads each column with every weekday and month', () => {
      expect(dayHeader('2027-03-02')).equals('Tue · Mar · 02')
      // 2027-02-28 is a Sunday; a week from it covers every weekday.
      expect(
        Array.from({ length: 7 }, (_, i) =>
          dayHeader(`2027-03-0${i + 1}`).slice(0, 3)
        )
      ).deep.equals(['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'])
      expect(
        Array.from({ length: 12 }, (_, i) =>
          dayHeader(`2027-${String(i + 1).padStart(2, '0')}-15`).slice(6, 9)
        )
      ).deep.equals([
        'Jan',
        'Feb',
        'Mar',
        'Apr',
        'May',
        'Jun',
        'Jul',
        'Aug',
        'Sep',
        'Oct',
        'Nov',
        'Dec'
      ])
    })

    it('files games under the same days, reading numeric parts', () => {
      const [week] = weeksOf([game('2027-03-14T01:30:00.000Z')], {
        firstDay: '2027-03-08',
        zone: 'America/Los_Angeles'
      })
      expect(gameAt(week, 0, 5)).not.equals(undefined)
    })
  })
})

let practiced = 0
function practice(
  startAt: string,
  changes: Partial<PlannedPractice> = {}
): PlannedPractice {
  practiced++
  return {
    key: `p${String(practiced).padStart(3, '0')}`,
    divisionId: 'sea_spring',
    teamId: 'tem_hawks',
    fieldId: 'fld_tb1',
    startAt,
    endAt: new Date(Date.parse(startAt) + 90 * 60000).toISOString(),
    ...changes
  }
}

describe('practices in the schedule preview calendar', () => {
  const START = '2027-03-09T18:00:00.000Z'

  it('makes one event of a division’s practices on one field at one start, with the teams they join', () => {
    const [one, two] = [
      practice(START, { key: 'one' }),
      practice(START, { key: 'two', teamId: 'tem_owls' })
    ]
    const others = [
      practice(START, { fieldId: 'fld_one' }),
      practice(START, { divisionId: 'sea_summer' }),
      practice('2027-03-09T20:00:00.000Z')
    ]
    const booking = { league: 'Eastside', kind: 'game' as const }
    const all = practiceEvents([one, others[0], two, others[1], others[2]], {
      joinedTeamIds: { two: ['tem_foxes', 'tem_hawks'] },
      bookedOver: { two: booking }
    })
    expect(all.length).equals(4)
    expect(all[0]).deep.equals({
      kind: 'practice',
      key: 'practice:one+two',
      divisionId: 'sea_spring',
      fieldId: 'fld_tb1',
      startAt: START,
      endAt: one.endAt,
      teamIds: ['tem_hawks', 'tem_owls', 'tem_foxes'],
      bookedOver: booking
    })
    // One team fewer is another event, which its week fades to.
    const [left] = practiceEvents([one], {})
    expect(left.key).not.equals(all[0].key)
    expect(left).not.have.property('bookedOver')
  })

  it('filters practices by division, team and field, and offers those of the events it is given', () => {
    const played = events([game('2027-03-08T18:00:00.000Z')])
    const held = practiceEvents(
      [
        practice(START, { teamId: 'tem_foxes', fieldId: 'fld_far' }),
        practice(START, { divisionId: 'sea_summer', teamId: 'tem_bears' })
      ],
      { joinedTeamIds: {} }
    )
    const preview = {
      ...PREVIEW,
      practiceFields: [
        { ...PREVIEW.fields[0] },
        {
          id: 'fld_far',
          name: 'Cage',
          venueName: 'Demo Grove',
          byVenue: false,
          timezone: 'America/Denver'
        }
      ],
      joinedTeams: [{ id: 'tem_guest', name: 'Demo Guests' }]
    }
    expect(previewPlaces(preview).map(({ id }) => id)).deep.equals([
      'fld_tb1',
      'fld_one',
      'fld_far'
    ])
    const offered = (
      list: PreviewEvent[],
      divisionId: string | null = null
    ): string[][] => {
      const { teams, fields } = filterChoices(preview, list, divisionId)
      return [teams, fields].map(row => row.map(({ label }) => label))
    }
    expect(offered(played)).deep.equals([
      ['Demo Hawks', 'Demo Owls'],
      ['MFS/TB1']
    ])
    expect(offered(held)).deep.equals([
      ['Demo Bears', 'Demo Foxes'],
      ['DEMO GROVE/Cage', 'MFS/TB1']
    ])
    expect(offered([...played, ...held], 'sea_summer')).deep.equals([
      ['Demo Bears'],
      ['MFS/TB1']
    ])
    // A team of another league that shares the slot has its name.
    expect(
      offered([{ ...held[0], teamIds: ['tem_foxes', 'tem_guest'] }])[0]
    ).deep.equals(['Demo Foxes', 'Demo Guests'])
    const kept = (filter: Partial<PreviewFilter>): PreviewEvent[] =>
      filteredEvents([...played, ...held], { ...ALL_EVENTS, ...filter })
    expect(kept({ divisionId: 'sea_summer' })).deep.equals([held[1]])
    expect(kept({ teamId: 'tem_foxes' })).deep.equals([held[0]])
    expect(kept({ fieldId: 'fld_tb1' })).deep.equals([played[0], held[1]])
  })

  it('puts games and practices in one week in start order, a game first at one start', () => {
    const played = game(START, { key: 'z' })
    const later = practice('2027-03-09T20:00:00.000Z')
    const beside = practice(START, { fieldId: 'fld_one', key: 'a' })
    const held = [
      ...practiceEvents([later, beside], {}),
      gameEvent(played)
    ] as const
    const [week] = calendarWeeks(held, { firstDay: undefined, ...UTC })
    expect(week.rows.map(row => row[1])).deep.equals([
      held[2],
      held[1],
      held[0]
    ])
    // Its number counts from the first event of any kind.
    const first = practice('2027-02-23T18:00:00.000Z')
    const anchor = weekAnchor(
      { divisions: [] },
      [...held, ...practiceEvents([first], {})],
      null,
      'UTC'
    )
    expect(anchor).equals('2027-02-23')
    expect(
      calendarWeeks([gameEvent(played)], { firstDay: anchor, ...UTC })[0].number
    ).equals(3)
  })

  it('names a week by its practices too, and tells boxes that say otherwise', () => {
    const [event] = practiceEvents([practice(START, { key: 'one' })], {})
    const words: PracticeWords = {
      kind: 'practice',
      key: event.key,
      time: '6 - 7:30 PM',
      place: 'MFS/TB1',
      teams: ['Demo Hawks', 'Demo Owls']
    }
    const [week] = calendarWeeks([event], { firstDay: undefined, ...UTC })
    expect(
      weekWords(
        week,
        () => words,
        () => ''
      ).mark
    ).equals('|practice:one|||||')
    expect(sameEventWords(words, { ...words, teams: [...words.teams] })).equals(
      true
    )
    for (const change of [
      { key: 'other' },
      { time: '7 - 8:30 PM' },
      { place: 'BALBOA/Field 1' },
      { division: 'Spring' },
      { bookedOver: 'Booked over Eastside’s game' },
      { teams: ['Demo Hawks'] },
      { teams: ['Demo Hawks', 'Demo Foxes'] }
    ])
      expect(
        sameEventWords(words, { ...words, ...change }),
        JSON.stringify(change)
      ).equals(false)
    const { teams, ...both } = words
    const played: GameWords = {
      ...both,
      kind: 'game',
      away: teams[0],
      home: teams[1],
      exhibition: false
    }
    expect(sameEventWords(words, played)).equals(false)
    expect(sameEventWords(played, words)).equals(false)
    expect(sameEventWords(words, undefined)).equals(false)
  })
})

describe('what the schedule preview says of practices', () => {
  const names = {
    team: (id: string) => ({ a: 'Rays', b: 'Cubs', c: 'Mets' })[id] ?? 'A team',
    division: (id: string) => (id === 'ten' ? '10U' : '12U')
  }
  const short = (
    teamId: string,
    weekOf: string,
    changes: Partial<PracticeShortfall> = {}
  ): PracticeShortfall => ({
    divisionId: 'ten',
    teamId,
    weekOf,
    part: 'weekdays',
    wanted: 2,
    placed: 1,
    cause: 'noFieldTime',
    ...changes
  })

  it('has one shortfall line for a team and reason, with its weeks and count, the most short first', () => {
    const lines = shortfallLines(
      [
        short('b', '2027-04-05'),
        // Out of order, and both parts of one week.
        short('a', '2027-05-31'),
        short('a', '2027-04-05', { placed: 0 }),
        short('a', '2027-04-05', { part: 'weekend', wanted: 1, placed: 0 }),
        short('a', '2027-04-12', { cause: 'teamBusy' }),
        short('a', '2027-04-12', { cause: 'blackout', divisionId: 'twelve' }),
        // One the build stopped before it could place has its own reason.
        short('b', '2027-04-12', { timeLimit: true })
      ],
      names
    )
    expect(lines.map(({ text, why }) => `${text} ${why}`)).deep.equals([
      'Rays, 10U: 4 practices short in 2 weeks, Apr 5 to May 31. Why: no field time.',
      'Cubs, 10U: 1 practice short in the week of Apr 5. Why: no field time.',
      'Cubs, 10U: 1 practice short in the week of Apr 12. Why: stopped at the build’s time limit.',
      'Rays, 10U: 1 practice short in the week of Apr 12. Why: team or head coach busy.',
      'Rays, 12U: 1 practice short in the week of Apr 12. Why: all dates blacked out.'
    ])
    expect(new Set(lines.map(({ key }) => key)).size).equals(5)
    expect(shortfallLines([], names)).deep.equals([])
    expect(shortfallReason({ cause: 'blackout' })).equals(
      'all dates blacked out'
    )
  })

  it('counts both kinds, and leaves out one with none', () => {
    expect(bothKinds(12, 30, 'upcoming game')).equals(
      '12 upcoming games and 30 practices'
    )
    expect(bothKinds(1, 1)).equals('1 game and 1 practice')
    expect(bothKinds(0, 2)).equals('2 practices')
    expect(bothKinds(3, 0)).equals('3 games')
    expect(bothKinds(0, 0)).equals('')
    expect(bookedOverWords({ league: 'Eastside', kind: 'practice' })).equals(
      'Booked over Eastside’s practice'
    )
  })

  it('says what failed practices leave, with the published ones that go', () => {
    expect(failedPracticesLine(true, 0)).equals(
      'The practices could not be built. You can publish the games, or build again.'
    )
    expect(failedPracticesLine(true, 30)).equals(
      'The practices could not be built. Publishing this option removes 30 published practices and puts none in their place. You can publish the games, or build again.'
    )
    expect(failedPracticesLine(true, 1)).includes(
      'removes 1 published practice and puts none in its place.'
    )
    expect(failedPracticesLine(false, 30)).equals(
      'The practices could not be built.'
    )
  })

  it('says what is left for Recalculate', () => {
    const games =
      '2 games rejected. Recalculate to place them again; everything else stays.'
    const practices =
      '2 practices left the schedule for a changed game. Recalculate places them again.'
    expect(leftOverLine(2, 0, false)).equals(games)
    expect(leftOverLine(0, 2, true)).equals(practices)
    // With practices in the preview, one may make room for a game.
    expect(leftOverLine(1, 0, true)).equals(
      '1 game rejected. Recalculate to place them again; the other games stay, and a practice in the way may move.'
    )
    expect(leftOverLine(2, 2, false)).equals(`${games} ${practices}`)
    expect(leftOverLine(0, 1, true)).equals(
      '1 practice left the schedule for a changed game. Recalculate places it again.'
    )
    expect(leftOverLine(0, 0, true)).equals('')
  })

  it('warns of each practice a game takes off, by its cause, and of none at a clear time', () => {
    const at = (
      time: string,
      changes: Partial<PlannedPractice> = {}
    ): PlannedPractice =>
      practice(`2027-04-07T${time}:00.000Z`, {
        teamId: 'a',
        divisionId: 'ten',
        ...changes
      })
    const sharedCoaches = [{ divisionIds: ['ten'], teams: [['b', 'c']] }]
    const lines = (
      start: string,
      ...practices: PlannedPractice[]
    ): string[] => {
      const added = {
        divisionId: 'ten',
        homeTeamId: 'a',
        awayTeamId: 'b',
        fieldId: 'fld_one',
        startAt: `2027-04-07T${start}:00.000Z`,
        endAt: new Date(
          Date.parse(`2027-04-07T${start}:00.000Z`) + 90 * 60000
        ).toISOString()
      }
      const said = displacementLines(
        displacedBy(added, practices, {
          buffers: { ten: 30 },
          fieldZones: {},
          sharedCoaches
        }),
        added,
        { sharedCoaches, team: names.team, time: () => '5 - 6:30 PM' }
      )
      expect(new Set(said.map(({ key }) => key)).size).equals(said.length)
      expect(said.every(({ key, text }) => key.includes(text))).equals(true)
      return said.map(({ text }) => text)
    }
    const goes = ' Adding it takes the practice off this schedule.'
    expect(lines('17:00', at('17:00'))).deep.equals([
      `This game overlaps an existing practice: Rays, 5 - 6:30 PM.${goes}`
    ])
    // Inside the time the division keeps free before the game.
    expect(
      lines('17:00', at('15:15', { teamId: 'd', fieldId: 'fld_one' }))
    ).deep.equals([
      `This game overlaps an existing practice: A team, 5 - 6:30 PM.${goes}`
    ])
    expect(lines('17:00', at('10:00'))).deep.equals([
      `Rays already practice that day, 5 - 6:30 PM.${goes}`
    ])
    expect(lines('17:00', at('17:00', { teamId: 'c' }))).deep.equals([
      `The head coach of Cubs is at an existing practice then: Mets, 5 - 6:30 PM.${goes}`
    ])
    expect(lines('17:00', at('10:00', { teamId: 'c' }))).deep.equals([])
  })
})

describe('what Add game offers', () => {
  const division = (
    id: string,
    leagueId: string,
    participants: string[],
    fieldIds?: string[]
  ): SchedulePreview['divisions'][number] => ({
    id,
    name: 'Majors',
    leagueId,
    timezone: 'UTC',
    gameMinutes: 90,
    startsOn: undefined,
    participants,
    ...(fieldIds != null && { fieldIds })
  })
  /** Hawks play in both Majors; Bears in a division of no group. */
  const RUN = {
    teams: PREVIEW.teams,
    leagues: [
      { id: 'lea_w', name: 'Westside' },
      { id: 'lea_e', name: 'Eastside' }
    ],
    divisions: [
      division('sea_w', 'lea_w', ['tem_hawks', 'tem_owls'], ['fld_w']),
      division('sea_e', 'lea_e', ['tem_foxes', 'tem_hawks'], ['fld_e']),
      division('sea_alone', 'lea_e', ['tem_bears'])
    ],
    groups: [
      { id: 'grp_one', name: 'Majors', divisionIds: ['sea_w', 'sea_e'] },
      // Its other division is no longer in the preview.
      { id: 'grp_left', name: 'Left', divisionIds: ['sea_alone', 'sea_gone'] }
    ]
  }
  const scopes = gameScopes(RUN)
  const [west, , alone, majors] = scopes
  const named = (teams: ReturnType<typeof homeTeams>): string[] =>
    teams.map(({ label, detail }) =>
      detail == null ? label : `${label}, ${detail}`
    )

  it('lists the divisions, then each group of two or more by its divisions', () => {
    expect(scopes.map(({ label, detail }) => [label, detail])).deep.equals([
      ['Majors · Westside', undefined],
      ['Majors · Eastside', undefined],
      ['Majors · Eastside', undefined],
      ['Majors', 'Majors · Westside, Majors · Eastside']
    ])
    expect(new Set(scopes.map(({ id }) => id)).size).equals(4)
    expect(
      gameScopes({ ...RUN, groups: undefined }).every(({ crosses }) => !crosses)
    ).equals(true)
  })

  it('offers a division its own home teams, and the grouped divisions’ as visitors', () => {
    expect(named(homeTeams(RUN, west))).deep.equals(['Demo Hawks', 'Demo Owls'])
    const [home] = homeTeams(RUN, west)
    for (const chosen of [undefined, home])
      // Hawks are listed once, as the division's own.
      expect(named(awayTeams(RUN, west, chosen))).deep.equals([
        'Demo Hawks',
        'Demo Owls',
        'Demo Foxes, Majors · Eastside'
      ])
    expect(named(awayTeams(RUN, alone, undefined))).deep.equals(['Demo Bears'])
  })

  it('offers a group every team at home, once for each of its divisions', () => {
    const homes = homeTeams(RUN, majors)
    expect(named(homes)).deep.equals([
      'Demo Hawks, Majors · Westside',
      'Demo Owls, Majors · Westside',
      'Demo Foxes, Majors · Eastside',
      'Demo Hawks, Majors · Eastside'
    ])
    expect(new Set(homes.map(({ id }) => id)).size).equals(4)
    expect(awayTeams(RUN, majors, undefined)).deep.equals(homes)
  })

  it('leaves a group’s home division out of the visitors, and a team of both', () => {
    const [, owls, foxes] = homeTeams(RUN, majors)
    expect(named(awayTeams(RUN, majors, owls))).deep.equals([
      'Demo Foxes, Majors · Eastside'
    ])
    expect(named(awayTeams(RUN, majors, foxes))).deep.equals([
      'Demo Owls, Majors · Westside'
    ])
  })

  it('offers the fields of the home team’s division, or of all until it is chosen', () => {
    const [hawks, , foxes] = homeTeams(RUN, majors)
    const fields = (
      ...of: [Parameters<typeof playsOn>[1], Parameters<typeof playsOn>[2]]
    ): string[] =>
      ['fld_w', 'fld_e', 'fld_x'].filter(id => playsOn(RUN, ...of, id))
    expect(fields(majors, undefined)).deep.equals(['fld_w', 'fld_e'])
    expect(fields(majors, hawks)).deep.equals(['fld_w'])
    expect(fields(majors, foxes)).deep.equals(['fld_e'])
    expect(fields(west, undefined)).deep.equals(['fld_w'])
    // An older preview does not say.
    expect(fields(alone, undefined)).deep.equals(['fld_w', 'fld_e', 'fld_x'])
  })
})
