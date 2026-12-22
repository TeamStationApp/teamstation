import { mock } from 'node:test'

import { expect } from 'chai'
import { afterEach, beforeEach, describe, it } from 'mocha'

import { coversGame } from '../../common/fieldAvailability'
import { weeklyWindow } from '../../common/windowPeriods'
import { withQueryReplies } from '../../test/queryReplies'
import { withRolesRead } from '../db/readOnce'
import * as rights from '../groups/rights'
import { fieldFacts, refreshFieldWarnings, warningsOf } from './fieldWarnings'
import * as calendar from './occupancy'
import * as notices from './venueNotices'

it('reads venue and field spans for exact warning checks at their boundaries', async () => {
  const date = '2027-04-10'
  const venue = { date, start: '09:00', end: '10:30' }
  const field = { date, start: '10:30', end: '11:00' }
  const hours = [{ weekday: 6, start: '08:00', end: '17:00' }]
  await withQueryReplies(
    [
      [
        'from "venue_fields"',
        [
          {
            field_id: 'fld_one',
            field_name: 'Field 1',
            name: 'Demo Park',
            sizes: ['50/70'],
            timezone: 'UTC',
            size_switch_minutes: 30,
            default_windows: weeklyWindow(hours),
            default_hours: hours,
            default_blackouts: [],
            default_timed_blackouts: [venue],
            timed_blackouts: [field]
          }
        ]
      ]
    ],
    async db => {
      const facts = (await fieldFacts(db, ['fld_one'])).get('fld_one')!
      expect(facts.availability.timedBlackouts).deep.equals([venue, field])
      expect(
        coversGame(facts.availability, date + 'T08:00:00Z', date + 'T09:00:00Z')
      ).equals(true)
      expect(
        coversGame(facts.availability, date + 'T09:00:00Z', date + 'T10:00:00Z')
      ).equals(false)
      expect(
        coversGame(facts.availability, date + 'T11:00:00Z', date + 'T12:00:00Z')
      ).equals(true)
    }
  )
})

it('applies only the game’s league to field warnings while shared field facts stay open', async () => {
  const hours = [{ weekday: 2, start: '16:00', end: '18:00' }]
  const first = {
    id: 'game-a',
    field_id: 'field',
    field_size: '50/70',
    status: 'scheduled' as const,
    start_at: new Date('2027-03-02T16:30:00Z'),
    end_at: new Date('2027-03-02T17:30:00Z'),
    home_team_id: 'home',
    away_team_id: 'away',
    division_id: null,
    timezone: 'UTC'
  }
  const second = { ...first, id: 'game-b' }
  const clock = { now: () => new Date('2027-01-01T00:00:00Z') }
  const events = mock.method(calendar, 'teamEventHolds', async () => ({
    fieldHolds: [],
    teamHolds: [],
    practiceDays: []
  }))
  const bookings = mock.method(calendar, 'occupancy', async () => [])
  try {
    await withQueryReplies(
      query => {
        if (query.sql.includes('from "venue_fields"'))
          return [
            {
              id: 'venue',
              field_id: 'field',
              field_name: 'Diamond',
              name: 'Park',
              sizes: ['50/70'],
              timezone: 'UTC',
              size_switch_minutes: 0,
              default_windows: weeklyWindow(hours),
              default_hours: hours,
              default_blackouts: []
            }
          ]
        if (query.sql.includes('from "venue_claims"')) return []
        if (query.sql.includes('left join "divisions"')) {
          expect(query.sql).includes('"divisions"."id" = "games"."division_id"')
          return [
            { id: 'game-a', division_league: 'a', home_league: null },
            { id: 'game-b', division_league: 'b', home_league: null }
          ]
        }
        if (query.sql.includes('from "league_field_windows"')) {
          // One read, by each game's league and field.
          expect(query.sql).includes(
            '("league_id", "field_id") in (($1, $2), ($3, $4))'
          )
          expect(query.parameters).deep.equals(['a', 'field', 'b', 'field'])
          return [
            {
              league_id: 'a',
              field_id: 'field',
              windows: null,
              blackouts: ['2027-03-02'],
              timed_blackouts: []
            }
          ]
        }
        return []
      },
      async db => {
        await withRolesRead(db, async () => {
          expect((await warningsOf(db, [], clock)).size).equals(0)
          const before = (await fieldFacts(db, ['field'])).get('field')!
          const warnings = await warningsOf(db, [first, second], clock)
          expect(warnings.get(first.id)?.map(item => item.kind)).deep.equals([
            'outsideAvailability'
          ])
          expect(warnings.get(second.id)).deep.equals([])
          const after = (await fieldFacts(db, ['field'])).get('field')!
          expect(after).equals(before)
          expect(after.availability.blackouts).deep.equals([])
        })
      }
    )
    await withQueryReplies(
      query =>
        query.sql.includes('from "venue_fields"')
          ? [
              {
                field_id: 'field',
                field_name: 'Practice area',
                name: 'Park',
                sizes: [],
                timezone: 'UTC',
                size_switch_minutes: 0,
                default_windows: weeklyWindow(hours),
                default_hours: hours,
                default_blackouts: []
              }
            ]
          : [],
      async db => {
        expect(
          (await warningsOf(db, [first], clock)).get(first.id)
        ).deep.equals([])
      }
    )
  } finally {
    events.mock.restore()
    bookings.mock.restore()
  }
})

