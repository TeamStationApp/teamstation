import assert from 'node:assert/strict'
import { mock } from 'node:test'

import { expect } from 'chai'
import type { CompiledQuery } from 'kysely'
import { afterEach, beforeEach, describe, it } from 'mocha'

import {
  division as gameDivision,
  field as gameField,
  input as engineInput
} from '../../common/autoScheduler/fixtures.test'
import type { PlannedGame } from '../../common/autoScheduler/types'
import * as plannedPractices from '../../common/practiceScheduler/planned'
import type { PlannedPractice } from '../../common/practiceScheduler/types'
import type { PracticeSettings } from '../../common/practiceSettings'
import type {
  PreparedPreview,
  PreviewRequest,
  PreviewResult
} from '../../common/schedulePreviews'
import { practiceDeviceFixture } from '../../test/practiceDeviceFixture'
import { type QueryStep, withQueryReplies } from '../../test/queryReplies'
import * as access from '../access'
import * as locks from '../db/advisoryLocks'
import * as rights from '../groups/rights'
import * as practiceSettings from '../scheduler/practiceSettings'
import * as setup from '../scheduler/setup'
import * as staff from '../teams/teamStaff'
import * as facts from '../venues/fieldWarnings'
import * as leagueWindows from '../venues/leagueFieldWindows'
import * as calendar from '../venues/occupancy'
import * as ownership from '../venues/ownership'
import * as cancel from './cancel'
import * as calendars from './practiceInput'
import type { LeaguePractices } from './practiceView'
import {
  completePreview,
  editPreview,
  preparePreview,
  previewFor,
  previewView
} from './previews'
import * as previews from './previews'
import * as propose from './propose'
import { publishPreview } from './publish'
import * as reschedules from './reschedule'
import * as changes from './scheduleChanges'
import type { DivisionKind, Snapshot } from './snapshot'
import * as snapshots from './snapshot'

const actor = { userId: 'usr_admin', scopes: [], isAdmin: true }
const clock = { now: () => new Date('2027-02-01T12:00:00Z') }
const everyDay = [0, 1, 2, 3, 4, 5, 6].map(weekday => ({
  weekday,
  start: '16:00',
  end: '19:00'
}))
const settings = (
  changes: Partial<PracticeSettings> = {}
): PracticeSettings => ({
  fieldIds: ['north'],
  blocks: [
    {
      from: '2027-03-01',
      until: '2027-03-07',
      hours: everyDay,
      weekdayPractices: 1,
      weekendPractices: 0,
      practiceMinutes: 90,
      sameSlot: true,
      shareTeams: 0
    }
  ],
  blackouts: [],
  timedBlackouts: [],
  teamPreferences: {},
  ...changes
})

/** A league whose division `majors` practices on the north field. */
function league(changes: Partial<LeaguePractices> = {}): LeaguePractices {
  const input = practiceDeviceFixture()
  return {
    leagueId: 'lea_west',
    input: {
      ...input,
      divisions: [
        {
          id: 'majors',
          timezone: 'UTC',
          teamIds: ['hawks', 'owls'],
          practiceDates: {},
          occupiedPracticeDates: {},
          settings: settings()
        }
      ],
      fields: [
        {
          ...input.fields[0],
          availability: { ...input.fields[0].availability, hours: everyDay }
        }
      ],
      headCoaches: {
        hawks: 'usr_coach',
        rays: 'usr_coach',
        others: 'usr_coach'
      }
    },
    teamNames: { hawks: 'Hawks', owls: 'Owls' },
    divisionNames: { majors: 'Majors' },
    fields: [
      {
        id: 'north',
        name: 'North field',
        venueName: 'Example Park',
        byVenue: false,
        timezone: 'UTC'
      }
    ],
    ...changes
  }
}
/** `minors`, of another league, whose Rays the Hawks' head coach also has. */
const east = (): LeaguePractices => {
  const made = league({ leagueId: 'lea_east' })
  made.input.divisions[0] = {
    ...made.input.divisions[0],
    id: 'minors',
    teamIds: ['rays']
  }
  return made
}
const games = gameDivision({ bufferMinutes: 30 }, { id: 'majors' })
const snapshotOf = (changes: Partial<Snapshot> = {}): Snapshot => ({
  engine: engineInput({ divisions: [games], fixed: [], bookings: [] }),
  existing: 'workAround',
  teamIds: null,
  knownGameIds: [],
  replaceGameIds: [],
  practices: true,
  replacePracticeIds: [],
  reschedules: [],
  teams: [],
  divisions: [
    {
      id: 'majors',
      name: 'Majors',
      timezone: 'UTC',
      leagueId: 'lea_west',
      playsGames: true,
      practices: true,
      teams: ['hawks', 'owls'],
      startsOn: '2027-03-01',
      gameMinutes: 90,
      bufferMinutes: 30,
      fieldIds: ['north']
    },
    {
      id: 'minors',
      name: 'Minors',
      timezone: 'UTC',
      leagueId: 'lea_east',
      playsGames: false,
      practices: true,
      teams: ['rays'],
      startsOn: '2027-03-02',
      gameMinutes: 60,
      bufferMinutes: 15,
      fieldIds: []
    }
  ],
  fields: [],
  ...changes
})
const practice = (
  teamId: string,
  day = '01',
  hour = 16,
  divisionId = 'majors'
): PlannedPractice => ({
  key: `device ${teamId} ${day}`,
  divisionId,
  teamId,
  fieldId: 'north',
  startAt: `2027-03-${day}T${hour}:00:00.000Z`,
  endAt: `2027-03-${day}T${hour + 1}:30:00.000Z`
})
const game = (day: string, hour: number, fieldId = 'north'): PlannedGame => ({
  key: `game ${day}`,
  divisionId: 'majors',
  homeTeamId: 'cubs',
  awayTeamId: 'mets',
  exhibition: false,
  size: '50/70',
  fieldId,
  startAt: `2027-03-${day}T${hour}:00:00.000Z`,
  endAt: `2027-03-${day}T${hour + 1}:00:00.000Z`
})
const option = (
  ...placed: PlannedGame[]
): PreviewResult['options'][number] => ({
  games: placed,
  fairness: [],
  reasons: [],
  unmet: [],
  score: []
})

