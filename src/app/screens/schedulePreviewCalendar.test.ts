import { expect } from 'chai'
import { afterEach, beforeEach, describe, it } from 'mocha'

import type { PlannedGame } from '../../common/autoScheduler/types'
import {
  editedGames,
  type SchedulePreview
} from '../../common/schedulePreviews'
import { MAIN_FIELD } from '../../common/venues'
import {
  ALL_GAMES,
  awayTeams,
  calendarWeeks,
  dayHeader,
  fieldLabels,
  fieldPillLabel,
  filterChoices,
  filteredGames,
  firstDayOf,
  gameScopes,
  type GameWords,
  homeTeams,
  mondayOnOrBefore,
  normalizeFilter,
  playsOn,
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

  it('offers a division’s teams and the fields its games use, or every one', () => {
    const games = [
      game('2027-03-08T18:00:00.000Z'),
      game('2027-06-08T18:00:00.000Z', {
        divisionId: 'sea_summer',
        fieldId: 'fld_one',
        homeTeamId: 'tem_bears'
      })
    ]
    const all = filterChoices(PREVIEW, games, null)
    expect(all.teams.map(team => team.label)).deep.equals([
      'Demo Bears',
      'Demo Foxes',
      'Demo Hawks',
      'Demo Otters',
      'Demo Owls'
    ])
    expect(all.fields.map(field => field.label)).deep.equals([
      'BALBOA/Field 1',
      'MFS/TB1'
    ])
    const spring = filterChoices(PREVIEW, games, 'sea_spring')
    expect(spring.teams.map(team => team.id)).deep.equals([
      'tem_foxes',
      'tem_hawks',
      'tem_otters',
      'tem_owls'
    ])
    expect(spring.fields.map(field => field.id)).deep.equals(['fld_tb1'])
    // A team the preview does not name still has a pill.
    const unnamed = filterChoices(
      { ...PREVIEW, teams: [] },
      games,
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
      filterChoices(preview, [], divisionId).teams.map(({ label }) => label)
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
        homeTeamId: 'tem_bears'
      })
    ]
    expect(
      normalizeFilter(
        { divisionId: 'sea_summer', teamId: 'tem_owls', fieldId: 'fld_tb1' },
        PREVIEW,
        games
      ).filter
    ).deep.equals({ divisionId: 'sea_summer', teamId: null, fieldId: null })
    expect(
      normalizeFilter(
        { divisionId: 'sea_summer', teamId: 'tem_hawks', fieldId: 'fld_one' },
        PREVIEW,
        games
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
        games.slice(0, 1)
      ).filter.fieldId
    ).equals(null)
    // A division the preview no longer has.
    const gone = normalizeFilter(
      { divisionId: 'sea_gone', teamId: 'tem_hawks', fieldId: null },
      PREVIEW,
      games
    )
    expect(gone.filter).deep.equals({
      divisionId: null,
      teamId: 'tem_hawks',
      fieldId: null
    })
    // With the rows it is drawn in.
    expect(gone.choices).deep.equals(filterChoices(PREVIEW, games, null))
    expect(sameFilter(gone.filter, { ...gone.filter })).equals(true)
    expect(sameFilter(gone.filter, ALL_GAMES)).equals(false)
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
    expect(filteredGames(games, ALL_GAMES)).deep.equals(games)
    expect(
      filteredGames(games, { ...ALL_GAMES, divisionId: 'sea_spring' })
    ).deep.equals([a, b])
    // Home or away.
    expect(
      filteredGames(games, { ...ALL_GAMES, teamId: 'tem_hawks' })
    ).deep.equals([a, b])
    expect(
      filteredGames(games, { ...ALL_GAMES, fieldId: 'fld_tb1' })
    ).deep.equals([a, c])
    expect(
      filteredGames(games, {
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
    expect(weekAnchor(PREVIEW, games, 'sea_spring', 'UTC')).equals('2027-03-07')
    // None says: the first of the division's games, not the chosen team's.
    expect(weekAnchor(undated, games, 'sea_spring', 'UTC')).equals('2027-03-09')
    expect(weekAnchor(undated, games, 'sea_summer', 'UTC')).equals('2027-06-08')
    expect(weekAnchor(undated, games, null, 'UTC')).equals('2027-03-09')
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
    const dated = weekAnchor(PREVIEW, early, 'sea_spring', west)
    expect(dated).equals('2027-02-28')
    const numbers = (teamId: string | null): number[] =>
      calendarWeeks(filteredGames(early, { ...ALL_GAMES, teamId }), {
        firstDay: dated,
        zone: west
      }).map(week => week.number)
    expect(numbers(null)).deep.equals([1, 3])
    expect(numbers('tem_foxes')).deep.equals([3])
    const anchor = weekAnchor(undated, games, 'sea_spring', 'UTC')
    const foxes = calendarWeeks(
      filteredGames(games, { ...ALL_GAMES, teamId: 'tem_foxes' }),
      { firstDay: anchor, ...UTC }
    )
    expect(foxes.map(week => week.number)).deep.equals([2])
  })

  it('finds the Monday on or before a day', () => {
    expect(mondayOnOrBefore('2027-03-01')).equals('2027-03-01')
    expect(mondayOnOrBefore('2027-03-07')).equals('2027-03-01')
    expect(mondayOnOrBefore('2027-03-06')).equals('2027-03-01')
    expect(mondayOnOrBefore('2023-12-31')).equals('2023-12-25')
  })

  it('numbers weeks from the Monday on or before the first day', () => {
    // A division starting on a Sunday: that Sunday is the last day of Week 1.
    const sunday = calendarWeeks([game('2027-03-07T18:00:00.000Z')], {
      firstDay: '2027-03-07',
      ...UTC
    })
    expect(
      sunday.map(week => [week.number, week.days[0], week.days[6]])
    ).deep.equals([[1, '2027-03-01', '2027-03-07']])
    expect(sunday[0].rows[0][6]?.startAt).equals('2027-03-07T18:00:00.000Z')
    // A division starting on a Monday starts Week 1 there.
    const monday = calendarWeeks([game('2027-03-09T18:00:00.000Z')], {
      firstDay: '2027-03-08',
      ...UTC
    })
    expect(monday[0].days[0]).equals('2027-03-08')
    // A game before Week 1's Monday moves Week 1 back to its own Monday.
    const early = calendarWeeks(
      [game('2027-02-24T18:00:00.000Z'), game('2027-03-09T18:00:00.000Z')],
      { firstDay: '2027-03-08', ...UTC }
    )
    expect(early.map(week => [week.number, week.days[0]])).deep.equals([
      [1, '2027-02-22'],
      [3, '2027-03-08']
    ])
    // With no first day the first game's Monday starts Week 1.
    expect(
      calendarWeeks([game('2027-03-10T18:00:00.000Z')], {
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
    const [week] = calendarWeeks([late, tuesday, friday, early], {
      firstDay: '2027-03-08',
      ...UTC
    })
    expect(week.rows.length).equals(2)
    // Wednesday's two games in start order, one per row.
    expect(week.rows[0][2]).equals(early)
    expect(week.rows[1][2]).equals(late)
    // Two teams on different days share the first row.
    expect(week.rows[0][1]).equals(tuesday)
    expect(week.rows[0][4]).equals(friday)
    expect(week.rows[1][1]).equals(undefined)
    expect(week.rows[1][4]).equals(undefined)
    expect(week.rows[0][0]).equals(undefined)
    // Two games at the same start keep their keys' order.
    const same = [
      game('2027-03-09T18:00:00.000Z'),
      game('2027-03-09T18:00:00.000Z')
    ]
    const [tied] = calendarWeeks([same[1], same[0]], {
      firstDay: '2027-03-08',
      ...UTC
    })
    expect(tied.rows.map(row => row[1])).deep.equals(same)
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
      filterChoices(PREVIEW, games, null)
      const [week] = calendarWeeks(games, { firstDay: undefined, ...UTC })
      const edits = { option: 0, rejectedGameKeys: [], addedGames: [] }
      const orders = [
        week.rows.map(row => row[1]?.key),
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
    const weeks = calendarWeeks(
      [game('2027-03-09T18:00:00.000Z'), game('2027-03-30T18:00:00.000Z')],
      { firstDay: '2027-03-08', ...UTC }
    )
    expect(weeks.map(week => week.number)).deep.equals([1, 4])
    expect(weekTitle(weeks[1])).equals('Week 4 · Mar 29 – Apr 4')
    expect(calendarWeeks([], { firstDay: '2027-03-08', ...UTC })).deep.equals(
      []
    )
  })

  it('reads each game’s day in the viewer’s zone', () => {
    const zone = 'America/Los_Angeles'
    // 11:30 PM Saturday in New York is 8:30 PM Saturday in Los Angeles.
    const newYork = game('2027-03-14T03:30:00.000Z')
    // 1:30 AM Sunday UTC is 6:30 PM Saturday in Los Angeles.
    const utc = game('2027-03-14T01:30:00.000Z')
    const [week] = calendarWeeks([newYork, utc], {
      firstDay: '2027-03-08',
      zone
    })
    expect(week.rows.map(row => row[5])).deep.equals([utc, newYork])
    expect(week.rows[0][6]).equals(undefined)
  })

  it('names a week by its games in their places, and tells one that draws otherwise', () => {
    const games = [
      game('2027-03-09T18:00:00.000Z', { key: 'one' }),
      game('2027-03-09T20:00:00.000Z', { key: 'two' }),
      game('2027-03-10T18:00:00.000Z', { key: 'three' })
    ]
    const words = (changes: Partial<GameWords> = {}, settled = ''): WeekWords =>
      weekWords(
        calendarWeeks(games, { firstDay: undefined, ...UTC })[0],
        ({ key }) => ({ ...wordsOf(key), ...(key === 'two' ? changes : {}) }),
        ({ key }) => (key === 'two' ? settled : '')
      )
    const wordsOf = (key: string): GameWords => ({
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
      const [week] = calendarWeeks([game('2027-03-14T01:30:00.000Z')], {
        firstDay: '2027-03-08',
        zone: 'America/Los_Angeles'
      })
      expect(week.rows[0][5]).not.equals(undefined)
    })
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