it('announces a new practice overlap once to staff of both teams and forgets it when the practice is cleared', async () => {
  const start = new Date('2027-04-10T16:00:00Z')
  const end = new Date('2027-04-10T17:00:00Z')
  const clock = { now: () => new Date('2027-01-01') }
  const game = {
    id: 'game',
    field_id: 'field',
    field_size: '50/70',
    status: 'scheduled',
    start_at: start,
    end_at: end,
    home_team_id: 'home',
    away_team_id: 'away',
    division_id: null,
    timezone: 'UTC'
  }
  const holds = (
    key: string,
    from: number,
    until: number
  ): calendar.EventHolds['fieldHolds'][number] => ({
    key,
    fieldId: 'field',
    start: from,
    end: until,
    practice: true
  })
  const boundary = [
    holds('before', +start - 3600000, +start),
    holds('after', +end, +end + 3600000)
  ]
  let live = [...boundary, holds('practice', +start + 1800000, +end)]
  const known = {
    game_id: 'game',
    kind: 'practiceConflict',
    other_ref: 'practice'
  }
  let stored = false
  let staleRead = false
  const writes: string[] = []
  const cal = mock.method(calendar, 'teamEventHolds', async () => ({
    teamHolds: [],
    practiceDays: [],
    fieldHolds: live
  }))
  const occupancy = mock.method(calendar, 'occupancy', async () => [])
  const staff = mock.method(
    rights,
    'schedulingRecipientsEach',
    async (_db: unknown, lists: unknown[][]) =>
      lists.map(() => ['home-admin', 'away-admin'])
  )
  const notice = mock.method(notices, 'recordNotices', async () => undefined)
  try {
    await withQueryReplies(
      query => {
        if (query.sql.startsWith('insert into "game_field_warnings"')) {
          expect(query.parameters).deep.equals([
            'game',
            'practiceConflict',
            'practice',
            false
          ])
          if (stored) return []
          stored = true
          writes.push('insert')
          return [known]
        }
        if (query.sql.startsWith('delete from "game_field_warnings"')) {
          expect(query.parameters).deep.equals([
            'game',
            'practiceConflict',
            'practice'
          ])
          stored = false
          writes.push('delete')
          return []
        }
        if (query.sql.startsWith('select * from "game_field_warnings"'))
          return stored && !staleRead ? [known] : []
        if (query.sql.includes('from "venue_fields"'))
          return [
            {
              field_id: 'field',
              field_name: 'Diamond',
              name: 'Park',
              sizes: ['50/70'],
              timezone: 'UTC',
              size_switch_minutes: 0,
              default_windows: weeklyWindow([
                { weekday: 6, start: '08:00', end: '19:00' }
              ]),
              default_hours: [],
              default_blackouts: []
            }
          ]
        if (query.sql.includes('left join "divisions"')) return []
        if (query.sql.includes('from "games"')) return [game]
        return []
      },
      async db => {
        await refreshFieldWarnings(db, ['field'], clock, [], 'ignore')
        expect(writes).deep.equals([])
        expect(notice.mock.callCount()).equals(0)
        await refreshFieldWarnings(db, ['field'], clock)
        await refreshFieldWarnings(db, ['field'], clock)
        expect(writes).deep.equals(['insert'])
        expect(staff.mock.calls[0]?.arguments[1]).deep.equals([
          [
            { kind: 'team', id: 'home' },
            { kind: 'team', id: 'away' }
          ]
        ])
        expect(notice.mock.callCount()).equals(1)
        const first = notice.mock.calls[0]?.arguments[1]?.[0]
        expect(first).deep.includes({
          type: 'fieldWarning',
          recipients: ['home-admin', 'away-admin'],
          metadata: { gameId: 'game', kind: 'practiceConflict' }
        })
        expect(first?.description).includes(
          'A practice is booked on Diamond from 4:30 PM to 5:00 PM'
        )
        staleRead = true
        await refreshFieldWarnings(db, ['field'], clock)
        expect(notice.mock.callCount()).equals(1)
        staleRead = false
        live = boundary
        await refreshFieldWarnings(db, ['field'], clock, [], 'ignore')
        expect(writes).deep.equals(['insert', 'delete'])
        live = [holds('practice', +start + 1800000, +end)]
        await refreshFieldWarnings(db, ['field'], clock, [], 'record')
        await refreshFieldWarnings(db, ['field'], clock)
        expect(writes).deep.equals(['insert', 'delete', 'insert'])
        expect(notice.mock.callCount()).equals(1)
      }
    )
  } finally {
    notice.mock.restore()
    staff.mock.restore()
    cal.mock.restore()
    occupancy.mock.restore()
  }
})

it('titles a warning with TBD for an open side, and with Home or Away for a team it cannot read', async () => {
  const start = new Date('2027-04-10T16:00:00Z')
  const end = new Date('2027-04-10T17:00:00Z')
  const cal = mock.method(calendar, 'teamEventHolds', async () => ({
    teamHolds: [],
    practiceDays: [],
    fieldHolds: []
  }))
  const occupancy = mock.method(calendar, 'occupancy', async () => [])
  const staff = mock.method(
    rights,
    'schedulingRecipientsEach',
    async (_db: unknown, lists: unknown[][]) => lists.map(() => ['admin'])
  )
  const notice = mock.method(notices, 'recordNotices', async () => undefined)
  /** The title of the one warning of a game on a field that is gone. */
  const title = async (
    home: string | null,
    away: string | null
  ): Promise<string | undefined> => {
    notice.mock.resetCalls()
    await withQueryReplies(
      query => {
        if (query.sql.startsWith('insert into "game_field_warnings"'))
          return [{ game_id: 'game', kind: 'fieldDeleted', other_ref: '' }]
        if (query.sql.includes('from "venue_fields"'))
          return [
            {
              id: 'park',
              field_id: 'field',
              field_name: 'Diamond',
              name: 'Park',
              sizes: ['50/70'],
              timezone: 'UTC',
              size_switch_minutes: 0,
              default_windows: [],
              default_hours: [],
              default_blackouts: [],
              deleted_at: start
            }
          ]
        if (query.sql.includes('left join "divisions"')) return []
        if (query.sql.includes('from "games"'))
          return [
            {
              id: 'game',
              field_id: 'field',
              field_size: '50/70',
              status: 'scheduled',
              start_at: start,
              end_at: end,
              home_team_id: home,
              away_team_id: away,
              division_id: null,
              timezone: 'UTC'
            }
          ]
        if (query.sql.includes('from "teams"'))
          return [
            {
              id: 'hawks',
              name: 'Demo Hawks',
              kind: 'full',
              custodian_type: null,
              custodian_id: null,
              merged_into: null
            }
          ]
        return []
      },
      async db => {
        await refreshFieldWarnings(db, ['field'], {
          now: () => new Date('2027-01-01')
        })
      }
    )
    expect(notice.mock.callCount()).equals(1)
    return notice.mock.calls[0]?.arguments[1]?.[0]?.title
  }
  try {
    expect(await title('hawks', null)).equals(
      'Field warning: TBD at Demo Hawks'
    )
    expect(await title(null, 'hawks')).equals(
      'Field warning: Demo Hawks at TBD'
    )
    expect(await title('gone', 'hawks')).equals(
      'Field warning: Demo Hawks at Home'
    )
    expect(await title('hawks', 'gone')).equals(
      'Field warning: Away at Demo Hawks'
    )
  } finally {
    notice.mock.restore()
    staff.mock.restore()
    cal.mock.restore()
    occupancy.mock.restore()
  }
})