/** One stored preview, and every statement asked of it. */
function storage(row: Record<string, unknown> | undefined): {
  replies: (query: CompiledQuery) => unknown[]
  row: () => Record<string, unknown>
  seen: string[]
} {
  let stored = row
  const seen: string[] = []
  return {
    seen,
    row: () => stored!,
    replies: ({ sql, parameters }) => {
      seen.push(sql)
      if (sql.includes('from "seasons"')) return [{ id: 'szn_demo' }]
      if (sql.includes('from "leagues"'))
        return [
          { id: 'lea_east', name: 'Eastside' },
          { id: 'lea_west', name: 'Westside' }
        ]
      if (sql.startsWith('insert into "schedule_previews"')) {
        const names = [
          ...sql.slice(0, sql.indexOf(' values')).matchAll(/"([a-z_]+)"/g)
        ]
          .map(match => match[1])
          .slice(1)
        stored = Object.fromEntries(
          names.map((name, index) => {
            const value = parameters[index]
            return [
              name,
              typeof value === 'string' && /^[[{]/.test(value)
                ? JSON.parse(value)
                : value
            ]
          })
        )
        return []
      }
      if (sql.startsWith('update "schedule_previews"')) {
        for (const [, name, index] of sql.matchAll(/"(\w+)" = \$(\d+)/g)) {
          const value = parameters[Number(index) - 1]
          if (name !== 'id')
            stored![name] =
              typeof value === 'string' && /^[[{]/.test(value)
                ? JSON.parse(value)
                : value
        }
        return []
      }
      return sql.startsWith('select') && sql.includes('"schedule_previews"')
        ? [stored]
        : []
    }
  }
}

describe('preparing practices with a schedule', () => {
  const each: Array<[string, DivisionKind]> = [
    ['majors', { playsGames: true, practices: true }],
    ['minors', { playsGames: false, practices: true, startsOn: '2027-03-02' }],
    ['tee', { playsGames: true, practices: false }]
  ]
  const kinds = new Map(each)
  beforeEach(() => {
    mock.method(rights, 'requireGroupAdmin', async () => undefined)
    mock.method(reschedules, 'gamesToReschedule', async () => [])
    mock.method(setup, 'chosenDivisionIds', async () => [...kinds.keys()])
  })
  afterEach(() => {
    mock.restoreAll()
  })
  const prepare = async (
    request: PreviewRequest,
    row?: Record<string, unknown>
  ): Promise<{
    prepared: PreparedPreview
    stored: Record<string, unknown>
    seen: string[]
  }> => {
    const store = storage(row)
    let prepared: PreparedPreview | undefined
    await withQueryReplies(store.replies, async db => {
      prepared = await preparePreview(db, actor, 'lea_west', request, clock)
    })
    return { prepared: prepared!, stored: store.row(), seen: store.seen }
  }

  it('answers each league’s input with the run’s teams under their own ids and one token a coach, and stores them all', async () => {
    mock.method(snapshots, 'divisionKinds', async () => kinds)
    const replaceable = mock.method(
      calendars,
      'schedulerPractices',
      async () => ['tev_old']
    )
    const read = mock.method(snapshots, 'snapshot', async () =>
      snapshotOf({
        existing: 'replace',
        replaceGameIds: ['gam_old'],
        replacePracticeIds: ['tev_old']
      })
    )
    const inputs = mock.method(calendars, 'practiceInputs', async () => [
      league(),
      east()
    ])
    const { prepared, stored } = await prepare({
      mode: 'full',
      existing: 'replace',
      practices: true
    })
    // Of every division, also of the one it makes no practices for.
    expect(replaceable.mock.calls[0].arguments.slice(1, 3)).deep.equals([
      ['lea_west'],
      ['majors', 'minors', 'tee']
    ])
    expect(read.mock.calls[0].arguments[1]).deep.include({
      kinds,
      replacePracticeIds: ['tev_old']
    })
    const [, , leagues, , options] = inputs.mock.calls[0].arguments
    expect(leagues).deep.equals([
      { leagueId: 'lea_west', divisionIds: ['majors'] },
      { leagueId: 'lea_east', divisionIds: ['minors'] }
    ])
    // What it replaces, of either kind, holds nothing.
    expect(options).deep.include({
      purpose: 'prepare',
      leaveOut: ['gam_old', 'tev_old']
    })
    expect(
      prepared.practices?.map(({ leagueId, name }) => [leagueId, name])
    ).deep.equals([
      ['lea_west', 'Westside'],
      ['lea_east', 'Eastside']
    ])
    for (const { input } of prepared.practices!)
      expect(input.headCoaches).deep.equals({
        hawks: 'coach:1',
        rays: 'coach:1',
        'team:1': 'coach:1'
      })
    // Three practices to place, in as many as three options.
    expect(prepared.practiceLimitMs).equals(
      Math.max(60_000, 30_000 + 250 * 3 * 3)
    )
    expect(
      prepared.practices?.map(({ input }) => input.solverLimitMs)
    ).deep.equals([prepared.practiceLimitMs, prepared.practiceLimitMs])
    expect(JSON.stringify(prepared)).not.includes('usr_coach')
    expect(stored.practice_input).deep.equals(
      JSON.parse(JSON.stringify([league(), east()]))
    )
  })

  it('sizes the practices’ limit for three options with games to place and one with none, and never over ten minutes', async () => {
    mock.method(snapshots, 'divisionKinds', async () => kinds)
    const many = league()
    many.input.divisions[0].teamIds = Array.from(
      { length: 200 },
      (_, index) => `team${index}`
    )
    mock.method(calendars, 'practiceInputs', async () => [many])
    let snap = snapshotOf()
    mock.method(snapshots, 'snapshot', async () => snap)
    const limit = async (): Promise<number | undefined> =>
      (await prepare({ mode: 'full', existing: 'workAround', practices: true }))
        .prepared.practiceLimitMs
    expect(await limit()).equals(30_000 + 250 * 200 * 3)
    snap = snapshotOf({ engine: engineInput({ divisions: [] }) })
    expect(await limit()).equals(30_000 + 250 * 200)
    snap = snapshotOf({ engine: engineInput({ required: [] }) })
    expect(await limit()).equals(30_000 + 250 * 200)
    many.input.divisions[0].teamIds = Array.from(
      { length: 1200 },
      (_, index) => `team${index}`
    )
    snap = snapshotOf()
    expect(await limit()).equals(600_000)
  })

  it('asks what to do with the practices already there, alone or beside games', async () => {
    mock.method(snapshots, 'divisionKinds', async () => kinds)
    const old = mock.method(calendars, 'schedulerPractices', async () => [
      'one',
      'two'
    ])
    const ahead: unknown[] = []
    const read = mock.method(snapshots, 'runGames', async () => ahead)
    const ask = { mode: 'full', practices: true } as const
    await assert.rejects(prepare(ask), {
      status: 409,
      message: 'These divisions already have upcoming practices',
      details: { existingGames: 0, existingPractices: 2 }
    })
    // Every division's, whichever kind it is now set up for.
    const every = ['majors', 'minors', 'tee']
    expect(read.mock.calls[0].arguments[1]).deep.equals(every)
    expect(old.mock.calls[0].arguments[2]).deep.equals(every)
    ahead.push({ status: 'scheduled', start_at: new Date('2027-04-01') })
    await assert.rejects(prepare(ask), {
      message: 'These divisions already have upcoming games and practices',
      details: { existingGames: 1, existingPractices: 2 }
    })
    await assert.rejects(prepare({ mode: 'full' }), {
      message: 'These divisions already have upcoming games',
      details: { existingGames: 1 }
    })
  })

  it('reads and stores nothing of practices without the flag, or for just some teams', async () => {
    const kindsRead = mock.method(snapshots, 'divisionKinds', async () => kinds)
    const inputs = mock.method(calendars, 'practiceInputs', async () => [])
    const old = snapshotOf()
    delete old.practices
    delete old.replacePracticeIds
    const read = mock.method(snapshots, 'snapshot', async () => old)
    const requests: PreviewRequest[] = [
      { mode: 'full', existing: 'workAround' },
      {
        mode: 'partial',
        existing: 'workAround',
        teamIds: ['hawks', 'owls'],
        practices: true
      }
    ]
    for (const request of requests) {
      const { prepared, stored } = await prepare(request)
      expect(prepared).have.all.keys('id', 'input', 'solverLimitMs')
      expect(stored).not.have.property('practice_input')
    }
    expect(kindsRead.mock.callCount()).equals(0)
    expect(inputs.mock.callCount()).equals(0)
    for (const { arguments: given } of read.mock.calls)
      expect(given[1]).not.any.keys('kinds', 'replacePracticeIds')
  })

  it('recalculates with the kinds its preview was built with, whatever has been set since', async () => {
    const kindsRead = mock.method(snapshots, 'divisionKinds', async () => kinds)
    mock.method(calendars, 'schedulerPractices', async () => ['tev_new'])
    mock.method(calendars, 'practiceInputs', async () => [league(), east()])
    const read = mock.method(snapshots, 'snapshot', async () => snapshotOf())
    const { prepared } = await prepare(
      { mode: 'partial', fromPreviewId: 'spv_old', option: 0, practices: true },
      {
        id: 'spv_old',
        league_id: 'lea_west',
        status: 'open',
        mode: 'full',
        input: snapshotOf({ existing: 'replace' }),
        options: [option()],
        edits: {
          option: 0,
          rejectedGameKeys: [],
          addedGames: [],
          displacedPracticeKeys: ['device owls 02']
        },
        practices: {
          options: [{ practices: [practice('hawks'), practice('owls', '02')] }]
        }
      }
    )
    // It keeps the option's practices but those a game took the place of.
    expect(prepared.keep).deep.equals({
      games: [],
      practices: [practice('hawks')]
    })
    expect(kindsRead.mock.callCount()).equals(0)
    const { kinds: followed, replacePracticeIds } = read.mock.calls[0]
      .arguments[1] as unknown as {
      kinds: Map<string, DivisionKind>
      replacePracticeIds: string[]
    }
    expect([...followed]).deep.equals([
      ['majors', { playsGames: true, practices: true }],
      ['minors', { playsGames: false, practices: true, startsOn: '2027-03-02' }]
    ])
    expect(replacePracticeIds).deep.equals(['tev_new'])
  })

  it('keeps the ids of the teams of its kept games and of those it places again, one that left its division too', async () => {
    mock.method(calendars, 'schedulerPractices', async () => [])
    mock.method(calendars, 'practiceInputs', async () => [league()])
    mock.method(setup, 'divisionRows', async () => [])
    mock.method(
      setup,
      'settingsOf',
      async () => new Map([['majors', { settings: { fieldIds: ['north'] } }]])
    )
    const rejected = { ...game('05', 17), awayTeamId: 'rays' }
    mock.method(snapshots, 'snapshot', async () => {
      const snap = snapshotOf({
        engine: engineInput({ divisions: [games], required: [rejected] })
      })
      // The Rays are of no division of this run any more, nor are the others.
      snap.divisions = [snap.divisions[0]]
      return snap
    })
    const { prepared } = await prepare(
      { mode: 'partial', fromPreviewId: 'spv_old', option: 0, practices: true },
      {
        id: 'spv_old',
        league_id: 'lea_west',
        status: 'open',
        mode: 'full',
        input: snapshotOf(),
        options: [
          option({ ...game('04', 17), homeTeamId: 'others' }, rejected)
        ],
        edits: {
          option: 0,
          rejectedGameKeys: [rejected.key],
          addedGames: []
        },
        practices: { options: [{ practices: [] }] }
      }
    )
    expect(prepared.keep?.games.map(each => each.homeTeamId)).deep.equals([
      'others'
    ])
    expect(prepared.practices?.[0].input.headCoaches).deep.equals({
      hawks: 'coach:1',
      others: 'coach:1',
      rays: 'coach:1'
    })
  })
})

describe('what each division of a build has to schedule', () => {
  afterEach(() => {
    mock.restoreAll()
  })
  const kindsWith = async (
    regularGames: number,
    practices: PracticeSettings,
    at = clock
  ): Promise<Map<string, DivisionKind>> => {
    mock.restoreAll()
    mock.method(setup, 'divisionRows', async () => [
      { id: 'majors', name: 'Majors', timezone: 'America/Los_Angeles' }
    ])
    mock.method(
      setup,
      'settingsOf',
      async () => new Map([['majors', { settings: { regularGames } }]])
    )
    mock.method(
      practiceSettings,
      'practiceSettingsOfAll',
      async () => new Map([['majors', practices]])
    )
    let answer: Map<string, DivisionKind> | undefined
    await withQueryReplies([], async db => {
      answer = await snapshots.divisionKinds(db, ['majors'], at)
    })
    return answer!
  }
  it('is its games, its practices or both, and practices alone start on their first window that asks for any', async () => {
    const none = settings({ fieldIds: [] })
    expect((await kindsWith(8, none)).get('majors')).deep.equals({
      playsGames: true,
      practices: false
    })
    expect((await kindsWith(8, settings())).get('majors')).deep.equals({
      playsGames: true,
      practices: true
    })
    const [block] = settings().blocks
    const later = settings({
      blocks: [
        { ...block, from: '2027-02-01', until: '2027-02-07', hours: [] },
        block
      ]
    })
    expect((await kindsWith(0, later)).get('majors')).deep.equals({
      playsGames: false,
      practices: true,
      startsOn: '2027-03-01'
    })
    const neither = {
      status: 400,
      message: 'Majors has no games or practices to schedule.'
    }
    await assert.rejects(kindsWith(0, none), neither)
    // The one window ends on March 7, by the division's own date.
    const evening = { now: () => new Date('2027-03-08T05:00:00Z') }
    const after = { now: () => new Date('2027-03-08T09:00:00Z') }
    expect(
      (await kindsWith(0, settings(), evening)).get('majors')?.practices
    ).equals(true)
    await assert.rejects(kindsWith(0, settings(), after), neither)
    expect((await kindsWith(8, settings(), after)).get('majors')).deep.equals({
      playsGames: true,
      practices: false
    })
  })
})

describe('the game run of a build with practices', () => {
  afterEach(() => {
    mock.restoreAll()
  })
  const venue = gameField()
  const made = gameDivision({ fieldIds: [venue.id] })
  const setupDivision = (
    id: string,
    teamIds: string[],
    fieldIds: string[]
  ): object => ({
    ...made,
    id,
    name: id,
    settings: { ...made.settings, fieldIds },
    teams: teamIds.map(team => ({ id: team, name: team, exhibition: false }))
  })
  const build = async (
    kinds?: ReadonlyMap<string, DivisionKind>
  ): Promise<{ snap: Snapshot; leftOut: unknown }> => {
    mock.method(setup, 'scheduleSetup', async () => ({
      divisionIds: ['majors', 'minors'],
      fieldIds: [venue.id],
      divisions: [
        setupDivision('majors', ['hawks', 'owls'], [venue.id]),
        setupDivision('minors', ['rays'], [])
      ]
    }))
    mock.method(
      facts,
      'fieldFacts',
      async (_db: unknown, ids: string[]) =>
        new Map(
          ids.map(id => [id, { ...venue, id, venueId: 'ven', switchMs: 0 }])
        )
    )
    mock.method(leagueWindows, 'leagueFieldWindowsOf', async () => new Map())
    mock.method(ownership, 'venueRoles', async () => new Map())
    mock.method(calendar, 'occupancy', async () => [])
    const holds = mock.method(calendar, 'teamEventHolds', async () => ({
      fieldHolds: [],
      teamHolds: [],
      practiceDays: []
    }))
    let snap: Snapshot | undefined
    await withQueryReplies(
      ({ sql }) =>
        sql.includes('from "teams"')
          ? ['hawks', 'owls', 'rays'].map(id => ({ id, name: id }))
          : [],
      async db => {
        snap = await snapshots.snapshot(
          db,
          {
            leagueId: 'lea_west',
            existing: 'replace',
            teamIds: null,
            reschedules: [],
            ...(kinds != null && { kinds, replacePracticeIds: ['tev_old'] })
          },
          clock
        )
      }
    )
    const query = holds.mock.calls[0].arguments[1] as { leaveOut?: unknown }
    mock.restoreAll()
    return { snap: snap!, leftOut: query.leaveOut }
  }

  it('takes the divisions that play games, passes over the practices it replaces, and keeps every division', async () => {
    const { snap, leftOut } = await build(
      new Map([
        ['majors', { playsGames: true, practices: true }],
        [
          'minors',
          { playsGames: false, practices: true, startsOn: '2027-03-09' }
        ]
      ])
    )
    expect(leftOut).deep.equals(['tev_old'])
    expect(snap.engine.divisions.map(({ id }) => id)).deep.equals(['majors'])
    expect(snap.engine.teamNames).deep.equals({ hawks: 'hawks', owls: 'owls' })
    // The page names every team, that of a division without games included.
    expect(snap.teams.map(({ id }) => id)).deep.equals([
      'hawks',
      'owls',
      'rays'
    ])
    expect(snap).deep.include({
      practices: true,
      replacePracticeIds: ['tev_old']
    })
    expect(snap.divisions[0]).include({
      id: 'majors',
      leagueId: 'lea_west',
      playsGames: true,
      practices: true,
      startsOn: made.settings.startsOn
    })
    expect(snap.divisions[1]).deep.include({
      id: 'minors',
      playsGames: false,
      startsOn: '2027-03-09',
      teams: ['rays'],
      fieldIds: []
    })
  })

  it('needs no field when no division plays games', async () => {
    const alone: DivisionKind = {
      playsGames: false,
      practices: true,
      startsOn: '2027-03-01'
    }
    const { snap } = await build(
      new Map([
        ['majors', alone],
        ['minors', alone]
      ])
    )
    expect(snap.engine.divisions).deep.equals([])
    expect(snap.engine.fields).deep.equals([])
    expect(snap.divisions.map(({ id }) => id)).deep.equals(['majors', 'minors'])
  })

  it('stores without the flag what it always did', async () => {
    const { snap, leftOut } = await build()
    expect(leftOut).equals(undefined)
    expect(snap).not.any.keys('practices', 'replacePracticeIds')
    for (const stored of snap.divisions)
      expect(stored).have.all.keys('id', 'name', 'timezone')
    expect(snap.engine.divisions.map(({ id }) => id)).deep.equals([
      'majors',
      'minors'
    ])
  })
})

describe('taking a device’s practices with its games', () => {
  beforeEach(() => {
    mock.method(rights, 'requireGroupAdmin', async () => undefined)
  })
  afterEach(() => {
    mock.restoreAll()
  })
  const building = (
    changes: Partial<Snapshot> = {},
    leagues = [league(), east()]
  ): Record<string, unknown> => ({
    id: 'spv_one',
    league_id: 'lea_west',
    created_by: actor.userId,
    created_at: clock.now(),
    mode: 'full',
    input: { preparation: {}, ...snapshotOf(changes) },
    practice_input: leagues,
    options: [],
    blocking: null,
    edits: { option: 0, rejectedGameKeys: [], addedGames: [] },
    status: 'building',
    published_option: null,
    published_at: null,
    result_hash: null,
    practices: null
  })
  const refusal = {
    status: 400,
    message: 'Choose practices for the teams, weeks and fields in this build'
  }
  const upload = async (
    row: Record<string, unknown>,
    result: PreviewResult
  ): Promise<{
    view: Awaited<ReturnType<typeof completePreview>>
    row: Record<string, unknown>
    seen: string[]
  }> => {
    const store = storage(row)
    let view: Awaited<ReturnType<typeof completePreview>> | undefined
    await withQueryReplies(store.replies, async db => {
      view = await completePreview(db, actor, 'spv_one', result, clock)
    })
    return { view: view!, row: store.row(), seen: store.seen }
  }
  const placed = [
    practice('hawks'),
    practice('owls', '02'),
    practice('rays', '03', 16, 'minors')
  ]
  const result: PreviewResult = {
    options: [option(game('04', 17)), option()],
    blocking: null,
    practices: [{ practices: placed, shortfalls: [] }, { failed: true }]
  }

  it('stores each option’s practices as sent, under keys of its own, and answers them with what the page shows', async () => {
    const { view, row, seen } = await upload(building(), result)
    const [first, second] = view.options
    expect(first.practices?.map(({ key: _key, ...each }) => each)).deep.equals(
      placed.map(({ key: _key, ...each }) => each)
    )
    expect(new Set(first.practices?.map(({ key }) => key)).size).equals(3)
    for (const { key } of first.practices!) expect(key).matches(/^practice:/)
    expect(first).deep.include({
      shortfalls: [],
      joinedTeamIds: {},
      bookedOver: {}
    })
    expect(second.practicesFailed).equals(true)
    expect(second).not.have.property('practices')
    expect(view.practiceFields).deep.equals(league().fields)
    // The Hawks and the Rays have one head coach; a team outside is not named.
    expect(view.sharedCoaches).deep.equals([
      { divisionIds: ['majors'], teams: [['hawks', 'rays']] },
      { divisionIds: ['minors'], teams: [['hawks', 'rays']] }
    ])
    expect(view.replacingPractices).equals(0)
    expect(
      view.divisions.map(each => [
        each.id,
        each.playsGames,
        each.bufferMinutes,
        each.startsOn,
        each.participants
      ])
    ).deep.equals([
      ['majors', true, 30, '2027-03-01', ['hawks', 'owls']],
      ['minors', false, 15, '2027-03-02', ['rays']]
    ])
    expect(row.status).equals('open')
    // What they were built from is read once, alone.
    const reads = seen.filter(
      sql => sql.startsWith('select') && sql.includes('"practice_input"')
    )
    expect(reads).deep.equals([
      'select "practice_input" from "schedule_previews" where "id" = $1'
    ])
    // It has served, and goes.
    expect(row.practice_input).equals(null)
  })

  it('answers as a retry when the same upload opened the preview between its reads', async () => {
    const { view, row } = await upload(building(), result)
    const store = storage(row)
    let reads = 0
    await withQueryReplies(
      query => {
        const rows = store.replies(query)
        // Still being built at the first read, and its input gone by the next.
        return query.sql.startsWith('select "id", "league_id"') && ++reads === 1
          ? [{ ...(rows[0] as object), status: 'building' }]
          : rows
      },
      async db => {
        expect(
          await completePreview(db, actor, 'spv_one', result, clock)
        ).deep.equals(view)
      }
    )
    expect(store.seen.some(sql => sql.startsWith('update'))).equals(false)
  })

  it('reads a preview without what its practices were built from', async () => {
    const { row } = await upload(building(), result)
    const store = storage(row)
    await withQueryReplies(store.replies, async db => {
      const view = await previewView(
        db,
        await previewFor(db, actor, 'spv_one'),
        clock
      )
      expect(view.options[0].practices).length(3)
    })
    expect(store.seen.some(sql => sql.includes('practice_input'))).equals(false)
  })

  it('answers a retry as the first, and refuses the same games with other practices', async () => {
    const { view, row } = await upload(building(), result)
    const again = await upload(row, result)
    expect(again.view).deep.equals(view)
    expect(again.seen.some(sql => sql.startsWith('update'))).equals(false)
    await assert.rejects(
      upload(row, {
        ...result,
        practices: [{ practices: [], shortfalls: [] }, { failed: true }]
      }),
      { status: 409 }
    )
  })

  it('refuses a practice on a planned game, a kept one, its division’s time before one, or another league’s practice', async () => {
    const one = (
      games: PlannedGame[],
      practices: PlannedPractice[]
    ): PreviewResult => ({
      options: [option(...games)],
      blocking: null,
      practices: [{ practices, shortfalls: [] }]
    })
    const row = building()
    const hawks = [practice('hawks')]
    await assert.rejects(upload(row, one([game('01', 17)], hawks)), refusal)
    // The Majors keep half an hour before a game: 17:30 to 18:00.
    const short = { ...practice('hawks'), endAt: '2027-03-01T17:45:00.000Z' }
    await assert.rejects(upload(row, one([], [short])), refusal)
    const late = { ...practice('hawks'), startAt: '2027-03-01T16:30:00.000Z' }
    late.endAt = '2027-03-01T18:00:00.000Z'
    await assert.rejects(upload(row, one([game('01', 18)], [late])), refusal)
    // One the recalculation keeps, which the device does not send back.
    await assert.rejects(
      upload(
        building({ preparation: { keep: [game('01', 16)] } }),
        one([], hawks)
      ),
      refusal
    )
    // The Rays, of the other league, on the Hawks' field and time.
    await assert.rejects(
      upload(row, one([], [...hawks, practice('rays', '01', 16, 'minors')])),
      refusal
    )
    expect(row.status).equals('building')
    expect(row.practices).equals(null)
  })

  it('refuses teams, fields and shortfalls that are not of the build', async () => {
    const bad: Array<NonNullable<PreviewResult['practices']>[number]> = [
      { practices: [practice('cubs')], shortfalls: [] },
      { practices: [practice('hawks', '01', 16, 'tee')], shortfalls: [] },
      {
        practices: [{ ...practice('hawks'), fieldId: 'south' }],
        shortfalls: []
      },
      {
        practices: [],
        shortfalls: [
          {
            divisionId: 'majors',
            teamId: 'rays',
            weekOf: '2027-03-01',
            part: 'weekdays',
            wanted: 1,
            placed: 0,
            cause: 'teamBusy'
          }
        ]
      }
    ]
    for (const entry of bad)
      await assert.rejects(
        upload(building(), {
          options: [option()],
          blocking: null,
          practices: [entry]
        }),
        refusal
      )
  })

  it('asks for the practices of a build that has them, and refuses them of one that has none', async () => {
    const without: PreviewResult = { options: [option()], blocking: null }
    await assert.rejects(upload(building(), without), {
      status: 400,
      message: 'Submit the practices of each schedule option'
    })
    // No game fits: the build says why, and there are no options to have any.
    const blocked = await upload(building(), {
      options: [],
      blocking: 'No game fits.'
    })
    expect(blocked.view).include({ status: 'open', blocking: 'No game fits.' })
    const old = snapshotOf()
    delete old.practices
    const row = building()
    row.input = { ...old, practices: undefined, preparation: {} }
    await assert.rejects(
      upload(row, {
        ...without,
        practices: [{ practices: [], shortfalls: [] }]
      }),
      {
        status: 400,
        message: 'This schedule was prepared without practices'
      }
    )
  })

  it('answers others while it checks a build’s practices', async () => {
    let now = 0
    mock.method(performance, 'now', () => (now += 100))
    let turns = 0
    let checking = true
    const turn = (): void => {
      turns++
      if (checking) setImmediate(turn)
    }
    setImmediate(turn)
    await upload(building(), result).finally(() => {
      checking = false
    })
    expect(turns).greaterThan(10)
  })
})

describe('editing a schedule with practices', () => {
  beforeEach(() => {
    mock.method(rights, 'requireGroupAdmin', async () => undefined)
  })
  afterEach(() => {
    mock.restoreAll()
  })
  const many = Array.from({ length: 600 }, (_, index) => ({
    ...practice('owls', '05'),
    key: `owls ${index}`
  }))
  const row = (
    practices: PlannedPractice[],
    addedGames: PlannedGame[] = []
  ): Record<string, unknown> => ({
    id: 'spv_one',
    league_id: 'lea_west',
    created_by: actor.userId,
    created_at: clock.now(),
    mode: 'full',
    input: snapshotOf(),
    options: [option(game('04', 17))],
    blocking: null,
    edits: { option: 0, rejectedGameKeys: [], addedGames },
    status: 'open',
    published_option: null,
    published_at: null,
    result_hash: null,
    practices: {
      practiceFields: league().fields,
      joinedTeams: [],
      sharedCoaches: [],
      options: [
        { practices, shortfalls: [], joinedTeamIds: {}, bookedOver: {} }
      ]
    }
  })
  const reject = async (
    stored: Record<string, unknown>,
    ...rejectedGameKeys: string[]
  ): Promise<{
    view: Awaited<ReturnType<typeof editPreview>>
    seen: string[]
  }> => {
    const store = storage(stored)
    let view: Awaited<ReturnType<typeof editPreview>> | undefined
    await withQueryReplies(store.replies, async db => {
      view = await editPreview(
        db,
        actor,
        'spv_one',
        { option: 0, rejectedGameKeys, addedGames: [] },
        clock
      )
    })
    return { view: view!, seen: store.seen }
  }
  const over = { ...game('01', 16), key: 'added:one' }

  it('checks practices only for an added game, afresh with each edit', async () => {
    const checked = mock.method(plannedPractices, 'displacedBy')
    const placed = [practice('hawks'), practice('owls', '02')]
    const none = await reject(row(placed), 'game 04')
    expect(none.view.edits).not.have.property('displacedPracticeKeys')
    expect(checked.mock.callCount()).equals(0)

    const one = row(placed, [over])
    const { view } = await reject(one, 'game 04')
    expect(view.edits.displacedPracticeKeys).deep.equals(['device hawks 01'])
    expect(checked.mock.callCount()).equals(1)
    expect((await reject(one, over.key)).view.edits).not.have.property(
      'displacedPracticeKeys'
    )
  })

  it('asks and answers as much whatever practices there are, and never reads their input', async () => {
    const few = await reject(row([practice('owls', '05')], [over]))
    const lots = await reject(row(many, [over]))
    expect(lots.seen).deep.equals(few.seen)
    // The practices are read with the row, and not again to answer.
    expect(
      lots.seen.filter(
        sql => sql.startsWith('select') && sql.includes('"practices"')
      )
    ).length(1)
    expect(lots.seen.some(sql => sql.includes('practice_input'))).equals(false)
    expect(lots.view).deep.equals(few.view)
    for (const key of [
      'practices',
      'shortfalls',
      'joinedTeamIds',
      'bookedOver'
    ])
      expect(lots.view.options[0]).not.have.property(key)
  })
})

describe('publishing practices with a schedule', () => {
  beforeEach(() => {
    mock.method(rights, 'requireGroupAdmin', async () => undefined)
    mock.method(locks, 'lockKeys', async () => undefined)
    mock.method(previews, 'lockLeaguesForWrite', async () => undefined)
    mock.method(previews, 'currentHoldings', async () => ({
      holdings: [],
      headCoaches: {}
    }))
    mock.method(snapshots, 'runGames', async () => [])
    mock.method(snapshots, 'pendingSchedulerProposals', async () => [])
    mock.method(reschedules, 'gamesToReschedule', async () => [])
    mock.method(cancel, 'cancelAsRescheduled', async () => [])
    mock.method(propose, 'proposePlanned', async () => undefined)
  })
  afterEach(() => {
    mock.restoreAll()
  })
  const kept = [practice('hawks'), practice('owls', '02')]
  const open = (
    changes: Record<string, unknown> = {}
  ): Record<string, unknown> => ({
    id: 'spv_one',
    league_id: 'lea_west',
    created_by: actor.userId,
    created_at: clock.now(),
    mode: 'full',
    input: snapshotOf({
      existing: 'replace',
      replacePracticeIds: ['tev_old', 'tev_started']
    }),
    options: [option()],
    blocking: null,
    edits: { option: 0, rejectedGameKeys: [], addedGames: [] },
    status: 'open',
    published_option: null,
    published_at: null,
    removed_games: null,
    removed_practices: null,
    result_hash: null,
    practices: {
      practiceFields: [],
      joinedTeams: [],
      sharedCoaches: [],
      options: [
        { practices: kept, shortfalls: [], joinedTeamIds: {}, bookedOver: {} }
      ]
    },
    ...changes
  })
  /** The old practice that has yet to start, on a field of its own. */
  const old = {
    id: 'tev_old',
    team_id: 'rays',
    division_id: 'minors',
    field_id: 'south'
  }
  /** The league each division is in when the preview is published. */
  const leagueNow = { majors: 'lea_west', minors: 'lea_east' }
  const attempt = async (
    row: Record<string, unknown>,
    supportsPractices = true,
    moved: Partial<typeof leagueNow> = {}
  ): Promise<{
    answer: Awaited<ReturnType<typeof publishPreview>>
    row: Record<string, unknown>
    inserted: number
    seen: string[]
  }> => {
    const store = storage(row)
    let inserted = 0
    let answer: Awaited<ReturnType<typeof publishPreview>> | undefined
    await withQueryReplies(
      query => {
        const { sql } = query
        if (sql.includes('from "venue_fields"'))
          return [{ id: 'north', deleted_at: null, name: 'Example Park' }]
        if (sql.includes('from "divisions"'))
          return Object.entries({ ...leagueNow, ...moved }).map(
            ([id, league]) => ({ id, league_id: league })
          )
        if (sql.startsWith('insert into "team_events"')) inserted++
        if (sql.startsWith('select') && sql.includes('from "team_events"'))
          return [old]
        return store.replies(query)
      },
      async db => {
        answer = await publishPreview(db, actor, 'spv_one', 0, clock, {
          supportsPractices
        })
      }
    )
    return { answer: answer!, row: store.row(), inserted, seen: store.seen }
  }

  it('checks them against one read without what it replaces, refreshes the warnings and marks the divisions once', async () => {
    const inputs = mock.method(calendars, 'practiceInputs', async () => [
      league(),
      east()
    ])
    const warned = mock.method(
      facts,
      'refreshFieldWarnings',
      async () => undefined
    )
    const marked = mock.method(
      changes,
      'markSchedulesChanged',
      async () => undefined
    )
    const { answer, row, inserted, seen } = await attempt(open())
    expect(answer.practices).deep.equals({ scheduled: 2, removed: 1 })
    expect(answer.preview).include({
      status: 'published',
      publishedOption: 0,
      publishedAt: clock.now().toISOString()
    })
    expect(
      seen.filter(
        sql => sql.startsWith('select') && sql.includes('"practices"')
      )
    ).length(1)
    expect(answer.preview.options[0]).not.any.keys(
      'practices',
      'shortfalls',
      'joinedTeamIds',
      'bookedOver'
    )
    expect(row).include({ status: 'published', removed_practices: 1 })
    expect(inserted).equals(1)
    expect(inputs.mock.callCount()).equals(1)
    // The one that has started since the build holds its time.
    expect(inputs.mock.calls[0].arguments[4]).deep.include({
      leaveOut: ['tev_old']
    })
    expect(warned.mock.callCount()).equals(1)
    const [, fields, , gameIds, who, leagueIds] = warned.mock.calls[0].arguments
    expect(new Set(fields)).deep.equals(new Set(['south', 'north']))
    expect([gameIds, who]).deep.equals([[], 'record'])
    expect(leagueIds).include('lea_west')
    expect(marked.mock.callCount()).equals(1)
    expect(new Set(marked.mock.calls[0].arguments[1])).deep.equals(
      new Set(['majors', 'minors'])
    )
  })

  it('names the practices that no longer fit, and leaves out those an added game displaced', async () => {
    const west = league()
    west.input.divisions[0].teamIds = ['hawks']
    west.input.fields[0].availability.blackouts = ['2027-03-02']
    let leagues = [west, east()]
    mock.method(calendars, 'practiceInputs', async () => leagues)
    mock.method(facts, 'refreshFieldWarnings', async () => undefined)
    mock.method(changes, 'markSchedulesChanged', async () => undefined)
    await assert.rejects(attempt(open()), {
      status: 409,
      details: {
        stale: [
          {
            gameKey: 'device owls 02',
            problem:
              'A practice no longer fits its field, its team or its dates.'
          }
        ]
      }
    })
    const { answer } = await attempt(
      open({
        edits: {
          option: 0,
          rejectedGameKeys: [],
          addedGames: [],
          displacedPracticeKeys: ['device owls 02']
        }
      })
    )
    expect(answer.practices?.scheduled).equals(1)
    // A division that has left its league's input.
    leagues = [east()]
    await assert.rejects(attempt(open()), { status: 409 })
  })

  it('names a division that left its league beside the practices of the others that no longer fit', async () => {
    const own = east()
    own.input.fields[0].availability.blackouts = ['2027-03-03']
    const inputs = mock.method(calendars, 'practiceInputs', async () => [own])
    const rays = practice('rays', '03', 16, 'minors')
    const row = open({
      practices: {
        practiceFields: [],
        joinedTeams: [],
        sharedCoaches: [],
        options: [
          {
            practices: [...kept, rays],
            shortfalls: [],
            joinedTeamIds: {},
            bookedOver: {}
          }
        ]
      }
    })
    await assert.rejects(attempt(row, true, { majors: 'lea_east' }), {
      status: 409,
      details: {
        stale: [
          {
            gameKey: 'majors',
            problem: 'A division in this preview has since left its league.'
          },
          {
            gameKey: rays.key,
            problem:
              'A practice no longer fits its field, its team or its dates.'
          }
        ]
      }
    })
    expect(inputs.mock.calls[0].arguments[2]).deep.equals([
      { leagueId: 'lea_east', divisionIds: ['minors'] }
    ])
  })

  it('refuses an app that shows no practices', async () => {
    await assert.rejects(attempt(open(), false), {
      status: 410,
      message: /Update the app/
    })
  })
})

describe('what holds the fields of an open preview of several leagues', () => {
  afterEach(() => {
    mock.restoreAll()
  })
  it('is their own bookings whenever it was asked for with practices, as its build had it', async () => {
    mock.method(facts, 'fieldFacts', async () => new Map())
    mock.method(leagueWindows, 'leagueFieldWindowsOf', async () => new Map())
    mock.method(ownership, 'venueRoles', async () => new Map())
    mock.method(calendar, 'occupancy', async () => [])
    mock.method(calendar, 'teamEventHolds', async () => ({
      fieldHolds: [],
      teamHolds: [],
      practiceDays: []
    }))
    const leagues = ['lea_west', 'lea_east']
    const heldIn = async (changes: Partial<Snapshot>): Promise<unknown> => {
      const snap = snapshotOf({
        engine: engineInput({ divisions: [games], leagues }),
        avoidHeadCoachConflicts: false,
        ...changes
      })
      // No division has practice dates.
      for (const division of snap.divisions) division.practices = false
      let run: unknown
      const settings: QueryStep = ['from "division_schedule_settings"', []]
      await withQueryReplies([settings], async db => {
        const { role } = await previews.currentHoldings(
          db,
          'lea_west',
          snap,
          clock,
          []
        )
        run = role.run
      })
      return run
    }
    expect(await heldIn({})).deep.equals(new Set(leagues))
    expect(await heldIn({ practices: undefined })).equals(undefined)
    const alone = engineInput({ divisions: [games] })
    expect(await heldIn({ engine: alone })).equals(undefined)
  })
})

describe('the practice inputs of a run', () => {
  afterEach(() => {
    mock.restoreAll()
  })
  const row = (id: string, leagueId: string): object => ({
    id,
    league_id: leagueId,
    season_id: `szn_${leagueId}`,
    name: id,
    year: 2027,
    timezone: 'UTC'
  })
  const start = Date.parse('2027-03-01T16:00:00Z')
  const end = Date.parse('2027-03-01T17:30:00Z')
  /** A booking on the shared field by a league, between two outside teams. */
  const booked = (key: string, leagueId: string): calendar.Booking => ({
    key,
    pending: false,
    fieldId: 'north',
    size: null,
    homeTeamId: `${key}-home`,
    awayTeamId: `${key}-away`,
    divisionId: null,
    leagueId,
    start,
    end
  })
  /** Both leagues' inputs, West owning nothing of the field's venue. */
  async function read(
    options: Parameters<typeof calendars.practiceInputs>[4],
    games: calendar.Booking[],
    leagues = [
      { leagueId: 'lea_west', divisionIds: ['majors'] },
      { leagueId: 'lea_east', divisionIds: ['minors'] }
    ]
  ): Promise<{
    made: calendars.PracticeSnapshot[]
    statements: string[]
    holds: { mock: { calls: Array<{ arguments: unknown[] }> } }
  }> {
    mock.method(setup, 'divisionRows', async (_db: unknown, ids: string[]) =>
      ids.map(id => row(id, id === 'majors' ? 'lea_west' : 'lea_east'))
    )
    mock.method(
      practiceSettings,
      'practiceSettingsOfAll',
      async (_db: unknown, ids: string[]) =>
        new Map(ids.map(id => [id, settings()]))
    )
    mock.method(
      facts,
      'fieldFacts',
      async () =>
        new Map([
          [
            'north',
            {
              ...gameField(),
              id: 'north',
              name: 'North field',
              venueName: 'Example Park',
              byVenue: true,
              venueId: 'ven',
              switchMs: 0,
              deleted: false,
              availability: league().input.fields[0].availability
            }
          ]
        ])
    )
    mock.method(access, 'roleScopes', async () => ({}))
    mock.method(rights, 'schedulesFor', () => true)
    mock.method(leagueWindows, 'leagueRowsOf', async () => new Map())
    mock.method(
      ownership,
      'venueRoles',
      async () =>
        new Map([['ven', { owners: ['lea_own'], keepers: new Set() }]])
    )
    mock.method(calendar, 'occupancy', async () => games)
    const holds = mock.method(calendar, 'teamEventHolds', async () => ({
      fieldHolds: [],
      teamHolds: [],
      practiceDays: []
    }))
    mock.method(
      staff,
      'survivors',
      async (_db: unknown, ids: string[]) => new Map(ids.map(id => [id, id]))
    )
    mock.method(
      staff,
      'rowsOfPeople',
      async (_db: unknown, ids: string[]) => ids
    )
    const statements: string[] = []
    let made: calendars.PracticeSnapshot[] = []
    await withQueryReplies(
      ({ sql }) => {
        statements.push(sql)
        if (sql.includes('from "division_teams"'))
          return [
            { division_id: 'majors', id: 'hawks', name: 'Hawks' },
            { division_id: 'minors', id: 'rays', name: 'Rays' }
          ]
        if (sql.includes('from "scope_roles"') && sql.includes('is_head_coach'))
          return ['hawks', 'rays', 'tee'].map(id => ({
            scope_id: id,
            user_id: 'usr_coach'
          }))
        if (sql.includes('from "users"')) return [{ id: 'usr_coach' }]
        if (sql.includes('from "leagues"'))
          return [{ id: 'lea_out', name: 'Northside' }]
        if (sql.includes('from "team_events"'))
          return [
            {
              id: 'tev_left',
              divisionId: 'majors',
              teamId: 'hawks',
              fieldId: 'north',
              localStart: '2027-03-01 16:00'
            },
            {
              id: 'tev_kept',
              divisionId: 'majors',
              teamId: 'hawks',
              fieldId: 'north',
              localStart: '2027-03-02 16:00'
            }
          ]
        return []
      },
      async db => {
        made = await calendars.practiceInputs(
          db,
          actor,
          leagues,
          clock,
          options
        )
      }
    )
    mock.restoreAll()
    return { made, statements, holds }
  }

  it('hold each other’s bookings hard, and let one of a league outside be booked over', async () => {
    const { made } = await read({ runLeagueIds: ['lea_games'] }, [
      booked('gam_east', 'lea_east'),
      booked('gam_games', 'lea_games'),
      booked('gam_out', 'lea_out')
    ])
    for (const { input, softBookings } of made) {
      expect(input.fieldBusy).length(2)
      expect(input.softFieldBusy).length(1)
      expect(Object.values(softBookings!)).deep.equals([
        { league: 'Northside', kind: 'game' }
      ])
    }
    // Alone, West may be placed over any of them.
    const alone = await read(
      {},
      [booked('gam_east', 'lea_east')],
      [{ leagueId: 'lea_west', divisionIds: ['majors'] }]
    )
    expect(alone.made[0].input.fieldBusy).deep.equals([])
    expect(alone.made[0].input.softFieldBusy).length(1)
  })

  it('have the head coach of a team in another league and in a division of games alone', async () => {
    const { made } = await read({}, [
      { ...booked('gam_tee', 'lea_out'), fieldId: null, homeTeamId: 'tee' }
    ])
    for (const { input } of made) {
      expect(input.headCoaches).deep.equals({
        hawks: 'usr_coach',
        rays: 'usr_coach',
        tee: 'usr_coach'
      })
      expect(input.teamBusy).deep.equals([
        { teamIds: ['tee'], start, end, game: true }
      ])
    }
  })

  it('pass over the games and practices the build takes off, a pending change to one included', async () => {
    const leaveOut = ['gam_old', 'tev_left']
    const { made, holds } = await read({ purpose: 'prepare', leaveOut }, [
      { ...booked('gam_old', 'lea_west'), homeTeamId: 'hawks' },
      { ...booked('gam_old', 'lea_west'), homeTeamId: 'hawks', pending: true },
      booked('gam_new', 'lea_west')
    ])
    expect(holds.mock.calls[0].arguments[1]).deep.include({ leaveOut })
    const [{ input }] = made
    expect(input.fieldBusy).length(1)
    expect(input.teamBusy).deep.equals([])
    expect(input.gameDays).deep.equals({})
    expect(input.divisions[0].publishedSlots).deep.equals([
      { teamId: 'hawks', fieldId: 'north', date: '2027-03-02', minute: 960 }
    ])
    expect(made[1].input.divisions[0].publishedSlots).deep.equals([])
  })

  it('take as many statements for two leagues as for one, and keep each field’s names and zone', async () => {
    const both = await read({ purpose: 'prepare' }, [])
    const one = await read(
      { purpose: 'prepare' },
      [],
      [{ leagueId: 'lea_west', divisionIds: ['majors'] }]
    )
    expect(both.statements.length).equals(one.statements.length)
    expect(both.made[1].fields).deep.equals([
      {
        id: 'north',
        name: 'North field',
        venueName: 'Example Park',
        byVenue: true,
        timezone: 'UTC'
      }
    ])
    expect((await read({}, [], [])).made).deep.equals([])
  })

  it('refuse a division of another league', async () => {
    await assert.rejects(
      read({}, [], [{ leagueId: 'lea_west', divisionIds: ['minors'] }]),
      { status: 400, message: 'Choose divisions of this league' }
    )
  })

  it('read as replaceable the coming practices of either scheduler, and nothing for no division', async () => {
    const statements: CompiledQuery[] = []
    await withQueryReplies(
      query => {
        statements.push(query)
        return [{ id: 'tev_one' }]
      },
      async db => {
        expect(
          await calendars.schedulerPractices(db, ['lea_west'], [], clock.now())
        ).deep.equals([])
        expect(
          await calendars.schedulerPractices(
            db,
            ['lea_west'],
            ['majors'],
            clock.now()
          )
        ).deep.equals(['tev_one'])
      }
    )
    expect(statements).length(1)
    expect(statements[0].parameters).deep.equals([
      'majors',
      // Of the league's own teams and its divisions', as for the games.
      'lea_west',
      'lea_west',
      clock.now(),
      'practice',
      'scheduled'
    ])
  })
})
