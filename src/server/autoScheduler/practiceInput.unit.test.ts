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
import { practiceDeviceInput, practiceInput } from './practiceInput'
import * as snapshots from './snapshot'

const actor = { userId: 'admin', scopes: [], isAdmin: true }
const clock = { now: () => new Date('2027-01-10T05:00:00Z') }
const start = Date.parse('2027-03-02T02:30:00Z')
const end = start + 7_200_000
const ownSeason = {
  id: 's',
  league_id: 'L',
  timezone: 'America/New_York',
  name: 'Spring',
  year: 2027,
  starts_on: '2027-02-01',
  ends_on: '2027-05-15'
}
describe('practice preparation calendar', () => {
  beforeEach(() => {
    mock.method(access, 'roleScopes', async () => ({ isAdmin: true }))
  })
  afterEach(() => {
    mock.restoreAll()
  })
  it('reads the run and outside coach’s teams, pending game days, pre-game buffer, team and field holds', async () => {
    mock.method(setup, 'seasonRows', async () => [ownSeason])
    mock.method(settings, 'practiceSettingsOf', async () => ({
      fieldIds: ['f', 'deleted', 'missing', 'main'],
      practiceMinutes: 90,
      sameSlot: false,
      blocks: [{ from: '2026-11-01', until: '2027-03-23' }],
      blackouts: ['2027-03-08'],
      timedBlackouts: [{ date: '2027-03-09', start: '16:00', end: '17:30' }]
    }))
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
      'leagueFieldWindowsOf',
      async () =>
        new Map([
          [
            'f',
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
      seasonId: 'gameSeason',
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
        seasonId: null,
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
        seasonId: 'defaults',
        start: end,
        end: end + 3_600_000,
        homeTeamId: 'visitor',
        awayTeamId: 'other'
      },
      {
        ...game,
        key: 'no-season',
        seasonId: null,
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
          'from "season_teams"',
          [{ id: 'mine', name: 'Hawks', season_id: 's' }]
        ],
        [
          'from "league_schedule_setups"',
          [{ avoid_head_coach_conflicts: true }]
        ],
        [
          'from "season_schedule_settings"',
          [{ season_id: 'gameSeason', buffer_minutes: 30 }]
        ],
        [
          'from "team_events"',
          [{ teamId: 'mine', fieldId: 'f', localStart: '2026-11-06 17:30' }],
          q => {
            expect(q.sql).includes('"practice_preview_id" is not null')
            expect(q.sql).includes('"field_id" is not null')
            expect(q.parameters).includes.members([
              'mine',
              'scheduled',
              's',
              'America/New_York'
            ])
            expect(q.parameters).not.includes('outside')
            expect(q.parameters.filter(p => p instanceof Date)).deep.equals([
              new Date('2026-11-01T04:00:00Z'),
              new Date('2027-03-24T04:00:00Z')
            ])
          }
        ]
      ],
      async db => {
        const { input, teamNames, seasonNames } = await practiceInput(
          db,
          actor,
          'L',
          ['s'],
          clock,
          'prepare'
        )
        expect(input.seasons[0].publishedSlots).deep.equals([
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
        expect(seasonNames).deep.equals({ s: 'Spring' })
        expect(input.seasons[0].settings).deep.includes({
          blocks: [{ from: '2026-11-01', until: '2027-03-23' }],
          blackouts: ['2027-03-08'],
          timedBlackouts: [{ date: '2027-03-09', start: '16:00', end: '17:30' }]
        })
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
        const safe = practiceDeviceInput({
          ...input,
          gameDays: { ...input.gameDays, outside: ['2027-03-03'] },
          gameDaysByTimezone: { UTC: { outside: ['2027-03-04'] } }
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
  it('projects a shared team’s existing practice into each season’s calendar', async () => {
    mock.method(setup, 'seasonRows', async () => [
      ownSeason,
      { ...ownSeason, id: 'utc', timezone: 'UTC' }
    ])
    mock.method(settings, 'practiceSettingsOf', async () => ({
      fieldIds: [],
      practiceMinutes: 60,
      sameSlot: true,
      blocks: [],
      blackouts: [],
      timedBlackouts: []
    }))
    mock.method(calendar, 'occupancy', async () => [])
    mock.method(calendar, 'teamEventHolds', async () => ({
      fieldHolds: [],
      teamHolds: [],
      practiceDays: [
        {
          teamId: 'mine',
          start,
          date: '2027-03-01',
          seasonId: 's',
          seasonTimezone: ownSeason.timezone,
          timezone: 'UTC'
        }
      ]
    }))
    await withQueryReplies(
      [
        [
          'from "season_teams"',
          ['s', 'utc'].map(seasonId => ({
            id: 'mine',
            name: 'Hawks',
            season_id: seasonId
          }))
        ],
        [
          'from "league_schedule_setups"',
          [{ avoid_head_coach_conflicts: false }]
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
        expect(input.seasons.map(season => season.practiceDates)).to.deep.equal(
          [{ mine: ['2027-03-01'] }, {}]
        )
        expect(input.practiceDayHolds).deep.equals([
          {
            teamId: 'mine',
            start: Date.parse('2027-03-01T05:00Z'),
            end: Date.parse('2027-03-02T05:00Z')
          }
        ])
        expect(input.seasons.map(s => s.occupiedPracticeDates)).deep.equals([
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
  it('names the season and team of a published practice of a season it places, on its field and its coach’s hold, and no other season’s', async () => {
    mock.method(setup, 'seasonRows', async () => [ownSeason])
    // The administrator schedules the Hawks alone; the Owls are the
    // season's too.
    mock.method(access, 'roleScopes', async () => ({
      isAdmin: false,
      admin: {
        leagueIds: new Set(),
        seasonIds: new Set(),
        teamIds: new Set(['mine'])
      },
      coach: { teamIds: new Set() },
      assistant: { teamIds: new Set() }
    }))
    mock.method(settings, 'practiceSettingsOf', async () => ({
      fieldIds: [],
      practiceMinutes: 90,
      sameSlot: true,
      shareTeams: 1,
      blocks: [],
      blackouts: [],
      timedBlackouts: []
    }))
    mock.method(calendar, 'occupancy', async () => [])
    mock.method(calendar, 'teamEventHolds', async () => ({
      fieldHolds: [
        {
          key: 'owls',
          fieldId: 'f',
          start: 10,
          end: 20,
          practice: true,
          seasonId: 's',
          teamId: 'joined'
        },
        {
          key: 'elsewhere',
          fieldId: 'f',
          start: 10,
          end: 20,
          practice: true,
          seasonId: 'other',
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
          seasonId: 's'
        },
        {
          key: 'away',
          teamId: 'mine',
          start: 50,
          end: 60,
          fieldId: 'g',
          seasonId: 'other'
        },
        { key: 'hand-made', teamId: 'mine', start: 70, end: 80, fieldId: 'g' },
        { key: 'meeting', teamId: 'mine', start: 90, end: 100 }
      ],
      practiceDays: []
    }))
    await withQueryReplies(
      [
        [
          'from "season_teams"',
          [
            { id: 'mine', name: 'Hawks', season_id: 's' },
            { id: 'joined', name: 'Owls', season_id: 's' }
          ]
        ],
        [
          'from "league_schedule_setups"',
          [{ avoid_head_coach_conflicts: false }]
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
        expect(input.seasons[0].teamIds).deep.equals(['mine'])
        expect(input.fieldBusy).deep.equals([
          { fieldId: 'f', start: 10, end: 20, seasonId: 's', teamId: 'joined' },
          { fieldId: 'f', start: 10, end: 20 },
          { fieldId: 'f', start: 30, end: 40 }
        ])
        expect(input.teamBusy).deep.equals([
          {
            teamIds: ['mine'],
            start: 10,
            end: 20,
            fieldId: 'f',
            seasonId: 's'
          },
          { teamIds: ['mine'], start: 50, end: 60 },
          { teamIds: ['mine'], start: 70, end: 80 },
          { teamIds: ['mine'], start: 90, end: 100 }
        ])
        // The joined practice's team is named, though the build does not
        // schedule it.
        expect(teamNames).deep.equals({ mine: 'Hawks', joined: 'Owls' })
        const safe = JSON.stringify(practiceDeviceInput(input))
        for (const outside of ['visitor', 'other'])
          expect(safe).not.includes(outside)
      }
    )
  })
  it('skips the coach and game buffer queries when the league turns the rule off and there are no games', async () => {
    mock.method(setup, 'seasonRows', async () => [ownSeason])
    mock.method(settings, 'practiceSettingsOf', async () => ({
      fieldIds: [],
      practiceMinutes: 30,
      sameSlot: false,
      blocks: [],
      blackouts: [],
      timedBlackouts: []
    }))
    const coach = mock.method(snapshots, 'headCoachesOf', async () => ({}))
    await withQueryReplies(
      [
        ['from "season_teams"', []],
        [
          'from "league_schedule_setups"',
          [{ avoid_head_coach_conflicts: false }]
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
    mock.method(setup, 'seasonRows', async () => [ownSeason])
    mock.method(settings, 'practiceSettingsOf', async () => ({
      fieldIds: [],
      practiceMinutes: 60,
      sameSlot: false,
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
    }))
    await withQueryReplies([['from "season_teams"', []]], async db => {
      await assert.rejects(practiceInput(db, actor, 'L', ['s'], clock), {
        code: 'badRequest',
        message: 'Choose at most 731 days across the practice date windows'
      })
    })
  })
  it('rejects missing seasons and seasons belonging to another league before reading teams', async () => {
    const read = mock.method(setup, 'seasonRows', async () => [])
    await withQueryReplies([], async db => {
      await assert.rejects(practiceInput(db, actor, 'L', [], clock), {
        code: 'badRequest'
      })
      await assert.rejects(practiceInput(db, actor, 'L', ['gone'], clock), {
        code: 'badRequest'
      })
      read.mock.mockImplementation(async () => [ownSeason])
      await assert.rejects(practiceInput(db, actor, 'other', ['s'], clock), {
        code: 'badRequest'
      })
    })
  })
})