it('names a warning’s field with its venue, or by the venue alone for its venue’s only Main field', async () => {
  const start = new Date('2027-04-10T16:00:00Z')
  const end = new Date('2027-04-10T17:00:00Z')
  const clock = { now: () => new Date('2027-01-01T00:00:00Z') }
  const game = {
    id: 'game',
    field_id: 'field',
    field_size: '60/90',
    status: 'scheduled' as const,
    start_at: start,
    end_at: end,
    home_team_id: 'home',
    away_team_id: 'away',
    division_id: null,
    timezone: 'UTC'
  }
  const events = mock.method(calendar, 'teamEventHolds', async () => ({
    teamHolds: [],
    practiceDays: [],
    fieldHolds: [
      {
        key: 'practice',
        fieldId: 'field',
        start: +start,
        end: +end,
        practice: true
      }
    ]
  }))
  const other: calendar.Booking = {
    key: 'other',
    pending: false,
    fieldId: 'field',
    size: '60/90',
    homeTeamId: 'visitors',
    awayTeamId: 'guests',
    divisionId: null,
    start: +start,
    end: +end
  }
  const bookings = mock.method(calendar, 'occupancy', async () => [other])
  try {
    for (const byVenue of [true, false]) {
      await withQueryReplies(
        query => {
          if (query.sql.includes('from "venue_fields"')) {
            // The venue alone names an only, live field still named Main field.
            expect(query.sql).includes(
              `"venue_fields"."deleted_at" is null and "venue_fields"."name" = 'Main field' and not exists`
            )
            return [
              {
                field_id: 'field',
                field_name: byVenue ? 'Main field' : 'Diamond',
                name: 'Park',
                sizes: ['50/70'],
                timezone: 'UTC',
                size_switch_minutes: 0,
                default_windows: weeklyWindow([
                  { weekday: 6, start: '08:00', end: '12:00' }
                ]),
                default_hours: [],
                default_blackouts: [],
                ...(byVenue ? { by_venue: true } : {})
              }
            ]
          }
          return []
        },
        async db => {
          const facts = (await fieldFacts(db, ['field'])).get('field')!
          expect(facts.byVenue).equals(byVenue)
          const where = byVenue ? 'Park' : 'Diamond at Park'
          expect(
            (await warningsOf(db, [game], clock))
              .get('game')!
              .map(warning => warning.message)
          ).deep.equals([
            `${where} can no longer be set up as 60/90. Choose another field or size for this game.`,
            `${where} is not open for all of this game.`,
            `A practice is booked on ${byVenue ? 'Park' : 'Diamond'} from 4:00 PM to 5:00 PM`,
            `Another game is booked on ${where} at the same time.`
          ])
        }
      )
    }
  } finally {
    events.mock.restore()
    bookings.mock.restore()
  }
})

it('warns a game over a practice slot two teams share once for each practice, as for any two practices', async () => {
  const start = new Date('2027-04-10T16:00:00Z')
  const end = new Date('2027-04-10T17:30:00Z')
  const clock = { now: () => new Date('2027-01-01T00:00:00Z') }
  const game = {
    id: 'game',
    field_id: 'field',
    field_size: '50/70',
    status: 'scheduled' as const,
    start_at: start,
    end_at: end,
    home_team_id: 'home',
    away_team_id: 'away',
    division_id: null,
    timezone: 'UTC'
  }
  const shared = (
    key: string,
    teamId: string
  ): calendar.EventHolds['fieldHolds'][number] => ({
    key,
    fieldId: 'field',
    start: +start,
    end: +end,
    practice: true,
    divisionId: 'spring',
    teamId
  })
  const events = mock.method(calendar, 'teamEventHolds', async () => ({
    teamHolds: [],
    practiceDays: [],
    fieldHolds: [shared('hawks', 'one'), shared('owls', 'two')]
  }))
  const bookings = mock.method(calendar, 'occupancy', async () => [])
  try {
    await withQueryReplies(
      query =>
        query.sql.includes('from "venue_fields"')
          ? [
              {
                field_id: 'field',
                field_name: 'Diamond',
                name: 'Park',
                sizes: ['50/70'],
                timezone: 'UTC',
                size_switch_minutes: 0,
                default_windows: weeklyWindow([
                  { weekday: 6, start: '08:00', end: '19:00' }
                ]),
                default_hours: [],
                default_blackouts: []
              }
            ]
          : [],
      async db => {
        const warnings = (await warningsOf(db, [game], clock)).get('game')!
        expect(
          warnings.map(warning => [warning.kind, warning.otherRef])
        ).deep.equals([
          ['practiceConflict', 'hawks'],
          ['practiceConflict', 'owls']
        ])
      }
    )
  } finally {
    events.mock.restore()
    bookings.mock.restore()
  }
})

