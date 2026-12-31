import assert from 'node:assert/strict'
import { mock } from 'node:test'

import { expect } from 'chai'
import { afterEach, beforeEach, describe, it } from 'mocha'

import { withQueryReplies } from '../../test/queryReplies'
import * as access from '../access'
import * as settings from '../scheduler/practiceSettings'
import * as setup from '../scheduler/setup'
import * as facts from '../venues/fieldWarnings'
import * as hours from '../venues/leagueFieldWindows'
import * as calendar from '../venues/occupancy'
import * as ownership from '../venues/ownership'
import {
  practiceDeviceInput,
  practiceInput,
  type PracticeSnapshot
} from './practiceInput'
import * as snapshots from './snapshot'

const actor = { userId: 'admin', scopes: [], isAdmin: true }
const clock = { now: () => new Date('2027-01-10T05:00:00Z') }
const start = Date.parse('2027-03-02T02:30:00Z')
const end = start + 7_200_000
const ownDivision = {
  id: 's',
  league_id: 'L',
  timezone: 'America/New_York',
  name: 'Spring',
  year: 2027,
  starts_on: '2027-02-01',
  ends_on: '2027-05-15'
}
/** The same practice settings for every division asked for. */
const eachDivision =
  (value: object) =>
  async (_db: unknown, ids: readonly string[]): Promise<Map<string, unknown>> =>
    new Map(ids.map(id => [id, value]))
