import assert from 'node:assert/strict'
import { mock } from 'node:test'

import { expect } from 'chai'
import { afterEach, beforeEach, describe, it } from 'mocha'

import {
  division as divisionFixture,
  field,
  input
} from '../../common/autoScheduler/fixtures.test'
import type { PlannedGame } from '../../common/autoScheduler/types'
import { HttpError } from '../../common/errors'
import { withQueryReplies } from '../../test/queryReplies'
import * as rights from '../groups/rights'
import * as setup from '../scheduler/setup'
import * as staff from '../teams/teamStaff'
import * as facts from '../venues/fieldWarnings'
import * as leagueWindows from '../venues/leagueFieldWindows'
import * as calendar from '../venues/occupancy'
import * as venueNotices from '../venues/venueNotices'
import { ruleContext } from './placementChecks'
import { editPreview, preparePreview } from './previews'
import * as proposals from './propose'
import { publishPreview } from './publish'
import * as rescheduling from './reschedule'
import { type Snapshot, snapshot } from './snapshot'
import * as snapshotModule from './snapshot'

const clock = { now: () => new Date('2027-01-01') }
const venue = field()
const division = divisionFixture()
const [home, away] = division.participants
const game: PlannedGame = {
  key: 'planned',
  divisionId: division.id,
  homeTeamId: home,
  awayTeamId: away,
  exhibition: false,
  size: '50/70',
  fieldId: venue.id,
  startAt: '2027-03-06T16:00:00Z',
  endAt: '2027-03-06T17:30:00Z'
}
const managers = { [home]: 'coach', external: 'coach' }
const outside = {
  key: 'external-game',
  pending: false,
  managerOnly: true,
  fieldId: null,
  size: null,
  homeTeamId: 'external',
  awayTeamId: 'visitor',
  divisionId: 'elsewhere',
  start: Date.parse(game.startAt),
  end: Date.parse(game.endAt)
}
const actor = { userId: 'admin', scopes: [], isAdmin: true }
const snap: Snapshot = {
  engine: input(),
  avoidHeadCoachConflicts: true,
  existing: 'workAround',
  teamIds: null,
  knownGameIds: [],
  replaceGameIds: [],
  reschedules: [],
  teams: [],
  divisions: [{ id: division.id, name: division.name, timezone: 'UTC' }],
  fields: [venue]
}
const sharedFieldRow = {
  field_id: venue.id,
  field_name: venue.name,
  name: venue.venueName,
  sizes: venue.sizes,
  timezone: venue.availability.timezone,
  default_hours: venue.availability.hours,
  default_windows: [{ from: '2027-01-01', hours: venue.availability.hours }],
  default_blackouts: [],
  size_switch_minutes: 30
}
const closureLocks: Array<[string, unknown[]]> = [
  ['pg_advisory_xact_lock', []],
  ['for share', []]
]
const row = {
  id: 'preview',
  league_id: 'league',
  status: 'open',
  input: snap,
  options: [{ games: [game] }],
  edits: { option: 0, rejectedGameKeys: [], addedGames: [] },
  created_at: clock.now()
}
describe('manager-aware preview decisions without a database', () => {
  let eventHolds: calendar.EventHolds
  beforeEach(() => {
    eventHolds = { fieldHolds: [], teamHolds: [], practiceDays: [] }
    mock.method(calendar, 'teamEventHolds', async () => eventHolds)
  })
  afterEach(() => {
    mock.restoreAll()
  })
  it('discovers the required replacement manager and checks a kept game against all live intervals', async () => {
    mock.method(setup, 'scheduleSetup', async () => ({
      divisionIds: [division.id],
      fieldIds: [venue.id],
      divisions: [
        {
          ...division,
          settings: {
            ...division.settings,
            timedBlackouts: [
              { date: '2027-03-20', start: '09:00', end: '11:00' }
            ]
          },
          teams: division.participants.map(id => ({
            id,
            name: id,
            exhibition: false
          }))
        }
      ]
    }))
    // The venue's only field, still its Main field: its venue alone names it.
    mock.method(
      facts,
      'fieldFacts',
      async () =>
        new Map([[venue.id, { ...venue, byVenue: true, switchMs: 0 }]])
    )
    const restriction = {
      fieldId: venue.id,
      windows: [
        {
          from: '2027-03-01',
          until: '2027-03-13',
          hours: [{ weekday: 6, start: '10:00', end: '12:00' }]
        }
      ],
      blackouts: ['2027-03-08'],
      timedBlackouts: []
    }
    const readHours = mock.method(
      leagueWindows,
      'leagueFieldWindowsOf',
      async (_db: unknown, leagueId: string) =>
        leagueId === 'league' ? new Map([[venue.id, restriction]]) : new Map()
    )
    mock.method(staff, 'survivors', async () => new Map([['coach', 'coach']]))
    mock.method(staff, 'rowsOfPeople', async () => ['coach'])
    mock.method(calendar, 'occupancy', async () => [
      {
        ...outside,
        start: outside.start - 3 * 3600000,
        end: outside.end - 3 * 3600000
      }
    ])
    eventHolds = {
      fieldHolds: [
        {
          key: 'field-practice',
          fieldId: venue.id,
          start: outside.end + 3600000,
          end: outside.end + 7200000,
          practice: true
        }
      ],
      teamHolds: [
        {
          key: 'external-practice',
          teamId: 'external',
          start: outside.start,
          end: outside.end
        }
      ],
      practiceDays: [
        {
          teamId: home,
          start: Date.parse('2027-03-05T12:00Z'),
          date: '2027-03-05',
          timezone: 'America/New_York'
        },
        {
          teamId: 'external',
          start: outside.start,
          date: '2027-03-06',
          timezone: 'America/New_York'
        }
      ]
    }
    const teamRows = Object.keys(managers).map(id => ({
      scope_id: id,
      user_id: 'coach'
    }))
    const scheduled = {
      id: 'old',
      division_id: division.id,
      home_team_id: home,
      away_team_id: away,
      status: 'scheduled',
      start_at: new Date(game.startAt),
      end_at: new Date(game.endAt)
    }
    for (const [overlap, leagueId] of [
      [false, 'league'],
      [false, 'other'],
      [true, 'league']
    ] as const) {
      const keep = overlap
        ? game
        : {
            ...game,
            startAt: '2027-03-13T16:00:00Z',
            endAt: '2027-03-13T17:30:00Z'
          }
      await withQueryReplies(
        [
          ['from "venue_claims"', []],
          ['from "teams"', [{ id: home }, { id: away }]],
          ['from "division_team_parents"', []],
          ['from "games"', [scheduled]],
          ['from "group_requests"', []],
          ['from "scope_roles"', teamRows.slice(0, 1)],
          ['from "users"', [{ id: 'coach' }]],
          ['from "scope_roles"', teamRows],
          ['from "teams"', []]
        ],
        async db => {
          const build = snapshot(
            db,
            {
              leagueId,
              existing: 'replace',
              teamIds: [home, away],
              required: [],
              requireReplaced: true,
              keep: [keep],
              reschedules: []
            },
            clock
          )
          if (overlap) {
            await assert.rejects(build, /Manager\/Head Coach/)
          } else {
            const result = await build
            expect(readHours.mock.calls.at(-1)?.arguments.slice(1)).deep.equals(
              [leagueId, [venue.id]]
            )
            expect(result.sharedAvailability?.[venue.id]).deep.equals(
              leagueId === 'league' ? venue.availability : undefined
            )
            const availability = result.engine.fields[0].availability
            expect(availability.windows).deep.equals(
              leagueId === 'league' ? restriction.windows : undefined
            )
            expect(availability.blackouts).deep.equals(
              leagueId === 'league' ? restriction.blackouts : []
            )
            expect(
              ruleContext(result, []).fields.get(venue.id)?.availability
            ).deep.equals(availability)
            expect(result.engine.fields[0].byVenue).equals(true)
            expect(result.fields[0].byVenue).equals(true)
            expect(
              ruleContext(result, []).fields.get(venue.id)?.byVenue
            ).equals(true)
            expect(result.engine.required?.[0].key).equals('replaced:old')
            expect(result.engine.headCoaches).deep.equals(managers)
            const byKey = new Map(
              result.engine.bookings.map(booking => [booking.key, booking])
            )
            expect(byKey.get(outside.key)).deep.includes({
              managerOnly: true,
              teamIds: ['external']
            })
            expect(
              result.engine.bookings.some(
                b =>
                  b.holdsManager === false &&
                  b.teamIds.includes(home) &&
                  b.teamIds.includes(away)
              )
            ).equals(true)
            expect(byKey.get('practice-field:field-practice')).deep.includes({
              fieldId: venue.id,
              teamIds: [],
              start: outside.end + 3600000,
              end: outside.end + 7200000
            })
            expect(byKey.get('team-event:external-practice')).deep.includes({
              teamIds: ['external'],
              fieldId: null,
              start: outside.start,
              end: outside.end
            })
            const days = result.engine.bookings.filter(b =>
              b.key.startsWith('practice-day:')
            )
            expect(days).length(1)
            expect(days[0]).deep.includes({
              teamIds: [home],
              holdsManager: false,
              start: Date.parse('2027-03-05T05:00:00Z'),
              end: Date.parse('2027-03-06T05:00:00Z')
            })
            expect(result.engine.weeklyGames).deep.equals([
              {
                divisionId: keep.divisionId,
                fieldId: keep.fieldId,
                teamIds: [keep.homeTeamId, keep.awayTeamId],
                start: Date.parse(keep.startAt)
              }
            ])
          }
        }
      )
    }
  })
  it('refuses publication before writing when another league newly books the manager', async () => {
    mock.method(rights, 'requireGroupAdmin', async () => undefined)
    mock.method(snapshotModule, 'headCoachesOf', async () => managers)
    mock.method(calendar, 'occupancy', async () => [outside])
    await withQueryReplies(
      [
        ['pg_advisory_xact_lock', []],
        ['from "schedule_previews"', [row]],
        ['pg_advisory_xact_lock', []],
        ...closureLocks,
        ['from "games"', []],
        ['from "group_requests"', []],
        ['from "teams"', []],
        ['from "division_schedule_settings"', []],
        ['from "venue_fields"', [sharedFieldRow]],
        ['from "league_field_windows"', []],
        ['from "venue_claims"', []]
      ],
      async db => {
        await assert.rejects(
          publishPreview(db, actor, row.id, 0, clock),
          (err: unknown) => {
            assert(err instanceof HttpError)
            expect(err.status).equals(409)
            expect(JSON.stringify(err.details)).includes('Manager/Head Coach')
            return true
          }
        )
      }
    )
  })
  it('rechecks new league hours and division or field blackouts when publishing an older preview', async () => {
    mock.method(rights, 'requireGroupAdmin', async () => undefined)
    mock.method(snapshotModule, 'headCoachesOf', async () => ({}))
    mock.method(calendar, 'occupancy', async () => [])
    const spans = [{ date: '2027-03-06', start: '10:00', end: '11:30' }]
    for (const owner of ['division', 'field', 'league']) {
      const legacy = { ...row, input: { ...snap, engine: input() } }
      await withQueryReplies(
        [
          ['pg_advisory_xact_lock', []],
          ['from "schedule_previews"', [legacy]],
          ['pg_advisory_xact_lock', []],
          ...closureLocks,
          ['from "games"', []],
          ['from "group_requests"', []],
          ['from "teams"', []],
          [
            'from "division_schedule_settings"',
            [
              {
                division_id: division.id,
                timed_blackouts: owner === 'division' ? spans : []
              }
            ]
          ],
          [
            'from "venue_fields"',
            [
              {
                ...sharedFieldRow,
                timed_blackouts: owner === 'field' ? spans : []
              }
            ]
          ],
          [
            'from "league_field_windows"',
            owner === 'league'
              ? [
                  {
                    field_id: venue.id,
                    windows: [],
                    blackouts: [],
                    timed_blackouts: []
                  }
                ]
              : [],
            query => {
              expect(query.parameters).deep.equals([row.league_id, venue.id])
            }
          ],
          ['from "venue_claims"', []]
        ],
        async db => {
          await assert.rejects(
            publishPreview(db, actor, row.id, 0, clock),
            (err: unknown) => {
              assert(err instanceof HttpError)
              expect(err.status).equals(409)
              expect(JSON.stringify(err.details)).includes(
                owner === 'division'
                  ? 'A team already plays at this time.'
                  : 'is not open for all of this game'
              )
              return true
            }
          )
        }
      )
    }
  })
  it('checks a newly published field practice or local team practice day before publishing or adding a game', async () => {
    mock.method(rights, 'requireGroupAdmin', async () => undefined)
    mock.method(snapshotModule, 'headCoachesOf', async () => ({}))
    mock.method(calendar, 'occupancy', async () => [])
    for (const kind of ['field', 'team']) {
      eventHolds = {
        fieldHolds:
          kind === 'field'
            ? [
                {
                  key: 'practice',
                  fieldId: venue.id,
                  start: Date.parse(game.startAt),
                  end: Date.parse(game.endAt),
                  practice: true
                }
              ]
            : [],
        teamHolds: [],
        practiceDays:
          kind === 'team'
            ? [
                {
                  teamId: home,
                  start: Date.parse(game.startAt),
                  date: '2027-03-06',
                  timezone: 'America/New_York'
                }
              ]
            : []
      }
      const older = {
        ...row,
        input: { ...snap, engine: input(), avoidHeadCoachConflicts: false }
      }
      const expected = kind === 'field' ? 'is too close' : 'already plays'
      const availability: Array<[string, unknown[]]> = [
        ['from "division_schedule_settings"', []],
        ['from "venue_fields"', [sharedFieldRow]],
        ['from "league_field_windows"', []],
        ['from "venue_claims"', []]
      ]
      await withQueryReplies(
        [
          ['pg_advisory_xact_lock', []],
          ['from "schedule_previews"', [older]],
          ['pg_advisory_xact_lock', []],
          ...closureLocks,
          ['from "games"', []],
          ['from "group_requests"', []],
          ['from "teams"', []],
          ...availability
        ],
        async db => {
          await assert.rejects(
            publishPreview(db, actor, row.id, 0, clock),
            (error: unknown) => {
              assert(error instanceof HttpError)
              expect(error.status).equals(409)
              expect(JSON.stringify(error.details)).includes(expected)
              return true
            }
          )
        }
      )
      const empty = {
        ...older,
        input: { ...older.input, engine: input() },
        options: [{ games: [] }]
      }
      await withQueryReplies(
        [['from "schedule_previews"', [empty]], ...availability],
        async db => {
          await assert.rejects(
            editPreview(
              db,
              actor,
              row.id,
              { option: 0, rejectedGameKeys: [], addedGames: [game] },
              clock
            ),
            new RegExp(expected)
          )
        }
      )
    }
  })
  it('refuses a candidate key that now collides with a live external booking', async () => {
    mock.method(rights, 'requireGroupAdmin', async () => undefined)
    mock.method(snapshotModule, 'headCoachesOf', async () => managers)
    mock.method(calendar, 'occupancy', async () => [
      { ...outside, key: game.key }
    ])
    await withQueryReplies(
      [
        ['pg_advisory_xact_lock', []],
        ['from "schedule_previews"', [row]],
        ['pg_advisory_xact_lock', []],
        ...closureLocks,
        ['from "games"', []],
        ['from "group_requests"', []],
        ['from "teams"', []],
        ['from "division_schedule_settings"', []],
        ['from "venue_fields"', [sharedFieldRow]],
        ['from "league_field_windows"', []],
        ['from "venue_claims"', []]
      ],
      async db => {
        await assert.rejects(
          publishPreview(db, actor, row.id, 0, clock),
          (err: unknown) => {
            assert(err instanceof HttpError)
            expect(err.status).equals(409)
            expect(JSON.stringify(err.details)).includes(
              'identifier now matches'
            )
            return true
          }
        )
      }
    )
  })
  it('rejects or accepts a manual addition according to the manager’s current calendar', async () => {
    mock.method(rights, 'requireGroupAdmin', async () => undefined)
    mock.method(snapshotModule, 'headCoachesOf', async () => managers)
    let overlap = true
    mock.method(calendar, 'occupancy', async () => (overlap ? [outside] : []))
    for (const enabled of [true, false]) {
      overlap = enabled
      // A league widened its hours since the build. A later global day closure
      // is advisory at publication and must not become a league hard limit.
      const original = input()
      const preview = {
        ...row,
        input: {
          ...snap,
          sharedAvailability: { [venue.id]: venue.availability },
          engine: {
            ...original,
            fields: original.fields.map(field => ({
              ...field,
              availability: { ...field.availability, windows: [] }
            }))
          }
        },
        options: [{ games: [] }]
      }
      await withQueryReplies(
        [
          ['from "schedule_previews"', [preview]],
          ['from "division_schedule_settings"', []],
          [
            'from "venue_fields"',
            [{ ...sharedFieldRow, default_blackouts: ['2027-03-06'] }]
          ],
          ['from "league_field_windows"', []],
          ['from "venue_claims"', []],
          ...(!overlap
            ? ([
                ['update "schedule_previews"', []],
                ['from "schedule_previews"', [preview]]
              ] as Array<[string, unknown[]]>)
            : [])
        ],
        async db => {
          const edit = editPreview(
            db,
            actor,
            row.id,
            { option: 0, rejectedGameKeys: [], addedGames: [game] },
            clock
          )
          if (overlap) {
            await assert.rejects(edit, /Manager\/Head Coach/)
          } else {
            const edited = await edit
            expect(edited.id).equals(preview.id)
          }
        }
      )
    }
  })
  it('a recalculation retains its saved manager setting and kept matchups', async () => {
    const old = { ...row, input: { ...snap, avoidHeadCoachConflicts: false } }
    // The kept game's division still selects its field.
    mock.method(setup, 'divisionRows', async () => [])
    mock.method(
      setup,
      'settingsOf',
      async () =>
        new Map([
          [
            game.divisionId,
            { saved: true, settings: { fieldIds: [game.fieldId] } }
          ]
        ])
    )
    mock.method(rights, 'requireGroupAdmin', async () => undefined)
    mock.method(rescheduling, 'gamesToReschedule', async () => [])
    const capture = mock.method(
      snapshotModule,
      'snapshot',
      async () => old.input
    )
    await withQueryReplies(
      [
        ['from "schedule_previews"', [old]],
        ['from "seasons"', [{ id: 'szn_demo' }]],
        ['delete from "schedule_previews"', []],
        ['insert into "schedule_previews"', []]
      ],
      async db => {
        await preparePreview(
          db,
          actor,
          row.league_id,
          { mode: 'partial', fromPreviewId: row.id },
          clock
        )
        const request = capture.mock.calls[0].arguments[1]
        assert(request != null)
        expect(request.avoidHeadCoachConflicts).equals(false)
        expect(request.keep).deep.equals([game])
      }
    )
  })

  it('marks an added game’s division and updates its published preview without a schedule notice', async () => {
    const published = { ...row, status: 'published', published_option: 0 }
    mock.method(rights, 'requireGroupAdmin', async () => undefined)
    mock.method(rescheduling, 'publishedStates', async () => [])
    mock.method(proposals, 'proposePlanned', async () => undefined)
    mock.method(snapshotModule, 'headCoachesOf', async () => ({}))
    mock.method(calendar, 'occupancy', async () => [])
    const told = mock.method(
      venueNotices,
      'recordNotices',
      async () => undefined
    )
    let edits = 0
    let markerWrites = 0
    await withQueryReplies(
      q => {
        if (q.sql.includes('from "schedule_previews"')) return [published]
        if (q.sql.includes('pg_advisory_xact_lock')) return []
        if (
          q.sql.includes('from "division_schedule_settings"') ||
          q.sql.includes('from "league_field_windows"') ||
          q.sql.includes('from "venue_claims"')
        )
          return []
        if (q.sql.includes('from "venue_fields"')) return [sharedFieldRow]
        if (q.sql.startsWith('insert into "division_schedule_sends"')) {
          expect(q.parameters).to.have.deep.members([
            division.id,
            clock.now(),
            clock.now()
          ])
          markerWrites++
          return []
        }
        if (q.sql.startsWith('update "schedule_previews"')) {
          expect(
            q.parameters.some(
              value => typeof value === 'string' && value.includes(game.startAt)
            )
          ).equals(true)
          edits++
          return []
        }
        throw new Error(q.sql)
      },
      async db => {
        const changed = await editPreview(
          db,
          actor,
          row.id,
          { option: 0, rejectedGameKeys: [], addedGames: [game] },
          clock
        )
        expect(changed.status).equals('published')
      }
    )
    expect(edits).equals(1)
    expect(markerWrites).equals(1)
    expect(told.mock.callCount()).equals(0)
  })
  it('checks the live manager only when adding to a published option', async () => {
    const published = { ...row, status: 'published', published_option: 0 }
    mock.method(rights, 'requireGroupAdmin', async () => undefined)
    mock.method(rescheduling, 'rejectPublished', async () => undefined)
    mock.method(rescheduling, 'publishedStates', async () => [])
    mock.method(proposals, 'proposePlanned', async () => undefined)

    mock.method(snapshotModule, 'headCoachesOf', async () => managers)
    const lookup = mock.method(calendar, 'occupancy', async () => [outside])
    await withQueryReplies(
      [
        ['from "schedule_previews"', [published]],
        ['pg_advisory_xact_lock', []],
        ['from "schedule_previews"', [published]]
      ],
      async db => {
        const result = await editPreview(
          db,
          actor,
          row.id,
          { option: 0, rejectedGameKeys: [game.key], addedGames: [] },
          clock
        )
        expect(result.status).equals('published')
        expect(lookup.mock.callCount()).equals(0)
      }
    )
    await withQueryReplies(
      [
        ['from "schedule_previews"', [published]],
        ['pg_advisory_xact_lock', []],
        ...closureLocks,
        ['from "division_schedule_settings"', []],
        ['from "venue_fields"', [sharedFieldRow]],
        ['from "league_field_windows"', []],
        ['from "venue_claims"', []]
      ],
      async db => {
        await assert.rejects(
          editPreview(
            db,
            actor,
            row.id,
            { option: 0, rejectedGameKeys: [], addedGames: [game] },
            clock
          ),
          /Manager\/Head Coach/
        )
        expect(lookup.mock.callCount()).equals(1)
      }
    )
  })
})