it('tells a new warning to a game’s named teams, and to its division when both are TBD', async () => {
  const start = new Date('2027-04-10T16:00:00Z')
  const cal = mock.method(calendar, 'teamEventHolds', async () => ({
    teamHolds: [],
    practiceDays: [],
    fieldHolds: []
  }))
  const occupancy = mock.method(calendar, 'occupancy', async () => [])
  const asked = mock.method(
    rights,
    'schedulingRecipientsEach',
    async (_db: unknown, lists: unknown[][]) => lists.map(() => ['admin'])
  )
  const notice = mock.method(notices, 'recordNotices', async () => undefined)
  const sides = [
    ['one', 'hawks', null],
    ['none', null, null],
    ['stray', null, null]
  ] as const
  try {
    await withQueryReplies(
      query => {
        if (query.sql.startsWith('insert into "game_field_warnings"'))
          return sides.map(([id]) => ({
            game_id: id,
            kind: 'fieldDeleted',
            other_ref: ''
          }))
        if (query.sql.includes('from "venue_fields"'))
          return [
            {
              id: 'park',
              field_id: 'field',
              field_name: 'Diamond',
              name: 'Park',
              sizes: ['50/70'],
              timezone: 'UTC',
              size_switch_minutes: 0,
              default_windows: [],
              default_hours: [],
              default_blackouts: [],
              deleted_at: start
            }
          ]
        if (query.sql.includes('left join "divisions"')) return []
        if (query.sql.includes('from "games"')) {
          expect(query.sql).includes('"division_id"')
          return sides.map(([id, home, away]) => ({
            id,
            field_id: 'field',
            field_size: '50/70',
            status: 'scheduled',
            start_at: start,
            end_at: new Date(+start + 3600000),
            home_team_id: home,
            away_team_id: away,
            division_id: id === 'stray' ? null : 'cup',
            timezone: 'UTC'
          }))
        }
        return []
      },
      async db => {
        await refreshFieldWarnings(db, ['field'], {
          now: () => new Date('2027-01-01')
        })
      }
    )
    expect(asked.mock.callCount()).equals(1)
    expect(asked.mock.calls[0].arguments[1]).deep.equals([
      [{ kind: 'team', id: 'hawks' }],
      [{ kind: 'division', id: 'cup' }],
      []
    ])
  } finally {
    notice.mock.restore()
    asked.mock.restore()
    cal.mock.restore()
    occupancy.mock.restore()
  }
})