/** A published practice as the read of the usual slots answers it. */
const slot = (row: object): object => ({
  divisionId: 's',
  teamId: 'mine',
  fieldId: 'f',
  localStart: '2026-11-06 17:30',
  ...row
})
describe('practice preparation calendar', () => {
  // One mock per test: a second `mock.method` on it would leave this one in
  // place after `restoreAll`, leaking into every later test file.
  let roleScopes: ReturnType<typeof mock.method>
  beforeEach(() => {
    roleScopes = mock.method(access, 'roleScopes', async () => ({
      isAdmin: true
    }))
  })
  afterEach(() => {
    mock.restoreAll()
  })
  it('reads the run and outside coach’s teams, pending game days, pre-game buffer, team and field holds', async () => {
    mock.method(setup, 'divisionRows', async () => [ownDivision])
    mock.method(
      settings,
      'practiceSettingsOfAll',
      eachDivision({
        fieldIds: ['f', 'deleted', 'missing', 'main'],
        blocks: [{ from: '2026-11-01', until: '2027-03-23' }],
        blackouts: ['2027-03-08'],
        timedBlackouts: [{ date: '2027-03-09', start: '16:00', end: '17:30' }],
        // Two fields share the top number; a stored one that is gone counts
        // for nothing.
        fieldRanks: { f: 12.5, deleted: 40 },
        teamPreferences: {
          mine: [{ weekday: 2, on: true, start: '17:00', end: '19:00' }],
          gone: [{ weekday: 3, on: true, start: '17:00', end: '19:00' }]
        }
      })
    )
    const shared = {
      timezone: 'America/New_York',
      startsOn: null,
      endsOn: null,
      hours: [],
      blackouts: []
    }
    mock.method(
      facts,
      'fieldFacts',
      async () =>
        new Map([
          [
            'f',
            {
              id: 'f',
              name: 'North',
              venueName: 'Example Park',
              byVenue: false,
              availability: shared,
              deleted: false
            }
          ],
          [
            'deleted',
            { id: 'deleted', name: 'Old', availability: shared, deleted: true }
          ],
          // A venue's only field, still its Main field.
          [
            'main',
            {
              id: 'main',
              name: 'Main field',
              venueName: 'Bayside Lot',
              byVenue: true,
              availability: shared,
              deleted: false
            }
          ]
        ])
    )
    mock.method(
      hours,
      'leagueRowsOf',
      async () =>
        new Map([
          [
            hours.rowKey('L', 'f'),
            {
              fieldId: 'f',
              windows: null,
              blackouts: ['2027-03-03'],
              timedBlackouts: []
            }
          ]
        ])
    )
    const coach = mock.method(snapshots, 'headCoachesOf', async () => ({
      mine: 'u',
      outside: 'u'
    }))
    const game = {
      key: 'g',
      pending: false,
      divisionId: 'gameDivision',
      fieldId: 'f',
      size: '50/70',
      homeTeamId: 'mine',
      awayTeamId: 'opponent',
      start,
      end
    }
    const getGames = mock.method(calendar, 'occupancy', async () => [
      game,
      {
        ...game,
        key: 'pending',
        pending: true,
        divisionId: null,
        fieldId: null,
        homeTeamId: 'outside',
        awayTeamId: 'other'
      },
      {
        ...game,
        key: 'previous',
        managerOnly: true,
        fieldId: 'f',
        homeTeamId: 'outside'
      },
      {
        ...game,
        key: 'use-default',
        divisionId: 'defaults',
        start: end,
        end: end + 3_600_000,
        homeTeamId: 'visitor',
        awayTeamId: 'other'
      },
      {
        ...game,
        key: 'no-division',
        divisionId: null,
        start: end + 3_600_000,
        end: end + 7_200_000,
        homeTeamId: 'visitor',
        awayTeamId: 'other'
      }
    ])
    mock.method(calendar, 'teamEventHolds', async () => ({
      fieldHolds: [
        { key: 'p', fieldId: 'f', start: 10, end: 20, practice: true }
      ],
      teamHolds: [{ key: 'x', teamId: 'outside', start: 30, end: 40 }],
      practiceDays: [
        {
          teamId: 'mine',
          start: Date.parse('2027-03-03T02:00:00Z'),
          date: '2027-03-03',
          timezone: 'UTC'
        }
      ]
    }))
    await withQueryReplies(
      [
        [
          'from "division_teams"',
          [{ id: 'mine', name: 'Hawks', division_id: 's' }]
        ],
        // No venue is claimed: every booking holds its field.
        ['from "venue_claims"', []],
        [
          'from "league_schedule_setups"',
          [{ league_id: 'L', avoid_head_coach_conflicts: true }]
        ],
        [
          'from "division_schedule_settings"',
          [{ division_id: 'gameDivision', buffer_minutes: 30 }]
        ],
        [
          'from "team_events"',
          [
            slot({ id: 'one', teamId: 'mine' }),
            // A team this build does not place, and one off the windows' days.
            slot({ id: 'two', teamId: 'joined' }),
            slot({ id: 'three', localStart: '2026-10-31 17:30' })
          ],
          q => {
            // Either scheduler's marker makes a published start a guide.
            expect(q.sql).includes('"practice_preview_id" is not null')
            expect(q.sql).includes('"schedule_preview_id" is not null')
            expect(q.sql).includes('"field_id" is not null')
            expect(q.parameters).includes.members(['scheduled', 's'])
            expect(q.parameters.filter(p => p instanceof Date)).deep.equals([
              new Date('2026-11-01T04:00:00Z'),
              new Date('2027-03-24T04:00:00Z')
            ])
          }
        ]
      ],
      async db => {
        const { input, teamNames, divisionNames } = await practiceInput(
          db,
          actor,
          'L',
          ['s'],
          clock,
          'prepare'
        )
        expect(input.divisions[0].publishedSlots).deep.equals([
          { teamId: 'mine', fieldId: 'f', date: '2026-11-06', minute: 1050 }
        ])
        expect(coach.mock.calls[0].arguments[1]).deep.equals(['mine'])
        expect(getGames.mock.calls[0].arguments[1]?.includePendingMoves).equals(
          true
        )
        expect(getGames.mock.calls[0].arguments[1]?.teamIds).to.have.members([
          'mine',
          'outside'
        ])
        expect(teamNames).deep.equals({ mine: 'Hawks' })
        expect(divisionNames).deep.equals({ s: 'Spring' })
        expect(input.divisions[0].settings).deep.includes({
          blocks: [{ from: '2026-11-01', until: '2027-03-23' }],
          blackouts: ['2027-03-08'],
          timedBlackouts: [{ date: '2027-03-09', start: '16:00', end: '17:30' }]
        })
        // Each field's number in tenths, one with none as the lowest.
        expect(input.divisions[0].fieldRanks).deep.equals({ f: 125, main: 10 })
        // Each practice's place is named with its venue, or by the venue alone.
        expect(input.fields.map(field => [field.id, field.name])).deep.equals([
          ['f', 'Example Park/North'],
          ['main', 'Bayside Lot']
        ])
        expect(input.fields[0].availability.blackouts).deep.equals([
          '2027-03-03'
        ])
        expect(input.gameDays).deep.equals({
          mine: ['2027-03-01', '2027-03-02']
        })
        expect(input.fieldBusy).deep.equals([
          { fieldId: 'f', start: 10, end: 20 },
          { fieldId: 'f', start: start - 1_800_000, end },
          { fieldId: 'f', start: end - 900_000, end: end + 3_600_000 },
          { fieldId: 'f', start: end + 3_600_000, end: end + 7_200_000 }
        ])
        expect(input.teamBusy).to.deep.include({
          teamIds: ['outside'],
          start: 30,
          end: 40
        })
        expect(input.teamBusy).to.deep.include({
          teamIds: ['outside'],
          start,
          end,
          game: true
        })
        const safe = practiceDeviceInput(
          {
            ...input,
            gameDays: { ...input.gameDays, outside: ['2027-03-03'] },
            gameDaysByTimezone: { UTC: { outside: ['2027-03-04'] } }
          },
          130_000
        )
        expect(safe.solverLimitMs).equals(130_000)
        // The device's alone: the snapshot keeps none.
        expect(input).not.property('solverLimitMs')
        // Each window's own settings, and the preferred times of its teams.
        expect(safe.divisions[0].fieldRanks).deep.equals({ f: 125, main: 10 })
        expect(safe.divisions[0].settings).not.property('fieldRanks')
        expect(safe.divisions[0].settings.blocks).deep.equals(
          input.divisions[0].settings.blocks
        )
        expect(safe.divisions[0].settings.teamPreferences).deep.equals({
          mine: [{ weekday: 2, on: true, start: '17:00', end: '19:00' }]
        })
        expect(safe.headCoaches.mine).equals(safe.headCoaches['team:1'])
        expect(safe.headCoaches.mine).not.equals('u')
        expect(safe.gameDays['team:1']).deep.equals(['2027-03-03'])
        expect(safe.gameDaysByTimezone?.UTC['team:1']).deep.equals([
          '2027-03-04'
        ])
        expect(safe.teamBusy.some(h => h.teamIds.includes('team:1'))).equals(
          true
        )
        expect(JSON.stringify(safe)).not.includes('outside')
        expect(input.headCoaches).deep.equals({ mine: 'u', outside: 'u' })
      }
    )
  })
  it('projects a shared team’s existing practice into each division’s calendar', async () => {
    mock.method(setup, 'divisionRows', async () => [
      ownDivision,
      { ...ownDivision, id: 'utc', timezone: 'UTC' }
    ])
    mock.method(
      settings,
      'practiceSettingsOfAll',
      eachDivision({
        fieldIds: [],
        blocks: [],
        blackouts: [],
        timedBlackouts: []
      })
    )
    mock.method(calendar, 'occupancy', async () => [])
    mock.method(calendar, 'teamEventHolds', async () => ({
      fieldHolds: [],
      teamHolds: [],
      practiceDays: [
        {
          teamId: 'mine',
          start,
          date: '2027-03-01',
          divisionId: 's',
          divisionTimezone: ownDivision.timezone,
          timezone: 'UTC'
        }
      ]
    }))
    await withQueryReplies(
      [
        [
          'from "division_teams"',
          ['s', 'utc'].map(divisionId => ({
            id: 'mine',
            name: 'Hawks',
            division_id: divisionId
          }))
        ],
        [
          'from "league_schedule_setups"',
          [{ league_id: 'L', avoid_head_coach_conflicts: false }]
        ]
      ],
      async db => {
        const { input } = await practiceInput(
          db,
          actor,
          'L',
          ['s', 'utc'],
          clock
        )
        expect(
          input.divisions.map(division => division.practiceDates)
        ).to.deep.equal([{ mine: ['2027-03-01'] }, {}])
        expect(input.practiceDayHolds).deep.equals([
          {
            teamId: 'mine',
            start: Date.parse('2027-03-01T05:00Z'),
            end: Date.parse('2027-03-02T05:00Z')
          }
        ])
        expect(input.divisions.map(s => s.occupiedPracticeDates)).deep.equals([
          { mine: ['2027-03-01'] },
          { mine: ['2027-03-02'] }
        ])
        expect(input.gameDaysByTimezone).deep.equals({
          UTC: { mine: ['2027-03-02'] },
          'America/New_York': { mine: ['2027-03-01'] }
        })
      }
    )
  })
  it('names the division and team of a published practice of a division it places, on its field and its coach’s hold, and no other division’s', async () => {
    mock.method(setup, 'divisionRows', async () => [ownDivision])
    // The administrator schedules the Hawks alone; the Owls are the
    // division's too.
    roleScopes.mock.mockImplementation(async () => ({
      isAdmin: false,
      admin: {
        leagueIds: new Set(),
        divisionIds: new Set(),
        teamIds: new Set(['mine'])
      },
      coach: { teamIds: new Set() },
      assistant: { teamIds: new Set() }
    }))
    mock.method(
      settings,
      'practiceSettingsOfAll',
      eachDivision({
        fieldIds: ['f'],
        blocks: [],
        blackouts: [],
        timedBlackouts: []
      })
    )
    mock.method(facts, 'fieldFacts', async () => new Map())
    mock.method(hours, 'leagueRowsOf', async () => new Map())
    mock.method(ownership, 'venueRoles', async () => new Map())
    mock.method(calendar, 'occupancy', async () => [])
    mock.method(calendar, 'teamEventHolds', async () => ({
      fieldHolds: [
        {
          key: 'owls',
          fieldId: 'f',
          start: 10,
          end: 20,
          practice: true,
          divisionId: 's',
          teamId: 'joined'
        },
        {
          key: 'elsewhere',
          fieldId: 'f',
          start: 10,
          end: 20,
          practice: true,
          divisionId: 'other',
          teamId: 'visitor'
        },
        { key: 'loose', fieldId: 'f', start: 30, end: 40, practice: true }
      ],
      teamHolds: [
        {
          key: 'hawks',
          teamId: 'mine',
          start: 10,
          end: 20,
          fieldId: 'f',
          divisionId: 's'
        },
        {
          key: 'away',
          teamId: 'mine',
          start: 50,
          end: 60,
          fieldId: 'g',
          divisionId: 'other'
        },
        { key: 'hand-made', teamId: 'mine', start: 70, end: 80, fieldId: 'g' },
        { key: 'meeting', teamId: 'mine', start: 90, end: 100 }
      ],
      practiceDays: []
    }))
    await withQueryReplies(
      [
        [
          'from "division_teams"',
          [
            { id: 'mine', name: 'Hawks', division_id: 's' },
            { id: 'joined', name: 'Owls', division_id: 's' }
          ]
        ],
        [
          'from "league_schedule_setups"',
          [{ league_id: 'L', avoid_head_coach_conflicts: false }]
        ]
      ],
      async db => {
        const { input, teamNames } = await practiceInput(
          db,
          actor,
          'L',
          ['s'],
          clock
        )
        expect(input.divisions[0].teamIds).deep.equals(['mine'])
        expect(input.fieldBusy).deep.equals([
          {
            fieldId: 'f',
            start: 10,
            end: 20,
            divisionId: 's',
            teamId: 'joined'
          },
          { fieldId: 'f', start: 10, end: 20 },
          { fieldId: 'f', start: 30, end: 40 }
        ])
        expect(input.teamBusy).deep.equals([
          {
            teamIds: ['mine'],
            start: 10,
            end: 20,
            fieldId: 'f',
            divisionId: 's'
          },
          { teamIds: ['mine'], start: 50, end: 60 },
          { teamIds: ['mine'], start: 70, end: 80 },
          { teamIds: ['mine'], start: 90, end: 100 }
        ])
        // The joined practice's team is named, though the build does not
        // schedule it.
        expect(teamNames).deep.equals({ mine: 'Hawks', joined: 'Owls' })
        const device = practiceDeviceInput(input, 60_000)
        // The device reads the joined practice's team by a token; the
        // server's input keeps its id, which the preview names it by.
        expect(device.fieldBusy[0]).deep.equals({
          fieldId: 'f',
          start: 10,
          end: 20,
          divisionId: 's',
          teamId: 'team:1'
        })
        expect(device.fieldBusy.slice(1)).deep.equals(input.fieldBusy.slice(1))
        expect(input.fieldBusy[0].teamId).equals('joined')
        const safe = JSON.stringify(device)
        for (const outside of ['visitor', 'other', 'joined'])
          expect(safe).not.includes(outside)
      }
    )
  })
  it('skips the coach and game buffer queries when the league turns the rule off and there are no games', async () => {
    mock.method(setup, 'divisionRows', async () => [ownDivision])
    mock.method(
      settings,
      'practiceSettingsOfAll',
      eachDivision({
        fieldIds: [],
        blocks: [],
        blackouts: [],
        timedBlackouts: []
      })
    )
    const coach = mock.method(snapshots, 'headCoachesOf', async () => ({}))
    await withQueryReplies(
      [
        ['from "division_teams"', []],
        [
          'from "league_schedule_setups"',
          [{ league_id: 'L', avoid_head_coach_conflicts: false }]
        ]
      ],
      async db => {
        const { input } = await practiceInput(db, actor, 'L', ['s'], clock)
        expect(input.headCoaches).deep.equals({})
        expect(input.fieldBusy).deep.equals([])
        expect(input.gameDays).deep.equals({})
        expect(coach.mock.callCount()).equals(0)
      }
    )
  })
  it('reports an overlong legacy practice calendar to the administrator at preparation', async () => {
    mock.method(setup, 'divisionRows', async () => [ownDivision])
    mock.method(
      settings,
      'practiceSettingsOfAll',
      eachDivision({
        fieldIds: [],
        blocks: [
          {
            from: '2027-03-01',
            until: '2030-03-01',
            weekdayPractices: 1,
            weekendPractices: 0,
            hours: []
          }
        ],
        blackouts: [],
        timedBlackouts: []
      })
    )
    await withQueryReplies([['from "division_teams"', []]], async db => {
      await assert.rejects(practiceInput(db, actor, 'L', ['s'], clock), {
        code: 'badRequest',
        message: 'Choose at most 731 days across the practice date windows'
      })
    })
  })
  it('rejects missing divisions and divisions belonging to another league before reading teams', async () => {
    const read = mock.method(setup, 'divisionRows', async () => [])
    await withQueryReplies([], async db => {
      await assert.rejects(practiceInput(db, actor, 'L', [], clock), {
        code: 'badRequest'
      })
      await assert.rejects(practiceInput(db, actor, 'L', ['gone'], clock), {
        code: 'badRequest'
      })
      read.mock.mockImplementation(async () => [ownDivision])
      await assert.rejects(practiceInput(db, actor, 'other', ['s'], clock), {
        code: 'badRequest'
      })
    })
  })

  describe('another league’s bookings on a field', () => {
    const shared = {
      timezone: 'UTC',
      startsOn: null,
      endsOn: null,
      hours: [{ weekday: 1, start: '16:00', end: '19:00' }],
      blackouts: []
    }
    const game = (key: string, leagueId?: string): calendar.Booking => ({
      key,
      pending: false,
      divisionId: null,
      fieldId: 'f',
      size: '50/70',
      homeTeamId: `${key}-home`,
      awayTeamId: `${key}-away`,
      ...(leagueId != null && { leagueId }),
      start,
      end
    })
    const practice = (
      key: string,
      leagueId?: string
    ): calendar.EventHolds['fieldHolds'][number] => ({
      key,
      fieldId: 'f',
      start: start + 1,
      end: end + 1,
      practice: true as const,
      ...(leagueId != null && { leagueId })
    })
    /** League L's practice input, with the field's venue owned by `owners`. */
    async function build(owners: string[]): Promise<PracticeSnapshot> {
      mock.method(setup, 'divisionRows', async () => [ownDivision])
      mock.method(
        settings,
        'practiceSettingsOfAll',
        eachDivision({
          fieldIds: ['f'],
          blocks: [],
          blackouts: [],
          timedBlackouts: []
        })
      )
      mock.method(
        facts,
        'fieldFacts',
        async () =>
          new Map([
            [
              'f',
              {
                id: 'f',
                venueId: 'v',
                name: 'North',
                venueName: 'Example Park',
                byVenue: false,
                availability: shared,
                deleted: false
              }
            ]
          ])
      )
      mock.method(
        hours,
        'leagueRowsOf',
        async () =>
          new Map([
            [
              hours.rowKey('L', 'f'),
              {
                fieldId: 'f',
                windows: [
                  {
                    from: '2027-01-01',
                    hours: [{ weekday: 1, start: '15:00', end: '17:00' }]
                  }
                ],
                blackouts: [],
                timedBlackouts: []
              }
            ]
          ])
      )
      mock.method(
        ownership,
        'venueRoles',
        async () => new Map([['v', { owners, keepers: new Set(owners) }]])
      )
      const names = mock.method(
        ownership,
        'leagueNames',
        async (_db: unknown, ids: string[]) =>
          ids.map(id => ({ id, name: `Demo League ${id}` }))
      )
      mock.method(calendar, 'occupancy', async () => [
        game('own', 'L'),
        game('owners', 'O'),
        game('co', 'C'),
        game('visitors', 'X'),
        game('loose')
      ])
      mock.method(calendar, 'teamEventHolds', async () => ({
        fieldHolds: [
          practice('owners-practice', 'O'),
          practice('visitors-practice', 'X'),
          practice('hand-made')
        ],
        teamHolds: [],
        practiceDays: []
      }))
      let snap: PracticeSnapshot | undefined
      await withQueryReplies(
        q =>
          q.sql.includes('from "division_teams"')
            ? [{ id: 'mine', name: 'Hawks', division_id: 's' }]
            : q.sql.includes('from "league_schedule_setups"')
              ? [{ league_id: 'L', avoid_head_coach_conflicts: false }]
              : [],
        async db => {
          snap = await practiceInput(db, actor, 'L', ['s'], clock)
        }
      )
      // The names are read once, for the leagues booked over.
      expect(names.mock.callCount()).equals(1)
      return snap!
    }
    const hard = (
      from: number,
      to: number
    ): { fieldId: string; start: number; end: number } => ({
      fieldId: 'f',
      start: from,
      end: to
    })

    it('passes another league’s games and practices as soft time for a league that does not own the venue, naming each beside the input', async () => {
      const snap = await build(['O', 'C'])
      // Its own league's game, and the ones with no league, hold the field.
      expect(snap.input.fieldBusy).deep.equals([
        hard(start + 1, end + 1),
        hard(start, end),
        hard(start, end)
      ])
      expect(snap.input.softFieldBusy).deep.equals([
        { fieldId: 'f', start: start + 1, end: end + 1, ref: 'soft:1' },
        { fieldId: 'f', start: start + 1, end: end + 1, ref: 'soft:2' },
        { fieldId: 'f', start, end, ref: 'soft:3' },
        { fieldId: 'f', start, end, ref: 'soft:4' },
        { fieldId: 'f', start, end, ref: 'soft:5' }
      ])
      expect(snap.softBookings).deep.equals({
        'soft:1': { league: 'Demo League O', kind: 'practice' },
        'soft:2': { league: 'Demo League X', kind: 'practice' },
        'soft:3': { league: 'Demo League O', kind: 'game' },
        'soft:4': { league: 'Demo League C', kind: 'game' },
        'soft:5': { league: 'Demo League X', kind: 'game' }
      })
      // They never hold a team or a coach of the build.
      expect(snap.input.teamBusy).deep.equals([])
      // Its own times replace the owners', an hour before they open
      // included.
      expect(snap.input.fields[0].availability.windows).deep.equals([
        {
          from: '2027-01-01',
          hours: [{ weekday: 1, start: '15:00', end: '17:00' }]
        }
      ])
      // The device gets the tokens, and no other league's name or booking.
      const sent = JSON.stringify(practiceDeviceInput(snap.input, 60_000))
      expect(sent).includes('soft:5')
      expect(sent).not.includes('Demo League')
      for (const key of ['owners', 'visitors', '"co"', 'hand-made'])
        expect(sent).not.includes(key)
    })

    it('leaves out the field holds of leagues that do not own the venue for an owner, and keeps its own and its co-owners’ hard', async () => {
      const snap = await build(['L', 'C', 'O'])
      expect(snap.input.fieldBusy).deep.equals([
        hard(start + 1, end + 1),
        hard(start + 1, end + 1),
        hard(start, end),
        hard(start, end),
        hard(start, end),
        hard(start, end)
      ])
      expect(snap.input).not.have.property('softFieldBusy')
      expect(snap).not.have.property('softBookings')
      // An owner narrows the field's times.
      expect(snap.input.fields[0].availability.windows).deep.equals([
        {
          from: '2027-01-01',
          hours: [{ weekday: 1, start: '16:00', end: '17:00' }]
        }
      ])
    })
  })
})