describe('owners’ bookings first on their venue’s fields', () => {
  const clock = { now: () => new Date('2027-01-01T00:00:00Z') }
  const start = new Date('2027-04-10T16:00:00Z')
  const end = new Date('2027-04-10T17:00:00Z')
  /** Saturday 8:00 AM to 7:00 PM, the field's own times. */
  const fieldHours = [{ weekday: 6, start: '08:00', end: '19:00' }]
  const fieldRow = (changes: Record<string, unknown> = {}): unknown => ({
    id: 'venue',
    field_id: 'field',
    field_name: 'Diamond',
    name: 'Park',
    sizes: ['50/70', '60/90'],
    timezone: 'UTC',
    size_switch_minutes: 30,
    default_windows: weeklyWindow(fieldHours),
    default_hours: fieldHours,
    default_blackouts: [],
    ...changes
  })
  type Game = Parameters<typeof warningsOf>[1][number]
  const gameOf = (id: string, from = start, to = end): Game => ({
    id,
    field_id: 'field',
    field_size: '50/70',
    status: 'scheduled',
    start_at: from,
    end_at: to,
    home_team_id: `${id}-home`,
    away_team_id: `${id}-away`,
    division_id: null,
    timezone: 'UTC'
  })
  const bookingOf = (
    id: string,
    leagueId: string | undefined,
    from = start,
    to = end,
    size = '50/70'
  ): calendar.Booking => ({
    key: id,
    pending: false,
    fieldId: 'field',
    size,
    homeTeamId: `${id}-home`,
    awayTeamId: `${id}-away`,
    divisionId: null,
    ...(leagueId != null && { leagueId }),
    start: +from,
    end: +to
  })
  const practiceOf = (
    key: string,
    leagueId?: string
  ): calendar.EventHolds['fieldHolds'][number] => ({
    key,
    fieldId: 'field',
    start: +start,
    end: +end,
    practice: true,
    ...(leagueId != null && { leagueId })
  })
  let order = 0
  /** An approved claim, or with `pending` one filed `days` days ago. */
  const claim = (
    league: string,
    kind: 'claim' | 'coOwner' = 'claim',
    pending?: { days: number }
  ): unknown => {
    const requested = new Date(
      +clock.now() - (pending?.days ?? 60) * 86400000 + order++ * 1000
    )
    return {
      id: `vcl_${league}`,
      venue_id: 'venue',
      league_id: league,
      kind,
      requested_by: 'usr',
      status: pending == null ? 'approved' : 'pending',
      requested_at: requested,
      approves_at: new Date(+requested + 7 * 86400000),
      decided_by: null,
      decided_at: null
    }
  }

  interface World {
    claims?: unknown[]
    /** Each judged game's league, by game. */
    leagues?: Record<string, string | null>
    /** A game whose league comes from its two teams of one league. */
    byTeams?: Record<string, string>
    rows?: unknown[]
    bookings?: calendar.Booking[]
    practices?: Array<calendar.EventHolds['fieldHolds'][number]>
    told?: Array<Record<string, unknown>>
    field?: unknown
    games?: Game[]
  }
  interface Seen {
    /** Every statement run, in order. */
    queries: string[]
    pairs: unknown[][]
    inserted: unknown[][]
    deleted: unknown[][]
    teamsReads: number
  }
  /** Runs `work` on a database holding `world`. */
  async function inWorld(
    world: World,
    work: (db: Parameters<typeof warningsOf>[0], seen: Seen) => Promise<void>
  ): Promise<Seen> {
    const seen: Seen = {
      queries: [],
      pairs: [],
      inserted: [],
      deleted: [],
      teamsReads: 0
    }
    let told = [...(world.told ?? [])]
    const events = mock.method(calendar, 'teamEventHolds', async () => ({
      teamHolds: [],
      practiceDays: [],
      fieldHolds: world.practices ?? []
    }))
    const bookings = mock.method(
      calendar,
      'occupancy',
      async () => world.bookings ?? []
    )
    try {
      await withQueryReplies(
        query => {
          const sql = query.sql
          seen.queries.push(sql)
          if (sql.includes('from "venue_fields"'))
            return [world.field ?? fieldRow()]
          if (sql.includes('from "venue_claims"')) return world.claims ?? []
          if (sql.includes('left join "divisions"'))
            return (query.parameters as string[]).map(id => ({
              id,
              division_league: world.leagues?.[id] ?? null,
              home_league: world.byTeams?.[id] ?? null,
              away_league: world.byTeams?.[id] ?? null
            }))
          if (sql.includes('from "league_field_windows"')) {
            seen.pairs.push([...query.parameters])
            return world.rows ?? []
          }
          if (sql.includes('from "leagues"'))
            return (query.parameters as string[]).map(id => ({
              id,
              name: `Demo League ${id.slice(4).toUpperCase()}`
            }))
          if (sql.startsWith('select * from "game_field_warnings"'))
            return sql.includes('"kind" = $')
              ? told.filter(row => row.kind === 'bookedOver')
              : told
          if (sql.startsWith('delete from "game_field_warnings"')) {
            const params = [...query.parameters]
            seen.deleted.push(params)
            told = told.filter(
              row =>
                !params.some(
                  (_, i) =>
                    i % 3 === 0 &&
                    params[i] === row.game_id &&
                    params[i + 1] === row.kind &&
                    params[i + 2] === row.other_ref
                )
            )
            return []
          }
          if (sql.startsWith('insert into "game_field_warnings"')) {
            const params = [...query.parameters]
            const rows: Array<Record<string, unknown>> = []
            for (let i = 0; i < params.length; i += 4)
              rows.push({
                game_id: params[i],
                kind: params[i + 1],
                other_ref: params[i + 2],
                other_later: params[i + 3]
              })
            seen.inserted.push(params)
            told.push(...rows)
            return rows
          }
          if (sql.includes('from "teams"')) {
            seen.teamsReads++
            return []
          }
          if (sql.includes('from "games"')) return world.games ?? []
          return []
        },
        async db => {
          await work(db, seen)
        }
      )
    } finally {
      events.mock.restore()
      bookings.mock.restore()
    }
    return seen
  }
  const kindsOf = async (
    world: World,
    game = gameOf('mine')
  ): Promise<Array<[string, string]>> => {
    let found: Array<[string, string]> = []
    await inWorld(world, async db => {
      found = (await warningsOf(db, [game], clock))
        .get(game.id)!
        .map(warning => [warning.kind, warning.otherRef])
    })
    return found
  }
  const messagesOf = async (
    world: World,
    game = gameOf('mine')
  ): Promise<string[]> => {
    let found: string[] = []
    await inWorld(world, async db => {
      found = (await warningsOf(db, [game], clock))
        .get(game.id)!
        .map(warning => warning.message)
    })
    return found
  }
  const owned = [claim('lea_own'), claim('lea_co', 'coOwner')]

  it('books a game of a league that does not own the venue over any other league’s game, and carries no conflict for it', async () => {
    const world = {
      claims: owned,
      leagues: { mine: 'lea_x' },
      bookings: [
        bookingOf('owners', 'lea_own'),
        bookingOf('co', 'lea_co'),
        bookingOf('others', 'lea_y')
      ]
    }
    expect(await kindsOf(world)).deep.equals([
      ['bookedOver', 'owners'],
      ['bookedOver', 'co'],
      ['bookedOver', 'others']
    ])
    expect(await messagesOf(world)).deep.equals([
      'Booked over Demo League OWN’s game: no free time was left.',
      'Booked over Demo League CO’s game: no free time was left.',
      'Booked over Demo League Y’s game: no free time was left.'
    ])
  })

  it('gives its own league’s game, one of no league, and a game of no league a conflict, and a game only too close to switch sizes the size conflict', async () => {
    expect(
      await kindsOf({
        claims: owned,
        leagues: { mine: 'lea_x' },
        bookings: [bookingOf('ours', 'lea_x'), bookingOf('loose', undefined)]
      })
    ).deep.equals([
      ['conflict', 'ours'],
      ['conflict', 'loose']
    ])
    // A game of no league holds the field for everyone.
    expect(
      await kindsOf({
        claims: owned,
        leagues: { mine: null },
        bookings: [bookingOf('owners', 'lea_own')]
      })
    ).deep.equals([['conflict', 'owners']])
    // Twenty minutes after, in another size: inside the switch time alone.
    const later = bookingOf(
      'owners',
      'lea_own',
      new Date(+end + 1200000),
      new Date(+end + 4800000),
      '60/90'
    )
    expect(
      await messagesOf({
        claims: owned,
        leagues: { mine: 'lea_x' },
        bookings: [later]
      })
    ).deep.equals([
      'Another game on Diamond at Park is too close to this one to change the field’s size.'
    ])
  })

  it('gives an owner’s game nothing for a game or practice of a league that does not own the venue, and a conflict for a co-owner’s', async () => {
    expect(
      await kindsOf({
        claims: owned,
        leagues: { mine: 'lea_own' },
        bookings: [
          bookingOf('visitors', 'lea_x'),
          bookingOf('co', 'lea_co'),
          bookingOf(
            'close',
            'lea_x',
            new Date(+end + 1200000),
            new Date(+end + 4800000),
            '60/90'
          )
        ],
        practices: [
          practiceOf('visitors-practice', 'lea_x'),
          practiceOf('co-practice', 'lea_co'),
          practiceOf('own-practice', 'lea_own')
        ]
      })
    ).deep.equals([
      ['practiceConflict', 'co-practice'],
      ['practiceConflict', 'own-practice'],
      ['conflict', 'co']
    ])
    // A league that does not own the venue meets any league's practice.
    expect(
      await kindsOf({
        claims: owned,
        leagues: { mine: 'lea_x' },
        practices: [
          practiceOf('owners-practice', 'lea_own'),
          practiceOf('loose-practice')
        ]
      })
    ).deep.equals([
      ['practiceConflict', 'owners-practice'],
      ['practiceConflict', 'loose-practice']
    ])
    // Another league's practice is named, as a game booked over is; one of
    // no league holds the field.
    expect(
      await messagesOf({
        claims: owned,
        leagues: { mine: 'lea_x' },
        practices: [
          practiceOf('owners-practice', 'lea_own'),
          practiceOf('loose-practice')
        ]
      })
    ).deep.equals([
      'Demo League OWN’s practice is booked on Diamond from 4:00 PM to 5:00 PM.',
      'A practice is booked on Diamond from 4:00 PM to 5:00 PM'
    ])
  })

  it('reads the leagues’ names and the stored overlaps only for a game a warning words by them', async () => {
    const read = async (world: World): Promise<string[]> =>
      (
        await inWorld(world, async db => {
          await warningsOf(db, [gameOf('mine')], clock)
        })
      ).queries
    const names = (queries: string[]): number =>
      queries.filter(sql => sql.includes('from "leagues"')).length
    const stored = (queries: string[]): number =>
      queries.filter(sql => sql.includes('from "game_field_warnings"')).length
    // Nothing to name: an owner's game, and a game on a venue no league
    // owns that meets its own league's practice.
    for (const world of [
      { claims: owned, leagues: { mine: 'lea_own' } },
      {
        leagues: { mine: 'lea_x' },
        practices: [practiceOf('ours', 'lea_x')]
      }
    ]) {
      const queries = await read(world)
      expect(names(queries)).equals(0)
      expect(stored(queries)).equals(0)
    }
    // Another league's practice: its name, and no stored overlap.
    const practice = await read({
      claims: owned,
      leagues: { mine: 'lea_x' },
      practices: [practiceOf('owners-practice', 'lea_own')]
    })
    expect(names(practice)).equals(1)
    expect(stored(practice)).equals(0)
    // Two games booked over: one read of each.
    const over = await read({
      claims: owned,
      leagues: { mine: 'lea_x' },
      bookings: [bookingOf('owners', 'lea_own'), bookingOf('others', 'lea_y')]
    })
    expect(names(over)).equals(1)
    expect(stored(over)).equals(1)
  })

  it('makes no owner of a first claim inside its seven days', async () => {
    // Its league's game is booked over another's, as any league's on a
    // venue no league owns; an owner's would carry nothing.
    expect(
      await kindsOf({
        claims: [claim('lea_own', 'claim', { days: 2 })],
        leagues: { mine: 'lea_own' },
        bookings: [bookingOf('visitors', 'lea_x')]
      })
    ).deep.equals([['bookedOver', 'visitors']])
    expect(
      await kindsOf({
        claims: [claim('lea_own', 'claim', { days: 8 })],
        leagues: { mine: 'lea_own' },
        bookings: [bookingOf('visitors', 'lea_x')]
      })
    ).deep.equals([])
  })

  it('judges a game of a league that does not own the venue on its own times, and says when it is outside the owners’', async () => {
    // Its own times: Saturday 3:00 to 5:00 PM, outside the field's after 7.
    const own = (
      hours: Array<{ weekday: number; start: string; end: string }>
    ): unknown[] => [
      {
        league_id: 'lea_x',
        field_id: 'field',
        windows: [{ from: '2027-01-01', hours }],
        blackouts: [],
        timed_blackouts: []
      }
    ]
    const late = gameOf(
      'mine',
      new Date('2027-04-10T19:00:00Z'),
      new Date('2027-04-10T20:00:00Z')
    )
    const evening = own([{ weekday: 6, start: '18:00', end: '21:00' }])
    const world = (field?: unknown): World => ({
      claims: [claim('lea_own'), claim('lea_co', 'coOwner')],
      leagues: { mine: 'lea_x' },
      rows: evening,
      ...(field != null && { field })
    })
    expect(await messagesOf(world(), late)).deep.equals([
      'Outside Demo League OWN’s times for Diamond at Park.'
    ])
    // The venue alone names its only Main field.
    expect(
      await messagesOf(
        world(fieldRow({ field_name: 'Main field', by_venue: true })),
        late
      )
    ).deep.equals(['Outside Demo League OWN’s times for Park.'])
    // Outside its own times, the owners' are not said.
    expect(
      await kindsOf(
        {
          ...world(),
          rows: own(
            fieldHours.map(h => ({ ...h, start: '08:00', end: '12:00' }))
          )
        },
        late
      )
    ).deep.equals([['outsideAvailability', '']])
    // Inside both, neither.
    expect(await kindsOf(world())).deep.equals([['outsideAvailability', '']])
    expect(await kindsOf({ ...world(), rows: own(fieldHours) })).deep.equals([])
    // An owner's game outside the field's times is outside availability.
    expect(
      await kindsOf({ ...world(), leagues: { mine: 'lea_co' } }, late)
    ).deep.equals([['outsideAvailability', '']])
  })

  it('judges a game of no division between two teams of its league on that league’s times, read by its league and field, moved away or not', async () => {
    const late = gameOf(
      'mine',
      new Date('2027-04-10T19:00:00Z'),
      new Date('2027-04-10T20:00:00Z')
    )
    const seen = await inWorld(
      {
        claims: owned,
        byTeams: { mine: 'lea_x' },
        rows: [
          {
            league_id: 'lea_x',
            field_id: 'field',
            windows: [
              {
                from: '2027-01-01',
                hours: [{ weekday: 6, start: '18:00', end: '21:00' }]
              }
            ],
            blackouts: [],
            timed_blackouts: []
          }
        ],
        // A pending change moves it away: its booking here is gone.
        bookings: []
      },
      async db => {
        expect(
          (await warningsOf(db, [late], clock))
            .get('mine')!
            .map(warning => warning.kind)
        ).deep.equals(['outsideOwnerTimes'])
      }
    )
    expect(seen.pairs).deep.equals([['lea_x', 'field']])
  })

  describe('refreshing them', () => {
    let staff: ReturnType<typeof mock.method>
    let told: ReturnType<typeof mock.method>
    beforeEach(() => {
      staff = mock.method(
        rights,
        'schedulingRecipientsEach',
        async (_db: unknown, lists: unknown[][]) =>
          lists.map(() => ['usr_staff'])
      )
      told = mock.method(notices, 'recordNotices', async () => undefined)
    })
    afterEach(() => {
      staff.mock.restore()
      told.mock.restore()
    })
    const descriptions = (): string[] =>
      told.mock.calls.flatMap(call =>
        (call.arguments[1] as Array<{ description: string }>).map(
          notice => notice.description
        )
      )
    const pair = {
      claims: owned,
      leagues: { mine: 'lea_x', owners: 'lea_own' },
      games: [gameOf('mine'), gameOf('owners')],
      bookings: [bookingOf('mine', 'lea_x'), bookingOf('owners', 'lea_own')]
    }

    it('words a new booked-over warning by which game the refresh placed, and a stored one by its row', async () => {
      // Its own game placed over the owners'.
      const placedOver = await inWorld(pair, async db => {
        await refreshFieldWarnings(db, ['field'], clock, ['mine'])
      })
      expect(placedOver.inserted).deep.equals([
        ['mine', 'bookedOver', 'owners', false]
      ])
      expect(descriptions()[0]).includes(
        'Booked over Demo League OWN’s game: no free time was left.'
      )
      // The owners' game placed over it.
      const bookedOn = await inWorld(pair, async db => {
        await refreshFieldWarnings(db, ['field'], clock, ['owners'])
      })
      expect(bookedOn.inserted).deep.equals([
        ['mine', 'bookedOver', 'owners', true]
      ])
      expect(descriptions()[1]).includes(
        'Demo League OWN booked a game over this one.'
      )
      // Stored, its row words it, whatever is named.
      await inWorld(
        {
          ...pair,
          told: [
            {
              game_id: 'mine',
              kind: 'bookedOver',
              other_ref: 'owners',
              other_later: true
            }
          ]
        },
        async db => {
          expect(
            (await warningsOf(db, [gameOf('mine')], clock))
              .get('mine')!
              .map(warning => warning.message)
          ).deep.equals(['Demo League OWN booked a game over this one.'])
          await refreshFieldWarnings(db, ['field'], clock, ['mine'])
        }
      )
      expect(told.mock.callCount()).equals(2)
    })

    it('keeps a booked-over warning an owner’s game passes over, silent and with its order, until the two no longer overlap', async () => {
      const kept = {
        game_id: 'owners',
        kind: 'bookedOver',
        other_ref: 'mine',
        other_later: true
      }
      const theirs = {
        game_id: 'mine',
        kind: 'bookedOver',
        other_ref: 'owners',
        other_later: false
      }
      // Its league owns the venue: nothing to say, nothing forgotten.
      const owning = await inWorld(
        { ...pair, told: [kept, theirs] },
        async db => {
          expect(
            (await warningsOf(db, [gameOf('owners')], clock)).get('owners')
          ).deep.equals([])
          await refreshFieldWarnings(db, ['field'], clock)
        }
      )
      expect(owning.deleted).deep.equals([])
      expect(owning.inserted).deep.equals([])
      // The claim ended: it comes back as it was worded, told to nobody.
      const ended = await inWorld(
        { ...pair, claims: [], told: [kept, theirs] },
        async db => {
          expect(
            (await warningsOf(db, [gameOf('owners')], clock))
              .get('owners')!
              .map(warning => warning.message)
          ).deep.equals(['Demo League X booked a game over this one.'])
          await refreshFieldWarnings(db, ['field'], clock)
        }
      )
      expect(ended.inserted).deep.equals([])
      // Moved off it, it is forgotten.
      const from = new Date(+end + 3600000)
      const to = new Date(+end + 2 * 3600000)
      const moved = await inWorld(
        {
          ...pair,
          games: [gameOf('mine'), gameOf('owners', from, to)],
          bookings: [
            bookingOf('mine', 'lea_x'),
            bookingOf('owners', 'lea_own', from, to)
          ],
          told: [kept, theirs]
        },
        async db => {
          await refreshFieldWarnings(db, ['field'], clock)
        }
      )
      expect(moved.deleted).deep.equals([
        ['mine', 'bookedOver', 'owners', 'owners', 'bookedOver', 'mine']
      ])
      expect(told.mock.callCount()).equals(0)
    })

    it('carries a booked-over warning’s order through a conflict while both leagues own the venue', async () => {
      const over = {
        game_id: 'mine',
        kind: 'bookedOver',
        other_ref: 'owners',
        other_later: true
      }
      const co = { ...pair, claims: [...owned, claim('lea_x', 'coOwner')] }
      const both = await inWorld(
        { ...co, games: [gameOf('mine')], told: [over] },
        async db => {
          await refreshFieldWarnings(db, ['field'], clock)
        }
      )
      expect(both.inserted).deep.equals([['mine', 'conflict', 'owners', true]])
      const conflict = { ...over, kind: 'conflict' }
      const after = await inWorld(
        { ...pair, games: [gameOf('mine')], told: [conflict] },
        async db => {
          expect(
            (await warningsOf(db, [gameOf('mine')], clock))
              .get('mine')!
              .map(warning => warning.message)
          ).deep.equals(['Demo League OWN booked a game over this one.'])
          await refreshFieldWarnings(db, ['field'], clock)
        }
      )
      expect(after.inserted).deep.equals([
        ['mine', 'bookedOver', 'owners', true]
      ])
      expect(told.mock.callCount()).equals(0)
    })

    it('replaces a warning told under another kind for the same overlap or the same times, telling nobody, and tells a new one', async () => {
      const row = (kind: string, ref = 'owners'): Record<string, unknown> => ({
        game_id: 'mine',
        kind,
        other_ref: ref,
        other_later: false
      })
      // A conflict stored before owners came first.
      const rekinded = await inWorld(
        { ...pair, told: [row('conflict')] },
        async db => {
          await refreshFieldWarnings(db, ['field'], clock, ['owners'])
        }
      )
      expect(rekinded.deleted).deep.equals([['mine', 'conflict', 'owners']])
      // Which came first is not known: the first words.
      expect(rekinded.inserted).deep.equals([
        ['mine', 'bookedOver', 'owners', false]
      ])
      // A claim makes its league a co-owner: the overlap is a conflict.
      await inWorld(
        {
          ...pair,
          games: [gameOf('mine')],
          claims: [...owned, claim('lea_x', 'coOwner')],
          told: [row('bookedOver')]
        },
        async db => {
          await refreshFieldWarnings(db, ['field'], clock)
        }
      )
      // Its league comes to keep the field's times.
      const late = gameOf(
        'mine',
        new Date('2027-04-10T19:00:00Z'),
        new Date('2027-04-10T20:00:00Z')
      )
      await inWorld(
        {
          claims: owned,
          leagues: { mine: 'lea_co' },
          games: [late],
          told: [row('outsideOwnerTimes', '')]
        },
        async db => {
          await refreshFieldWarnings(db, ['field'], clock)
        }
      )
      expect(told.mock.callCount()).equals(0)
      // A new overlap, and a game newly outside the owners' times, are told.
      await inWorld(
        {
          claims: owned,
          leagues: { mine: 'lea_x' },
          games: [late],
          rows: [
            {
              league_id: 'lea_x',
              field_id: 'field',
              windows: [
                {
                  from: '2027-01-01',
                  hours: [{ weekday: 6, start: '08:00', end: '21:00' }]
                }
              ],
              blackouts: [],
              timed_blackouts: []
            }
          ]
        },
        async db => {
          await refreshFieldWarnings(db, ['field'], clock)
        }
      )
      await inWorld(pair, async db => {
        await refreshFieldWarnings(db, ['field'], clock)
      })
      expect(
        descriptions().map(text => text.split(' ').slice(0, 3).join(' '))
      ).deep.equals(['Outside Demo League', 'Booked over Demo'])
    })

    it('stores only re-kinded rows when clearing, records the publishing league’s own games quietly, and tells every other league’s game', async () => {
      const conflictRow = {
        game_id: 'mine',
        kind: 'conflict',
        other_ref: 'owners',
        other_later: false
      }
      // A bulk clearing keeps an overlap told before under its new kind.
      const cleared = await inWorld(
        {
          ...pair,
          practices: [practiceOf('owners-practice', 'lea_own')],
          told: [conflictRow]
        },
        async db => {
          await refreshFieldWarnings(db, ['field'], clock, [], 'ignore')
        }
      )
      expect(cleared.inserted).deep.equals([
        ['mine', 'bookedOver', 'owners', false]
      ])
      expect(told.mock.callCount()).equals(0)
      // An owner publishes over another league's game and practice: its own
      // game is recorded, the other league's staff are told.
      const published = await inWorld(
        {
          ...pair,
          practices: [practiceOf('owners-practice', 'lea_own')],
          games: [gameOf('mine'), gameOf('owners'), gameOf('third')],
          leagues: { mine: 'lea_x', owners: 'lea_own', third: 'lea_own' },
          bookings: [
            ...pair.bookings,
            bookingOf('third', 'lea_own'),
            bookingOf('co', 'lea_co')
          ]
        },
        async db => {
          await refreshFieldWarnings(
            db,
            ['field'],
            clock,
            ['owners'],
            'record',
            'lea_own'
          )
        }
      )
      // One insert of every new row, one read of the told games' teams.
      expect(published.inserted).length(1)
      expect(published.teamsReads).equals(1)
      expect(told.mock.callCount()).equals(1)
      const notices = told.mock.calls[0].arguments[1] as Array<{
        metadata: { gameId: string; kind: string }
      }>
      expect(notices.map(notice => notice.metadata)).deep.equals([
        { gameId: 'mine', kind: 'practiceConflict' },
        { gameId: 'mine', kind: 'bookedOver' },
        { gameId: 'mine', kind: 'bookedOver' },
        { gameId: 'mine', kind: 'bookedOver' }
      ])
      // Notified, every new warning is told, once.
      await inWorld(
        {
          ...pair,
          games: [gameOf('mine'), gameOf('owners'), gameOf('co')],
          leagues: { ...pair.leagues, co: 'lea_co' },
          bookings: [...pair.bookings, bookingOf('co', 'lea_co')]
        },
        async db => {
          await refreshFieldWarnings(db, ['field'], clock)
        }
      )
      // Booked over both owners, and the owners' new conflict, each side.
      expect(told.mock.callCount()).equals(2)
      expect(
        (
          told.mock.calls[1].arguments[1] as Array<{
            metadata: { gameId: string; kind: string }
          }>
        ).map(notice => [notice.metadata.gameId, notice.metadata.kind])
      ).deep.equals([
        ['mine', 'bookedOver'],
        ['mine', 'bookedOver'],
        ['owners', 'conflict'],
        ['co', 'conflict']
      ])
    })
  })
})
